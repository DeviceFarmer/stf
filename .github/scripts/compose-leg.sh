set -euo pipefail

HOST_SERIAL="emulator-${EMULATOR_PORT:-5554}"
export STF_DEVICE_SERIAL=host.docker.internal:15555
export STF_ADB_KEYS="${STF_ADB_KEYS:-$HOME/.android}"

mkdir -p test-results/compose

collect_logs() {
  timeout 20 adb -s "$HOST_SERIAL" logcat -d -v time > test-results/compose/logcat.txt 2>&1 || true
  timeout 20 adb -s "$HOST_SERIAL" shell getprop > test-results/compose/getprop.txt 2>&1 || true
  if [ -n "${RELAY_PID:-}" ]; then
    kill "$RELAY_PID" 2>/dev/null || true
    wait "$RELAY_PID" 2>/dev/null || true
  fi
  if [ -n "${LOGS_PID:-}" ]; then
    kill "$LOGS_PID" 2>/dev/null || true
    wait "$LOGS_PID" 2>/dev/null || true
  fi
}
trap collect_logs EXIT

# Unlike the Android leg, which only warns, the Compose leg cannot run without
# this: minitouch has to open /dev/input/event* for writing or every touch test
# silently does nothing.
boot_completed=""
for attempt in $(seq 1 10); do
  timeout 20 adb -s "$HOST_SERIAL" wait-for-device || true
  boot_completed="$(timeout 20 adb -s "$HOST_SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r\n' || true)"
  if [ "$boot_completed" = 1 ]; then
    break
  fi
  sleep 3
done
if [ "$boot_completed" != 1 ]; then
  echo "::error::boot never completed on $HOST_SERIAL after $attempt attempts"
  exit 1
fi

if ! timeout 180 bash .github/scripts/open-input.sh "$HOST_SERIAL"; then
  echo "::error::minitouch cannot open /dev/input on $HOST_SERIAL"
  exit 1
fi

timeout 60 adb -s "$HOST_SERIAL" shell input keyevent 82
timeout 60 adb -s "$HOST_SERIAL" shell wm dismiss-keyguard
timeout 60 adb -s "$HOST_SERIAL" shell settings put system show_touches 1

socat TCP-LISTEN:15555,bind=0.0.0.0,reuseaddr,fork \
  "TCP:127.0.0.1:$(( ${EMULATOR_PORT:-5554} + 1 ))" \
  > test-results/compose/adb-relay.log 2>&1 &
RELAY_PID=$!

docker compose up -d --pull never --wait --wait-timeout 120 rethinkdb adb
# The container reaches the emulator over the socat relay, and `adb connect`
# returning OK only means the TCP connect succeeded, not that the forwarded
# transport is ready to run a shell. The answer is captured instead of piped into
# `grep -q`, which exits at the first match and can SIGPIPE the adb writer, and
# `set -o pipefail` then reports that as a failure of a check that passed.
in_container_id=""
for attempt in $(seq 1 5); do
  docker compose exec -T adb adb connect "$STF_DEVICE_SERIAL" || true
  timeout 30 docker compose exec -T adb adb -s "$STF_DEVICE_SERIAL" wait-for-device || true
  in_container_id="$(docker compose exec -T adb adb -s "$STF_DEVICE_SERIAL" shell id 2>/dev/null | tr -d '\r\n' || true)"
  case "$in_container_id" in
    uid=*) break ;;
  esac
  sleep 3
done
case "$in_container_id" in
  uid=*) ;;
  *)
    echo "::error::the adb container cannot get a shell on $STF_DEVICE_SERIAL after $attempt attempts"
    exit 1
    ;;
esac
docker compose exec -T adb adb devices -l > test-results/compose/adb-devices.txt
docker compose up -d --pull never --wait --wait-timeout 240
docker compose cp provider:/app/node_modules/@devicefarmer/stfservice-prebuilt/prebuilt/noarch/STFService.apk \
  test-results/compose/STFService.apk

check_services() {
  docker compose ps --all --quiet | xargs docker inspect > test-results/compose/services.json
  node .github/scripts/compose-services.mts test-results/compose/services.json
}

check_services

# The H.264 check reads here whether the stream had to be restarted.
docker compose logs --follow --no-color --no-log-prefix provider \
  > test-results/compose/provider.log 2>&1 &
LOGS_PID=$!

(
  STF_LOG="$PWD/test-results/compose/provider.log"
  cd test/playwright
  # the image bundles scrcpy-server (STF_INCLUDE_SCRCPY=true): run the H.264 check
  ADB_SERVER_SOCKET=tcp:127.0.0.1:15037 STF_URL=http://127.0.0.1:7100 STF_COMPOSE=1 \
    STF_SCRCPY_SERVER=/app/scrcpy/scrcpy-server.jar STF_LOG="$STF_LOG" \
    npx playwright test ui.spec.ts device.spec.ts release.spec.ts compose.spec.ts --retries=0
)

check_services

node .github/scripts/playwright-checks.mts \
  test-results/playwright/report.json test-results/compose/playwright-checks.json

node -e '
  const report = require("./test-results/compose/playwright-checks.json")
  const required = ["stf_device_present", "stf_device_usable", "screen_stream",
    "h264_screen", "touch_roundtrip", "device_shell", "file_upload", "app_install", "device_input",
    "screenshot", "device_logs", "playwright_ui", "compose_api", "compose_storage",
    "compose_adb_gateway", "compose_screen_access", "admin_release"]
  if (!report.total || report.skipped || report.suite_errors || report.failed.length ||
      required.some(key => report.checks[key] !== "pass")) {
    throw new Error("Compose coverage is incomplete: " + JSON.stringify(report))
  }
'
