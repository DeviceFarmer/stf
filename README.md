# <img src="res/common/logo/exports/devicefarmer-180.png" width="44" height="44" alt="DeviceFarmer"> Smartphone Test Farm

[![CI](https://github.com/DeviceFarmer/stf/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/DeviceFarmer/stf/actions/workflows/ci.yml)
[![Docker pulls](https://img.shields.io/docker/pulls/devicefarmer/stf.svg)](https://hub.docker.com/r/devicefarmer/stf/)
[![npm](https://img.shields.io/npm/v/@devicefarmer/stf)](https://www.npmjs.com/package/@devicefarmer/stf)

## Contents

[Destiny](#destiny) · [Project structure](#project-structure) · [Stack and tools](#stack-and-tools) · [Resources](#resources)<br>
[Quick start](#quick-start) · [Using a device](#using-a-device) · [Deployment](#deployment) · [Development](#development)<br>
[Troubleshooting](#troubleshooting) · [Contributing](#contributing) · [History](#history) · [License](#license)

## Destiny

Smartphone Test Farm (STF) lets developers and testers share real devices through a web browser. Pick a phone, install your app and reproduce a bug on the live screen. You can also connect Android Studio to a remote device or watch an Appium test while it runs.

**Already have a farm?** Sign in to STF, open **Devices** and search for `state:available`. Click **Use** to control a phone. When you're done, sign out of your [test accounts](#security) and click **Stop Using**.

| I want to… | Start here |
| --- | --- |
| Use a shared phone | [Device controls](#using-a-device) · [Device states](doc/device-states.md#states-in-the-device-list) · [Troubleshooting](#troubleshooting) |
| Try STF locally | [First Android device](#quick-start) · [Emulator or Docker Desktop](https://devicefarmer.github.io/quick-start/) |
| Debug an app from my IDE | [Connect with stc](https://github.com/DeviceFarmer/stc#connect-a-device) · [Set up the ADB gateway](doc/adb-gateway.md) |
| Add an iPhone | [Set up iOS on Linux](docker/ios/README.md) · [iOS capabilities and limits](doc/ios-provider.md) |
| Run automated tests | [REST API](doc/API.md) · [Appium coordinator](doc/coordinator.md) · [Watch a session](doc/automation-viewer.md) |
| Deploy STF for a team | [Docker Compose](docker/compose/README.md) · [Kubernetes with Helm](kubernetes/helm/README.md) |
| Work on STF | [Run from source](#development) · [Run tests](#testing) · [Translate the UI](#translating) |

[![Open an automated Galaxy A55, watch Appium scroll, take control and release the phone](doc/automation-media/android-walkthrough.gif)](doc/automation-media/README.md#android)

*Watch a test on a Galaxy A55 without interrupting it. When the test finishes, click **Use** to control the phone, then **Stop Using** to release it.*

[Android and ADB demo](https://devicefarmer.github.io/) · [iPhone controls](doc/ios-media/README.md) · [Appium recordings](doc/automation-media/README.md)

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
| <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/nodejs/nodejs-original.svg" width="18" height="18" align="absmiddle" alt="">&nbsp;Node.js | Runs the API, providers and other [STF services](docker/compose/README.md). |
| <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/typescript/typescript-original.svg" width="18" height="18" align="absmiddle" alt="">&nbsp;TypeScript | Defines the CLI, service logic and types shared across units. |
| <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/react/react-original.svg" width="18" height="18" align="absmiddle" alt="">&nbsp;React | Renders the device list and control panel. WebSockets carry screen frames and input. |
| <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/android/android-original.svg" width="18" height="18" align="absmiddle" alt="">&nbsp;Android SDK | Android Debug Bridge (ADB) discovers devices and runs commands on them. |
| <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/xcode/xcode-original.svg" width="18" height="18" align="absmiddle" alt="">&nbsp;Xcode | Builds and signs WebDriverAgent (WDA) so a Linux provider can control iPhones. |
| <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/docker/docker-original.svg" width="18" height="18" align="absmiddle" alt="">&nbsp;Docker Compose | Starts the services on a [single host](docker/compose/README.md). |
| <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/kubernetes/kubernetes-original.svg" width="18" height="18" align="absmiddle" alt="">&nbsp;Kubernetes | Runs the farm with the [Helm chart](kubernetes/helm/README.md). |
| <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/prometheus/prometheus-original.svg" width="18" height="18" align="absmiddle" alt="">&nbsp;Prometheus | Collects [metrics](doc/METRICS.md) on device availability, providers and groups. |

## Resources

These estimates cover one Linux host running the [prebuilt Compose services](docker/compose/README.md), including RethinkDB and a USB provider. The project has no benchmarked hardware minimum.

| Suggested starting point | vCPUs | RAM | Free disk space |
| --- | ---: | ---: | ---: |
| Minimum for a trial with one physical Android phone | 2 | 6 GiB | 20 GiB |
| Recommended for a small shared Android farm | 4 | 8 GiB | 40 GiB on SSD |

[Compose](docker-compose.yaml) sets a 2048 MB cache for RethinkDB. Leave room for the OS, containers and device workers. Check CPU and memory with `docker stats` while streaming as many screens as you expect to use at once. Allow extra capacity for emulators, builds, Appium and retained recordings.

For Kubernetes, the [default Helm chart](kubernetes/helm/values.yaml) requests 425m CPU and 1824 MiB of memory for the core services, proxy and bundled database after migration, plus a 5 GiB database volume. Each [Android provider](kubernetes/helm/README.md#usb-providers) adds 50m CPU and 256 MiB of memory by default, including its ADB server. Budget separately for the cluster, images, logs and device workload.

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

### Android

- **Control the screen.** Tap or drag on the live screen. On devices with multitouch support, hold **Alt** and drag to pinch or zoom. See [H.264 streaming and JPEG fallback](doc/android-h264-screen.md) and the [Android versions tested in CI](.github/android-matrix.json).
- **Test an app.** Drop an APK onto the phone screen to install it. Open **Logs**, **Screenshots** or **File Explorer** to investigate a problem. In **Native** mode, run `getprop ro.product.model` in **Dashboard → Shell** to check the model. These steps work without root access.
- **Reach a development server.** In **Advanced → Port Forwarding**, map a port on the phone to a host and port the provider can reach.

### Remote ADB

If you can reach the provider port, copy the `adb connect` command from **Dashboard → Remote debug**.

On farms with the [ADB gateway](doc/adb-gateway.md#install-the-cli), create an STF access token and register your public ADB key. The [stc CLI](https://github.com/DeviceFarmer/stc#connect-a-device) can reserve a free device and connect it to your local ADB over HTTPS. The **ADB** badge marks an active tunnel. The tunnel does not support `adb reverse`.

Closing the tunnel leaves the reservation in place. Click **Stop Using** to release the phone.

### iPhone (experimental)

Use Xcode on a Mac to sign WebDriverAgent (WDA). The [Linux provider](doc/ios-provider.md) runs the session and can install a signed IPA. Check [device health](doc/device-states.md#ios-devices) if the screen or controls are unavailable.

### Booking and automation

- [Groups and bookings (PDF)](doc/GroupFeature.pdf) control who can use which devices and when. Administrators can assign devices to teams and set booking quotas.
- [Reserve a device by API](doc/API.md#post-userdevices) and release it in test cleanup, or let the [coordinator](doc/coordinator.md) manage leases for an external Appium Grid. Group members can [watch automated sessions](doc/automation-viewer.md) without taking control.

## Deployment

- [Docker Compose](docker/compose/README.md#production-settings) covers HTTPS, authentication, persistent keys and remote providers. Set `STF_PUBLIC_IP` to an address the browser can reach.
- The [Helm chart](kubernetes/helm/README.md) starts without USB providers. Enable [USB providers](kubernetes/helm/README.md#usb-providers) and review the [upgrade procedure](kubernetes/helm/README.md#database-migration-and-upgrades) before changing images.
- For existing [systemd deployments](doc/DEPLOYMENT.md), see the [Compose migration notes](docker/compose/README.md#migrating-from-the-systemd-units).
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

### Security

Keep RethinkDB, ZeroMQ, provider ports and USB ADB servers on a [private network](kubernetes/helm/README.md#network-isolation). HTTPS at the proxy only protects traffic to that proxy. Before sharing a farm, configure [authentication](doc/DEPLOYMENT.md#stf-authservice), TLS and persistent ADB keys.

For HTTPS, proxy the Android screen WebSocket over WSS on the same host as STF. Set the provider's [`--screen-access-origin`](doc/DEPLOYMENT.md#screen-access) to the exact public origin, such as `https://stf.example.org`. Set `--screen-access-api-url` to an STF API address reachable from the provider.

Use dedicated test devices and test accounts. Releasing a device can leave apps, files and signed-in accounts available to the next user.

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

**iPhone.** Check [pairing, WDA signing and recovery](doc/ios-provider.md#health-signing-and-recovery).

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

## History

STF began as OpenSTF at CyberAgent. Older installations should replace `openstf/stf` with `devicefarmer/stf` on Docker Hub and `stf` with `@devicefarmer/stf` on npm.

DeviceFarmer is part of [OW2](https://projects.ow2.org/view/devicefarmer/). See [project history and sponsors](doc/CREDITS.md).

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution and [browser icon licensing exceptions](res/common/browser-icons/README.md).

Copyright © 2017 The OpenSTF Project. All Rights Reserved.
