#!/usr/bin/env bash
#
# Lets the shell user of an emulator write to /dev/input, which minitouch has to.
# The user is in the `input` group, but SELinux refuses it on many images, so this
# makes SELinux permissive. That takes `adb root`, and `adb unroot` follows at once:
# STF switches a rooted adbd back before anybody gets the device, and restarting
# adbd here, before STF is watching, saves a restart of its device worker.
#
# usage: open-input.sh <serial>
#
# Exits 1 if it did not work. The images below API 24 run adbd as root from boot and
# stay as they are.
#
set -uo pipefail

SERIAL="$1"

# adbd can stop answering when it restarts, and adb then waits for ever.
adb() {
  timeout -k 5 15 adb "$@"
}

on_device() {
  adb -s "$SERIAL" shell "$@" 2>/dev/null | tr -d '\r\n'
}

# adbd restarts twice, and any call in between can fail with "closed" or answer
# nothing, so every round looks again at where things stand.
switched=no
for attempt in $(seq 1 30); do
  # The toolbox `id` on the old images takes no arguments, so match its output.
  user="$(on_device id)"
  selinux="$(on_device getenforce)"
  # With a prefix, to tell a property that is not set from no answer
  requested="$(on_device 'echo root=$(getprop service.adb.root)')"
  case "$user $requested" in
    uid=0*root=1)
      switched=yes
      if [ "$selinux" = Permissive ]; then
        adb -s "$SERIAL" unroot 2>&1 | sed 's/^/  /'
      else
        on_device setenforce 0
      fi
      ;;
    uid=0*root=*)
      # `adb unroot` resets the property a moment before adbd restarts
      if [ "$switched" = no ]; then
        echo "  adbd runs as root from boot"
        exit 0
      fi
      ;;
    uid=2000*root=*)
      if [ "$selinux" = Permissive ]; then
        echo "  SELinux is permissive, adb shell runs as ${user%% *}"
        exit 0
      fi
      switched=yes
      adb -s "$SERIAL" root 2>&1 | sed 's/^/  /'
      ;;
  esac
  sleep 2
done

echo "  gave up after $attempt attempts" \
  "(adb shell runs as ${user:-unknown}, SELinux is ${selinux:-unknown})"
exit 1
