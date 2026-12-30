# Find an element for an Appium test

The STF inspector captures the UI hierarchy of an Android device or an iOS simulator and suggests [Appium](https://appium.io/) locators. Physical iPhones and iPads do not support the STF inspector.

## Pick an element

1. [Open a device](../getting-started/first-device.md) and navigate to the screen you want to test.
2. Open **Inspector** and click **Inspect screen**. Wait for the UI tree to load.
3. Enable **Select element** and click the element on the live screen. STF highlights the corresponding node in the tree without sending a tap to the device. You can also filter the tree and select a node directly.
4. Check how many elements each locator matches in the captured tree. Copy a locator that identifies just the element you want.

Turn off **Select element** to interact with the app again. After the screen changes, click **Refresh** to capture the new tree.

## Android

[Android inspection](../mac-ios-media/android-inspector.png) uses `uiautomator dump` and needs no extra setup. If capture fails, wait for animations to finish and try again.

Available strategies include `id`, `accessibility id`, `-android uiautomator`, `xpath` and `class name`.

## iOS simulators

For [simulator inspection](../mac-ios-media/ios-inspector.png), install Appium and the XCUITest driver on the [Mac running STF](ios.md#macos).

```sh
npm install -g appium
appium driver install xcuitest
```

If `appium` is outside your `PATH`, set `STF_IOS_APPIUM` to the executable's path. Restart STF after installation.

STF starts a private Appium server on first inspection. The first capture can take a few minutes while Appium builds and starts WebDriverAgent. Shutting down the simulator can leave Appium running. Stopping `stf local` closes the simulator's STF runtime and stops its Appium server.

Available strategies include `accessibility id`, `-ios predicate string`, `-ios class chain`, `xpath` and `class name`.

[Run automated tests](../automation/testing.md) · [Read the UI tree via the API](../API.md#get-userdevicesserialuitree) · [All guides](../README.md)
