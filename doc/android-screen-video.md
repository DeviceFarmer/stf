# Android screen video

STF can stream the primary Android display as H.264 in fragmented MP4 without
re-encoding or recording to disk. When scrcpy server v5.0.1 is available, the
provider packages each encoded frame as soon as it arrives over ADB. Otherwise
the provider uses Android `screenrecord` with FFmpeg.

## Enable

For `stf local`, install FFmpeg on the provider host and add
`--android-screen-video`. To include scrcpy and its FFmpeg fallback in the
Docker image, build with:

```sh
docker build --build-arg STF_INCLUDE_FFMPEG=true --build-arg STF_INCLUDE_SCRCPY=true .
```

For a provider outside Docker, set `STF_ANDROID_SCREEN_SCRCPY_SERVER` to the
local path of the [official scrcpy server v5.0.1 release][scrcpy-release].
Set `STF_ANDROID_SCREEN_SCRCPY_MAX_EDGE` to trade capture resolution for latency.
The default is 1280 pixels on the longest edge.
Set `STF_ANDROID_SCREEN_SCRCPY_BIT_RATE` to change the encoder's target
bitrate in bits per second. The default is 2000000.

For a separate `stf provider`, set both `--screen-video-api-url` to the trusted
STF API URL and `--screen-video-origin` to the exact browser origin, such as
`https://stf.example.org`. The browser must send its STF session cookie to the
screen WebSocket. A reverse proxy serving the screen WebSocket under the STF
origin works for deployments whose providers have different hostnames.

Video requires the active manual reservation and is stopped when that
reservation ends. The video transport checks the browser origin and the STF
session. Use HTTPS and WSS outside a trusted local environment.

For `stf local` behind a TLS reverse proxy, set `--app-url`, `--auth-url`, and
`--websocket-url` to the public HTTPS address and routes. Set
`--screen-ws-url-pattern` to a WSS URL and forward its screen port paths
to the matching provider screen listeners. For example, a pattern ending
in `/screen/${publicPort}/` can forward `/screen/7400/` to port 7400.

## Delivery

- `--screen-video-delivery realtime` is the default. The stream can skip
  dependent fragments for a slow viewer and resume at a keyframe. In browsers
  with WebCodecs on a secure origin, STF decodes and draws incoming frames
  directly. If direct decoding is unavailable, Media Source Extensions can
  speed up or seek toward the live edge.
- `--screen-video-delivery all` sends every fragment in order after the first
  keyframe. The browser plays the buffered timeline in order. If a viewer
  exhausts its queue limit, its video session ends and STF falls back to JPEG.
  Other viewers continue on the same capture. This mode is live viewing and
  cannot guarantee that the encoder itself produces every display refresh.

Minicap remains the default. STF also uses it when the browser cannot decode
H.264, video capture fails, or the device uses the foldable display workflow.
JPEG stays visible while waiting for the first video keyframe. Older Android
versions may need a screen change before their encoder produces enough data.
When `screenrecord` reaches its time limit or the provider restarts capture for
rotation, STF keeps the last image visible until the new MP4 keyframe arrives.

## Verify on a device

With video enabled, run the Playwright spec in `test/playwright`:

```sh
STF_DEVICE_SERIAL=emulator-5554 STF_SCREEN_VIDEO=realtime npx playwright test android-video.spec.ts
```

Set `STF_SCREEN_VIDEO=all` when testing a provider configured for that delivery
mode. Set `STF_VIDEO_TEST_ROTATION=1` to also open Android Settings and verify
rotation. The rotation test requires `adb` to reach the same emulator. See
[TESTING.md](../TESTING.md) for the mock login test setup.

[scrcpy-release]: https://github.com/Genymobile/scrcpy/releases/tag/v5.0.1
