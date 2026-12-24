#!/usr/bin/env bash
#
# Put Appium with the UiAutomator2 driver and the Selenium Grid jar in <directory>,
# for coordinator-leg.sh. The versions of the npm packages are pinned by
# appium-grid/package-lock.json, the jar by the image digest in appium-grid/Dockerfile,
# and Dependabot updates both. What is already there, for example from a cache, is kept
# only if it was installed from the same files. Needs Docker. Run it under retry.sh.
#
# usage: install-appium-grid.sh <directory>
#
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: install-appium-grid.sh <directory>" >&2
  exit 2
fi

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

if cmp -s "$manifests/Dockerfile" installed-Dockerfile && [ -f selenium-server.jar ]; then
  echo "Selenium Grid is already in $1"
else
  rm -f installed-Dockerfile
  docker build --output type=local,dest=. "$manifests"
  cp "$manifests/Dockerfile" installed-Dockerfile
fi
