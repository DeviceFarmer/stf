//
// What the STF log says about the H.264 screen. No Playwright or DOM types in
// here, so that the unit tests can import it (test/units/h264-log.mts).
//

// API levels whose emulator image has an H.264 encoder that fails, so the minicap
// fallback is a valid outcome there. Every other level has to stream H.264. CI runs
// the x86 images. Those of 21 and 22 cannot even screenrecord ("Unable to get output
// buffers"). The arm64 ones, for running this on a Mac, crash on more levels.
const MAY_FALL_BACK: Record<string, number[]> = {
  x86: [21, 22]
, 'arm64-v8a': [21, 22, 24, 25, 28]
}

// How a failing encoder looks in the log. Only what was seen on the images above:
// scrcpy reports other trouble as an ERROR too, such as a version mismatch.
const ENCODER_ERROR = new RegExp(
  'scrcpy-server says: "(?:\\[server\\] ERROR: Capture/encoding error: )?' +
  '((?:java\\.lang\\.IllegalStateException|' +
  'android\\.media\\.MediaCodec\\$CodecException)\\b.*?)"?$', 'm')

const SCRCPY_ERROR = /scrcpy-server says: "?(.*\bERROR\b.*?)"?$/gm
const STF_FAILURE = new RegExp(
  '((?:scrcpy-server failed \\(\\d+/\\d+\\)|H\\.264 screen unavailable|' +
  'Unable to (?:install scrcpy-server|(?:re)?start H\\.264 screen)): .+|' +
  'scrcpy-server jar .* has sha256 .*)$', 'gm')
// STF sees these whatever made scrcpy stop, so they say nothing about the cause.
const CONSEQUENCE = /: (?:(?:video|control) socket (?:ended|closed)|no (?:key)?frame within .*)$/

const NO_FRAME = /: no frame within \d+ s of start$/
const TRIES = [1, 2, 3]
// Also what the shell prints if scrcpy cannot start, such as "Killed"
const SCRCPY_TROUBLE = /scrcpy-server says: "(?!\[server\] (?:INFO|WARN): )/

function matches(log: string, pattern: RegExp) {
  return Array.from(log.matchAll(pattern), m => m[1]!.trim())
}

// Any sign that the stream failed, even if STF recovered from it.
export function h264Failure(log: string): string | null {
  return matches(log, STF_FAILURE).concat(matches(log, SCRCPY_ERROR))[0] || null
}

// The encoder error, if that is what failed. A fault that STF found itself wins:
// it must not hide behind an encoder error in the same log.
export function encoderFailure(log: string): string | null {
  if (matches(log, STF_FAILURE).some(failure => !CONSEQUENCE.test(failure))) {
    return null
  }
  return ENCODER_ERROR.exec(log)?.[1]!.slice(0, 200) || null
}

// The encoder of these levels cannot give a frame, but on a very slow machine STF can end
// each of its tries before scrcpy reports that. Then all three have to end that way, and
// scrcpy must not have reported anything else.
function triesWithoutFrame(log: string): boolean {
  const failures = matches(log, STF_FAILURE)
  return failures.length > 0 && failures.every(failure => NO_FRAME.test(failure)) &&
    TRIES.every(n => log.includes('scrcpy-server failed (' + n + '/3): ')) &&
    !SCRCPY_TROUBLE.test(log)
}

function mayFallBack(sdk: number, abi: string): boolean {
  return (MAY_FALL_BACK[abi] || []).includes(sdk)
}

// Whether another viewer, which makes STF try again, could still show why this device does
// without H.264. Only for the levels where the answer can make a difference.
export function h264Undecided(sdk: number, abi: string, log: string): boolean {
  return mayFallBack(sdk, abi) && !encoderFailure(log) &&
    !log.includes('scrcpy-server failed (3/3): ') &&
    matches(log, STF_FAILURE).every(failure => CONSEQUENCE.test(failure))
}

// Why this device does without a steady H.264 stream. Throws unless its encoder is
// known not to work and the log shows that this is what failed, or that three tries
// brought no frame.
export function acceptH264Failure(sdk: number, abi: string, log: string): string {
  const reason = encoderFailure(log)
  if (!reason && mayFallBack(sdk, abi) && triesWithoutFrame(log)) {
    return 'no H.264 stream, no frame in three tries and the encoder is known to fail'
  }
  if (!reason || !mayFallBack(sdk, abi)) {
    throw new Error('API ' + sdk + ' (' + abi + ') has to stream H.264: ' +
      (reason || h264Failure(log) || 'the stf log gives no reason'))
  }
  return 'no steady H.264 stream, the encoder fails: ' + reason
}
