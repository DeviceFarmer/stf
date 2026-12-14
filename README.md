# <img src="res/common/logo/exports/STF-128.png" width="48" alt="STF"> Smartphone Test Farm

[![CI](https://github.com/DeviceFarmer/stf/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/DeviceFarmer/stf/actions/workflows/ci.yml)
[![Docker pulls](https://img.shields.io/docker/pulls/devicefarmer/stf.svg)](https://hub.docker.com/r/devicefarmer/stf/)
[![npm](https://img.shields.io/npm/v/@devicefarmer/stf)](https://www.npmjs.com/package/@devicefarmer/stf)

<details>
<summary><strong>Contents</strong></summary>

- [Destiny](#destiny)
- [Project structure](#project-structure)
- [Stack and tools](#stack-and-tools)
- [Quick start](#quick-start)
- [Using a device](#using-a-device)
- [Deployment](#deployment)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [History](#history)
- [License](#license)

</details>

## Destiny

Smartphone Test Farm (STF) lets developers and testers share real devices through a web browser. Pick a phone, install your app and reproduce a bug on the live screen. You can also connect Android Studio to a remote device or watch an Appium test while it runs.

**Already have a farm?** Sign in at your team's STF URL and click **Use** next to an **Available** device. When you're done, sign out of your test accounts and click **Stop Using** to release the phone. [What stays on a shared device?](#security)

| I want to… | Start here |
| --- | --- |
| Use a shared phone | [Device controls](#using-a-device) · [Device states](doc/device-states.md#states-in-the-device-list) · [Troubleshooting](#troubleshooting) |
| Try STF locally | [First Android device](#quick-start) · [Emulator or Docker Desktop](https://devicefarmer.github.io/quick-start/) |
| Debug an app from my IDE | [Connect with stc](https://github.com/DeviceFarmer/stc#connect-a-device) · [Set up the ADB gateway](doc/adb-gateway.md) |
| Add an iPhone | [Set up iOS on Linux](docker/ios/README.md) · [iOS capabilities and limits](doc/ios-provider.md) |
| Run automated tests | [REST API](doc/API.md) · [Appium coordinator](doc/coordinator.md) · [Watch a session](doc/automation-viewer.md) |
| Deploy STF for a team | [Docker Compose](docker/compose/README.md) · [Kubernetes with Helm](kubernetes/helm/README.md) |
| Work on STF | [Run from source](#development) · [Run tests](#testing) · [Translate the UI](#translating) |

[![Sending a shake event from the STF dashboard to a test app on an iPhone 13 Pro](doc/ios-media/iphone-shake.gif)](doc/ios-media/README.md#shake)

*Clicking **Shake phone** in STF increments the counter on a physical iPhone.*

[Android and ADB demo](https://devicefarmer.github.io/) · [iPhone controls](doc/ios-media/README.md) · [Appium recordings](doc/automation-media/README.md)

## Project structure

<details>
<summary>Where to find the services, web UI and deployment files</summary>

```text
stf/                         # Selected paths
├── bin/stf                  # Entry point for the stf command
├── lib/                     # Server source code
│   ├── cli/                 # Commands and options for each process
│   ├── units/               # Providers, device workers, API and other services
│   ├── db/                  # Database setup and queries
│   └── wire/                # Messages exchanged by services
├── res/app/src/             # Web UI
├── build.mts                # Compilation, translations and checks
├── test/                    # Backend and integration tests
├── docker-compose.yaml      # Services for a single host
├── kubernetes/helm/         # Kubernetes chart and deployment guide
└── doc/                     # Platform guides, API reference and examples
```

</details>

## Stack and tools

<details>
<summary>How the parts of a farm work together</summary>

| Tool | Role in STF |
| --- | --- |
| Node.js and TypeScript | Run the API, device providers and other [STF services](docker/compose/README.md). |
| React and WebSocket | Show the device list, stream screens and send input to the selected device. |
| ZeroMQ and Protocol Buffers | Route commands and events between services and device workers. |
| RethinkDB | Store devices, users, groups and reservations. |
| Android Debug Bridge (ADB) | Discover Android devices and run commands on them. |
| WebDriverAgent (WDA) | Control iPhones connected to a Linux host. |

</details>

## Quick start

Use a Linux host with Docker Engine, Compose v2, Git and OpenSSL. Connect an Android phone over USB with **USB debugging** enabled. For emulators and network devices, [enable remote devices](docker/compose/README.md#emulators-and-network-devices).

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

- **Android.** Install an APK, inspect logs or run `getprop ro.product.model` in **Shell** without root access. See [H.264 streaming and JPEG fallback](doc/android-h264-screen.md) and the [Android versions tested in CI](.github/android-matrix.json).
- **iPhone (experimental).** Use Xcode on a Mac to sign WebDriverAgent (WDA). The [Linux provider](doc/ios-provider.md) runs the session and can install a signed IPA. Check [device health](doc/device-states.md#ios-devices) if the screen or controls are unavailable.
- **Remote ADB.** Copy the `adb connect` command from **Dashboard → Remote debug** if the provider port is reachable. On farms with the [ADB gateway](doc/adb-gateway.md#install-the-cli), create an STF access token, register your public ADB key and use [stc](https://github.com/DeviceFarmer/stc) over HTTPS. Closing the tunnel leaves the reservation in place. Click **Stop Using** to release it.
- **Shared devices.** [Groups and bookings (PDF)](doc/GroupFeature.pdf) control who can use which devices and when. Administrators can assign devices to teams and set booking quotas.
- **Automation.** [Reserve a device by API](doc/API.md#post-userdevices) and release it in test cleanup, or let the [coordinator](doc/coordinator.md) manage leases for an external Appium Grid. Group members can [watch automated sessions](doc/automation-viewer.md) without taking control.

## Deployment

- [Docker Compose](docker/compose/README.md#production-settings) covers HTTPS, authentication, persistent keys and remote providers. Set `STF_PUBLIC_IP` to an address the browser can reach.
- The [Helm chart](kubernetes/helm/README.md) starts without USB providers. Enable [USB providers](kubernetes/helm/README.md#usb-providers) and review the [upgrade procedure](kubernetes/helm/README.md#database-migration-and-upgrades) before changing images.
- For existing [systemd deployments](doc/DEPLOYMENT.md), see the [Compose migration notes](docker/compose/README.md#migrating-from-the-systemd-units).
- Monitor device availability, providers and groups with [Prometheus metrics](doc/METRICS.md).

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

STF runs as an unprivileged user with read-only application files. Compile native modules in a build stage and use Node.js for [health checks](docker-compose.yaml).

</details>

### Security

STF assumes a trusted network between services. Restrict access to internal ports and USB hosts. Before sharing a farm, configure [authentication](doc/DEPLOYMENT.md#stf-authservice), TLS and persistent ADB keys.

Use dedicated test devices and test accounts. Releasing a device can leave apps, files and signed-in accounts available to the next user.

## Development

### Requirements

Use [Node.js **22.18.0 or later**](package.json) and npm. CI uses the version in [.nvmrc](.nvmrc). Native installations also need ADB, RethinkDB, GraphicsMagick, ZeroMQ, Protocol Buffers and a C++ toolchain. See the [Ubuntu build dependencies](Dockerfile).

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

`npm run local` compiles TypeScript and translations, migrates the database and starts STF with mock sign-in. Open <http://localhost:7100> after the UI builds. Rerun both commands when you update the checkout.

To use the published package with the same native dependencies, run `npm install -g @devicefarmer/stf` followed by `stf local`.

<details>
<summary>Administrator and root group settings</summary>

A new database defaults to the `Common` group and the `administrator` account with email `administrator@fakedomain.com`. Set `STF_ROOT_GROUP_NAME`, `STF_ADMIN_NAME` and `STF_ADMIN_EMAIL` before the first migration to choose different values for a native installation.

Changing the administrator's email **removes the old account and its access tokens**. Choose an address that has no STF account. STF rejects changes to the name alone.

Stop STF, keep RethinkDB running and back up the database. Set the new values and run `./bin/stf migrate` from the compiled checkout (`stf migrate` for a global install). Check the migration logs before restarting.

</details>

## Troubleshooting

### A device that was previously connected no longer shows up in the list

**Android.** Run `docker compose exec adb adb devices -l` for Compose or `adb devices -l` on a native provider host.

- **Unauthorized** — unlock the phone and accept the USB debugging prompt.
- **Missing** — check USB debugging, power and the data cable. If several phones disappear together, check their shared hub and USB controller.
- **Listed as `device`** — check the provider logs (`docker compose logs provider` for Compose) and the [device state guide](doc/device-states.md).

**iPhone.** Check [pairing, WDA signing and recovery](doc/ios-provider.md#health-signing-and-recovery).

### Remote debugging disconnects

When the same ADB server sees a phone over both USB and TCP, limit the local provider to its USB serial with `npm run local -- SERIAL`. If your IDE restarts ADB, reconnect the remote device.

<details>
<summary>Remove STFService from an Android phone</summary>

Disconnect the phone from the farm and attach it to a computer with ADB. Run `adb devices` to identify the phone, then `adb -s SERIAL uninstall jp.co.cyberagent.stf` using its serial number.
Review any test apps and accounts separately.

</details>

## Contributing

Branch from `master` and follow the [contribution guide](CONTRIBUTING.md). When [reporting a bug](https://github.com/DeviceFarmer/stf/issues), include your STF version, platform and steps to reproduce it.

### Testing

Run `npm test` for lint, the CLI check and unit tests. Run `npm run test:component` separately for UI components. See [testing](TESTING.md) and [CI](doc/ci.md) for the emulator suite and instructions for debugging failures.

### Translating

Translate in [Transifex](https://explore.transifex.com/devicefarmer/stf-main/). The [GitHub integration](transifex.yml) syncs the catalogs. See [translation files and credits](doc/TRANSLATING.md).

- After changing UI strings, run `node build.mts translate-extract` and commit the updated [stf.pot](res/common/lang/po/stf.pot). Run `node build.mts translate-compile` to rebuild local catalogs.
- After merging translations, run `node build.mts translate-contributors` to refresh the credits.
- For a manual sync, maintainers can run `node build.mts translate` with the Transifex CLI and `TX_TOKEN`. This extracts and pushes the source strings, overwrites local translations with the latest catalogs, compiles them and updates the credits.
- To add a language, register its Transifex code in [langs.json](res/common/lang/langs.json) and download its catalog with `tx pull -l <lang>`.

## History

STF began as OpenSTF at CyberAgent. Older installations should replace `openstf/stf` with `devicefarmer/stf` on Docker Hub and `stf` with `@devicefarmer/stf` on npm.

Thank you to our [contributors](https://github.com/DeviceFarmer/stf/graphs/contributors) and [sponsors](doc/CREDITS.md). DeviceFarmer is part of [OW2](https://projects.ow2.org/view/devicefarmer/).

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution and [browser icon licensing exceptions](res/common/browser-icons/README.md).

Copyright © 2017 The OpenSTF Project. All Rights Reserved.
