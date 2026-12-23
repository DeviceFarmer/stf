#!/usr/bin/env bash
#
# Check `stf coordinator` with real Appium sessions. Runs inside
# reactivecircus/android-emulator-runner, so the emulator has booted when we get here.
#
# APPIUM_GRID_DIR is what install-appium-grid.sh filled. With STF_URL set the script
# uses the `stf local` that runs there instead of starting one. That one must have
# been started with the same STF_API_AUTOMATION_LEASE_ACCOUNTS.
#
# Unlike android-leg.sh this exits non-zero when a check fails.
#
set -euo pipefail

SERIAL="${STF_DEVICE_SERIAL:-emulator-${EMULATOR_PORT:-5554}}"
export STF_LOG_DIR="${STF_LOG_DIR:-stf-logs}"
export STF_API_AUTOMATION_LEASE_ACCOUNTS=coordinator@ci.local
mkdir -p "$STF_LOG_DIR"

collect_logs() {
  adb -s "$SERIAL" logcat -d -v time > "$STF_LOG_DIR/logcat.txt" 2>&1 || true
  adb -s "$SERIAL" shell getprop > "$STF_LOG_DIR/getprop.txt" 2>&1 || true
  if [ -n "${STARTED_STF:-}" ] && [ -f "$STF_LOG_DIR/stf.pid" ]; then
    kill "$(cat "$STF_LOG_DIR/stf.pid")" 2>/dev/null || true
  fi
}
trap collect_logs EXIT

# A slow runner can bring up "System UI isn't responding" over the app under test. This
# does not close a dialog that is already open, the checks do that.
adb -s "$SERIAL" shell settings put global hide_error_dialogs 1

# No `adb root` here, as on a real device: STF would undo it on the first release and
# start the device over.
if [ -z "${STF_URL:-}" ]; then
  rm -f "$STF_LOG_DIR/stf.pid"
  STARTED_STF=1
  bash .github/scripts/start-stf.sh "$SERIAL"
  STF_URL="http://${STF_PUBLIC_IP:-127.0.0.1}:7100"
fi
node .github/scripts/stf-devices.mts wait-ready "$SERIAL" "${STF_WAIT:-420}"

node .github/scripts/coordinator-checks.mts "$SERIAL" "$STF_URL"
