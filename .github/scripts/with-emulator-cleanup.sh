set -uo pipefail

# The emulator has booted, so boot-watchdog.sh must not stop it any more
watchdog="${RUNNER_TEMP:-}/boot-watchdog"
if [ -d "$watchdog" ] && ! mkdir "$watchdog/claimed"; then
  echo "::error::the emulator took too long to boot, and boot-watchdog.sh is stopping it" >&2
  exit 1
fi

cleanup() {
  status=$?
  trap - EXIT
  if ! node .github/scripts/stop-emulator.mts; then
    if [ "$status" -eq 0 ]; then
      status=1
    fi
  fi
  exit "$status"
}
trap cleanup EXIT

bash "$@"
