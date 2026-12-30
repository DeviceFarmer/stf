# Android H.264 screen

Android screens can stream as H.264 from scrcpy-server instead of the minicap
JPEG stream. H.264 uses much less bandwidth at a similar or better frame rate.
The browser decodes it with WebCodecs, or plays it through Media Source
Extensions (MSE) where WebCodecs is unavailable. Where H.264 cannot be used,
the screen falls back to minicap JPEG without any action from the user.

For measured numbers see the [screen benchmark](android-screen-benchmark.md).

## Requirements

- The scrcpy-server v5.0.1 jar. STF does not bundle it unless a Docker image is
  built to include it (see [Docker](#docker)). The device unit checks its
  SHA-256 and refuses any other file:
  `764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536`
- Android 5.0 or later (API 21). Older devices use minicap only.
- A browser that decodes H.264 (`avc1`) with WebCodecs `VideoDecoder` or with
  Media Source Extensions. WebCodecs needs a secure context (HTTPS or
  `localhost`) and is preferred: it shows frames sooner. On a plain-HTTP page
  the browser uses MSE.

### Providing the jar

The device unit looks for the jar in this order and uses the first match:

1. The `--scrcpy-server <path>` option.
2. The `STF_SCRCPY_SERVER` environment variable.
3. `scrcpy/scrcpy-server.jar` in the STF directory, where a Docker image built
   with `STF_INCLUDE_SCRCPY=true` puts it.
4. The npm package `@devicefarmer/scrcpy-server-prebuilt` (planned, not yet
   published) at `prebuilt/scrcpy-server.jar`.

Without a jar the device log says so and the screen uses minicap only. The jar
is pushed to `/data/local/tmp/stf-scrcpy-server.jar` on the device when the
device unit starts. It is kept there and pushed again only if it goes missing.

Get the v5.0.1 `scrcpy-server-v5.0.1` file from the
[scrcpy releases](https://github.com/Genymobile/scrcpy/releases/tag/v5.0.1) and
check that its SHA-256 matches the value above.

## Options

Available on `stf provider` (passed on to every device unit) and `stf device`.
`stf local` has `--screen-codec` and `--scrcpy-server`.

| Option | Default | Meaning |
| --- | --- | --- |
| `--screen-codec` | `auto` | `auto` uses H.264 where the browser and device support it, `jpeg` always uses minicap |
| `--screen-h264-bit-rate` | `4000000` | H.264 bit rate in bits/s |
| `--screen-h264-max-fps` | `60` | Highest H.264 frame rate |
| `--screen-h264-keyframe-interval` | unset | Seconds between periodic keyframes. Unset keeps the scrcpy default of 10 s; viewers get keyframes on demand anyway. Setting it lengthens the scrcpy-server command line, which crashes the encoder setup on some Samsung Android 9 phones (seen on SM-A530F, see below) |
| `--scrcpy-server` | `$STF_SCRCPY_SERVER` | Path to the scrcpy-server v5.0.1 jar |

## Choosing a mode

Per provider, force the JPEG stream for all its devices:

```
stf provider ... --screen-codec jpeg
```

Per browser, in the developer console. This only affects that browser:

```js
localStorage['stf.screenCodec'] = 'jpeg'   // always use JPEG
localStorage.removeItem('stf.screenCodec') // back to automatic
```

Reload the page after changing it. The screen element carries a
`data-screen-codec` attribute, `h264` or `jpeg`, showing which stream is shown.

## Recording

The Record button above the screen saves the H.264 stream as an MP4 file, without
sound. The browser does all the work and downloads the file when the recording
stops. The button is off while the screen is streamed as JPEG, and absent for iOS.

- When the screen turns, folds or is restarted for a new viewer size, the
  recording goes on in another file (`..._part2.mp4`). The browser may ask once
  whether the page may download several files.
- The recording stops, and what there is of it is saved, when the stream ends: the
  tab goes to the background, the screen is hidden, the connection or the device is
  lost, the device is released, or the screen falls back to JPEG.
- Until it is saved, the recording is kept in the memory of the browser, so closing
  or reloading the page loses it. It stops at 300 MB, about 10 minutes of constant
  motion at the default bit rate. A still screen needs almost nothing.

## Fallback

The device unit:

- Starts scrcpy-server only while a viewer has the device open, and stops it
  when the last viewer leaves. All viewers of a device share one stream; its
  size follows the viewer that sent one last, as with minicap.
- Waits up to 6 s for the first frame of each start. A start that fails or
  times out counts as a failure; after 3 consecutive failures H.264 is
  disabled for that device until its device process restarts, and viewers get
  minicap.
- If the stream breaks while viewing, or restarts for a new viewer size, it
  retries. When no frame is back within 6 s, viewers move to minicap. The failures stay counted, so a later start may
  try H.264 again.

The browser uses minicap when neither WebCodecs nor MSE supports H.264
(`avc1`), when the decoder reports an error, or when no frame is drawn within
10 s of subscribing or within 6 s after a stream header. With MSE it also
uses minicap when frames keep arriving but none is shown for 3.5 s.

## Troubleshooting

Look in the device unit log (`device:resources:scrcpy` and the H.264 screen
plugin):

| Log line | Meaning |
| --- | --- |
| `No scrcpy-server jar configured, H.264 screen unavailable` | No jar found, see above |
| `H.264 screen disabled by --screen-codec jpeg` | JPEG forced; the jar is neither checked nor pushed |
| `scrcpy-server jar "..." has sha256 ..., expected ...; H.264 screen unavailable` | Wrong jar version or corrupt file |
| `SDK N is below 21, H.264 screen unavailable` | Device is too old |
| `Unable to install scrcpy-server: ...` | The push to the device failed |
| `scrcpy-server failed (N/3): ...` | A start failed, the reason follows |
| `H.264 screen unavailable on <serial> until the device process restarts` | Three failures in a row |
| `scrcpy-server did not recover within 6000 ms: ...` | Mid-stream failure, viewers moved to minicap |
| `H.264 screen unavailable: ...` | Viewers were told to use minicap |
| `Added a no-reordering bitstream restriction to the H.264 SPS` | The encoder's SPS did not say whether frames are reordered: it had no VUI (seen on SM-A530F), or a VUI without `bitstream_restriction`. Without it, Chrome's hardware decoders hold frames back and a still screen never shows. Informational |

`scrcpy-server says: "stack corruption detected (-fstack-protector)"` before a
failure is a native crash in the device's encoder setup. Samsung's Android 9
firmware on the Galaxy A8 2018 (SM-A530F) aborts when the scrcpy-server command
line is longer than about 250 bytes, so STF passes only the options that differ
from the scrcpy defaults. Setting `--screen-h264-keyframe-interval` adds one
more option and crosses that limit on such phones.

If a browser shows JPEG while the device log shows H.264 starting, check that
the browser supports H.264 in WebCodecs or MSE. On a plain-HTTP page only MSE
is available.

## Docker

The published image does not contain the jar. Either build an image that
includes it, downloaded from the scrcpy release and checked against the
SHA-256 above:

```
docker build --build-arg STF_INCLUDE_SCRCPY=true -t stf-scrcpy .
```

or mount the jar read-only and point the provider at it:

```
docker run --rm \
  -v /opt/stf/scrcpy-server-v5.0.1:/opt/scrcpy-server.jar:ro \
  -e STF_SCRCPY_SERVER=/opt/scrcpy-server.jar \
  devicefarmer/stf:latest \
  stf provider ...
```

The provider passes the path to its device units.

With the [Helm chart](../kubernetes/helm/README.md#android-provider-image),
set `android.providerImage` to use the image containing the jar for the Android
providers while keeping the main STF image for the server.

## Licensing

scrcpy-server is part of [scrcpy](https://github.com/Genymobile/scrcpy),
licensed under the Apache License 2.0. Copyright (C) 2018 Genymobile,
Copyright (C) 2018-2026 Romain Vimont. STF does not include the jar in this
repository or in the published image; it is provided by the operator, or
downloaded when an image is built with `STF_INCLUDE_SCRCPY=true`.
