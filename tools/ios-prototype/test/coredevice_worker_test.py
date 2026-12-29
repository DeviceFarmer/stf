"""Check ownership fencing around the pinned screen server's cleanup calls."""

import asyncio
import runpy
import sys
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch


class DisplayService:
    def __init__(self, rsd):
        self.rsd = rsd
        self.queried = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exception):
        pass

    async def get_media_stream_server_status(self):
        if self.queried:
            raise AssertionError("CoreDevice status requires a fresh connection")
        self.queried = True
        return {"sessions": next(self.rsd.statuses)}

    async def stop_media_stream(self, *, stop_all=True, identifiers=None):
        self.rsd.stops.append({"stop_all": stop_all, "identifiers": identifiers})
        if self.rsd.stop_error:
            raise self.rsd.stop_error
        if self.rsd.stop_reply is not None:
            return self.rsd.stop_reply
        return {"stoppedStreams": identifiers}

    @classmethod
    async def stop_all_streams(cls, rsd):
        raise AssertionError("Worker attempted to stop foreign media")


class HIDService:
    def __init__(self, rsd):
        self.rsd = rsd
        self.closed = False

    async def connect(self):
        self.rsd.hid_opened.append(type(self).__name__)
        self.rsd.hid_services.append(self)
        if self.rsd.hid_error:
            raise self.rsd.hid_error
        if self.rsd.hid_gate:
            await self.rsd.hid_gate.wait()

    async def close(self):
        self.closed = True


class UniversalHIDServiceService(HIDService):
    async def list_connected_services(self):
        return {"connectedServices": [
            {"_ServiceID": 257, "displayUUID": "outer"},
            {"_ServiceID": 258, "displayUUID": "inner"},
            {"_ServiceID": 512},
        ]}

    async def send_touchscreen(self, state, x, y, service_id=257):
        self.rsd.touches.append((x, y, service_id))


class IndigoHIDService(HIDService):
    pass


class UpstreamScreenServer:
    def __init__(self, rsd, **kwargs):
        self._rsd = rsd
        self.display_id = kwargs["display_id"]
        self._shared_session_id = uuid.uuid4()
        self._stop_active_stream = AsyncMock()
        self._stop_audio_stream = AsyncMock()
        self._stream_ready = asyncio.Event()
        self._hid_lock = asyncio.Lock()
        self._uhs = None
        self._indigo = None

    async def _stop_hid(self):
        async with self._hid_lock:
            for service in (self._uhs, self._indigo):
                if service:
                    await service.close()
            self._uhs = self._indigo = None

    async def serve(self):
        if self._rsd.interrupt_startup:
            raise asyncio.CancelledError
        await self._stop_active_stream()
        await self._stop_audio_stream()
        await screen_stream.DisplayService.stop_all_streams(self._rsd)


screen_stream = SimpleNamespace(
    DisplayService=DisplayService, ScreenStreamServer=UpstreamScreenServer,
    UniversalHIDServiceService=UniversalHIDServiceService, IndigoHIDService=IndigoHIDService,
)
core_device = SimpleNamespace(screen_stream=screen_stream)
with patch.dict(sys.modules, {
    "pymobiledevice3.remote.core_device": core_device,
    "pymobiledevice3.remote.core_device.device_info": SimpleNamespace(DeviceInfoService=None),
    "pymobiledevice3.remote.core_device.display_service": SimpleNamespace(DisplayService=DisplayService),
    "pymobiledevice3.remote.remote_service_discovery": SimpleNamespace(RemoteServiceDiscoveryService=None),
}):
    worker = runpy.run_path(str(Path(__file__).resolve().parents[1] / "coredevice_worker.py"))


def media_session(client_id, ssrc):
    return {"connection": {
        "options": {"avcMediaStreamOptionClientSessionID": {"uuid": client_id}},
        "streamConfig": {"RemoteSSRC": ssrc},
    }}


class ScreenCleanupTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.rsd = SimpleNamespace(interrupt_startup=False, stops=[], stop_error=None, stop_reply=None,
                                   hid_opened=[], hid_services=[], hid_error=None, hid_gate=None)
        reservation = SimpleNamespace(getsockname=lambda: ("127.0.0.1", 7400))
        self.server = worker["ScreenServer"](self.rsd, reservation, "password", None)
        self.owned = media_session(self.server._shared_session_id, 1001)
        self.owned_audio = media_session(self.server._shared_session_id, 1002)
        self.foreign = media_session(uuid.uuid4(), 2001)

    async def test_shutdown_waits_only_for_owned_session(self):
        self.rsd.statuses = iter([[self.owned, self.foreign], [self.foreign]])
        with patch.object(asyncio, "sleep", new=AsyncMock()) as sleep:
            await self.server.serve()
        sleep.assert_awaited_once()
        self.server._stop_active_stream.assert_awaited_once()
        self.server._stop_audio_stream.assert_awaited_once()
        self.assertIs(screen_stream.DisplayService, DisplayService)

    async def test_shutdown_stops_only_owned_streams(self):
        # The phone keeps unstopped streams for 20 s and blocks the next screen session.
        self.rsd.statuses = iter([[self.owned, self.foreign, self.owned_audio], [self.foreign]])
        with patch.object(asyncio, "sleep", new=AsyncMock()):
            with self.assertNoLogs(level="WARNING"):
                await self.server.serve()
        self.assertEqual(self.rsd.stops, [{"stop_all": False, "identifiers": [1001, 1002]}])

    async def test_unconfirmed_stop_is_reported_once(self):
        self.rsd.stop_reply = {"stoppedStreams": [1001]}
        self.rsd.statuses = iter([[self.owned, self.owned_audio], [self.owned_audio], []])
        with patch.object(asyncio, "sleep", new=AsyncMock()):
            with self.assertLogs(level="WARNING") as logs:
                await self.server.serve()
        self.assertEqual(len(self.rsd.stops), 2)
        self.assertEqual(len(logs.records), 1)
        self.assertIn("[1002]", logs.output[0])
        self.assertNotIn("1001", logs.output[0])

    async def test_failed_stop_falls_back_to_waiting_for_expiry(self):
        self.rsd.stop_error = RuntimeError("stop rejected")
        self.rsd.statuses = iter([
            [self.owned, self.foreign], [self.owned], [self.owned], [self.foreign],
        ])
        with patch.object(asyncio, "sleep", new=AsyncMock()) as sleep:
            with self.assertLogs(level="DEBUG") as logs:
                await self.server.serve()
        self.assertEqual(sleep.await_count, 3)
        self.assertEqual([stop["identifiers"] for stop in self.rsd.stops], [[1001]] * 3)
        self.assertFalse(any(stop["stop_all"] for stop in self.rsd.stops))
        warnings = [record for record in logs.records if record.levelname == "WARNING"]
        debug = [record for record in logs.records if record.levelname == "DEBUG"]
        self.assertEqual(len(warnings), 1)
        self.assertIsNotNone(warnings[0].exc_info)
        self.assertEqual(len(debug), 2)
        self.assertTrue(all(record.exc_info is None for record in debug))

    async def test_stream_id_zero_is_stopped(self):
        self.rsd.statuses = iter([[media_session(self.server._shared_session_id, 0)], []])
        with patch.object(asyncio, "sleep", new=AsyncMock()):
            await self.server.serve()
        self.assertEqual(self.rsd.stops, [{"stop_all": False, "identifiers": [0]}])

    async def test_owned_session_without_stream_id_is_left_to_expire(self):
        anonymous = [media_session(self.server._shared_session_id, ssrc)
                     for ssrc in (None, True, -1, 0x100000000, "1001")]
        self.rsd.statuses = iter([anonymous, []])
        with patch.object(asyncio, "sleep", new=AsyncMock()) as sleep:
            await self.server.serve()
        sleep.assert_awaited_once()
        self.assertEqual(self.rsd.stops, [])

    async def test_startup_cancellation_closes_transports_and_rechecks_status(self):
        self.rsd.interrupt_startup = True
        self.rsd.statuses = iter([[self.foreign], [self.owned, self.foreign], [self.foreign]])
        with patch.object(asyncio, "sleep", new=AsyncMock()) as sleep:
            with self.assertRaises(asyncio.CancelledError):
                await self.server.serve()
        self.assertEqual(sleep.await_count, 2)
        self.server._stop_active_stream.assert_awaited_once()
        self.server._stop_audio_stream.assert_awaited_once()
        self.assertEqual(self.rsd.stops, [{"stop_all": False, "identifiers": [1001]}])
        self.assertIs(screen_stream.DisplayService, DisplayService)

    async def test_startup_cancellation_closes_touch_input(self):
        self.server._stream_ready.set()
        await self.server.input_task
        self.rsd.interrupt_startup = True
        self.rsd.statuses = iter([[], [], []])
        with patch.object(asyncio, "sleep", new=AsyncMock()):
            with self.assertRaises(asyncio.CancelledError):
                await self.server.serve()
        self.assertEqual(len(self.rsd.hid_services), 2)
        self.assertTrue(all(service.closed for service in self.rsd.hid_services))
        self.assertIsNone(self.server._uhs)


class TouchInputTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.rsd = SimpleNamespace(hid_opened=[], hid_services=[], hid_error=None, hid_gate=None)
        reservation = SimpleNamespace(getsockname=lambda: ("127.0.0.1", 7400))
        self.server = worker["ScreenServer"](self.rsd, reservation, "password", None)

    async def stream_up(self):
        self.server._stream_ready.set()
        await self.server.input_task

    async def test_input_opens_once_the_stream_is_up(self):
        # Opened on the first touch, it held that touch's contact back and the
        # phone got the release with it, a tap without its hold.
        await asyncio.sleep(0)
        self.assertEqual(self.rsd.hid_opened, [])
        await self.stream_up()
        self.assertEqual(self.rsd.hid_opened, ["UniversalHIDServiceService", "IndigoHIDService"])
        self.assertIsNotNone(self.server._uhs)
        self.assertIsNotNone(self.server._indigo)
        self.server._stream_ready.set()
        self.assertEqual(len(self.rsd.hid_opened), 2)

    async def test_input_opens_again_after_a_stream_restart(self):
        await self.stream_up()
        first = self.server._uhs
        await self.server._stop_hid()
        self.server._stream_ready.clear()
        self.assertTrue(first.closed)
        await self.stream_up()
        self.assertEqual(len(self.rsd.hid_opened), 4)
        self.assertIsNot(self.server._uhs, first)
        self.assertFalse(self.server._uhs.closed)

    async def test_input_is_not_opened_for_a_stream_that_went_away(self):
        self.server._stream_ready.set()
        self.server._stream_ready.clear()
        await self.server.input_task
        self.assertEqual(self.rsd.hid_opened, [])
        self.assertIsNone(self.server._uhs)

    async def test_stopping_input_cancels_an_unfinished_open(self):
        # Otherwise it could finish after the handles were dropped and leave
        # the next stream with handles for the old one.
        self.rsd.hid_gate = asyncio.Event()
        self.server._stream_ready.set()
        await asyncio.sleep(0)
        await self.server._stop_hid()
        self.server._stream_ready.clear()
        self.rsd.hid_gate.set()
        self.assertTrue(self.server.input_task.cancelled())
        self.assertIsNone(self.server._uhs)
        self.assertTrue(self.rsd.hid_services[0].closed)

    async def test_cancelling_a_task_that_stops_input_still_cancels_it(self):
        # Upstream cancels its stream watchdog and reconnect tasks on shutdown.
        # One stopping input then must not carry on and restart the stream.
        self.rsd.hid_gate = asyncio.Event()
        self.server._stream_ready.set()
        await asyncio.sleep(0)
        stopper = asyncio.create_task(self.server._stop_hid())
        await asyncio.sleep(0)
        stopper.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await stopper
        await asyncio.wait((self.server.input_task,))
        self.assertTrue(self.server.input_task.cancelled())

    async def test_failed_open_is_logged_and_left_to_the_first_touch(self):
        self.rsd.hid_error = RuntimeError("HID refused")
        with self.assertLogs(level="WARNING") as logs:
            await self.stream_up()
        self.assertIsNone(self.server._uhs)
        self.assertTrue(self.rsd.hid_services[0].closed)
        self.assertEqual(len(logs.records), 1)
        self.assertIsNotNone(logs.records[0].exc_info)


class DisplayTest(unittest.IsolatedAsyncioTestCase):
    outer = {"displayId": 1, "uniqueId": "outer", "active": True}
    inner = {"displayId": 2, "uniqueId": "inner", "active": True}

    @staticmethod
    def info(*replies):
        return SimpleNamespace(get_display_info=AsyncMock(side_effect=[
            reply if isinstance(reply, Exception) else {"displays": reply} for reply in replies
        ]))

    async def touched(self, display):
        rsd = SimpleNamespace(hid_opened=[], hid_services=[], hid_error=None, hid_gate=None, touches=[])
        reservation = SimpleNamespace(getsockname=lambda: ("127.0.0.1", 7400))
        server = worker["ScreenServer"](rsd, reservation, "password", None, display)
        self.assertEqual(server.display_id, display["displayId"])
        service = server.touch_service()(rsd)
        await service.connect()
        # Upstream always names the touchscreen of the main display.
        await service.send_touchscreen(1, 10, 20, service_id=257)
        return rsd.touches

    async def test_touches_go_to_the_touchscreen_of_the_streamed_display(self):
        self.assertEqual(await self.touched(self.inner), [(10, 20, 258)])
        self.assertEqual(await self.touched(self.outer), [(10, 20, 257)])
        self.assertEqual(await self.touched(worker["MAIN_DISPLAY"]), [(10, 20, 257)])

    async def test_active_display(self):
        off = {**self.outer, "active": False}
        self.assertEqual(await worker["active_display"](self.info([off, self.inner])), self.inner)
        self.assertIsNone(await worker["active_display"](self.info([off])))

    async def watched(self, *replies):
        info = self.info(*replies)
        opened = []

        class DeviceInfoService:
            def __init__(self, rsd):
                opened.append(self)

            async def __aenter__(self):
                return info

            async def __aexit__(self, *exception):
                pass

        watch = worker["stop_when_display_changes"]
        stop = asyncio.Event()
        with patch.object(asyncio, "sleep", new=AsyncMock()), \
                patch.dict(watch.__globals__, DeviceInfoService=DeviceInfoService):
            await watch(None, self.outer, stop)
        self.assertTrue(stop.is_set())
        self.assertEqual(info.get_display_info.await_count, len(replies))
        return len(opened)

    async def test_session_ends_when_another_display_becomes_active(self):
        off = {**self.outer, "active": False}
        self.assertEqual(await self.watched([self.outer], [off], [off, self.inner]), 1)

    async def test_display_is_still_watched_after_failed_checks(self):
        with self.assertLogs(level="WARNING") as logs:
            opened = await self.watched(OSError("gone"), OSError("gone"), [self.outer], [self.inner])
        self.assertEqual(opened, 3)
        self.assertEqual(len(logs.records), 1)


if __name__ == "__main__":
    unittest.main()
