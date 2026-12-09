# Android H.264 screen stream (stf #252) — design

## Intent

Android screens reach the browser as a stream of minicap JPEG frames
(roughly 100 KB each, megabytes per second per viewer). That is fine on a LAN
but slow and expensive when a farm is used over WAN or VPN. We want Android to
stream H.264 video to browsers that can decode it, the way iOS already streams
HEVC, so that remote farms use far less bandwidth and feel more responsive.

Success: on a remote farm reached over WAN/VPN (HTTPS), the measured
provider-to-browser bandwidth drops substantially and tap-to-frame latency and
frame interval during swipes are no worse (ideally better) than minicap, on
the same phones, with the same benchmark tool, before and after.

## Goals

- H.264 is the default Android screen transport whenever the browser can
  decode it (WebCodecs `VideoDecoder` with an `avc1` config, secure context).
- Minicap remains the per-session fallback: browser cannot decode, device
  unsupported (Android < 5.0, API 21), scrcpy fails to start, stalls or the
  decoder fails repeatedly.
- Existing behavior is kept: rotation, resize (`size` message), foldables and
  multi-display (`displays`), `on`/`off`, screen ownership/authorization,
  multiple viewers.
- A repeatable benchmark that measures minicap vs H.264 so the WAN farm can be
  measured before and after the update.

## Non-goals

- Device audio (#281). scrcpy can capture audio on Android 11+, so this could
  follow later on the same plumbing, but not in this change.
- Input through scrcpy. minitouch / STFService keep handling input.
- Changing the remote debug (`adb connect`) path.
- HEVC/AV1 for Android (possible later via scrcpy `video_codec`; H.264 first
  because every browser and device encoder supports it).

## Anti-goals

- A device that worked with minicap ends up with a black or frozen screen.
  Any H.264 failure must land the viewer on minicap, not on an error.
- Degrading LAN users (more latency or CPU than minicap) to win on WAN.
- Downloading binaries at runtime (offline farms must work).

## Constraints

- Encoder: scrcpy-server (Apache 2.0), run via `app_process` as shell user,
  video only (`audio=false control=false` unless a control socket is needed for
  keyframe requests, see open points). Pin one scrcpy release.
- Each STF-launched server uses a random `scid`, so its socket name
  (`scrcpy_<scid>`) never collides with a user's own scrcpy over remote adb.
- Transport phone → provider: adb `localabstract` socket on USB, same as
  minicap (`stream.ts` `_connectService`).
- Transport provider → browser: the existing screen WebSocket, same framing
  as the iOS HEVC path so the browser decoder can be shared: a text header
  with `{codec, description}` (`avc1.PPCCLL`, base64 avcC), then binary frames
  prefixed with a kind byte (0 = key, 1 = delta, 2 = key after a discontinuity,
  as `screen-hevc.ts` interprets them) and a `keyframe` request message from
  the browser.
- Packaging: final form is a new `@devicefarmer/scrcpy-server-prebuilt` npm
  package (new DeviceFarmer repo) mirroring minicap/minitouch prebuilt. It is
  created only after E2E and WAN tests pass. Until then, development uses the
  official release jar, checksum-verified, from a local path (env/option),
  not committed to stf.
- Verify E2E locally with emulators + local stf + docker rethinkdb before any
  PR; then WAN measurement on the user's remote farm (HTTPS).

## Approaches

1. **Side by side, negotiated per session (chosen).** The browser announces
   H.264 capability on the screen WebSocket; the device plugin runs a
   scrcpy-based producer for that device instead of minicap; failures fall
   back to minicap. Reuses the iOS decoder and the screen auth/ownership code.
2. Replace minicap with scrcpy everywhere — rejected: breaks old devices and
   browsers without WebCodecs, no fallback.
3. A separate unit/socket for video — rejected: duplicates authorization,
   ownership and display handling already in the screen WebSocket.

Encoder alternatives considered: MediaCodec inside STFService (separate repo,
release coupling, MediaProjection consent issues) — rejected in favor of
scrcpy-server (user decision).

## Design

### Device side (`lib/units/device/plugins/screen/`)

- New H.264 frame producer alongside the minicap `FrameProducer`, same
  lifecycle surface used by the rest of `stream.ts` (start/stop/restart on
  display change, `needsReadable`-style consumption, error events).
- It pushes the scrcpy jar, starts
  `CLASSPATH=... app_process / com.genymobile.scrcpy.Server <version> scid=<random> tunnel_forward=true audio=false control=<...> video_codec=h264 max_size=<from size> ...`,
  connects to `localabstract:scrcpy_<scid>`, parses scrcpy framing (codec
  meta, then 12-byte frame headers with config/key flags and size), turns SPS/PPS
  config packets into the `{codec, description}` header (avcC) and frames into
  the kind-byte framing. Annex B → AVCC (length-prefixed) conversion as needed
  for the description-based decoder config.
- Rotation / resize / fold / display switch: restart the encoder (or rely on
  scrcpy's own reconfiguration, if it emits a new config packet) and send a new
  header; the browser reconfigures its decoder.
- Viewers: one encoder per device, shared. Each viewer has its own sync state:
  a new or lagging viewer gets nothing until the next keyframe, and triggers a
  keyframe request. Backpressure per viewer: if a send is still in flight and
  the queue exceeds a small bound, drop frames for that viewer until the next
  keyframe and request one (replaces minicap's "latest frame wins").
- Producer selection: minicap if any connected viewer cannot decode H.264?
  Builder decides between "one producer per device, minicap if any viewer
  lacks H.264" and running both; prefer the simpler one (see open points).
- Cleanup: kill the server process and remove the forward on stop, and in
  `cleanup.ts` paths, like minicap.

### Browser side (`res/app/src/features/control/screen/`)

- Generalize `screen-hevc.ts` into a codec-agnostic WebCodecs screen
  (accept `avc1.*` as well as `hev1/hvc1`), keep its recovery, keyframe retry,
  watchdog and queue limits.
- `screen-stream.ts`: for Android, when `supportsHevcScreen`-equivalent check
  passes for `avc1` (`VideoDecoder.isConfigSupported`), request H.264;
  otherwise current minicap flow. On decoder `unsupported`/`unavailable`,
  tell the device and switch to minicap for the rest of the session
  instead of showing an error.
- Rendering, rotation and touch mapping reuse what the iOS video path and
  minicap path already do (frame size from the decoded `VideoFrame`).

### Configuration

- Default on. Provider/device option to force minicap (operator escape hatch),
  e.g. `--screen-codec jpeg|h264`, default `h264` (auto with fallback).
- Encoder bitrate / max fps options with sensible defaults for WAN
  (builder picks defaults from measurements; start around 4–8 Mbps, 60 fps cap).

### Benchmark

- A script (tooling, not shipped in the app) that opens the screen WebSocket
  as an authenticated viewer for a device, sends taps/swipes via the existing
  input path, and records: bytes/s, frame interval (median/p95/max) during
  swipes, tap-to-first-changed-frame latency, time to first frame. Mode:
  minicap or H.264. Methodology modeled on `doc/ios-screen-benchmark.md`.
- Run locally on emulators first, then on the WAN farm before the update
  (minicap) and after (H.264), same phones.

## Testing

- Unit: scrcpy framing parser, avcC builder from SPS/PPS, per-viewer
  keyframe/backpressure logic, browser codec negotiation and fallback.
  (Compile before mocha — stf mocha runs compiled JS.)
- E2E locally: emulators (several API levels incl. an old one for fallback),
  local stf, docker rethinkdb, Chrome + Firefox + Safari where possible;
  rotation, resize, two viewers, kill scrcpy mid-session → fallback.
- WAN: user's remote farm, before/after with the benchmark.

## Decisions from the builder check (Claude's calls unless marked)

- **Release order:** develop and test with the checksum-verified official jar
  from a local path → E2E + WAN pass → create the DeviceFarmer
  `scrcpy-server-prebuilt` repo/npm package (the user holds org/npm rights) →
  the stf PR depends on the package and merges after it is published. The
  Docker image gets the jar through the npm dependency, as with minicap. No
  "jar optional" interim release.
- **Fallback scope:** a viewer that fell back stays on minicap until it
  reconnects. On the device, an encoder failure triggers H.264 retries for new
  viewers with backoff; after 3 consecutive failures the device is minicap-only
  until the device process restarts (logged at warn).
- **Foldables:** on a fold/display transition the encoder restarts and the
  browser keeps showing the last decoded frame until the new keyframe arrives
  (no cross-fade in H.264 mode). Display revision tagging is carried in the new
  header so stale frames from the old display are discarded.
- **Go/no-go (user decision):** no thresholds up front. Test first, report
  the benchmark numbers (bytes/s, tap-to-frame latency, frame interval during
  swipes, time to first frame; LAN and WAN), and the user decides what happens
  next (default-on, opt-in, per-model quirks, or more work).
- **WAN test target (user decision):** the production DoR farm
  (stf.droidsonroids.pl) with its real devices. Rollback = redeploy stf from
  master. Farm hosts use EHCI USB with a pinned `devicefarmer/adb:37.0.1-local`
  image (swiotlb limits): do not touch the adb image, and watch `dmesg` for
  swiotlb/USB errors while scrcpy runs.

## Left to the builder / open points

- Pin the current scrcpy release; confirm its server CLI options and framing.
- Keyframe on demand: check whether the pinned scrcpy supports a control
  message to reset/re-key the video (requires `control=true` and a control
  socket); otherwise use a short `i-frame-interval` codec option and/or
  encoder restart.
- Multiple viewers with mixed capability: pick the simpler of the two options
  above and document it.
- Whether emulator encoders (software `c2.android.avc.encoder`) behave like
  real devices; real-device checks happen on the farm.
