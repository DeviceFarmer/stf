#!/usr/bin/env bash
#
# End an emulator attempt whose emulator does not finish booting.
#
# The emulator action has a boot limit, but it counts its tries to read
# sys.boot_completed, and one adb call that never returns stops the count. The step then
# holds the job until its own time limit. Stopping the emulator is not enough: adb
# returns, and the action goes on with the tries it has left. So this stops the emulator
# and then the action, and the step fails as after a boot timeout.
#
# with-emulator-cleanup.sh is the first thing the action runs once the emulator has
# booted. It claims the attempt, and from then on this leaves it alone. Both claim with
# mkdir, so only one of them can win.
#
# Start it from the pre-emulator-launch-script of the action, where $PPID is the action.
#
# usage: boot-watchdog.sh <pid of the action> <boot limit in seconds>
#
set -uo pipefail

action="${1:-}"
limit="${2:-}"
# The action also waits between its tries, so its own limit ends later than it says
grace="${BOOT_WATCHDOG_GRACE:-120}"

if ! [[ "$action" =~ ^[0-9]+$ && "$limit" =~ ^[0-9]+$ && -n "${RUNNER_TEMP:-}" ]]; then
  # The leg can do without it
  echo "::warning::boot-watchdog.sh needs a pid, a limit and RUNNER_TEMP, not watching the boot"
  exit 0
fi

state="$RUNNER_TEMP/boot-watchdog"
log_dir="${STF_LOG_DIR:-$RUNNER_TEMP}"

watch_boot() {
  while [ "$SECONDS" -lt "$((limit + grace))" ]; do
    if [ -d "$state/claimed" ] || ! kill -0 "$action" 2>/dev/null; then
      return
    fi
    sleep 5
  done
  # It can have ended during the last wait
  kill -0 "$action" 2>/dev/null || return
  mkdir "$state/claimed" 2>/dev/null || return

  mkdir -p "$log_dir"
  {
    echo "::warning::the emulator did not finish booting within $limit s, ending this attempt"
    timeout -k 5 10 adb devices -l
    ps -eo pid,stat,etime,time,args | grep '[q]emu-system' | cut -c1-200
    node .github/scripts/stop-emulator.mts
  } > "$log_dir/boot-watchdog.txt" 2>&1
  # Into the log of the step too, where the system allows it
  cat "$log_dir/boot-watchdog.txt" 2>/dev/null > "/proc/$action/fd/1"

  kill "$action"
  sleep 5
  kill -KILL "$action"
}

rm -rf "$state"
mkdir -p "$state"
# With no output of its own to the action, which would wait for that to close
watch_boot < /dev/null > /dev/null 2>&1 &
exit 0
