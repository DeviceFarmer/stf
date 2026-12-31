"""Persistent screenshot session for a USB iPhone, for Xcode versions whose devicectl has none."""

import asyncio
import json
import sys

from pymobiledevice3.remote.userspace_tunnel import UserspaceRsdTunnel
from pymobiledevice3.services.dvt.instruments.dvt_provider import DvtProvider
from pymobiledevice3.services.dvt.instruments.screenshot import Screenshot


async def serve(udid):
    tunnel = UserspaceRsdTunnel(serial=udid)
    rsd = await tunnel.aopen()
    try:
        async with DvtProvider(rsd) as dvt, Screenshot(dvt) as screen:
            sys.stdout.write("ready\n")
            sys.stdout.flush()
            loop = asyncio.get_running_loop()
            while True:
                line = await loop.run_in_executor(None, sys.stdin.readline)
                if not line:
                    break
                # A failed capture means a broken session: exit, and the next one starts afresh.
                image = await asyncio.wait_for(screen.get_screenshot(), 15)
                with open(json.loads(line)["file"], "wb") as file:
                    file.write(image)
                sys.stdout.write("ok\n")
                sys.stdout.flush()
    finally:
        await tunnel.aclose()


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.stderr.write("usage: coredevice_screen.py UDID\n")
        sys.exit(2)
    try:
        asyncio.run(serve(sys.argv[1]))
    except Exception as error:
        sys.stderr.write(repr(error) + "\n")
        sys.exit(1)
