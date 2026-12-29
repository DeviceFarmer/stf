"""Stream a USB iPhone's unified log as STF log entries, one JSON object per line."""

import asyncio
import json
import os
import sys

from pymobiledevice3.lockdown import create_using_usbmux
from pymobiledevice3.services.os_trace import OsTraceService, SyslogLogLevel

# Android logcat priorities: 3 debug, 4 info, 6 error, 7 fatal.
PRIORITIES = {
    SyslogLogLevel.DEBUG: 3,
    SyslogLogLevel.INFO: 4,
    SyslogLogLevel.NOTICE: 4,
    SyslogLogLevel.USER_ACTION: 4,
    SyslogLogLevel.ERROR: 6,
    SyslogLogLevel.FAULT: 7,
}


async def main(udid):
    lockdown = await create_using_usbmux(serial=udid)
    async for entry in OsTraceService(lockdown).syslog():
        if entry.level == SyslogLogLevel.DEBUG:
            continue
        line = {
            "date": entry.timestamp.timestamp(),
            "pid": entry.pid,
            "tid": entry.thread_id or 0,
            "priority": PRIORITIES.get(entry.level, 4),
            "tag": os.path.basename(entry.filename or entry.image_name or ""),
            "message": entry.message,
        }
        sys.stdout.write(json.dumps(line) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    try:
        asyncio.run(main(sys.argv[1]))
    except (BrokenPipeError, KeyboardInterrupt):
        pass
