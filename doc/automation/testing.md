# Book devices and run automated tests

## Manage access

Use [groups and booking quotas (PDF)](../GroupFeature.pdf) to assign devices to a team or reserve them for a time slot. Open **Settings → Usage** to review [session history and totals](../API.md#usage-history).

If a device needs attention, an administrator can select the wrench on its card and give a reason to [put it in maintenance](../device-states.md#maintenance-maintenance). Only administrators can then use it, and only manually.

## Reserve a device for a test

Connecting Appium alone does not reserve a device in STF. Choose one way to manage the reservation.

### Direct reservation

1. [Reserve the device](../API.md#post-userdevices) with the runner's STF token. Set `timeout` in milliseconds to cover periods without STF activity. On Linux, the iOS provider defaults to 15 minutes and caps the idle timeout at one hour. Commands sent directly to Appium do not reset this timer.
2. Save `owner.reservationId` and `deviceChannel` from the response, then start the test.
3. Even if the test fails, close the session and [release that reservation](../API.md#delete-userdevicesserial) with both values. A late cleanup by serial alone could release the next job's reservation under the same account.

### Renewable lease

For long Appium tests on Selenium Grid, ask the [STF coordinator](../coordinator.md#request-and-use-a-device) for a lease. Wait for it to become active, then use its WebDriver URL and capabilities. Renew the lease on a timer, even during an active test. Close the Appium session before releasing the lease through the coordinator.

## Watch a test

Group members can open an **Automated** device in [view-only mode](../automation-viewer.md#watching-a-session). Android shows the live screen. STF pauses interactive video on iOS, including simulators, for the entire automation reservation. Once the device is free, click **Use** to take control.

## Script device interactions

Use the REST API to [take a screenshot](../API.md#get-userdevicesserialscreenshot), [send input](../API.md#post-userdevicesserialinput) or [read the UI tree](../API.md#get-userdevicesserialuitree). Input support varies by platform. The UI tree is available on Android devices and iOS simulators.

With a direct reservation, Android supports these calls in both manual and automation mode. On iOS, use `"usage": "manual"`. During iOS automation or a coordinator lease on either platform, STF returns HTTP 409 for these calls. Use Appium instead.

To find a locator for your test, use the [element inspector](../user-guide/inspector.md) in a manual session.

## Connect an AI agent

Follow the [AI agents and MCP guide](../ai-agents.md) to connect `mobile-mcp` through an [Android ADB tunnel](../user-guide/android.md#remote-adb) or `appium-mcp` through a coordinator lease on Android or iOS. When multiple devices are connected, name the target device in your prompt.

[REST API](../API.md) · [Coordinator setup](../coordinator.md#start-the-coordinator) · [All guides](../README.md)
