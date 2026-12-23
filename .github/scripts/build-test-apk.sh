#!/usr/bin/env bash
#
# Build a small APK that installs and starts on every API level in the matrix.
# The newest levels refuse an old targetSdkVersion and the oldest ones an APK
# without a v1 signature, so it targets a recent level and apksigner signs it for
# minSdkVersion 21.
#
# Its one screen has a text field in the top quarter and below it a long page in
# one color (c02080). Once it can take input, and then on every change, it logs its
# whole state, as tag stf-ci-app:
#   run=<start time> back=<BACK presses> scroll=<pixels> text=[<field>]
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
  <application android:label="STF CI" android:theme="@android:style/Theme.Material.Light.NoActionBar">
    <activity android:name=".MainActivity" android:exported="true"
        android:windowSoftInputMode="stateAlwaysHidden">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity>
  </application>
</manifest>
XML

cat > "$work/MainActivity.java" <<JAVA
package $package;

import android.app.Activity;
import android.os.Bundle;
import android.text.*;
import android.util.Log;
import android.view.*;
import android.widget.*;

@SuppressWarnings("deprecation")
public class MainActivity extends Activity
    implements TextWatcher, ViewTreeObserver.OnScrollChangedListener {
  private final long run = System.currentTimeMillis();
  private int back;
  private EditText field;
  private ScrollView page;

  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    field = new EditText(this);
    // An open keyboard would take BACK for itself, and cover the page. The manifest
    // keeps it closed at the start, this when the field is tapped.
    field.setShowSoftInputOnFocus(false);
    field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
    field.addTextChangedListener(this);
    View content = new View(this);
    content.setMinimumHeight(20000);
    // Only the finger scrolls it: on a slow emulator a fling can run off either way.
    page = new ScrollView(this) {
      @Override public void fling(int velocity) {}
    };
    page.setOverScrollMode(View.OVER_SCROLL_NEVER);
    page.setBackgroundColor(0xffc02080);
    page.addView(content);
    page.getViewTreeObserver().addOnScrollChangedListener(this);
    LinearLayout root = new LinearLayout(this);
    root.setOrientation(LinearLayout.VERTICAL);
    root.addView(field, new LinearLayout.LayoutParams(-1, 0, 1));
    root.addView(page, new LinearLayout.LayoutParams(-1, 0, 3));
    setContentView(root);
  }

  private void report() {
    Log.i("stf-ci-app", "run=" + run + " back=" + back + " scroll=" + page.getScrollY()
      + " text=[" + field.getText() + "]");
  }

  // Not onResume: that comes before the window can take input.
  @Override public void onWindowFocusChanged(boolean focused) { if (focused) report(); }
  @Override public void onBackPressed() { back++; report(); }
  @Override public void onScrollChanged() { report(); }
  @Override public void afterTextChanged(Editable text) { report(); }
  @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
  @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
}
JAVA

"$tools/aapt2" link --manifest "$work/AndroidManifest.xml" -I "$platform/android.jar" \
  --min-sdk-version 21 --target-sdk-version 34 -o "$work/unaligned.apk"
mkdir "$work/classes"
javac --release 8 -Xlint:-options -nowarn -cp "$platform/android.jar" -d "$work/classes" \
  "$work/MainActivity.java"
"$tools/d8" --release --min-api 21 --lib "$platform/android.jar" --output "$work" \
  "$work/classes/${package//.//}/"*.class
(cd "$work" && zip -q unaligned.apk classes.dex)
"$tools/zipalign" -f 4 "$work/unaligned.apk" "$output"
keytool -genkeypair -keystore "$work/key.jks" -storepass android -alias ci \
  -keyalg RSA -keysize 2048 -validity 1000 -dname CN=stf-ci 2> "$work/keytool.log" ||
  { cat "$work/keytool.log" >&2; exit 1; }
"$tools/apksigner" sign --ks "$work/key.jks" --ks-pass pass:android "$output"
