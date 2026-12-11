# Android screen response measurements

On December 9, 2026, we compared the two Android screen streams in STF: the
JPEG stream from minicap and the H.264 stream from scrcpy-server 5.0.1. Both
ran on the same emulators, through the same local STF, and were measured in the
same browser. We ran each one without throttling and with two WAN-like network
limits.

## Setup

- Host: Apple M3 Pro, 36 GiB RAM. The emulators, STF and the browser all ran
  on it.
- Devices: two arm64 emulators with a 1080x2400 display at 420 dpi.
  `tt_repro` runs Android 16 (API 36, Google Play image). `h264_api31` runs
  Android 12 (API 31, AOSP image). Both were booted with `-no-snapshot`.
- STF: `stf local` from branch `feat/android-h264-screen` with
  `--scrcpy-server <scrcpy-server-v5.0.1> --lock-rotation`. The H.264
  settings were the defaults then: 4 Mbit/s, 60 fps at most, and a keyframe
  every 2 s. The emulators encode with `c2.android.avc.encoder`, Android's software
  AVC encoder.
- Browser: Chrome 159.0.8154.59, headless, in a 1600x1000 viewport. At that
  size the screen canvas is 388x864, so scrcpy ran with `max_size` 864 and
  minicap projected to 389x864.
- Tool: [`tools/screen-benchmark`](../tools/screen-benchmark/README.md),
  pointed at `http://localhost:7100`, the URL `stf local` advertises.
  `--mode jpeg` and `--mode h264` set `localStorage['stf.screenCodec']`, and
  the tool checked that the page ran the codec it asked for.

## Method

Each table row is one tool invocation with `--runs 3`. Each run opened a fresh
page with the Settings app on its top-level list. It then measured:

- 10 s idle;
- 2 warmup taps and 12 measured taps on a Settings row, each followed by Back;
- 6 swipes of 400 ms with a 500 ms hold before release.

Percentiles pool the samples of all three runs and use the nearest-rank
method. The [tool README](../tools/screen-benchmark/README.md#metrics) defines
each metric.

- **First frame** runs from the start of navigation to the first non-empty
  canvas. It includes loading the STF page.
- **Tap** runs from mouse release to the first canvas change in the central
  60% of the screen. A tap that shows no change within 1.2 s counts as a miss.
- **Swipe first change** runs from mouse down to the first canvas change.
- **Swipe frame interval** is the time between canvas updates during the
  motion.
- **kB/s** counts screen WebSocket payload, in thousands of bytes per second.
- **Swipe CPU** is renderer CPU seconds per wall second during the swipes. It
  includes the tool's own canvas sampler.

Throttled rows used `--throttle 20mbps-40ms` and `--throttle 5mbps-80ms`.
Chrome network emulation limits the rate both ways. It adds the latency to
HTTP but not to WebSocket frames. For WebSockets, the tool holds back each sent
and each received message by half the round trip, on every socket, including
the Socket.IO socket that carries input. A local check with an echo server
measured WebSocket round trips of 42–44 ms and 86–89 ms at the two settings.
At those settings a 2 MB message took 0.94 s and 4.9 s.

## Results

Times are in milliseconds. Tap and swipe percentiles pool 36 taps and up to 18
swipes per row. A tap miss is a tap with no visible change within 1.2 s.

### tt_repro, Android 16 (API 36)

| Network | Codec | First frame, median | Tap, median / p95 / max | Tap misses | Swipe first change, median | Swipe frame interval, median / p95 / max | Idle kB/s | Swipe kB/s | Swipe CPU |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Unthrottled | JPEG | 962 | 211 / 256 / 307 | 0 | 115 | 33 / 50 / 150 | 1.2 | 397 | 0.18 |
| Unthrottled | H.264 | 966 | 222 / 296 / 331 | 0 | 115 | 33 / 67 / 83 | 0.2 | 183 | 0.13 |
| 20 Mbit/s, 40 ms | JPEG | 1062 | 276 / 308 / 309 | 0 | 181 | 33 / 50 / 100 | 0.0 | 630 | 0.16 |
| 20 Mbit/s, 40 ms | H.264 | 1149 | 279 / 347 / 362 | 0 | 165 | 33 / 67 / 100 | 0.2 | 200 | 0.14 |
| 5 Mbit/s, 80 ms | JPEG | 1349 | 513 / 912 / 927 | 14 | 281 | 83 / 100 / 167 | 1.2 | 396 | 0.15 |
| 5 Mbit/s, 80 ms | H.264 | 1446 | 311 / 387 / 443 | 0 | 248 | 33 / 67 / 100 | 0.2 | 172 | 0.14 |

### h264_api31, Android 12 (API 31)

| Network | Codec | First frame, median | Tap, median / p95 / max | Tap misses | Swipe first change, median | Idle kB/s | Swipe kB/s | Swipe CPU |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Unthrottled | JPEG | 929 | 193 / 244 / 244 | 0 | 98 | 1.6 | 459 | 0.16 |
| Unthrottled | H.264 | 928 | 244 / 310 / 379 | 2 | 164 | 0.1 | 90 | 0.15 |
| 20 Mbit/s, 40 ms | JPEG | 1037 | 264 / 309 / 310 | 2 | 215 | 0.6 | 367 | 0.16 |
| 20 Mbit/s, 40 ms | H.264 | 1088 | 275 / 396 / 427 | 0 | 216 | 0.1 | 100 | 0.15 |
| 5 Mbit/s, 80 ms | JPEG | 1172 | 592 / 959 / 1045 | 2 | 348 | 0.6 | 258 | 0.16 |
| 5 Mbit/s, 80 ms | H.264 | 1419 | 327 / 379 / 427 | 0 | 281 | 0.0 | 211 | 0.15 |

The frame interval is missing from this table. The AOSP Settings list on this
image is mostly flat background. With the default change threshold of 1, the
tool saw only the first change of each swipe in almost every run. A separate
unthrottled pair with `--threshold 0.3` gave these values:

| Codec | Tap, median / p95 / max | Swipe first change, median | Swipe frame interval, median / p95 / max | Swipe kB/s |
| --- | ---: | ---: | ---: | ---: |
| JPEG | 178 / 222 / 247 | 131 | 50 / 100 / 117 | 410 |
| H.264 | 194 / 345 / 945 | 131 | 50 / 133 / 183 | 87 |

### Earlier minicap baseline

Before the H.264 work, the same tool measured minicap on `tt_repro` without
throttling. The results were: first frame 937 ms, tap 207 / 290 / 306 ms,
swipe first change 114 ms, frame interval 33 / 67 / 100 ms, and 667 kB/s
during swipes. The JPEG times above match these numbers, so the JPEG path did
not get slower. The bytes differ because they depend on how much the screen
moves during the swipes.

## Findings

- **Unthrottled, the two codecs respond about equally.** On `tt_repro` the
  medians differ by 11 ms for taps and by less than 1 ms for the first swipe
  change. On API 31, H.264 taps were 51 ms slower at the median with the
  default threshold, and 16 ms slower with the lower threshold.
- **H.264 uses much less bandwidth.** During swipes it used 87–211 kB/s,
  against 258–630 kB/s for JPEG. That is about 0.7 to 1.7 Mbit/s against 2.1
  to 5 Mbit/s.
- **At 5 Mbit/s and 80 ms, JPEG falls behind and H.264 does not.** JPEG tap
  medians rose to 513 and 592 ms, p95 to about 0.9–1 s, and 14 of 36 taps on
  `tt_repro` showed no change within 1.2 s. On `tt_repro` the JPEG swipe frame
  interval rose from 33 to 83 ms. With H.264, taps took 311 and 327 ms at the
  median, with no misses, and the swipe interval on `tt_repro` stayed at
  33 ms.
- **H.264 starts a little later on slow links.** The first frame came 50 to
  250 ms later than JPEG in the throttled rows. This includes starting
  scrcpy-server and waiting for the first keyframe.
- **Renderer CPU was about the same** for both codecs, between 0.13 and 0.18
  CPU seconds per second, including the tool's sampler. The metric counts
  renderer tasks. WebCodecs probably decodes outside them, so the H.264 decode
  cost is likely missing from it.

## Caveats

- The devices were emulators on the same host as STF and the browser. The
  emulators encode H.264 in software (`c2.android.avc.encoder`), on the same
  CPU as the JPEG encoder, the browser and STF. Hardware encoders on real
  phones behave differently.
- The tool samples the canvas once per animation frame, so every time has a
  resolution of 16.7 ms. Intervals of 33 ms mean an update every second
  animation frame.
- The added round trip is applied in the page, after Chrome's rate limit, not
  in TCP. The device side therefore sees the rate limit as WebSocket
  backpressure but not the longer round trip.
- The first JPEG invocation on `tt_repro`, without throttling, missed 35 of
  36 taps, while its swipes measured normally. A rerun with the same command
  missed none, and so did short checks on both emulators. We did not find the
  cause, and the table uses the rerun.
- Bytes per second depend on how much the screen moved, so they vary between
  rows with the same codec, for example JPEG at 20 Mbit/s on `tt_repro`.
- Each row is one tool invocation of three runs on one emulator. We did not
  repeat the measurements on other days or hosts.
