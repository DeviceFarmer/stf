# Sound of Android devices

Viewers can listen to the media sound of an Android device on its page. It is off by default. When it
is on, a speaker button appears above the screen (in the standalone window: in the context menu). The
sound is muted for every viewer until they press it.

## Requirements

- `--device-audio` on `stf provider` (or `stf device`, `stf local`).
- The scrcpy-server v5.0.1 jar, see [Providing the jar](android-h264-screen.md#providing-the-jar). It
  is needed also with `--screen-codec jpeg`; the sound does not depend on how the screen is streamed.
- Android 12 or later (API 31).

If something is missing, the button is not there. iPhones are not supported.

## What is heard

What apps play as media, such as music, videos and games, and the touch sounds of the system. Calls,
also those of apps, ringtones, notifications and alarms are not captured, and neither is the
microphone.

- **The speaker of the device is silent while somebody listens.** It comes back when the last viewer
  mutes, leaves or loses the device. The ringer and the volume are not changed.
- The media volume of the device applies: turn it up on the device if the sound is too quiet.
- With `--mute-master` set to `always` or `inuse`, the media sound is muted here too: listeners hear
  nothing.

## Bandwidth and browsers

Nothing is captured or sent while nobody listens. Each listener needs:

| | Bandwidth | When |
| --- | --- | --- |
| Opus | 0.13 Mbit/s, almost nothing in silence | The browser has WebCodecs `AudioDecoder` |
| Raw PCM | 1.5 Mbit/s | It has not, as Chrome and Firefox on plain-HTTP pages |

`AudioDecoder` needs HTTPS or `localhost` in most browsers. All listeners of a device share one capture,
so once one of them needs raw sound, all get it until the last one stops listening.

The sound uses a second connection to the screen URL of the device, with the same access checks as the
screen. A viewer on a connection that is too slow misses parts of the sound instead of hearing it later
and later.

## Troubleshooting

Look for `device:plugins:screen:audio` in the device unit log. `Sound capture failed: ...` gives the
reason; `Sound capture says: ...`, at debug level, is the output of scrcpy-server. A failure mutes the
listeners and does not affect the screen. Pressing the button tries again.
