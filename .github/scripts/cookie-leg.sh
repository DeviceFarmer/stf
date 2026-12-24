#!/usr/bin/env bash
#
# Check the attributes of the login cookies on the running `stf local`, then restart it
# with the cookie options and check that both the auth unit and the app apply them.
#
# usage: cookie-leg.sh [extra stf local args...]
#
set -euo pipefail

LOG_DIR="${STF_LOG_DIR:-stf-logs}"
URL="http://${STF_PUBLIC_IP:-127.0.0.1}:7100"

stop_stf() {
  local pid waited=0
  pid=$(cat "$1/stf.pid")
  kill "$pid" 2>/dev/null || true
  # The next start would find the ports of a unit that is still going down
  while kill -0 "$pid" 2>/dev/null || (echo > /dev/tcp/127.0.0.1/7100) 2>/dev/null; do
    if [ "$waited" -ge 30 ]; then
      echo "::error::stf local (pid $pid) did not stop in ${waited}s"
      return 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
}

echo "=== without the options ==="
node test/integration/cookie-attributes.mts "$URL"

stop_stf "$LOG_DIR"
trap 'stop_stf "$LOG_DIR/cookies"' EXIT

echo "=== --cookie-same-site strict --cookie-secure ==="
# Not `none`: that marks cookies Secure on its own, so --cookie-secure would go unchecked
STF_LOG_DIR="$LOG_DIR/cookies" bash .github/scripts/start-stf.sh \
  --cookie-same-site strict --cookie-secure "$@"
node test/integration/cookie-attributes.mts "$URL" SameSite=Strict Secure
