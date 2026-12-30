# STF documentation

[Run STF locally](getting-started/quick-start.md) · [Use an existing farm](getting-started/first-device.md) · [Troubleshooting](troubleshooting/README.md) · [Project README](../README.md)

## Get started

| Your goal | Start here |
| --- | --- |
| Try STF with a USB phone | [Start Docker Compose on Linux](getting-started/quick-start.md), accept the USB debugging prompt and check the live screen. |
| Use a team device | [Find an available phone](getting-started/first-device.md), take control and release it when you finish. |
| Set up a shared farm | [Estimate capacity](getting-started/requirements.md), [choose a deployment](deployment/README.md) and [secure access](administration/security.md). |
| Run a test from CI | [Choose a reservation method](automation/testing.md#reserve-a-device-for-a-test) and [configure CI authentication](trusted-issuers.md). |

## Use a device

- [Android](user-guide/android.md) — install an APK, test foldable layouts, use the shell and [connect Android Studio over ADB](user-guide/android.md#remote-adb).
- [iOS](user-guide/ios.md) — use an iPhone, iPad or simulator. Compare [macOS](user-guide/ios.md#macos) and [Linux](user-guide/ios.md#linux) setups or watch a [signed IPA installation](ios-media/README.md#signed-ipa-installation).
- [Element inspector](user-guide/inspector.md) — pick an element and copy an Appium locator.
- [Device states](device-states.md) — check availability, ownership and maintenance. If the device is missing, [diagnose the connection](troubleshooting/README.md).
- [Groups and bookings](automation/testing.md#manage-access) — share phones with a team and review usage.

## Automate tests and debugging

- [Reserve devices for tests](automation/testing.md) using the [REST API](API.md) or the [Appium coordinator](coordinator.md).
- [Watch an Android test](automation-viewer.md#watching-a-session) and [take control after it finishes](automation-media/README.md#android). Check [viewing limits on iOS](automation/testing.md#watch-a-test).
- [Connect an AI agent](ai-agents.md) through an Android ADB tunnel or an Appium session.

## Operate a farm

| Task | Guides |
| --- | --- |
| Install or upgrade | [Docker Compose](../docker/compose/README.md) · [Kubernetes with Helm](../kubernetes/helm/README.md) · [Existing systemd units](DEPLOYMENT.md) · [Custom image](deployment/README.md#build-a-custom-docker-image) · [Upgrades](administration/upgrading.md) |
| Manage access | [Authentication and network isolation](administration/security.md) · [CI tokens](trusted-issuers.md) · [Group quotas (PDF)](GroupFeature.pdf) |
| Configure Android | [ADB gateway](adb-gateway.md) · [H.264 and recordings](android-h264-screen.md) · [Device audio](device-audio.md) |
| Configure iPhones on Linux | [Pair and sign](../docker/ios/README.md) · [Run the provider](ios-provider.md) · [Renew WebDriverAgent](../tools/wda-renewal/README.md) |
| Monitor and recover | [Prometheus metrics](METRICS.md) · [Device health](device-states.md) · [Troubleshooting](troubleshooting/README.md) |

## Develop and contribute

- [Run STF from source](development/local.md) · [Testing](../TESTING.md) · [CI and releases](ci.md)
- [Contribution guide](../CONTRIBUTING.md) · [Device images](../CONTRIBUTING.md#device-images) · [Translations](TRANSLATING.md)
- [Android screen benchmarks](android-screen-benchmark.md) · [iOS screen benchmarks](ios-screen-benchmark.md) · [Rotation behavior](WHY.md) · [VNC implementation](VNC.md)
- [Project history and credits](CREDITS.md#history) · [Donation transparency](DONATION-TRANSPARENCY.md)
