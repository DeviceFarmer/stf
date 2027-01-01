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
    <a href="doc/getting-started/quick-start.md">Quick start</a> ·
    <a href="doc/README.md">Documentation</a> ·
    <a href="#features">Features</a> ·
    <a href="#deployment">Deployment</a> ·
    <a href="doc/API.md">REST API</a> ·
    <a href="https://github.com/DeviceFarmer/stc">stc CLI</a> ·
    <a href="#contributing">Contributing</a>
  </sub>
</p>

<a name="destiny"></a>**Smartphone Test Farm (STF)** lets teams share Android devices, iPhones and iPads from a web browser. You host the farm and keep the devices in your lab. Developers and testers can reserve a device, install an app and control it remotely. STF also works with Android emulators and iOS simulators.

When a bug appears only on a particular Android model, a tester can reproduce it in the browser. A developer can then connect Android Studio to the same phone to debug the app.

STF also serves as a shared device hub for [automated UI testing](doc/automation/testing.md) and [AI-assisted debugging](doc/ai-agents.md). If an Appium test fails, you can ask an AI agent to repeat the steps on the same device and inspect the screen.

<!-- The npm package omits doc/stf-demo.gif. Update the commit below when replacing the demo. -->
<p align="center">
  <img src="https://raw.githubusercontent.com/DeviceFarmer/stf/a7c6c0975bdd66e4548a13949d8433ab2c7f6769/doc/stf-demo.gif" width="100%" alt="A tester controls an iPhone and a Galaxy Z Fold4 in STF, installs an APK, inspects the screen and connects Codex CLI to the phone over ADB with stc.">
</p>

## Features

| Feature | What you can do |
| --- | --- |
| [Remote control](doc/getting-started/first-device.md) | Reserve a phone, interact with its live screen and release it for the next person. |
| [App testing](doc/user-guide/android.md#test-an-app) | Install an APK, try folded and unfolded layouts, inspect logs and take screenshots. |
| [iOS devices](doc/user-guide/ios.md) | Control an iPhone, iPad or iOS simulator and install apps. iOS support is experimental. |
| [Remote ADB](doc/user-guide/android.md#remote-adb) | Connect Android Studio or SDK tools directly over ADB, or use `stc` over HTTPS if the farm runs the [ADB gateway](doc/adb-gateway.md). |
| [Screen recording](doc/android-h264-screen.md#recording) | Save an Android session as a silent MP4 when streaming with H.264. |
| [Device audio](doc/device-audio.md) | Listen to media playing on supported Android devices. |
| [Element inspector](doc/user-guide/inspector.md) | Pick an element on Android or an iOS simulator and copy an Appium locator. |
| [Test automation](doc/automation/testing.md) | Reserve devices through the REST API or schedule Appium sessions with the coordinator. |
| [AI agents](doc/ai-agents.md) | Give an agent access to a device through ADB or Appium to reproduce a bug. |
| [Device management](doc/automation/testing.md#manage-access) | Share devices with groups, schedule bookings, review usage and mark phones for maintenance. |

## Documentation

- **New to STF?** [Start a local farm](doc/getting-started/quick-start.md) or [use a device on your team's farm](doc/getting-started/first-device.md).
- **Running tests?** [Reserve a device](doc/automation/testing.md#reserve-a-device-for-a-test), [watch an Android session](doc/automation-viewer.md) or [connect an AI agent](doc/ai-agents.md).
- **Missing a device?** Check its [status](doc/device-states.md) and follow the [troubleshooting guide](doc/troubleshooting/README.md).

[Browse all guides and API references](doc/README.md)

## Deployment

Run STF on a single Linux host with [Docker Compose](https://github.com/DeviceFarmer/stf/blob/master/docker/compose/README.md) or on Kubernetes with [Helm](https://github.com/DeviceFarmer/stf/blob/master/kubernetes/helm/README.md). See [deployment options](doc/deployment/README.md) for custom images and existing systemd installations.

STF assumes you trust everyone who can use the farm. The local quick start uses HTTP and mock sign-in. [Secure the farm](doc/administration/security.md) before sharing it. Use dedicated test accounts because a device can retain files and sign-ins between sessions.

## Requirements

These estimates cover one Linux host running Docker Compose with physical Android phones. Actual usage depends on the number of simultaneous sessions.

| Workload | vCPUs | RAM | Free disk space |
| --- | ---: | ---: | ---: |
| Trial with one phone | 2 | 6 GiB | 20 GiB |
| Small shared farm | 4 | 8 GiB | 40 GiB on SSD |

See [capacity planning](doc/getting-started/requirements.md) for Kubernetes resource requests and [development prerequisites](doc/development/local.md#prerequisites) for running from source.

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

| Tool | Role in STF |
| --- | --- |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/nodejs/nodejs-original.svg" width="18" height="18" alt=""></sub>&nbsp;Node.js | Runs the API, providers and other [STF services](https://github.com/DeviceFarmer/stf/blob/master/docker/compose/README.md). |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/typescript/typescript-original.svg" width="18" height="18" alt=""></sub>&nbsp;TypeScript | Defines the CLI, service logic and types shared across units. |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/react/react-original.svg" width="18" height="18" alt=""></sub>&nbsp;React | Renders the device list and control panel. WebSockets carry screen frames and input. |
| <sub><img src="https://avatars.githubusercontent.com/u/109777?s=64&amp;v=4" width="18" height="18" alt=""></sub>&nbsp;ZeroMQ | Carries commands to device workers and relays device events back to STF services. |
| <sub><img src="https://avatars.githubusercontent.com/u/26310541?s=64&amp;v=4" width="18" height="18" alt=""></sub>&nbsp;Protocol Buffers | Encodes [messages](lib/wire/wire.proto) such as touch events and app installation requests. |
| <sub><img src="https://avatars.githubusercontent.com/u/1229647?s=64&amp;v=4" width="18" height="18" alt=""></sub>&nbsp;RethinkDB | Stores user accounts, groups, devices and reservations. |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/android/android-original.svg" width="18" height="18" alt=""></sub>&nbsp;Android SDK | Android Debug Bridge (ADB) discovers devices and runs commands on them. |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/xcode/xcode-original.svg" width="18" height="18" alt=""></sub>&nbsp;Xcode | Provides the tools to control iOS devices on macOS and sign WebDriverAgent (WDA) for Linux providers. |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/docker/docker-original.svg" width="18" height="18" alt=""></sub>&nbsp;Docker Compose | Starts the services on a [single host](https://github.com/DeviceFarmer/stf/blob/master/docker/compose/README.md). |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/kubernetes/kubernetes-original.svg" width="18" height="18" alt=""></sub>&nbsp;Kubernetes | Runs the farm with the [Helm chart](https://github.com/DeviceFarmer/stf/blob/master/kubernetes/helm/README.md). |
| <sub><img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/prometheus/prometheus-original.svg" width="18" height="18" alt=""></sub>&nbsp;Prometheus | Collects [metrics](doc/METRICS.md) on availability, Android battery health, providers and groups. |

## Contributing

Start with the [contribution guide](CONTRIBUTING.md) to [run STF locally](doc/development/local.md), [test a change](TESTING.md) or [translate the UI](doc/TRANSLATING.md). When [reporting a bug](https://github.com/DeviceFarmer/stf/issues), include your STF version, platform and steps to reproduce it.

**Missing a device image?** [Adapt an existing prompt](CONTRIBUTING.md#device-images) to illustrate your phone and add it to the catalogue.

## Support

[Support STF on GitHub Sponsors](https://github.com/sponsors/koral--) · [Contributors](https://github.com/DeviceFarmer/stf/graphs/contributors) · [Project history and credits](doc/CREDITS.md#history)

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution and [browser icon licensing exceptions](res/common/browser-icons/README.md).

Copyright © 2017 The OpenSTF Project. All Rights Reserved.
