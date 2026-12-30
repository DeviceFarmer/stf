# Use a device on an existing farm

Open your team's STF URL and sign in. To run your own farm, start with the [local quick start](quick-start.md).

## Find a phone

In **Devices**, search for `state:available` to see phones you can use. Select **Use** to reserve one and open its live screen. If you cannot reserve the phone, check its [device state](../device-states.md#states-in-the-device-list) and your [group access](../GroupFeature.pdf).

## Try a session

- [Android](../user-guide/android.md) — open an app, install an APK or record a bug.
- [iOS](../user-guide/ios.md) — control an iPhone, iPad or simulator and check which features your provider supports.
- [Remote ADB](../user-guide/android.md#remote-adb) — connect Android Studio or the local ADB client to the phone.
- [Element inspector](../user-guide/inspector.md) — find a UI element and copy a locator for a test.

## Release the phone

Sign out of test accounts and remove any private files you added. STF can leave [accounts and files](../administration/security.md#between-sessions) on the device between sessions.

Choose **Stop Using** to release the phone. This also closes an active ADB tunnel. Ending the tunnel from the terminal alone can leave the phone reserved.

[Run automated tests](../automation/testing.md) · [Troubleshooting](../troubleshooting/README.md) · [All guides](../README.md)
