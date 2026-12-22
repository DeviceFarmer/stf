#!/usr/bin/env bash
#
# Build the smallest APK that installs on every API level in the matrix: only a
# manifest, no code. The newest levels refuse an old targetSdkVersion and the
# oldest ones an APK without a v1 signature, so it targets a recent level and
# apksigner signs it for minSdkVersion 21.
#
# usage: build-test-apk.sh <package name> <output.apk>
#
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: build-test-apk.sh <package name> <output.apk>" >&2
  exit 2
fi

package="$1"
output="$2"

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
[ -n "$SDK" ] || { echo "neither ANDROID_HOME nor ANDROID_SDK_ROOT is set" >&2; exit 1; }

# Only plain version numbers: sort -V puts 37.0.0-rc1 and android-CANARY last.
newest() {
  local path
  for path in "$SDK/$1"/*; do
    path="${path##*/}"
    if [[ "${path#"$2"}" =~ ^[0-9]+(\.[0-9]+)*$ ]] && [ -e "$SDK/$1/$path/$3" ]; then
      echo "$SDK/$1/$path"
    fi
  done | sort -V | tail -1
}
tools="$(newest build-tools '' apksigner)"
[ -n "$tools" ] || { echo "no released build-tools in $SDK" >&2; exit 1; }
platform="$(newest platforms android- android.jar)"
[ -n "$platform" ] || { echo "no released platform in $SDK" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cat > "$work/AndroidManifest.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="$package" android:versionCode="1" android:versionName="1">
  <application android:hasCode="false" android:label="STF CI"/>
</manifest>
XML

"$tools/aapt2" link --manifest "$work/AndroidManifest.xml" -I "$platform/android.jar" \
  --min-sdk-version 21 --target-sdk-version 34 -o "$work/unaligned.apk"
"$tools/zipalign" -f 4 "$work/unaligned.apk" "$output"
keytool -genkeypair -keystore "$work/key.jks" -storepass android -alias ci \
  -keyalg RSA -keysize 2048 -validity 1000 -dname CN=stf-ci 2> "$work/keytool.log" ||
  { cat "$work/keytool.log" >&2; exit 1; }
"$tools/apksigner" sign --ks "$work/key.jks" --ks-pass pass:android "$output"
