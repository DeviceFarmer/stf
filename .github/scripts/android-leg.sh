#!/usr/bin/env bash
#
# One Android matrix leg. Runs inside reactivecircus/android-emulator-runner,
# so an emulator is already booting when we get here.
#
# Walks the layers in order and records each one into $CHECKS_FILE, so the PR
# report can name the layer that broke instead of showing one opaque red cross:
#
#   emulator_boot -> stf_device_present -> stf_device_usable
#     -> subscriber_properties
#     -> screen_stream / touch_roundtrip / device_shell / h264_screen / file_upload
#        / app_install / device_input / screenshot / device_logs / playwright_ui
#     -> remote_adb / session_cleanup / battery_metrics / screen_access / input_access
#        / admin_release
#
# With STF_SCRCPY_SERVER set to a scrcpy-server jar, STF can stream H.264.
#
# Never exits non-zero for a test failure. The verdict is $CHECKS_FILE; the
# workflow decides pass/fail from that.
#
set -uo pipefail

CHECKS_FILE="${CHECKS_FILE:-checks.json}"
LOG_DIR="${STF_LOG_DIR:-stf-logs}"
SERIAL="${STF_DEVICE_SERIAL:-emulator-${EMULATOR_PORT:-5554}}"
BOOT_TIMEOUT="${BOOT_TIMEOUT:-720}"
STF_WAIT="${STF_WAIT:-420}"

export CHECKS_FILE LOG_DIR SERIAL
mkdir -p "$LOG_DIR"

# adbd can stop answering, mostly when it restarts, and adb then waits for ever.
adb() {
  timeout -k 5 "${ADB_TIMEOUT:-60}" adb "$@"
}

set_check() {
  CHECK_KEY="$1" CHECK_VALUE="$2" node -e '
    var fs = require("fs")
    var path = process.env.CHECKS_FILE
    var checks = {}
    try {
      checks = JSON.parse(fs.readFileSync(path, "utf8"))
    }
    catch (e) {
      checks = {}
    }
    checks[process.env.CHECK_KEY] = process.env.CHECK_VALUE
    fs.writeFileSync(path, JSON.stringify(checks, null, 2))
  '
  echo "check ${1} = ${2}"
}

note() {
  echo ""
  echo "=== $* ==="
}

collect_logs() {
  note "collecting diagnostics"
  # Only after a failure, and first: the adb calls below wait for an adbd that hangs
  if [ -n "${EMULATOR_SHELL_PORT:-}" ] && grep -q '"fail"' "$CHECKS_FILE" &&
      [ "$(ADB_TIMEOUT=10 adb -s "$SERIAL" shell echo adb-ok 2>/dev/null | tr -d '\r\n')" != adb-ok ]; then
    echo "adbd does not answer, asking the serial console what it is doing"
    timeout -k 5 60 node .github/scripts/hung-adbd.mts "$EMULATOR_SHELL_PORT" \
      > "$LOG_DIR/hung-adbd.txt" 2>&1 || true
  fi
  {
    adb devices -l
    echo "--- getprop ---"
    adb -s "$SERIAL" shell getprop
  } > "$LOG_DIR/device-props.txt" 2>&1 || true

  adb -s "$SERIAL" logcat -d -v time > "$LOG_DIR/logcat.txt" 2>&1 || true
  adb -s "$SERIAL" shell ls -l /data/local/tmp \
    > "$LOG_DIR/device-tmp.txt" 2>&1 || true
  adb -s "$SERIAL" shell dumpsys window \
    > "$LOG_DIR/dumpsys-window.txt" 2>&1 || true

  if [ -f "$LOG_DIR/stf.pid" ]; then
    kill "$(cat "$LOG_DIR/stf.pid")" 2>/dev/null || true
  fi

  echo "checks: $(cat "$CHECKS_FILE" 2>/dev/null)"
}
trap collect_logs EXIT

# Anything we do not reach stays "skip". `image` seeds "pass" instead: reaching
# this script proves the image exists, and ci.yml records the unpublished case.
node .github/scripts/checks.mts seed "$CHECKS_FILE"

note "waiting for $SERIAL to finish booting"
boot_deadline=$((SECONDS + BOOT_TIMEOUT))
ADB_TIMEOUT="$BOOT_TIMEOUT" adb -s "$SERIAL" wait-for-device
booted=no
while [ "$SECONDS" -lt "$boot_deadline" ]; do
  if [ "$(adb -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r\n')" = "1" ]; then
    booted=yes
    break
  fi
  sleep 5
done

if [ "$booted" != "yes" ]; then
  echo "::error::$SERIAL never reported sys.boot_completed"
  set_check emulator_boot fail
  exit 0
fi

# boot_completed can fire before the input service exists, which is a known
# emulator race, so make sure adb really answers before handing it to STF.
if ! adb -s "$SERIAL" shell echo adb-ok | grep -q adb-ok; then
  echo "::error::$SERIAL booted but adb shell does not answer"
  set_check emulator_boot fail
  exit 0
fi

adb -s "$SERIAL" shell input keyevent 82 || true
adb -s "$SERIAL" shell wm dismiss-keyguard || true

SDK="$(adb -s "$SERIAL" shell getprop ro.build.version.sdk | tr -d '\r\n')"
ABI="$(adb -s "$SERIAL" shell getprop ro.product.cpu.abi | tr -d '\r\n')"
echo "sdk level: $SDK"
echo "abi:       $ABI"

set_check emulator_boot pass

# A shell on the serial console, for hung-adbd.mts, before the first restart of adbd. With
# the label of /dev/console, SELinux lets it use the serial line.
# Not one started from adb: it would inherit the emulator pipe of adbd, and the next adbd
# does not get through to the emulator while another process has that open.
if [ -n "${EMULATOR_SHELL_PORT:-}" ]; then
  note "starting the shell on the serial console"
  adb -s "$SERIAL" shell 'su 0 chcon u:object_r:console_device:s0 /dev/$(getprop ro.boot.console)
    su 0 start console' || true
fi

# minitouch has to open /dev/input/event* for writing, which the shell user
# cannot do on many of these images ("Unable to open device /dev/input/eventN for
# inspection open: Permission denied"), so touch silently does nothing without
# this. Do it before STF starts watching adb, because it restarts adbd.
note "letting minitouch open /dev/input"
if ! timeout 180 bash .github/scripts/open-input.sh "$SERIAL"; then
  echo "::warning::minitouch may not be able to open /dev/input on $SERIAL, and touch will fail then"
fi

# Without this the tap recording is a single frame of a static launcher, because
# screenrecord only encodes what SurfaceFlinger repaints and a tap on the
# wallpaper repaints nothing. show_touches paints the touch indicator, which
# makes the gesture visible in the video instead of only in getevent.
note "turning on show_touches so gestures are visible in the recording"
adb -s "$SERIAL" shell settings put system show_touches 1 2>&1 | sed 's/^/  /' || \
  echo "  could not set show_touches, the device recording will show less"

note "waiting for the SIM before STF reads the device identity"
sim_state=""
sim_read=no
sim_ready=no
waited=0
while [ "$waited" -lt 30 ]; do
  if sim_state="$(ADB_TIMEOUT=10 adb -s "$SERIAL" shell getprop gsm.sim.state | tr -d '\r\n')"; then
    sim_read=yes
  else
    sim_state=""
    sim_read=no
  fi
  case ",$sim_state," in
    *,READY,* | *,LOADED,*)
      sim_ready=yes
      break
      ;;
  esac
  sleep 3
  waited=$((waited + 3))
done
echo "  gsm.sim.state=${sim_state:-unknown}"

note "starting stf local against $SERIAL"
if ! bash .github/scripts/start-stf.sh "$SERIAL"; then
  echo "::error::stf local did not come up"
  exit 0
fi

note "waiting for STF to register the device"
if node .github/scripts/stf-devices.mts wait-count 1 "$STF_WAIT"; then
  set_check stf_device_present pass
else
  echo "::error::STF never registered $SERIAL"
  set_check stf_device_present fail
  exit 0
fi

note "waiting for STF to mark the device present and ready"
if node .github/scripts/stf-devices.mts wait-ready "$SERIAL" "$STF_WAIT"; then
  set_check stf_device_usable pass
else
  echo "::error::$SERIAL never became present+ready in STF"
  set_check stf_device_usable fail
  # Keep going: Playwright's failure output explains why far better than this.
fi

note "checking that the SIM identifiers reached the device document"
if [ "$sim_read" != "yes" ]; then
  echo "::error::could not read gsm.sim.state on $SERIAL, so there is nothing to judge the identifiers against"
  set_check subscriber_properties fail
elif [ "$sim_ready" != "yes" ]; then
  echo "::warning::no usable SIM on $SERIAL (gsm.sim.state=${sim_state:-unknown}), so there are no identifiers to read"
  set_check subscriber_properties pass
elif node .github/scripts/stf-devices.mts subscriber "$SERIAL"; then
  set_check subscriber_properties pass
else
  echo "::error::the SIM identifiers never reached the device document on $SERIAL"
  set_check subscriber_properties fail
fi

node .github/scripts/stf-devices.mts list > "$LOG_DIR/stf-devices.json" \
  2> "$LOG_DIR/stf-devices.err" || true

STF_URL="http://${STF_PUBLIC_IP:-127.0.0.1}:7100"
STF_LOG="$(cd "$LOG_DIR" && pwd)/stf-local.log"

note "running the Playwright suite against $SERIAL"
(
  cd test/playwright
  STF_DEVICE_SERIAL="$SERIAL" \
  STF_URL="$STF_URL" \
  STF_LOG="$STF_LOG" \
  npx playwright test
) || echo "::warning::playwright reported failures"

note "merging Playwright results"
node .github/scripts/playwright-checks.mts \
  test-results/playwright/report.json \
  "$LOG_DIR/playwright-checks.json" || true

node .github/scripts/merge-checks.mts \
  "$CHECKS_FILE" "$LOG_DIR/playwright-checks.json"

# After Playwright, not before: its touch checks need the permissive SELinux, which
# this ends after the checks with other users.
note "checking Remote ADB, what a session leaves behind and other users on $SERIAL"
STF_WAIT="$STF_WAIT" \
  node .github/scripts/session-checks.mts \
  "$SERIAL" "$STF_URL" "$LOG_DIR/session-checks.json" || true

node .github/scripts/merge-checks.mts \
  "$CHECKS_FILE" "$LOG_DIR/session-checks.json"

exit 0
