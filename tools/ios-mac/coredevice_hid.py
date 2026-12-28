"""Persistent CoreDevice HID session for a USB iPhone. No WebDriverAgent."""

import asyncio
import json
import sys

from pymobiledevice3.remote.core_device.hid_service import (
    ASCII_TO_HID,
    HID_BUTTON_STATE_DOWN,
    HID_BUTTON_STATE_UP,
    KEY_BACKSPACE,
    KEY_ENTER,
    KEY_LEFT_SHIFT,
    TOUCHSCREEN_STATE_CONTACT,
    TOUCHSCREEN_STATE_RELEASE,
    IndigoHIDService,
    touch_session,
)
from pymobiledevice3.remote.core_device.orientation_service import (
    ROTATE_LEFT,
    ROTATE_RIGHT,
    OrientationService,
)
from pymobiledevice3.remote.userspace_tunnel import UserspaceRsdTunnel

# Each ROTATE_LEFT step turns the device 90 degrees counterclockwise, the way STF counts rotation.
ORIENTATIONS = {"portrait": 0, "landscapeLeft": 90, "portraitUpsideDown": 180, "landscapeRight": 270}

BUTTONS = {
    "home": (0x0C, 0x40, 0.05),
    "lock": (0x0C, 0x30, 0.5),
}

HID_MAX = 65535


def hid_coord(value):
    number = float(value)
    if number < 0 or number > 1:
        raise ValueError("coordinate must be between 0 and 1")
    return max(0, min(HID_MAX, round(number * HID_MAX)))


class DeviceHid:
    def __init__(self, udid):
        self.udid = udid
        self.tunnel = None
        self.rsd = None
        self.hid = None
        self.buttons = None
        self.keyboard = None
        self.session = None
        self.orientation_service = None
        self.orientation = None

    async def start(self):
        self.tunnel = UserspaceRsdTunnel(serial=self.udid)
        self.rsd = await self.tunnel.aopen()
        self.session = touch_session(self.rsd)
        self.hid = await self.session.__aenter__()
        self.buttons = IndigoHIDService(self.rsd)
        await self.buttons.__aenter__()

    async def close(self):
        if self.orientation_service is not None:
            await self.orientation_service.close()
            self.orientation_service = None
        if self.buttons is not None:
            await self.buttons.__aexit__(None, None, None)
            self.buttons = None
        if self.session is not None:
            await self.session.__aexit__(None, None, None)
            self.session = None
            self.hid = None
        if self.tunnel is not None:
            await self.tunnel.aclose()
            self.tunnel = None
            self.rsd = None

    async def tap(self, x, y):
        point = (hid_coord(x), hid_coord(y))
        await self.hid.send_touchscreen(TOUCHSCREEN_STATE_CONTACT, *point)
        await asyncio.sleep(0.05)
        await self.hid.send_touchscreen(TOUCHSCREEN_STATE_RELEASE, *point)

    async def swipe(self, x1, y1, x2, y2, duration_ms):
        start = (hid_coord(x1), hid_coord(y1))
        end = (hid_coord(x2), hid_coord(y2))
        steps = max(4, min(40, int(duration_ms) // 16 or 4))
        delay = max(0.008, (max(50, int(duration_ms)) / 1000) / steps)
        for index in range(steps + 1):
            t = index / steps
            point = (
                round(start[0] + (end[0] - start[0]) * t),
                round(start[1] + (end[1] - start[1]) * t),
            )
            await self.hid.send_touchscreen(TOUCHSCREEN_STATE_CONTACT, *point)
            await asyncio.sleep(delay)
        await self.hid.send_touchscreen(TOUCHSCREEN_STATE_RELEASE, *end)

    async def button(self, name):
        usage_page, usage_code, hold = BUTTONS[name]
        await self.buttons.send_button(usage_page, usage_code, HID_BUTTON_STATE_DOWN)
        await asyncio.sleep(hold)
        await self.buttons.send_button(usage_page, usage_code, HID_BUTTON_STATE_UP)

    async def turn(self, direction):
        reply = await self.orientation_service.rotate(direction)
        self.orientation = ORIENTATIONS.get(reply.get("currentDeviceOrientation"))

    async def rotate(self, target):
        if target not in ORIENTATIONS.values():
            raise ValueError("rotation must be 0, 90, 180 or 270")
        if self.orientation_service is None:
            # Keep the service only once it connects, so a failed connect is retried next time.
            service = OrientationService(self.rsd)
            await service.connect()
            self.orientation_service = service
        # The service only turns relative to where the device is; one turn reports that.
        if self.orientation is None:
            await self.turn(ROTATE_LEFT)
        steps = ((target - (self.orientation or 0)) % 360) // 90
        for direction in {1: [ROTATE_LEFT], 2: [ROTATE_LEFT, ROTATE_LEFT], 3: [ROTATE_RIGHT]}.get(steps, []):
            await self.turn(direction)

    async def battery(self):
        return json.dumps(await self.rsd.get_value(domain="com.apple.mobile.battery"), default=str)

    async def ensure_keyboard(self):
        if self.keyboard is None:
            self.keyboard = await self.hid.create_keyboard_service()

    async def key(self, usage, shift=False):
        await self.ensure_keyboard()
        codes = [usage]
        if shift:
            codes.append(KEY_LEFT_SHIFT)
        await self.hid.send_keyboard(self.keyboard, codes)
        await asyncio.sleep(0.02)
        await self.hid.send_keyboard(self.keyboard, [])

    async def text(self, value):
        if value == "\b":
            await self.key(KEY_BACKSPACE)
            return
        if value == "\n":
            await self.key(KEY_ENTER)
            return
        for char in value:
            mapped = ASCII_TO_HID.get(char)
            if mapped is None:
                raise ValueError("unsupported character")
            await self.key(mapped[0], mapped[1])


async def serve(udid):
    device = DeviceHid(udid)
    await device.start()
    sys.stdout.write("ready\n")
    sys.stdout.flush()
    loop = asyncio.get_running_loop()
    try:
        while True:
            line = await loop.run_in_executor(None, sys.stdin.readline)
            if not line:
                break
            try:
                command = json.loads(line)
                op = command.get("op")
                reply = ""
                if op == "ping":
                    pass
                elif op == "tap":
                    await device.tap(command["x"], command["y"])
                elif op == "swipe":
                    await device.swipe(
                        command["x1"], command["y1"], command["x2"], command["y2"],
                        command.get("durationMs", 300),
                    )
                elif op == "button":
                    await device.button(command["name"])
                elif op == "text":
                    await device.text(command.get("value", ""))
                elif op == "rotate":
                    await device.rotate(int(command["rotation"]))
                elif op == "battery":
                    reply = " " + await device.battery()
                else:
                    raise ValueError("unknown command")
                sys.stdout.write("ok" + reply + "\n")
            except Exception as error:
                sys.stdout.write("error " + str(error).replace("\n", " ") + "\n")
            sys.stdout.flush()
    finally:
        await device.close()


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.stderr.write("usage: coredevice_hid.py UDID\n")
        sys.exit(2)
    try:
        asyncio.run(serve(sys.argv[1]))
    except Exception as error:
        sys.stderr.write(str(error) + "\n")
        sys.exit(1)
