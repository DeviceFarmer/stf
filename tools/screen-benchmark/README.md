# Screen benchmark

Measures the STF screen stream the way a browser user experiences it, so the
JPEG (minicap) and H.264 (scrcpy) streams can be compared on the same device
and network. Playwright comes from `test/playwright`, run `npm ci` there once.
The tool itself never touches adb.

## Usage

```
node tools/screen-benchmark/benchmark.mts --url <stf origin> --serial <serial> \
  --storage-state <file> [--mode auto|jpeg|h264] [--runs 3] [--out <json>]
```

Start the target app first (for example the Settings app) and leave the device
on its top-level list. The gestures go through the STF web UI canvas.

Other options: `--browser chrome|chromium` (default `chrome`, the installed
Chrome, because bundled Chromium may lack H.264 decoding; the tool prints
`VideoDecoder.isConfigSupported` for avc1), `--threshold` (mean luma change that
counts as a screen change, default 1), `--taps` (12), `--warmups` (2),
`--swipes` (6), `--throttle` (see below).

### Throttling

`--throttle 20mbps-40ms` limits the page to 20 Mbit/s each way and adds 40 ms
of round trip. The rate and the HTTP latency come from Chrome network emulation
(CDP `Network.emulateNetworkConditions`). Chrome applies the rate to WebSocket
frames but not the latency, so the tool also wraps `WebSocket` in the page and
holds every send and every received message back by half the round trip, on
all sockets (the screen socket and the Socket.IO one that carries input). The
delay is added in the page after the rate limit, not in TCP, so the server's
send buffer sees the rate limit but not the longer round trip.

### Login

The tool reuses a Playwright storage state file.

- Local `stf local` with mock auth: `--login --mock-login --storage-state f.json`.
- Anything else (the WAN farm): `--login --storage-state f.json` opens a headed
  browser. Log in by hand, press Enter in the terminal, and the cookies are
  saved. The file holds session cookies, keep it out of git.

### Modes

`--mode jpeg` or `h264` sets `localStorage['stf.screenCodec']` before the page
loads. After the first frame the tool reads `data-screen-codec` from
`.device-screen` and exits with an error if a forced mode is not what ran.
The JSON records the codec that actually ran. A build without the attribute
only has the JPEG stream, so it is recorded as `jpeg`.

## Metrics

All times come from the page clock. Each run opens a fresh page.

- **First frame:** from starting navigation until the screen canvas first has
  any non-transparent pixel. If nothing arrives for 5 s the tool presses Home
  (minicap skips unchanged frames); `nudged` is then true.
- **Tap latency:** mouse release to the first animation frame whose central 60%
  luma differs from the frame at release. 2 warmup taps and 12 measured taps on
  a Settings row, each followed by the Back key. `tapMisses` counts taps with no
  change within 1.2 s. The threshold is raised to twice the largest
  frame-to-frame noise seen before the tap.
- **Swipe:** a 400 ms drag of 20 moves, then a 500 ms hold before release.
  Directions alternate. *First change* is mouse down to the first change.
  *Frame interval* is the time between consecutive canvas updates in the first
  burst of motion (the burst ends at a gap of 300 ms or more, so the hold is
  excluded). Samples are taken per animation frame, so resolution is 16.7 ms.
- **Bytes:** payload bytes received on WebSocket frames of the screen socket
  (every socket whose URL is not Socket.IO), via CDP
  `Network.webSocketFrameReceived`; binary payload length is `base64 * 3 / 4`.
  Idle is 10 s with no input. Swipe is pooled over the swipe windows.
- **CPU:** renderer `TaskDuration` delta from `Performance.getMetrics`, in CPU
  seconds per wall second. The swipe figure includes the canvas sampler, which
  costs the same in every mode.

The summary uses the nearest-rank percentile. The JSON has the raw samples per
run and an `aggregate` block, and the tool prints one markdown table row for the
mode it ran.

## Tests

```
npm run test:screen-benchmark
```
