# Book devices and run automated tests

## Manage access

Use [groups and booking quotas (PDF)](../GroupFeature.pdf) to assign devices to a team or reserve them for a time slot. Open **Settings → Usage** to review [session history and totals](../API.md#usage-history).

If a device needs attention, an administrator can select the wrench on its card and give a reason to [put it in maintenance](../device-states.md#maintenance-maintenance). Only administrators can then use it, and only manually.

## Reserve a device for a test

Choose one way to manage the reservation.

- **Existing test runner.** [Reserve the device](../API.md#post-userdevices) with the runner's STF token before starting the test. The default reservation is for automation. In cleanup, close the test session and [release the device](../API.md#delete-userdevicesserial), even if the test failed.
- **Appium on Selenium Grid.** Ask the [STF coordinator](../coordinator.md#request-and-use-a-device) for a lease. Wait for it to become active, then use its WebDriver URL and capabilities. Renew the lease on a timer, even during an active test. Close the Appium session before releasing the lease.

An Appium connection alone does not reserve a device in STF. An automation reservation marks the device **Automated**. Group members can open it in [view-only mode](../automation-viewer.md#watching-a-session) and choose **Use** after the test releases it. On Linux, the [iPhone provider](../ios-provider.md#interactive-screen) pauses its interactive video stream while Appium controls the phone.

## Script device interactions

Use the REST API to [take a screenshot](../API.md#get-userdevicesserialscreenshot), [send input](../API.md#post-userdevicesserialinput) or [read the UI tree](../API.md#get-userdevicesserialuitree). Input support varies by platform. The UI tree is available on Android devices and iOS simulators. On iPhones, use a manual reservation for STF screenshots and input. During an automation reservation, send commands through Appium.

To find a locator for your test, use the [element inspector](../user-guide/inspector.md) in a manual session.

## Connect an AI agent

Follow the [AI agents and MCP guide](../ai-agents.md) to connect `mobile-mcp` through an [Android ADB tunnel](../user-guide/android.md#remote-adb) or `appium-mcp` through a coordinator lease on Android or iOS. When multiple devices are connected, name the target device in your prompt.

[REST API](../API.md) · [Coordinator setup](../coordinator.md#start-the-coordinator) · [All guides](../README.md)
