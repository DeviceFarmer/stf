#!/usr/bin/env bash
#
# Put the scrcpy-server jar that the Docker build bundles at <path>. The version
# and checksum are read from the Dockerfile, so the two cannot drift apart. A
# file that is already there, such as one from a cache, is kept only if it
# matches.
#
# usage: fetch-scrcpy-server.sh <path>
#
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: fetch-scrcpy-server.sh <path>" >&2
  exit 2
fi

target="$1"
dockerfile="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/Dockerfile"

pinned() {
  local value
  value="$(sed -n "s/^ARG $1=//p" "$dockerfile")"
  [ -n "$value" ] || { echo "::error::no ARG $1 in $dockerfile" >&2; exit 1; }
  echo "$value"
}
version="$(pinned SCRCPY_VERSION)"
sha256="$(pinned SCRCPY_SHA256)"

matches() {
  [ -f "$target" ] && echo "$sha256  $target" | shasum -a 256 -c - > /dev/null 2>&1
}

if matches; then
  echo "scrcpy-server $version is already at $target"
  exit 0
fi

mkdir -p "$(dirname "$target")"
# The time limits hold per try, a stalled download would never get to the next one.
curl -fsSL --retry 3 --connect-timeout 10 --max-time 60 \
  "https://github.com/Genymobile/scrcpy/releases/download/v${version}/scrcpy-server-v${version}" \
  -o "$target"
if ! matches; then
  echo "::error::scrcpy-server $version does not have the pinned checksum $sha256"
  rm -f "$target"
  exit 1
fi
echo "scrcpy-server $version downloaded to $target"
