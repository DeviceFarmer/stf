# Troubleshooting STF

Start with the [status on the device card](../device-states.md#states-in-the-device-list). If only one user cannot find a phone, clear the device search and check their [group access](../GroupFeature.pdf) before reconnecting hardware.

## Missing Android device

Check the ADB server used by the provider. On the Compose host, run the following commands from the repository root.

```sh
docker compose exec adb adb devices -l
docker compose logs --tail=100 provider
```

For a native provider, run `adb devices -l` on its host. Match the phone by serial number.

| ADB result | What to check |
| --- | --- |
| No entry | Confirm USB debugging is enabled. Check power and try a data cable. If several phones vanished together, check the shared hub and USB controller. |
| `unauthorized` | Unlock the phone and accept the USB debugging prompt for the farm's ADB server. |
| `offline` | Wait for Android to finish booting and check the [offline state](../device-states.md#offline-offline). |
| `device` | Check the provider logs for the serial and compare the reported [device state](../device-states.md#states-in-the-device-list) with STF. |

Compare the first column of `adb devices -l` across the ADB servers your providers use. If two devices share a serial number, STF treats them as one device. For example, two emulators on different hosts can both appear as `emulator-5554`.

If ADB sees the phone but STF missed a reconnect, the [Android provider](../../lib/units/provider/tracker.ts) refreshes a quiet device list after about a minute. If the list stays stale, check the provider's connection to its ADB server. For an emulator or a network device, check the [remote device setting](../../docker/compose/README.md#emulators-and-network-devices).

## Missing iPhone

- On macOS, unlock the phone, confirm it appears in Xcode and restart [`stf local`](../user-guide/ios.md#macos) to discover it.
- On Linux, check the [reported iOS state](../device-states.md#ios-devices), then verify [pairing and WebDriverAgent signing](../ios-provider.md#health-signing-and-recovery).

## A device stays busy after a disconnect

With [`--auto-restore-owner`](../device-states.md#device-fields), STF can hold a disconnected device for its previous user for up to two minutes. If the disconnect dialog offers **Stop Using**, click it to release the device early.

If an Appium session failed to start and the coordinator still holds the device, follow the [operator recovery procedure](../coordinator.md#release-a-device-after-an-unresolved-session).

## The screen is black in some apps

On Android 12 and later, windows protected by `FLAG_SECURE` appear black in STF. This is common on login, payment and video screens. Android 11 and older may still show them. If you own the app, check the window settings in your test build.

## The device has a generic thumbnail

You can still use the phone. Check that the [device catalogue](../../res/devices/README.md) includes the exact model and the app can serve its image. To contribute artwork, follow the [device image instructions](../../CONTRIBUTING.md#device-images). For missing model names or specifications, see the [device database](https://github.com/DeviceFarmer/stf-device-db).

## Remote debugging disconnects

When the same ADB server sees a phone over both USB and TCP, limit the local provider to its USB serial with `npm run local -- SERIAL`. If the IDE restarts ADB, [reconnect the remote device](../user-guide/android.md#remote-adb).

## Remove STFService from Android

Release the phone, disconnect it from the farm and attach it to a computer with ADB. Run `adb devices` to identify the phone. Replace `SERIAL` in `adb -s SERIAL uninstall jp.co.cyberagent.stf` with its serial number.

Uninstalling STFService can leave helper files on the phone. If you are retiring the device from the farm, run `adb -s SERIAL shell ls -l /data/local/tmp` and look for `minicap`, `minicap.so`, `minicap.apk`, `minitouch`, `minirev` and `stf-scrcpy-server.jar`.

Other tools can use the same names. Compare each file's checksum with the copy on the provider and remove only files you know STF installed and other tools no longer need. Review test apps, files and accounts separately.

[First session](../getting-started/first-device.md) · [Device states](../device-states.md) · [All guides](../README.md)
