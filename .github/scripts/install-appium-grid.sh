#!/usr/bin/env bash
#
# Put Appium with the UiAutomator2 driver and the Selenium Grid jar in <directory>,
# for coordinator-leg.sh. The versions of the npm packages are pinned by
# appium-grid/package-lock.json, the jar by its checksum. What is already there,
# for example from a cache, is kept only if it matches. Run it under retry.sh.
#
# usage: install-appium-grid.sh <directory>
#
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: install-appium-grid.sh <directory>" >&2
  exit 2
fi

SELENIUM_VERSION=4.55.0
SELENIUM_SHA256=ec21238002c2e41d2bdd8f5d04f26b42de2cc7e9ad33b1a29db188155fc45d9a

manifests="$(cd "$(dirname "${BASH_SOURCE[0]}")/appium-grid" && pwd)"
mkdir -p "$1"
cd "$1"

# npm ci starts by deleting node_modules, so the lockfile it finished with is
# copied only afterwards: an interrupted install does not count as done.
if cmp -s "$manifests/package-lock.json" installed-lock.json && [ -d node_modules/appium ]; then
  echo "Appium is already in $1"
else
  rm -f installed-lock.json
  cp "$manifests/package.json" "$manifests/package-lock.json" .
  npm ci --ignore-scripts --no-audit --no-fund
  cp package-lock.json installed-lock.json
fi

matches() {
  [ -f selenium-server.jar ] &&
    echo "$SELENIUM_SHA256  selenium-server.jar" | shasum -a 256 -c - > /dev/null 2>&1
}

if matches; then
  echo "Selenium Grid $SELENIUM_VERSION is already in $1"
  exit 0
fi

# The time limits hold per try, a stalled download would never get to the next one.
curl -fsSL --retry 3 --connect-timeout 10 --max-time 120 \
  "https://github.com/SeleniumHQ/selenium/releases/download/selenium-${SELENIUM_VERSION}/selenium-server-${SELENIUM_VERSION}.jar" \
  -o selenium-server.jar
if ! matches; then
  echo "::error::Selenium Grid $SELENIUM_VERSION does not have the pinned checksum $SELENIUM_SHA256"
  rm -f selenium-server.jar
  exit 1
fi
echo "Selenium Grid $SELENIUM_VERSION downloaded to $1"
