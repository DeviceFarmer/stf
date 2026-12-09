# Android H.264 Screen Stream Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Android devices stream H.264 (scrcpy-server) to browsers that can decode it, with per-session minicap fallback, plus a benchmark that compares the two.

**Architecture:** A new H.264 producer runs scrcpy-server v5.0.1 on the device over adb `localabstract` sockets, beside the untouched minicap `FrameProducer`. Screen WebSocket clients opt in with an `h264` message before `on` and join a separate broadcast set. The browser reuses the iOS WebCodecs decoder (`screen-hevc.ts`), extended to H.264 Annex B, and draws through the same Android presentation path as JPEG frames.

**Tech Stack:** TypeScript (Node, `ws`, bluebird, stf-syrup, adbkit), React app + WebCodecs, mocha (compiled JS) + vitest, Playwright + CDP for E2E and the benchmark.

**Spec:** `docs/superpowers/specs/2026-12-09-android-h264-screen-design.md`

## Global Constraints

- scrcpy-server **v5.0.1** only. Asset `scrcpy-server-v5.0.1`, sha256 `764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536`. First CLI argument must be exactly `5.0.1`. The server's minimum is API 21. The jar is never committed to stf. Until `@devicefarmer/scrcpy-server-prebuilt` exists, it comes from `--scrcpy-server <path>` / env `STF_SCRCPY_SERVER`. With no jar, H.264 is unavailable and everything stays on minicap.
- Facts verified from the v5.0.1 source (`Streamer.java`, `DesktopConnection.java`, `Controller.java`):
  - Socket: `localabstract:scrcpy_%08x` (scid in hex, 31-bit). With `tunnel_forward=true`, the video socket is opened first, then the control socket. A single `0x00` dummy byte is sent on the first socket.
  - All integers are big-endian. Codec header: u32 (`0x68323634` = h264; `0`/`1` = stream disabled/error).
  - 12-byte packet header: u64 ptsAndFlags + u32 size. Bit 63 = session packet: the bytes are u32 flags, u32 width, u32 height, with no payload. Bit 62 = config. Bit 61 = keyframe.
  - Packets are MediaCodec Annex B output. The config packet holds SPS+PPS.
  - Control message `TYPE_RESET_VIDEO = 17` is the single byte `0x11`. It restarts capture, which produces a new session and a keyframe.
  - Rotation/fold produces a new session packet.
  - Encoder default: keyframe every 10 s; the previous frame is repeated after 100 ms.
- Server options used: `scid=<hex> log_level=info tunnel_forward=true audio=false control=true clipboard_autosync=false cleanup=false power_on=false video_codec=h264 send_device_meta=false send_dummy_byte=true send_stream_meta=true send_frame_meta=true max_size=<n> video_bit_rate=<bps> max_fps=<n> display_id=0 show_touches=false stay_awake=false video_codec_options=i-frame-interval:int=<n>`. `cleanup=false` is required: with `cleanup=true` the scrcpy cleanup process unlinks the jar (`CleanUp.main` → `unlinkSelf`), so the next start would fail. There is nothing to restore because we never change show_touches, stay_awake or power. Codec options are applied after scrcpy's 10 s default (`SurfaceEncoder.createFormat`), so `i-frame-interval` (default 2 s, flag `--screen-h264-keyframe-interval`) overrides it.
- H.264 is the default when the browser supports it. `--screen-codec jpeg` (device/provider/local CLI) forces minicap on that device. Browser override: `localStorage['stf.screenCodec']` = `jpeg` | `h264` (unset = auto).
- Fallback scope:
  - A viewer that fell back stays on minicap until it reconnects.
  - After an encoder failure, the next start retries with backoff of 1 s, 5 s, 30 s.
  - After 3 consecutive failures, the device is H.264-unavailable until the device process restarts, logged at warn.
- `RESET_VIDEO` restarts capture for *every* viewer. It is sent only when a viewer joins an already-running stream or reports a decoder error, rate-limited to one per 1000 ms per device. A viewer dropped for backpressure never triggers it: it waits for the next periodic keyframe (≤ keyframe interval). The browser must accept a repeated identical header without closing its decoder.
- Viewer backpressure: when a send is in flight and `ws.bufferedAmount > 1 MiB` (or more than 3 frames are queued), drop frames until the next keyframe (no reset request).
- Compile before mocha: `node build.mts compile && npx mocha ...`.
- Local E2E uses emulators, `stf local` and docker RethinkDB. Check `docker ps` / `ps` for other sessions' stf providers first and don't kill them. Never run a bare `adb disconnect`.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Work stays on branch `feat/android-h264-screen`. No push or PR until the user has done the manual tests.

## Review Focus

1. **Old provider + new browser.** The browser sends `h264`, the provider ignores it and keeps sending JPEG. The screen must still render, via binary data starting with `0xFF 0xD8` → JPEG path (Task 6 test `renders JPEG when provider ignores h264`).
2. **Viewer joins mid-stream or after a drop.** No delta reaches the browser before a keyframe, and a keyframe is requested (Task 3 tests).
3. **scrcpy dies or never connects (no jar, API < 21, encoder error).** Viewers fall back to minicap within ~6 s, with no black or frozen screen (Task 5 test `h264 unavailable falls back`, Task 8 kill test).
4. **Rotation / resize while streaming.** The new session gets a new header with the new size, the decoder reconfigures, and touch mapping follows (Task 4 session test, Task 6 header-change test, Task 8 manual).
5. **Two viewers, one slow.** The fast viewer is unaffected; the slow one resyncs on a keyframe (Task 3 test `slow viewer does not stall others`).

---

### Task 1: Benchmark tool (baseline first)

**Files:**
- Create: `tools/screen-benchmark/benchmark.mts`, `tools/screen-benchmark/stats.mts`, `tools/screen-benchmark/README.md`
- Test: `tools/screen-benchmark/test/stats.test.mts` (run with `node --test`; add `test:screen-benchmark` script to `package.json`)

**Interfaces:**
- Produces: CLI `node tools/screen-benchmark/benchmark.mts --url <stf origin> --serial <serial> --storage-state <file> [--mode auto|jpeg|h264] [--runs 3] [--out <json>]`, plus `--login` (headed, saves storage state after a manual login, for the WAN farm).
- `stats.mts`: `percentile(values: number[], p: number): number` (nearest-rank), `summarize(values) => {median, p95, max, count}`, `changed(prev: Uint8ClampedArray, next: Uint8ClampedArray, threshold: number): boolean` (mean luma diff over the central 60% region), `assertCodec(mode: string, actual: string | null): void`.

Method (Playwright Chromium from `test/playwright` deps, CDP session):
- Set `localStorage['stf.screenCodec']` from `--mode` before navigation (ignored by builds before Task 6).
- Open `/#!/control/<serial>`, or the React route the app uses. Read it from `test/playwright/helpers.ts`.
- **Time to first frame:** from navigation until the canvas first has non-blank pixels.
- **Bytes:** sum `Network.webSocketFrameReceived` payload sizes on the screen socket (base64 → bytes: `len*3/4`). Report idle bytes/s over 10 s and swipe bytes/s.
- **Tap latency:** dispatch mouse down/up on the canvas over a Settings list row, then sample the canvas every `requestAnimationFrame` until `changed()`. Run 2 warmups + 12 taps, each followed by `adb`-free recovery (Back key via the STF keyboard path).
- **Swipe:** a 400 ms drag of 20 moves + 500 ms hold. Report first change after contact, and frame intervals (canvas changes) during motion: median/p95/max.
- **CPU:** `Performance.getMetrics` TaskDuration delta per second.
- After the first frame, read `data-screen-codec` from the root. If `--mode` is `jpeg`/`h264` and it differs, exit with an error. Record the codec that actually ran in the JSON (before Task 6 lands, the attribute is absent → record `jpeg`).
- Use `channel: 'chrome'` (installed Chrome) unless `--browser chromium` is given. Bundled Chromium may lack H.264 decoding; verify with `VideoDecoder.isConfigSupported` and print it.
- Output JSON + a markdown table row per mode.

- [ ] **Step 1:** Write `stats.test.mts`:
  - `percentile([5,1,3,2,4], 50) === 3`
  - `percentile([...Array(20).keys()].map(i=>i+1), 95) === 19`
  - `summarize([]).count === 0`
  - `changed()` true for a 10-unit shift, false for ±1 noise.
  - `assertCodec('h264', 'jpeg')` throws; `assertCodec('auto', 'jpeg')` does not.
- [ ] **Step 2:** `node --test tools/screen-benchmark/test/stats.test.mts` → FAIL (module missing).
- [ ] **Step 3:** Implement `stats.mts`, then `benchmark.mts` and the README (usage, metrics definitions, `--login` flow).
- [ ] **Step 4:** Tests PASS. Then run the tool against a local `stf local` with the existing `tt_repro` emulator on master code (minicap). Expected: JSON with non-zero bytes/s and tap latencies. Save to the scratchpad as `baseline-local.json`.
- [ ] **Step 5:** Commit `feat(tools): screen benchmark for tap latency, frame interval and bandwidth`.

### Task 2: scrcpy video protocol parser and H.264 helpers

**Files:**
- Create: `lib/units/device/plugins/screen/h264/protocol.ts`
- Test: `test/units/screen-h264-protocol.mts`

**Interfaces:**
- Produces:
  - `class ScrcpyVideoParser extends EventEmitter<{codec: (id: number) => void; session: (s: {width: number; height: number}) => void; packet: (p: {config: boolean; key: boolean; pts: bigint; data: Buffer}) => void; error: (e: Error) => void}>` with `push(chunk: Buffer): void`. The caller has already consumed the dummy byte. The parser expects the 4-byte codec id, then headers and packets, buffered across arbitrary chunk boundaries. Codec id `0`/`1` → `error`.
  - `h264CodecString(config: Buffer): string | null`: finds the SPS NAL (type 7) in Annex B and returns `avc1.` + hex(profile_idc, constraint flags, level_idc), uppercase. For example, `00 00 00 01 67 64 00 28 ...` → `avc1.640028`.
  - `RESET_VIDEO = Buffer.from([0x11])`.

- [ ] **Step 1:** Write tests:
  - A stream split byte-by-byte yields codec `0x68323634`, session `{width:1080,height:2400}`, a config packet, then a key packet with `pts === 0n`. Flags are decoded from bits 62/61, and the session from bit 63.
  - Codec id `1` emits `error`.
  - `h264CodecString` handles a 3-byte start code too, and returns `null` without an SPS.
- [ ] **Step 2:** `node build.mts compile && npx mocha test/units/screen-h264-protocol.mts` → FAIL.
- [ ] **Step 3:** Implement with a growing Buffer and an offset state machine (`codec` → `header` → `payload`). Mask the flag bits off the PTS.
- [ ] **Step 4:** Compile + mocha → PASS.
- [ ] **Step 5:** Commit `feat(device): scrcpy video stream parser`.

### Task 3: Per-viewer H.264 delivery

**Files:**
- Create: `lib/units/device/plugins/screen/h264/viewer.ts`
- Test: `test/units/screen-h264-viewer.mts`

**Interfaces:**
- Consumes: nothing from Task 2.
- Produces: `createH264Viewer(io: {send(data: string | Buffer): Promise<void>; bufferedAmount(): number; requestKeyframe(): void}) => {header(json: string): void; frame(kind: 0 | 1 | 2, data: Buffer): void; reset(): void}`.
  - Wire format to the browser:
    - Text `h264 <json>`.
    - Binary `[kind][Annex B bytes]`: kind 0 = key, 1 = delta, 2 = key after a discontinuity, matching `screen-hevc.ts`.
  - The viewer starts `waitingForKey`.
  - A `header()` is always sent and puts the viewer in `waitingForKey`.
  - While waiting, deltas are dropped. The first key is sent as kind 2.
  - A new viewer calls `requestKeyframe()` once on creation (the producer rate-limits it).
  - Backpressure rule per Global Constraints: drop → `waitingForKey`, **no** `requestKeyframe()`.

- [ ] **Step 1:** Tests:
  - `drops deltas before first key and requests one`.
  - `sends key as kind 2 after header`.
  - `slow viewer does not stall others`: two viewers on one fan-out, one with `bufferedAmount` 2 MiB. The other gets all frames; the slow one drops until the next key, and `requestKeyframe` is not called for it.
  - `header resets sync`.
  - `identical header is resent without forcing the decoder reopen` (viewer still sends it; browser test covers no-reopen).
- [ ] **Step 2:** Compile + mocha → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(device): per-viewer h264 keyframe sync and backpressure`.

### Task 4: H.264 producer (scrcpy lifecycle)

**Files:**
- Create:
  - `lib/units/device/resources/scrcpy.ts`: syrup resource like `minicap.ts`. It resolves the jar from the module `@devicefarmer/scrcpy-server-prebuilt` (when present), else `options.scrcpyServer` / `STF_SCRCPY_SERVER`, else `null`. It verifies the sha256 from Global Constraints and pushes to `/data/local/tmp/stf-scrcpy-server.jar`, mode 0644.
  - `lib/units/device/plugins/screen/h264/producer.ts`.
- Modify: `lib/types/device.d.ts` (`ScrcpyResource = {path: string | null; available: boolean}`).
- Test: `test/units/screen-h264-producer.mts` (fake adb: `shell()` returns a stream, `openLocal()` returns scripted Duplex pairs).

**Interfaces:**
- Consumes: `ScrcpyVideoParser`, `h264CodecString`, `RESET_VIDEO` (Task 2).
- Produces: `class H264Producer extends EventEmitter<{header: (h: {codec: string; width: number; height: number}) => void; frame: (kind: 0|1|2, data: Buffer) => void; unavailable: (reason: string) => void; stop: () => void}>`, with:
  - `constructor(deps: {adb; serial: string; jar: ScrcpyResource; sdk: number; bitRate: number; maxFps: number; log})`
  - `start(maxSize: number): Promise<void>`, `stop(): Promise<void>`, `restart(maxSize: number): Promise<void>`
  - `requestKeyframe(): void` (rate-limited 1000 ms; writes `RESET_VIDEO` to the control socket)
  - `readonly available: boolean`

Behavior:
- `sdk < 21` or no jar → `available=false`, and `start` emits `unavailable` immediately.
- Start the shell `CLASSPATH=<jar> app_process / com.genymobile.scrcpy.Server 5.0.1 <options>` and log its output lines at debug.
- Connect video then control with `openLocal` retry: 5 tries, 100 ms doubling, as minicap's `_connectService` does. Read the dummy byte from the video socket.
- Drain the control socket's inbound data.
- The config packet is kept and prepended to the next key packet. Emit `header` on the first config of each session, with width/height from the session packet.
- The first key after a session packet → kind 2, other keys → 0, deltas → 1.
- On an unexpected socket end / parser error / no frame in 6 s after start:
  - stop, increment failures, emit `unavailable` once the 3-strike limit is hit;
  - otherwise retry after the backoff 1 s/5 s/30 s.
  - A successful header resets the failure count.
- `stop()` ends the sockets, ends the shell stream, then runs `pkill -f scid=<hex>` best-effort.

- [ ] **Step 1:** Tests:
  - `prepends config to key and emits header with avc1 codec and session size`.
  - `rate-limits keyframe requests to one per second` (fake timers).
  - `no jar → unavailable without touching adb`.
  - `three failures → unavailable, two failures then success → available`.
  - `stop kills by scid`.
  - `start after stop works again` (jar still present: no `cleanup=true` in args; second start succeeds without counting a failure).
- [ ] **Step 2:** Compile + mocha → FAIL.
- [ ] **Step 3:** Implement `scrcpy.ts`, then `producer.ts`.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(device): scrcpy-based h264 screen producer`.

### Task 5: Wire H.264 into the screen WebSocket and CLI

**Files:**
- Modify:
  - `lib/units/device/plugins/screen/stream.ts`: `handleScreenConnection` and the plugin `define`.
  - `lib/cli/device/index.ts`, `lib/cli/provider/index.ts` (pass-through as for `--screen-grabber`), `lib/cli/local/index.ts`, `lib/types/device.d.ts`.
  - `lib/units/device/plugins/cleanup.ts`, if it lists screen processes to kill.
- Test: `test/units/screen-stream-ws.mts` (extend), `test/units/local-provider-args.mts` (extend for new flags).

**Interfaces:**
- Consumes: `H264Producer` (Task 4), `createH264Viewer` (Task 3).
- New CLI options:
  - `--screen-codec auto|jpeg` (default `auto`).
  - `--screen-h264-bit-rate` (default `4000000`).
  - `--screen-h264-max-fps` (default `60`).
  - `--screen-h264-keyframe-interval` seconds (default `2`).
  - `--scrcpy-server <path>` (default env `STF_SCRCPY_SERVER`).
- WebSocket protocol additions (client → device):
  - `h264`: preference, valid before `on`. If the device has `screenCodec=jpeg` or the producer is unavailable, the device replies `h264 unavailable` and keeps the client on JPEG.
  - `h264 keyframe` → `producer.requestKeyframe()`.
  - `jpeg`: client falls back. Leave the H.264 set; the next `on` joins the JPEG set.
- Device → client in H.264 mode, per session:
  - `start <banner>`. Banner fields: `{version: 1, realWidth, realHeight, virtualWidth, virtualHeight, orientation: display.target.rotation, quirks: {dumb: false, alwaysUpright: true, tear: false}, display: display.target}` with the session size.
  - Then `h264 <json>`, then binary frames.
  - `displays` notifications unchanged.
- An H.264 client is in `h264Set` (a second `BroadcastSet`):
  - `nonempty` → `producer.start(maxSize)`; `empty` → `producer.stop()`.
  - `maxSize` = long side of the latest `size` projection. Restart only if it differs by more than 20%, debounced 1000 ms.
  - Producer `unavailable` → send `h264 unavailable` to every H.264 client and remove them from `h264Set` (the browser then sends `jpeg`, `on`).
  - The minicap producer is untouched, but display/posture tracking (`waitForProjection`, `display.refresh()` and the 2 s poll, now in the minicap `nonempty`/`empty` handlers) must run while **either** set has viewers: move it into a shared `viewersChanged()` that runs on both sets' `nonempty`/`empty`.

- [ ] **Step 1:** Tests in `screen-stream-ws.mts`:
  - `h264 before on joins h264 set`.
  - `jpeg after h264 moves client to jpeg set`.
  - `h264 with screenCodec=jpeg replies unavailable`.
  - `h264 unavailable falls back`: producer emits `unavailable`, then client receives `h264 unavailable` and leaves the set.
  - `legacy client without h264 unchanged`.
  - `size change under 20% does not restart`.
  - `display polling runs with only h264 viewers` (foldable fake: `display.refresh` called while `h264Set` is non-empty and the minicap set is empty; stops when both are empty).
- [ ] **Step 2:** Compile + mocha → FAIL.
- [ ] **Step 3:** Implement. Keep `handleScreenConnection`'s regex for existing messages, and add the new exact-match messages.
- [ ] **Step 4:** `node build.mts compile && npm run test:unit` → PASS. `npx tsc --noEmit -p .` clean.
- [ ] **Step 5:** Commit `feat(device): negotiate h264 screen stream with minicap fallback`.

### Task 6: Browser decoding and presentation

**Files:**
- Modify:
  - `res/app/src/features/control/screen/screen-hevc.ts`: accept `avc1.*`. `description` is optional for avc1 (absent → Annex B), still required for hev1/hvc1.
  - `res/app/src/features/control/screen/screen-stream.ts`.
- Test: `res/app/src/features/control/screen/screen-stream.test.ts` (extend), new `screen-hevc.test.ts` if none covers the header parse.

**Interfaces:**
- Consumes: device protocol from Task 5.
- Produces:
  - `supportsAndroidH264(): Promise<boolean>` in `screen-hevc.ts`: `supportsHevcScreen()` and `VideoDecoder.isConfigSupported({codec: 'avc1.640028', optimizeForLatency: true})`, cached.
  - Root element attribute `data-screen-codec="h264" | "jpeg"`, used by Playwright, the benchmark and manual checks.

Behavior (Android only):
- `binaryType = 'arraybuffer'`. On open, if the override isn't `jpeg` and `supportsAndroidH264()`, send `h264` before the first `on`.
- `h264 <json>` → `startHevcScreen(json, …)`. Close and reopen only when codec/width/height change. An identical header (e.g. after a capture reset) keeps the decoder: the following kind-2 keyframe resynchronizes it.
- Binary data:
  - With an active decoder and first byte 0/1/2 → `receive()`.
  - Starting `0xFF 0xD8` → `new Blob([data], {type: 'image/jpeg'})` → existing `drawFrame`.
- Split `drawFrame`'s post-decode part into `presentAndroidFrame(image: CanvasImageSource, width: number, height: number)`. Both JPEG bitmaps and decoded `VideoFrame`s use it: fold logic, `setAndroidInputReady`, `drawImage`.
- `onKeyframe` → send `h264 keyframe`.
- `onError` or `h264 unavailable`:
  - close the decoder, send `jpeg`, `off`, `on` (re-subscribe), set the codec to jpeg for this socket's life.
  - No user-visible error.

- [ ] **Step 1:** Tests:
  - `requests h264 when supported`.
  - `does not request h264 when override is jpeg`.
  - `renders JPEG when provider ignores h264`.
  - `falls back to jpeg on decoder error and stays on jpeg until reconnect`.
  - `reopens decoder on header change`.
  - `keeps decoder on identical header`.
  - `avc1 header without description is accepted, hev1 without description is rejected`.
- [ ] **Step 2:** `npm run test:component -- screen` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm run test:component` PASS. App typecheck/lint per `package.json` scripts clean.
- [ ] **Step 5:** Commit `feat(app): decode Android h264 screen with jpeg fallback`.

### Task 7: Local E2E, Docker run, benchmark comparison

**Files:**
- Modify: `test/playwright/device.spec.ts`: add `screen uses h264 when supported`, which checks `data-screen-codec="h264"` and canvas pixels change after a swipe. Skipped when `STF_SCRCPY_SERVER` is unset.
- Create: `doc/android-screen-benchmark.md`: method, devices, and the results table, modeled on `doc/ios-screen-benchmark.md`.

Steps:
- [ ] **Step 1: jar.** Download `scrcpy-server-v5.0.1` into `~/.cache/stf/` and check its sha256 against Global Constraints. Expected: match.
- [ ] **Step 2: emulators.** Besides `tt_repro`, create arm64 AVDs for API 28 and API 35/36 with `avdmanager`. Boot all three with `-no-snapshot`. Expected: `adb devices` lists them.
- [ ] **Step 3: manual matrix via `stf local` with `--scrcpy-server`.** Per emulator, check:
  - First frame.
  - Tap and swipe.
  - Rotate both directions.
  - Browser window resize.
  - Two viewers (a second browser), one throttled by DevTools "Slow 3G": the other stays smooth.
  - Kill `app_process` on the device mid-stream → falls back to minicap within ~6 s.
  - Close all viewers, reopen → H.264 again (jar not deleted).
  - Throttled viewer does not cause visible restarts for the other viewer (no `Video capture reset` storm in scrcpy logs).
  - `--screen-codec jpeg` → minicap.
  - Firefox and Safari (WebCodecs H.264 support) where available.

  Record the outcomes in the scratchpad.
- [ ] **Step 4: Playwright.** `npx playwright test device.spec.ts` (see `verify-e2e-locally` notes: `--grep-invert touch_roundtrip` on unrooted images) → PASS.
- [ ] **Step 5: benchmark.** Run Task 1's tool with `--mode jpeg` and `--mode h264`, 3 runs each, on two emulators. Also run with Chrome DevTools network throttling at roughly WAN-like levels: 20 Mbps / 40 ms RTT and 5 Mbps / 80 ms. Throttle via CDP `Network.emulateNetworkConditions` in the tool (`--throttle 20mbps-40ms`). Put the tables in `doc/android-screen-benchmark.md`.
- [ ] **Step 6: Docker.** Build the stf image on the Mac, with the jar mounted and `STF_SCRCPY_SERVER` set. Run the compose stack with the adb container connecting to the emulators (`host.docker.internal`), with ports bound to 127.0.0.1. Check H.264 renders in the browser and the provider logs show scrcpy start/stop. Clean up containers and images afterwards.
- [ ] **Step 7:** Commit `test: h264 screen E2E and local benchmark results`.

### Task 8: Review and hand-off

- [ ] **Step 1:** `/code-review high` on the branch, plus `agy-review` as a second opinion. Verify each finding against the code before fixing. Fix, re-run unit, component and Playwright tests.
- [ ] **Step 2:** Update `doc/` user docs: new CLI flags, browser override, fallback behavior, scrcpy-server licensing note (Apache 2.0). Commit.
- [ ] **Step 3:** Hand to the user for manual tests with the local stack running: URL, serials, how to force each mode, and the benchmark table. Stop here. The WAN farm (before/after on stf.droidsonroids.pl) and the prebuilt repo come after the user's go-ahead.
