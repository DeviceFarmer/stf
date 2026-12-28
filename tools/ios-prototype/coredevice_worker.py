"""Run the pinned pymobiledevice3 screen server for one STF screen connection."""

import asyncio
import contextlib
import json
import logging
import os
import socket
import sys
import threading

from pymobiledevice3.remote.core_device import screen_stream
from pymobiledevice3.remote.core_device.device_info import DeviceInfoService
from pymobiledevice3.remote.core_device.display_service import DisplayService
from pymobiledevice3.remote.remote_service_discovery import RemoteServiceDiscoveryService


MAX_TOUCH_BYTES = 1024
MEDIA_DRAIN_SECONDS = 20
HID_OPEN_SECONDS = 5
DISPLAY_INFO_SECONDS = 5
DISPLAY_CHECK_SECONDS = 1
DISPLAY_RETRY_SECONDS = 5
MAIN_DISPLAY = {"displayId": 1}


class StreamReady(asyncio.Event):
    """Upstream's stream-ready event, also reporting each time it becomes set."""

    def __init__(self, on_ready):
        super().__init__()
        self.on_ready = on_ready

    def set(self):
        if not self.is_set():
            super().set()
            self.on_ready()


class ScreenServer(screen_stream.ScreenStreamServer):
    def __init__(self, rsd, reservation, password, stop, display=MAIN_DISPLAY):
        super().__init__(
            rsd, http_port=reservation.getsockname()[1], password=password, audio_default_on=False,
            display_id=display["displayId"],
        )
        self.display = display
        self.reservation = reservation
        self.stop_requested = stop
        self._hid_queue = asyncio.Queue(maxsize=8)
        self.touch_lock = asyncio.Lock()
        self.last_contact = None
        self.stopping = False
        # Upstream sets this on the first keyframe of each stream and clears it
        # when it restarts the stream, which also drops the HID handles.
        self._stream_ready = StreamReady(self.prepare_input)
        self.input_task = None

    def prepare_input(self):
        if self.stopping or (self.input_task and not self.input_task.done()):
            return
        self.input_task = asyncio.get_running_loop().create_task(self.open_input())

    async def open_input(self):
        # Upstream opens the HID services on the first touch, which takes up to
        # a second. That touch's release is queued behind its contact, so the
        # phone got both at once and saw a tap without its hold. Open them as
        # soon as the stream is up instead: backboardd only authorizes HID
        # surfaces attached after that, so never open them any earlier.
        try:
            async with self._hid_lock:
                if self.stopping or not self._stream_ready.is_set():
                    return
                # Not upstream's _ensure_hid(): it also starts a HID queue
                # worker, which serve() would replace and leave running.
                if self._uhs is None:
                    self._uhs = await self.open_hid(screen_stream.UniversalHIDServiceService)
                if self._indigo is None:
                    self._indigo = await self.open_hid(screen_stream.IndigoHIDService)
        except Exception:
            logging.warning("Could not prepare CoreDevice touch input; the first touch will retry",
                            exc_info=True)

    async def open_hid(self, service_type):
        service = service_type(self._rsd)
        try:
            await asyncio.wait_for(service.connect(), HID_OPEN_SECONDS)
        except BaseException:
            with contextlib.suppress(Exception):
                await service.close()
            raise
        return service

    def touch_service(self):
        display = self.display

        class DisplayTouchService(screen_stream.UniversalHIDServiceService):
            touchscreen = None

            async def connect(self):
                await super().connect()
                # Each display of a foldable has a touchscreen of its own.
                if display["displayId"] != MAIN_DISPLAY["displayId"]:
                    services = (await self.list_connected_services())["connectedServices"]
                    self.touchscreen = next(
                        service["_ServiceID"] for service in services
                        if service.get("displayUUID") == display["uniqueId"]
                    )

            async def send_touchscreen(self, state, x, y, **options):
                if self.touchscreen is not None:
                    options["service_id"] = self.touchscreen
                await super().send_touchscreen(state, x, y, **options)

        return DisplayTouchService

    async def cancel_input(self):
        task = self.input_task
        if task and not task.done() and task is not asyncio.current_task():
            task.cancel()
            # Unlike awaiting the task, wait() lets a cancel aimed at this
            # caller through, such as upstream cancelling its stream watchdog.
            await asyncio.wait((task,))

    async def _stop_hid(self):
        # Upstream drops the HID handles on shutdown and before restarting the
        # stream. Opening them for the old stream after that would leave
        # handles that the next stream's touches cannot use.
        await self.cancel_input()
        await super()._stop_hid()

    async def serve(self):
        upstream_cleanup = False

        class LocalDisplayService(DisplayService):
            @classmethod
            async def stop_all_streams(cls, rsd):
                nonlocal upstream_cleanup
                upstream_cleanup = True

        # The pinned serve() hardcodes a device-wide stop after closing its
        # local transports. Override only its dependency in this one-server
        # process; wait_for_media_expiry() stops only this worker's streams.
        original_display_service = screen_stream.DisplayService
        original_touch_service = screen_stream.UniversalHIDServiceService
        screen_stream.UniversalHIDServiceService = self.touch_service()
        screen_stream.DisplayService = LocalDisplayService
        try:
            await super().serve()
        finally:
            screen_stream.DisplayService = original_display_service
            screen_stream.UniversalHIDServiceService = original_touch_service
            await self.cancel_input()
            if not upstream_cleanup:
                # Startup can be cancelled before serve() installs its
                # cleanup, including after starting its audio transport or
                # opening the touch input.
                try:
                    await asyncio.wait_for(asyncio.gather(
                        self._stop_active_stream(), self._stop_audio_stream(), self._stop_hid(),
                    ), 3)
                except Exception:
                    logging.warning("Could not close local CoreDevice transports", exc_info=True)
            try:
                await asyncio.wait_for(
                    self.wait_for_media_expiry(startup_interrupted=not upstream_cleanup),
                    MEDIA_DRAIN_SECONDS,
                )
            except Exception:
                logging.warning("Could not confirm expiry of owned CoreDevice media", exc_info=True)

    async def wait_for_media_expiry(self, *, startup_interrupted):
        # Let a dispatched start settle before accepting an initially empty
        # result. Without a stop, the device keeps these streams until its
        # 20-second RTCP timeout, so the next STF session could not start.
        quiet_checks = 3 if startup_interrupted else 1
        stop_failed = False
        reported_unstopped = False
        while True:
            async with DisplayService(self._rsd) as display:
                status = await asyncio.wait_for(display.get_media_stream_server_status(), 3)
            owned = [
                session for session in status.get("sessions", []) if owns_session(self, session)
            ]
            identifiers = owned_stream_identifiers(owned)
            if identifiers:
                try:
                    stopped = await asyncio.wait_for(self.stop_streams(identifiers), 3)
                except Exception:
                    if stop_failed:
                        logging.debug("Owned CoreDevice media stop failed again")
                    else:
                        stop_failed = True
                        logging.warning("Could not stop owned CoreDevice media", exc_info=True)
                else:
                    unstopped = [identifier for identifier in identifiers
                                 if identifier not in stopped]
                    if unstopped and not reported_unstopped:
                        reported_unstopped = True
                        logging.warning("CoreDevice did not stop owned streams %s", unstopped)
            if owned:
                quiet_checks = 1
            else:
                quiet_checks -= 1
                if quiet_checks == 0:
                    return
            await asyncio.sleep(1)

    async def stop_streams(self, identifiers):
        async with DisplayService(self._rsd) as display:
            reply = await display.stop_media_stream(stop_all=False, identifiers=identifiers)
        stopped = reply.get("stoppedStreams") if isinstance(reply, dict) else None
        return set(stopped) if isinstance(stopped, list) else set()

    async def _eager_stream_start(self):
        try:
            await super()._eager_stream_start()
        finally:
            # Keep the port reserved until upstream is about to bind it.
            self.reservation.close()

    async def _handle_touch(self, body):
        async with self.touch_lock:
            if self.stopping:
                return 409, b"screen session ended"
            try:
                touch = json.loads(body)
                # A timed-out send may already have reached the phone.
                if touch["type"] == "contact":
                    self.last_contact = touch
                result = await super()._handle_touch(body)
            except Exception:
                self.stop_requested.set()
                raise
            if result[0] == 200:
                if touch["type"] != "contact":
                    self.last_contact = None
            else:
                self.stop_requested.set()
            return result

    async def release_contact(self):
        self.stopping = True
        async with self.touch_lock:
            if self.last_contact:
                release = {**self.last_contact, "type": "release"}
                self.last_contact = None
                await super()._handle_touch(json.dumps(release).encode())


async def dispatch_touches(server, commands, stop):
    while not stop.is_set():
        body = await commands.get()
        if stop.is_set():
            return
        try:
            status, _ = await server._handle_touch(body)
        except Exception:
            logging.exception("CoreDevice touch failed")
            status = 500
        try:
            print("ok" if status == 200 else "error", flush=True)
        except BrokenPipeError:
            stop.set()
        if status != 200:
            stop.set()


async def active_display(info):
    reply = await asyncio.wait_for(info.get_display_info(), DISPLAY_INFO_SECONDS)
    # None is active while the screen is off.
    return next((display for display in reply["displays"] if display.get("active")), None)


async def read_active_display(rsd):
    async with DeviceInfoService(rsd) as info:
        return await active_display(info)


async def stop_when_display_changes(rsd, current, stop):
    # The other display of a foldable has another size, so it needs a stream of
    # its own: end this session, and the viewer connects again.
    reported = False
    while not stop.is_set():
        try:
            async with DeviceInfoService(rsd) as info:
                while not stop.is_set():
                    await asyncio.sleep(DISPLAY_CHECK_SECONDS)
                    display = await active_display(info)
                    if display and display["displayId"] != current["displayId"]:
                        stop.set()
        except Exception:
            if not reported:
                reported = True
                logging.warning("Could not check the active display, trying again", exc_info=True)
            await asyncio.sleep(DISPLAY_RETRY_SECONDS)


async def serve(config, stop, commands):
    async with RemoteServiceDiscoveryService((config["address"], config["rsdPort"])) as rsd:
        if rsd.udid != config["udid"]:
            raise RuntimeError("RSD belongs to a different iPhone")
        async with DisplayService(rsd) as display:
            status = await asyncio.wait_for(display.get_media_stream_server_status(), 5)
        if status.get("running") or status.get("sessions"):
            raise RuntimeError("iPhone already has a CoreDevice media session")
        if stop.is_set():
            return
        display = None
        try:
            display = await asyncio.wait_for(read_active_display(rsd), DISPLAY_INFO_SECONDS)
        except Exception:
            logging.warning("Could not read the active display", exc_info=True)
        display = display or MAIN_DISPLAY
        if stop.is_set():
            return
        with socket.socket() as reservation:
            reservation.bind(("127.0.0.1", 0))
            server = ScreenServer(rsd, reservation, config["password"], stop, display)
            print(reservation.getsockname()[1], flush=True)
            task = asyncio.create_task(server.serve())
            touches = asyncio.create_task(dispatch_touches(server, commands, stop))
            stopped = asyncio.create_task(stop.wait())
            watch = asyncio.create_task(stop_when_display_changes(rsd, display, stop))
            try:
                done, _ = await asyncio.wait((task, stopped), return_when=asyncio.FIRST_COMPLETED)
                if task in done:
                    await task
                else:
                    server.stopping = True
                    touches.cancel()
                    await asyncio.wait((touches,), timeout=1)
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(server.release_contact(), 1)
            finally:
                stopped.cancel()
                touches.cancel()
                watch.cancel()
                await asyncio.wait((watch,), timeout=2)
                with contextlib.suppress(asyncio.CancelledError):
                    await touches
                if not task.done():
                    task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await task


def owned_stream_identifiers(sessions):
    # CoreDevice identifies a stream by our side's SSRC, which it reports as
    # RemoteSSRC. A device-wide stop returns these IDs as stoppedStreams.
    identifiers = []
    for session in sessions:
        ssrc = session.get("connection", {}).get("streamConfig", {}).get("RemoteSSRC")
        if isinstance(ssrc, int) and not isinstance(ssrc, bool) and 0 <= ssrc <= 0xFFFFFFFF:
            identifiers.append(ssrc)
    return identifiers


def owns_session(server, session):
    options = session.get("connection", {}).get("options", {})
    client_id = options.get("avcMediaStreamOptionClientSessionID")
    if isinstance(client_id, dict):
        client_id = client_id.get("uuid")
    return str(client_id) == str(server._shared_session_id)


async def main(config):
    loop = asyncio.get_running_loop()
    stop = asyncio.Event()
    finished = threading.Event()
    commands = asyncio.Queue(maxsize=1)

    def enqueue(body):
        if not stop.is_set():
            try:
                commands.put_nowait(body)
            except asyncio.QueueFull:
                logging.error("Overlapping CoreDevice touch commands")
                stop.set()

    def watch_parent():
        # EOF arrives even if the Node parent exits abruptly. AppArmor on the
        # farm can reject signals between processes in the same container.
        pending = b""
        try:
            while chunk := os.read(sys.stdin.fileno(), MAX_TOUCH_BYTES):
                pending += chunk
                while b"\n" in pending:
                    body, pending = pending.split(b"\n", 1)
                    if not body or len(body) > MAX_TOUCH_BYTES:
                        raise ValueError("Invalid CoreDevice touch command length")
                    loop.call_soon_threadsafe(enqueue, body)
                if len(pending) > MAX_TOUCH_BYTES:
                    raise ValueError("CoreDevice touch command exceeds its size limit")
        except (OSError, RuntimeError, ValueError) as error:
            logging.error("CoreDevice touch pipe closed: %s", error)
        with contextlib.suppress(RuntimeError):
            loop.call_soon_threadsafe(stop.set)
        if not finished.wait(25):
            os._exit(1)

    threading.Thread(target=watch_parent, daemon=True).start()
    try:
        await serve(config, stop, commands)
    finally:
        finished.set()


if __name__ == "__main__":
    asyncio.run(main(json.loads(sys.stdin.buffer.readline(4096))))
