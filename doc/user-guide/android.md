# Use an Android device

[Open an available device](../getting-started/first-device.md) to control it from your browser. The steps below work without root access. The [Android CI matrix](../../.github/android-matrix.json) lists the versions STF tests.

## Test an app

1. Drop an APK onto the live screen to install it. Use **File Explorer** to upload any files your test needs.
2. Click to tap, drag to swipe and use the mouse wheel to scroll. On devices with multitouch support, hold **Alt** and drag to pinch or zoom.
3. On supported foldables, try **Fold** and **Unfold** to test both layouts. Choose **Follow hinge** to restore the position reported by the phone.
4. Check **Logs** and capture a screenshot in **Screenshots**. To identify a UI element for a test, open the [element inspector](inspector.md).
5. In **Dashboard → App Upload**, choose an activity and click **Launch Activity** to open it. Click **Uninstall** to remove the test app when you're done.

To check the device model, switch to **Native** mode and run `getprop ro.product.model` in **Dashboard → Shell**.

Open **Info → Network** for the connection type, service state and operator when available. On a dual-SIM phone, **Info → SIM → Network** can show the first slot with a known network type if Android does not report one for the data connection.

## Record video or listen to audio

- On Android 5 or later with [H.264 streaming](../android-h264-screen.md), select **Record screen** above the device. Stop the recording to [save a silent MP4](../android-h264-screen.md#recording). If the stream falls back to JPEG, you can still control the device.
- On Android 12 or later, click the speaker above the screen to hear media audio. The provider needs [`--device-audio`](../device-audio.md) and the [scrcpy-server JAR](../android-h264-screen.md#providing-the-jar), even when streaming JPEG.

In a standalone window, look for **Record screen** and **Play sound** in the context menu.

## Remote ADB

Register your public ADB key (usually `~/.android/adbkey.pub`) in **Settings → Keys → ADB Keys**. You can then use Android Studio or the Android SDK's `adb` with a farm device.

If you can reach the provider port, open **Dashboard → Remote debug** on the device and run the displayed `adb connect` command. See the [Android and ADB demo](https://devicefarmer.github.io/).

If your farm runs the [ADB gateway](../adb-gateway.md), you can connect over HTTPS without access to provider ports. [Install stc](../adb-gateway.md#install-the-cli) and create an STF access token. On macOS, sign in with the farm's address, paste the token at the prompt and choose a serial from the list.

```sh
stc auth login --server https://stf.example.org
stc adb list
stc adb connect DEVICE_SERIAL
```

On other systems, copy the serial from STF and save the token in a file readable only by you. Replace `FILE` with its path.

```sh
stc adb connect DEVICE_SERIAL --server https://stf.example.org --token-file FILE
```

[stc](https://github.com/DeviceFarmer/stc#connect-a-device) reserves a free device and prints a local ADB address. Keep the command running and check `adb devices -l` in another terminal.

If the STF app and gateway share a [status token](../adb-gateway.md#run-the-gateway-elsewhere), the device card shows an **ADB** badge while the tunnel is open. The tunnel works without the badge.

**Ctrl+C** and the tunnel timeout (one hour by default) disconnect ADB but leave the reservation in place. Click **Stop Using** in STF to release the device and close any active tunnel.

## Reach a development server

- If the provider can reach your server, open **Advanced → Port Forwarding**, add a row, enter the device port and the target host and port, then check the box to enable the rule.
- To reach a server on your computer through the tunnel, use [`adb reverse`](../adb-gateway.md#how-a-tunnel-works). This requires an STF 3.13.0 or newer provider running on the same host as its ADB server. The default Compose and Helm deployments run ADB separately.

[Connect an AI agent](../ai-agents.md) · [Run automated tests](../automation/testing.md) · [All guides](../README.md)
