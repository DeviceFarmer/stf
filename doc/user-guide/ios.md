# Use an iPhone, iPad or iOS simulator

<a name="use-an-iphone-or-ios-simulator"></a>If the device is already on your farm, [open it in STF](../getting-started/first-device.md). STF recognizes iPads by model and displays them in a tablet frame with matching labels.

To add a device, choose the operating system of the host connected to it. Both iOS providers are experimental and follow the active display of a foldable iPhone.

## macOS

Run [`stf local`](../development/local.md) directly on the Mac. It discovers booted iOS simulators and USB devices that Xcode reports as iOS, alongside Android devices. The Docker images do not include this integration.

1. Install Xcode and its command line tools. Boot any iPhone or iPad simulators you want to use.
2. For a USB iPhone, install Python 3 on the Mac. Use iOS 17 or later, enable Developer Mode, unlock the phone and trust the Mac. Open the device in Xcode to mount its developer disk image.
3. Start `stf local` and check the [device list](../mac-ios-media/device-list.png). Restart it to discover new devices you boot or connect later. Pass `--no-ios` to turn off iOS discovery.

When you restart a USB iPhone or iPad from STF, it returns to the device list automatically once the Mac can control it and capture its screen. If the device asks for a passcode after restarting, unlock it in person.

In **Info → Physical Device**, **Place** shows the Mac’s computer name (`scutil --get ComputerName`) or its hostname if the name is unavailable. Use `stf local --provider lab-1` to give both iOS and Android devices a shared location label.

On both simulators and iPhones you can [tap, long press, swipe and type](../mac-ios-media/ios-control.png), use Home and Lock, install apps and reboot. Rotate the device to check [landscape layouts](../mac-ios-media/ios-landscape.png). The [Logs tab](../mac-ios-media/ios-logs.png) streams the unified log with process names in the **Tag** column. Simulators also support shutdown and the [element inspector](inspector.md).

STF uses `simctl` for simulators and CoreDevice for physical iPhones. On first use, STF builds a Swift helper for simulator input and installs [pymobiledevice3](https://github.com/doronz88/pymobiledevice3) for iPhone input and logs as needed. It keeps both in `~/.stf-ios-mac`. USB iPhones on macOS work without WebDriverAgent (WDA).

## Linux

The [Linux USB provider](../ios-provider.md) needs WebDriverAgent (WDA) signed on a Mac. Follow the [setup guide](../../docker/ios/README.md) to pair the phone and prepare WDA. The phone stays on the Linux host during normal use.

You can [install a signed IPA](../ios-media/README.md#signed-ipa-installation) and control the phone from STF. During an Appium reservation, STF pauses its interactive stream and hands WDA to Appium. See [screen and Appium settings](../ios-provider.md#interactive-screen) for video options.

On Kubernetes, you can [renew WDA remotely](../ios-provider.md#remote-wda-renewal) from the signing Mac while the iPhone stays connected to the farm.

[Check iPhone health](../device-states.md#ios-devices) · [Run automated tests](../automation/testing.md) · [All guides](../README.md)
