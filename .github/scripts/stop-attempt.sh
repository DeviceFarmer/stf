#!/usr/bin/env bash
#
# Kill whatever an emulator attempt left running, before the next one starts. A step
# that runs into its time limit leaves stf local, its helpers, the emulator and even the
# leg script alive. The next attempt would then talk to the old STF, and the old script
# could still stop the new emulator.
#
# The attempt has STF_CI_ATTEMPT in its environment and everything it starts inherits
# that, also what runs in a session of its own. Nothing else on the machine has it.
#
# SIGKILL, because the scripts would run their exit traps on anything else.
#
# usage: stop-attempt.sh      (Linux only, it reads /proc)
#
set -uo pipefail

if [ -n "${STF_CI_ATTEMPT:-}" ]; then
  echo "stop-attempt.sh is part of an attempt itself, so it would kill itself" >&2
  exit 1
fi

# Again and again, since they start others until they are all gone.
for _ in $(seq 1 20); do
  left=""
  for environ in $(grep -lzs '^STF_CI_ATTEMPT=' /proc/[0-9]*/environ); do
    pid="${environ//[^0-9]/}"
    echo "stopping $pid: $(tr '\0' ' ' 2>/dev/null < "/proc/$pid/cmdline" | cut -c1-150)"
    kill -KILL "$pid" 2>/dev/null
    left="$left $pid"
  done
  if [ -z "$left" ]; then
    exit 0
  fi
  sleep 0.5
done

echo "::warning::still running from the last attempt:$left"
exit 1
