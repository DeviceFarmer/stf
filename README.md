<p align="center">
  <a href="https://devicefarmer.github.io/">
    <img src="doc/stf-banner.svg" width="100%" alt="Smartphone Test Farm by DeviceFarmer">
  </a>
</p>

<p align="center">
  <a href="https://github.com/DeviceFarmer/stf/actions/workflows/ci.yml"><img src="https://github.com/DeviceFarmer/stf/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI"></a>
  <a href="https://hub.docker.com/r/devicefarmer/stf/"><img src="https://img.shields.io/docker/pulls/devicefarmer/stf.svg" alt="Docker pulls"></a>
  <a href="https://www.npmjs.com/package/@devicefarmer/stf"><img src="https://img.shields.io/npm/v/@devicefarmer/stf" alt="npm"></a>
  <a href="https://github.com/sponsors/koral--"><img src="https://img.shields.io/github/sponsors/koral--?style=flat&amp;label=Sponsor" alt="GitHub Sponsors"></a>
</p>

<p align="center">
  <sub>
    <a href="#quick-start">Quick start</a> ·
    <a href="#using-a-device">Using a device</a> ·
    <a href="#documentation">Documentation</a> ·
    <a href="#deployment">Deployment</a> ·
    <a href="doc/API.md">REST API</a> ·
    <a href="https://github.com/DeviceFarmer/stc">stc CLI</a> ·
    <a href="#troubleshooting">Troubleshooting</a>
  </sub>
</p>

<a name="destiny"></a>**Smartphone Test Farm (STF)** lets teams share Android devices and iPhones from a web browser. You host the farm and keep the phones in your lab. Developers and testers can reserve a phone, install an app and control it remotely. STF also works with Android emulators and iOS simulators.

When a bug appears only on a particular Android model, a tester can reproduce it in the browser. A developer can then connect Android Studio to the same phone to debug the app.

STF also serves as a shared device hub for [automated UI testing](#booking-and-automation) and [AI-assisted debugging](doc/ai-agents.md). If an Appium test fails, you can ask an AI agent to repeat the steps on the same device and inspect the screen.

<p align="center">
  <a href="doc/stf-demo.gif">
    <img src="doc/stf-demo.gif" width="100%" alt="A tester controls an iPhone and a Galaxy Z Fold4 in STF, installs an APK, inspects the screen and connects Codex CLI to the phone over ADB with stc.">
  </a>
</p>

## Contents

- [Quick start](#quick-start)
- [Using a device](#using-a-device)
  - [Android](#android) and [Remote ADB](#remote-adb)
  - [iOS devices on macOS](#ios-devices-on-macos) and [iPhones on Linux](#iphones-on-linux)
  - [Element inspector](#element-inspector)
  - [Booking and automation](#booking-and-automation)
- [Documentation](#documentation)
- [Resources](#resources)
- [Deployment](#deployment)
  - [Upgrading](#upgrading) and [security](#security)
- [Project structure](#project-structure)
- [Stack and tools](#stack-and-tools)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [Support](#support)
- [History](#history)
- [License](#license)

## Quick start

Use a Linux host with Docker Engine, Compose v2, Git and OpenSSL. Connect an Android phone over USB with **USB debugging** enabled. For emulators, Docker Desktop or network devices, see the [quick start guide](https://devicefarmer.github.io/quick-start/) and [enable remote devices](docker/compose/README.md#emulators-and-network-devices).

> [!WARNING]
> Use an isolated test network. This example publishes ports, runs the ADB container with
> privileged USB access and uses HTTP with mock sign-in. Anyone who can reach the login
> page can sign in as any user, including the administrator.

Clone STF, generate a session secret and start the services.

```sh
git clone --depth 1 https://github.com/DeviceFarmer/stf.git
cd stf
test -f .env || printf 'STF_SECRET=%s\n' "$(openssl rand -hex 32)" > .env
docker compose up -d --wait
```

1. Unlock the phone and accept the USB debugging prompt.
2. On the same host, open <http://127.0.0.1:7100> and enter a test name and email.
3. Click **Use** next to the phone. Open an app on the live screen, then click **Stop Using**.
   If the phone is missing, [check the provider's ADB connection](#troubleshooting).

Run `docker compose down` to stop the farm and keep its database. Keep `.env` for the next start.

## Using a device

1. Sign in to STF and open **Devices**. Search for `state:available` to show only [available devices](doc/device-states.md#states-in-the-device-list).
2. Click **Use** on a phone to open its live screen.
3. When you finish, sign out of your [test accounts](#security) and click **Stop Using** to release the phone.

### Android

- **Control the screen.** Tap, drag or scroll with the mouse wheel. On devices with multitouch support, hold **Alt** and drag to pinch or zoom. See the [Android versions tested in CI](.github/android-matrix.json).
- **Test an app.** Drop an APK onto the screen to install it. Upload test files in **File Explorer**, then check **Logs** and **Screenshots**. In **Native** mode, run `getprop ro.product.model` in **Dashboard → Shell** to check the model. These steps work without root access.
- **Check connectivity.** Open **Info → Network** for the connection type, service state and operator when available. On a dual-SIM phone, STF reports the network type of the SIM used for data.
- **Record a bug.** With [H.264 streaming](doc/android-h264-screen.md) on Android 5 or later, choose **Record screen** to [save a silent MP4](doc/android-h264-screen.md#recording). If the stream falls back to JPEG, you can still control the device.
- **Listen to media.** On Android 12 or later, click the speaker above the screen. The provider needs [`--device-audio`](doc/device-audio.md) and the [scrcpy-server JAR](doc/android-h264-screen.md#providing-the-jar), even for JPEG. In a standalone window, the context menu offers **Play sound** and **Record screen**.
- **Reach a development server.** In **Advanced → Port Forwarding**, map a port on the phone to a host and port the provider can reach.

### Remote ADB

If you can reach the provider port, copy the `adb connect` command from **Dashboard → Remote debug**. See the [Android and ADB demo](https://devicefarmer.github.io/).

The [ADB gateway](doc/adb-gateway.md) lets you connect over HTTPS without direct access to provider ports. [Install stc](doc/adb-gateway.md#install-the-cli), create an STF access token and register your public ADB key in **Settings → Keys → ADB Keys**. Replace the example address with yours and choose a serial from the list.

```sh
stc auth login --server https://stf.example.org
stc adb list
stc adb connect DEVICE_SERIAL
```

The [stc CLI](https://github.com/DeviceFarmer/stc#connect-a-device) reserves a free phone and connects it to your local ADB. STF shows an **ADB** badge while the tunnel is open. **Ctrl+C** and the one-hour timeout close the tunnel but leave the phone reserved. Click **Stop Using** to release the phone and close any active tunnel.

To reach a server on your computer from the phone, use [`adb reverse`](doc/adb-gateway.md#how-a-tunnel-works). This requires an STF 3.13.0 or newer provider running on the same host as its ADB server. The default Compose and Helm deployments run ADB separately, so reverse forwarding is unavailable there.

### iOS devices on macOS

On a Mac, [`stf local`](#running) lists booted iOS simulators and USB iPhones alongside Android devices. This experimental feature runs on the Mac itself, outside Docker. Pass `--no-ios` to disable it.

1. Install Xcode and its command line tools. Boot any simulators you want to use.
2. For a USB iPhone, install Python 3 on the Mac. Use iOS 17 or later, enable Developer Mode, unlock the phone and trust the Mac. Open the device in Xcode to mount its developer disk image.
3. Start `stf local`. Restart it to discover devices you connect or boot later.

STF uses `simctl` for simulators and CoreDevice for iPhones. USB iPhones on macOS work without WDA. On first use, STF builds a Swift helper for simulator input and sets up [pymobiledevice3](https://github.com/doronz88/pymobiledevice3) for iPhone input and logs as needed. Both live in `~/.stf-ios-mac`.

On both [simulators and iPhones](doc/mac-ios-media/device-list.png), you can [tap, long press, swipe and type](doc/mac-ios-media/ios-control.png), use Home and Lock, install apps and reboot. Rotate the device to test [landscape layouts](doc/mac-ios-media/ios-landscape.png) or open [**Logs**](doc/mac-ios-media/ios-logs.png) to see the unified log with process names in the **Tag** column. Simulators also support shutdown and the [element inspector](#element-inspector).

### iPhones on Linux

The experimental [Linux USB provider](doc/ios-provider.md) requires WebDriverAgent signed on a Mac. Follow the [setup guide](docker/ios/README.md) to pair a phone and sign WDA. You can [install a signed IPA](doc/ios-media/README.md#signed-ipa-installation) and [renew WDA remotely](doc/ios-provider.md#remote-wda-renewal) while the phone stays on the Linux host.

On both Linux and macOS, STF shows and controls the active screen of a foldable iPhone.

### Element inspector

Open **Inspector**, enable **Select element** and click an element on the live screen. STF highlights it in the UI tree without sending a tap to the device. Filter the tree, check how many elements each [Appium](https://appium.io/) locator matches and copy a locator for your test.

- [Android](doc/mac-ios-media/android-inspector.png) uses `uiautomator dump` and needs no extra setup. It supports `id` and `-android uiautomator` locators.
- [iOS simulators](doc/mac-ios-media/ios-inspector.png) support `-ios predicate string` and `-ios class chain` with Appium and the XCUITest driver. Physical iPhones do not support inspection.
- Both support `accessibility id`, `xpath` and `class name`.

For simulator inspection, install Appium and its driver on the Mac.

```sh
npm install -g appium
appium driver install xcuitest
```

Set `STF_IOS_APPIUM` to the Appium executable if it is outside your `PATH`. STF starts Appium on first inspection and stops it with the device. The first capture can take a few minutes while WDA builds and starts.

### Booking and automation

- **Manage access.** Set [groups and booking quotas (PDF)](doc/GroupFeature.pdf). Open **Settings → Usage** for [session history and totals](doc/API.md#usage-history). Administrators can use the wrench on a device card to [put it in maintenance](doc/device-states.md#maintenance-maintenance). Only administrators can then use it, and only manually.
- **Run a test.** [Reserve a device by API](doc/API.md#post-userdevices) and release it in cleanup, or let the [coordinator](doc/coordinator.md) manage leases for an external Appium Grid. An automation reservation lets group members [watch the test](doc/automation-viewer.md) without taking control.
- **Script interactions.** Use the REST API to [take screenshots](doc/API.md#get-userdevicesserialscreenshot), [send input](doc/API.md#post-userdevicesserialinput) or [read the UI tree](doc/API.md#get-userdevicesserialuitree). Input support varies by platform. The UI tree is available on Android and iOS simulators.
- **Connect an AI agent.** Follow the [MCP guide](doc/ai-agents.md) to use `mobile-mcp` over the Android ADB tunnel or `appium-mcp` with coordinator leases on Android and iOS.

## Documentation

- **Device access** · [Device states](doc/device-states.md#states-in-the-device-list) · [Groups and booking quotas (PDF)](doc/GroupFeature.pdf)
- **Android** · [ADB gateway](doc/adb-gateway.md) · [H.264 streaming and recording](doc/android-h264-screen.md) · [Device audio](doc/device-audio.md)
- **iOS** · [iPhones and simulators on macOS](#ios-devices-on-macos) · [iPhones on Linux](docker/ios/README.md) · [WebDriverAgent renewal](tools/wda-renewal/README.md)
- **Automation** · [REST API](doc/API.md) · [Appium coordinator](doc/coordinator.md) · [Watching a test](doc/automation-viewer.md#watching-a-session) · [AI agents and MCP](doc/ai-agents.md)
- **Farm operations** · [Docker Compose](docker/compose/README.md) · [Kubernetes with Helm](kubernetes/helm/README.md) · [Prometheus metrics](doc/METRICS.md)

## Resources

These estimates cover one Linux host running the [prebuilt Compose services](docker/compose/README.md), including RethinkDB and a USB provider. The project has no benchmarked hardware minimum.

| Suggested starting point | vCPUs | RAM | Free disk space |
| --- | ---: | ---: | ---: |
| Minimum for a trial with one physical Android phone | 2 | 6 GiB | 20 GiB |
| Recommended for a small shared Android farm | 4 | 8 GiB | 40 GiB on SSD |

[Compose](docker-compose.yaml) sets a 2048 MB cache for RethinkDB. Leave room for the OS, containers and device workers. Check CPU and memory with `docker stats` while streaming as many screens as you expect to use at once. Allow extra capacity for emulators, builds, Appium and retained recordings.

For Kubernetes, the [default Helm chart](kubernetes/helm/values.yaml) requests 425m CPU and 1824 MiB of memory for the core services, proxy and bundled database after migration, plus a 5 GiB database volume. Each [Android provider](kubernetes/helm/README.md#usb-providers) adds 50m CPU and 256 MiB of memory by default, including its ADB server. Budget separately for the cluster, images, logs and device workload.

## Deployment

- [Docker Compose](docker/compose/README.md#production-settings) covers HTTPS, authentication, persistent keys and remote providers. Set `STF_PUBLIC_IP` to an address the browser can reach.
- The [Helm chart](kubernetes/helm/README.md) requires Kubernetes 1.27+ and Helm 3+. Enable [USB providers](kubernetes/helm/README.md#usb-providers), the [Appium coordinator](kubernetes/helm/README.md#appium-coordinator) and the [ADB gateway](kubernetes/helm/README.md#adb-gateway) as needed.
- For existing [systemd deployments](doc/DEPLOYMENT.md), see the [Compose migration notes](docker/compose/README.md#migrating-from-the-systemd-units).
- For [Android devices connected over the network](doc/DEPLOYMENT.md#devices-connected-over-the-network), use your own ADB keys and restrict network access to the provider host. Disabling Wi-Fi on the phone can disconnect it from STF.
- Use powered USB hubs that can deliver data and charge all connected phones at once. If several devices drop offline together, check the shared hub and the host controller's capacity.

<details>
<summary>Build a custom Docker image</summary>

The [Dockerfile](Dockerfile) targets `linux/amd64` and `linux/arm64`. The bundled AAB-to-APK tool requires amd64. Build with BuildKit and check that the image prints the STF CLI help.

```sh
docker build -t stf:local .
docker run --rm stf:local
```

Set `STF_IMAGE=stf:local` in the Compose `.env` to run the services from that image. For a private npm registry, add `--secret id=npmrc,src="$HOME/.npmrc"` to the build command.
BuildKit mounts the file only during npm steps. Host variables such as `${NPM_TOKEN}` in the file are not forwarded. After changing credentials, rebuild the cached stages.

```sh
docker buildx build --no-cache-filter dependencies,production-dependencies,build \
  --secret id=npmrc,src="$HOME/.npmrc" --load -t stf:local .
```

To refresh the Ubuntu packages, pass `--no-cache-filter runtime-base` to `docker buildx build`.

STF runs as an unprivileged user with read-only application files. Compile native modules in a build stage and use Node.js for [health checks](docker-compose.yaml).

</details>

### Upgrading

Read the [release notes](CHANGELOG.md) and back up RethinkDB before upgrading. Compose now uses RethinkDB 2.4.4. If you still run 2.3, [copy the data before conversion](doc/DEPLOYMENT.md#upgrading-from-rethinkdb-23).

- Run [`stf migrate`](doc/DEPLOYMENT.md#upgrading-to-a-version-with-device-usage-history) before starting the new services. Compose and [Helm](kubernetes/helm/README.md#database-migration-and-upgrades) run the migration for you.
- Use STF 3.13.0 or later with the current Compose file and chart. For a rolling upgrade, update processors first, then all providers, then the ADB gateway.
- Installing apps from a URL requires authentication. In custom deployments, pass [`--api-url`](doc/DEPLOYMENT.md#stf-storage-tempservice) to `storage-temp` or `storage-s3`. Compose, Helm and `stf local` set it for you.

### Security

Keep RethinkDB, ZeroMQ, provider ports and USB ADB servers on a [private network](kubernetes/helm/README.md#network-isolation). HTTPS at the proxy only protects traffic to that proxy. Before sharing a farm, configure [authentication](doc/DEPLOYMENT.md#stf-authservice), TLS and [your own persistent ADB keys](docker/compose/README.md#production-settings).

- **User sign-in.** For OpenID Connect, use [`stf auth-oauth2`](doc/DEPLOYMENT.md#option-b-oauth-20). The old OpenID 2.0 login is deprecated. For Microsoft Entra ID, see the [SAML settings](doc/DEPLOYMENT.md#option-d-saml-20).
- **CI jobs.** Configure [trusted issuers](doc/trusted-issuers.md) to let GitHub Actions or GitLab CI call the API with short-lived OIDC ID tokens. Each token maps to an existing non-admin STF user.

For HTTPS, proxy the Android screen WebSocket over WSS on the same host as STF. Set the provider's [`--screen-access-origin`](doc/DEPLOYMENT.md#screen-access) to the exact public origin, such as `https://stf.example.org`. Set `--screen-access-api-url` to an STF API address reachable from the provider.

Use dedicated test devices and accounts. On Android, [`--cleanup-restore-settings`](doc/DEPLOYMENT.md#stf-providerservice) restores selected settings such as font size and display density on release. Other settings, files and signed-in accounts can remain accessible to the next user.

## Project structure

```text
stf/                         # Selected paths
├── bin/stf                  # Entry point for the stf command
├── lib/                     # Server source code
│   ├── cli/                 # Commands and options for each process
│   ├── units/               # Providers, device workers, API and other services
│   ├── db/                  # Database setup and queries
│   └── wire/                # Messages exchanged by services
├── res/app/src/             # Web UI
├── tools/                   # iOS runtimes and WebDriverAgent renewal
├── build.mts                # Compilation, translations and checks
├── test/                    # Backend and integration tests
├── docker-compose.yaml      # Services for a single host
├── kubernetes/helm/         # Kubernetes chart and deployment guide
└── doc/                     # Platform guides, API reference and examples
```

## Stack and tools

STF routes commands from the web UI to device workers using ZeroMQ and Protocol Buffers. RethinkDB stores users, groups, devices and reservations.

| Tool | Role in STF |
| --- | --- |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/nodejs/nodejs-original.svg" width="18" height="18" alt=""></sub>&nbsp;Node.js | Runs the API, providers and other [STF services](docker/compose/README.md). |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/typescript/typescript-original.svg" width="18" height="18" alt=""></sub>&nbsp;TypeScript | Defines the CLI, service logic and types shared across units. |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/react/react-original.svg" width="18" height="18" alt=""></sub>&nbsp;React | Renders the device list and control panel. WebSockets carry screen frames and input. |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/android/android-original.svg" width="18" height="18" alt=""></sub>&nbsp;Android SDK | Android Debug Bridge (ADB) discovers devices and runs commands on them. |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/xcode/xcode-original.svg" width="18" height="18" alt=""></sub>&nbsp;Xcode | Provides the tools to control iOS devices on macOS and sign WebDriverAgent (WDA) for Linux providers. |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/docker/docker-original.svg" width="18" height="18" alt=""></sub>&nbsp;Docker Compose | Starts the services on a [single host](docker/compose/README.md). |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/kubernetes/kubernetes-original.svg" width="18" height="18" alt=""></sub>&nbsp;Kubernetes | Runs the farm with the [Helm chart](kubernetes/helm/README.md). |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/prometheus/prometheus-original.svg" width="18" height="18" alt=""></sub>&nbsp;Prometheus | Collects [metrics](doc/METRICS.md) on availability, Android battery health, providers and groups. |

## Development

### Requirements

For development, use npm and the **Node.js version in [.nvmrc](.nvmrc)** to match CI. With nvm, run `nvm install` and `nvm use` from the repository root. The [package](package.json) declares Node.js 22.18.0 as its minimum. Some [development dependencies](package-lock.json) require a newer release.

Native installations also need ADB, RethinkDB, GraphicsMagick, ZeroMQ, Protocol Buffers and a C++ toolchain. See the [Ubuntu build dependencies](Dockerfile).

On macOS, install the Xcode command line tools, Android SDK Platform-Tools and the following Homebrew packages.

```sh
brew install rethinkdb graphicsmagick zeromq protobuf yasm nasm pkg-config cmake ninja
```

### Running

Start `rethinkdb` in a separate terminal in the directory where you want to keep `rethinkdb_data`. From the repository root, install the locked dependencies and launch STF.

```sh
npm ci
npm run local
```

`npm run local` compiles TypeScript and translations, migrates the database and starts STF with mock sign-in. Open <http://localhost:7100> after the UI builds. To try STF from another computer on an isolated network, start it with `npm run local -- --public-ip HOST_IP` and open `http://HOST_IP:7100` using that same address.

After updating the checkout, rerun `npm ci`. If `res/build` exists, run `npm run build` before restarting so STF serves the updated UI.

To use the published package with the same native dependencies, run `npm install -g @devicefarmer/stf` followed by `stf local`.

To try the [ADB gateway locally](doc/adb-gateway.md#run-the-gateway-with-stf-local), run `stf local --adb-gateway`. On macOS, connect your [iOS devices](#ios-devices-on-macos) before starting STF.

<details>
<summary>Administrator and root group settings</summary>

A new native installation defaults to the `Common` group and the `administrator` account with email `administrator@fakedomain.com`. Set `STF_ROOT_GROUP_NAME`, `STF_ADMIN_NAME` and `STF_ADMIN_EMAIL` before the first migration to override these defaults.

Changing the administrator's email **removes the old account and its access tokens**. Choose an address that has no STF account. STF rejects changes to the name alone.

Stop STF, keep RethinkDB running and back up the database. Set the new values and run `stf migrate` for a global install. From a fresh checkout, compile the CLI and run the migration separately.

```sh
npm ci
node build.mts compile
./bin/stf migrate
```

Check the migration logs before restarting. `npm run local` also runs migrations on startup.

</details>

## Troubleshooting

### A device that was previously connected no longer shows up in the list

**Android.** Run `docker compose exec adb adb devices -l` for Compose or `adb devices -l` on a native provider host.

- **Unauthorized** — unlock the phone and accept the USB debugging prompt.
- **Missing** — check USB debugging, power and the data cable. If several phones disappear together, check their shared hub and USB controller.
- **Listed as `device`** — check the provider logs (`docker compose logs provider` for Compose) and the [device state guide](doc/device-states.md).

If ADB reports the phone but STF missed a reconnect, the [Android provider](doc/DEPLOYMENT.md#stf-providerservice) refreshes a silent device list after about a minute. Check the provider's ADB server if the list stays stale.

**iPhone.** On macOS, unlock the phone, check it in Xcode and restart [`stf local`](#ios-devices-on-macos). On Linux, check [device health](doc/device-states.md#ios-devices), [pairing and WDA signing](doc/ios-provider.md#health-signing-and-recovery).

### A device stays busy after a disconnect

With [`--auto-restore-owner`](doc/device-states.md#device-fields), STF can hold a disconnected device for its previous user for up to two minutes. If you see **Stop Using** in the disconnect dialog, click it to release the device early.

If an Appium session failed to start and the coordinator still holds the device, follow the [operator recovery procedure](doc/coordinator.md#release-a-device-after-an-unresolved-session).

### Why is the screen black in some apps?

On Android 12 and later, windows protected by `FLAG_SECURE` appear black in STF. This is common on login, payment and video screens. Android 11 and older may still show them. If you own the app, you can disable the flag in a test build.

### The device works but shows a generic thumbnail

The model may be missing from the [device database](https://github.com/DeviceFarmer/stf-device-db). You can still use the phone.

### Remote debugging disconnects

When the same ADB server sees a phone over both USB and TCP, limit the local provider to its USB serial with `npm run local -- SERIAL`. If your IDE restarts ADB, reconnect the remote device.

<details>
<summary>Remove STFService from an Android phone</summary>

Disconnect the phone from the farm and attach it to a computer with ADB. Run `adb devices` to identify the phone, then `adb -s SERIAL uninstall jp.co.cyberagent.stf` using its serial number.
Review any test apps and accounts separately.

</details>

## Contributing

[Contributors on GitHub](https://github.com/DeviceFarmer/stf/graphs/contributors) · [Contribution guide](CONTRIBUTING.md)

Create a branch from `master` for each change. When [reporting a bug](https://github.com/DeviceFarmer/stf/issues), include your STF version, platform and steps to reproduce it.

### Testing

Run `npm test` for lint, the CLI check and unit tests. Run `npm run test:component` separately for UI components. See [testing](TESTING.md) and [CI](doc/ci.md) for the emulator suite and instructions for debugging failures.

### Translating

Translate in [Transifex](https://explore.transifex.com/devicefarmer/stf-main/). The [GitHub integration](transifex.yml) syncs the catalogs. See [translation files and credits](doc/TRANSLATING.md).

- After changing UI strings, run `node build.mts translate-extract` and commit the updated [stf.pot](res/common/lang/po/stf.pot). Run `node build.mts translate-compile` to rebuild local catalogs.
- After merging translations, run `node build.mts translate-contributors` to refresh the credits.
- For a manual sync, maintainers can run `node build.mts translate` with the Transifex CLI and `TX_TOKEN`. This extracts and pushes the source strings, overwrites local translations with the latest catalogs, compiles them and updates the credits.
- To add a language, register its Transifex code in [langs.json](res/common/lang/langs.json) and download its catalog with `tx pull -l <lang>`.

## Support

You can support ongoing STF maintenance through [GitHub Sponsors](https://github.com/sponsors/koral--).

## History

STF began as OpenSTF at CyberAgent. Older installations should replace `openstf/stf` with `devicefarmer/stf` on Docker Hub and `stf` with `@devicefarmer/stf` on npm.

DeviceFarmer is part of [OW2](https://projects.ow2.org/view/devicefarmer/). See [project history and sponsors](doc/CREDITS.md).

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution and [browser icon licensing exceptions](res/common/browser-icons/README.md).

Copyright © 2017 The OpenSTF Project. All Rights Reserved.
