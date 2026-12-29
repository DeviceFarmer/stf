<img src="https://raw.githubusercontent.com/DeviceFarmer/stf/master/res/common/logo/exports/STF-128.png" style="width:100px;height:100px;" alt="STF">

[![Build Status](https://travis-ci.org/DeviceFarmer/stf.svg?branch=master&status=created)](https://travis-ci.org/github/DeviceFarmer/stf)
[![Docker Pulls](https://img.shields.io/docker/pulls/devicefarmer/stf.svg)](https://hub.docker.com/r/devicefarmer/stf/)
[![npm](https://img.shields.io/npm/v/@devicefarmer/stf)](https://www.npmjs.com/package/@devicefarmer/stf)
[![GitHub Sponsors](https://img.shields.io/github/sponsors/koral--?style=flat&label=Sponsor)](https://github.com/sponsors/koral--)

**STF** (or Smartphone Test Farm) is a web application for debugging smartphones, smartwatches and other gadgets remotely, from the comfort of your browser.

## Overview

![Close-up of device shelf](https://raw.githubusercontent.com/DeviceFarmer/stf/master/doc/shelf_closeup_790x.jpg)

![Super short screencast showing usage](https://raw.githubusercontent.com/DeviceFarmer/stf/master/doc/7s_usage.gif)

## Contributors
Thank you to all the people who have already contributed to STF!
<a href = "https://github.com/devicefarmer/stf/graphs/contributors">
  <img src = "https://contrib.rocks/image?repo=devicefarmer/stf"/>
</a>

## Features

* OS support
  - Android
    * Supports versions 2.3.3 (SDK level 10) to 15 (SDK level 35)
    * Supports Wear 5.1 (but not 5.0 due to missing permissions)
    * Supports Fire OS, CyanogenMod, and other heavily Android based distributions
    * `root` is **not** required for any current functionality
  - Experimental iOS on a Linux USB host
    * Live screen, touch/text/Home, signed IPA installation, device health and iPhone controls
    * [Local Compose/native setup](docker/ios/README.md) and [provider behavior and limits](doc/ios-provider.md)
    * Requires a signed WebDriverAgent prepared with Xcode; no Mac runtime node is needed
  - Experimental iOS on a macOS host with `stf local`, listed next to your Android devices
    * Booted iOS simulators and USB-connected iPhones (iOS 17+); iPhones are driven through CoreDevice, without WebDriverAgent
    * Live screen, touch and long press, typing, Home and Lock, rotation, device logs, app installation and power controls
    * See [iOS devices on macOS](#ios-devices-on-macos) for requirements and setup
* Remote control any device from your browser
  - Real-time screen view
    * Refresh speed can reach 30-40 FPS depending on specs and Android version. See [minicap](https://github.com/devicefarmer/minicap) for more information.
    * Optional H.264 screen for Android 5.0+ in browsers with WebCodecs, falling back to JPEG: see [Android H.264 screen](doc/android-h264-screen.md)
    * Optional media sound of Android 12+ devices: see [Sound of Android devices](doc/device-audio.md)
    * Rotation support
  - Supports typing text from your own keyboard
    * Supports meta keys
    * Copy and paste support (although it can be a bit finicky on older devices, you may need to long-press and select paste manually)
    * May sometimes not work well with non-Latin languages unfortunately.
  - Multitouch support on touch screens via [minitouch](https://github.com/devicefarmer/minitouch), two finger pinch/rotate/zoom gesture support on regular screens by pressing `Alt` while dragging
  - Drag & drop installation and launching of `.apk` files
    * Launches main launcher activity if specified in the manifest
  - Reverse port forwarding via [minirev](https://github.com/devicefarmer/minirev)
    * Access your local server directly from the device, even if it's not on the same network
  - Open websites easily in any browser
    * Installed browsers are detected in real time and shown as selectable options
    * Default browser is detected automatically if selected by the user
  - Execute shell commands and see real-time output
  - Display and filter device logs
  - Inspect the UI hierarchy and copy Appium locators for any element, picked straight from the live screen (Android and iOS simulators). See [Element inspector](#element-inspector)
  - Use `adb connect` to connect to a remote device as if it was plugged in to your computer, regardless of [ADB](http://developer.android.com/tools/help/adb.html) mode and whether you're connected to the same network
    * [Configure the optional ADB gateway](doc/adb-gateway.md) for device reservations and ADB tunneling over HTTPS with the standalone `stc` CLI
    * [Use AI agents and MCP servers](doc/ai-agents.md) with farm devices
    * Run any `adb` command locally, including shell access
    * [Android Studio](http://developer.android.com/tools/studio/index.html) and other IDE support, debug your app while watching the device screen on your browser
    * Supports [Chrome remote debug tools](https://developer.chrome.com/devtools/docs/remote-debugging)
  - File Explorer to access device file system
  - Experimental VNC support (work in progress)
* Monitor your device inventory
  - See which devices are connected, offline/unavailable (indicating a weak USB connection), unauthorized or unplugged. See [device states](doc/device-states.md) for what each state means
  - See who's using a device
  - Search devices by phone number, IMEI, ICCID, Android version, operator, product name, group name and/or many other attributes with easy but powerful queries
  - Show a bright red screen with identifying information on a device you need to locate physically
  - Track battery level and health
  - Rudimentary Play Store account management
    * List, remove and add new accounts (adding may not work on all devices)
  - Display hardware specs
* Use the Booking & Partitioning systems
  - Overview
    * The partitioning system allow you `[administrator level]` to allocate distinct sets of devices to different projects or organizations (i.e. represented by user sets) for an unlimited period
    * The booking system allows you to reserve a set of devices for a set of users during a limited time (e.g. from 3:00 am to 4:00 am during 5 days)
    * What is common to the booking & partitioning systems is the concept of Group, that is, an association of devices, users and a specification of time
    * Report to [GroupFeature.pdf](doc/GroupFeature.pdf) for detailed documentation on how to use this feature
  - Monitor your group inventory
    * See which groups are active, ready or pending, as well as other group properties: name, identifier, owner, devices, users, class, duration, repetition, starting date, expiration date
    * Search groups by their property values
    * Contact by email the owners of the selected groups 
  - Manage your groups
    * Create a group by specifying its name, devices, users and schedule
    * Get ready your group in order it is scheduled by the system
    * Search groups by their property values
    * Remove your group or a selection of your groups
    * Contact by email the owners of the selected groups `[administrator level]`
* Manage the devices `[administrator level]`
  - Search the devices by their property values
  - Remove a  device or a selection of devices meeting a set of filters: present, booked, annotated, controlled
* Manage the users `[administrator level]`
  - Create a user by providing his name and his email
  - Search the users by their property values
  - Remove a user or a selection of users meeting a set of filters: group owner
  - Contact a user or a selection of users by email
  - Set the default groups quotas applicable to all users
  - Set the groups quotas applicable to a specific user
* Simple REST [API](doc/API.md)
* Prometheus [metrics](doc/METRICS.md)

## Status

STF is in continued, active development, but development is still largely funded by individual team members and their unpaid free time, leading to slow progress. While normal for many open source projects, STF is quite heavy on the hardware side, and is therefore somewhat of a money sink.

We're also actively working to expand the team, don't be afraid to ask if you're interested.

### Short term goals

Here are some things we are planning to address ASAP.

1. Performance
2. Properly expose the new VNC functionality in the UI
3. Properly reset user data between uses (Android 4.0+)
4. Automated scheduled restarts for devices

### Long term goals

1. Expand experimental iOS support (multi-touch, landscape on the Linux USB host, and inspecting physical iPhones)

## A quick note about security

As the product has evolved from an internal tool running in our internal network, we have made certain assumptions about the trustworthiness of our users. As such, there is little to no security or encryption between the different processes. Furthermore, devices do not get completely reset between uses, potentially leaving accounts logged in or exposing other sensitive data. This is not an issue for us, as all of our devices are test devices and are only used with test accounts, but it may be an issue for you if you plan on deploying STF to a multiuser environment. We welcome contributions in this area.

## Requirements

* [Node.js](https://nodejs.org/) up to 20.x **required** (some dependencies don't support newer versions)
* [ADB](http://developer.android.com/tools/help/adb.html) properly set up
* [RethinkDB](http://rethinkdb.com/) >= 2.2
* [CMake](https://cmake.org/) >= 3.9 (for [node-jpeg-turbo](https://github.com/julusian/node-jpeg-turbo#readme))
* [GraphicsMagick](http://www.graphicsmagick.org/) (for resizing screenshots)
* [ZeroMQ](http://zeromq.org/) libraries installed
* [Protocol Buffers](https://github.com/google/protobuf) libraries installed
* [yasm](http://yasm.tortall.net/) installed (for compiling embedded [libjpeg-turbo](https://github.com/devicefarmer/node-jpeg-turbo))
* [pkg-config](http://www.freedesktop.org/wiki/Software/pkg-config/) so that Node.js can find the libraries

Note that you need these dependencies even if you've installed STF directly from [NPM](https://www.npmjs.com/), because they can't be included in the package.

On Mac OS, you can use [homebrew](http://brew.sh/) to install most of the dependencies:

```bash
brew install rethinkdb graphicsmagick zeromq protobuf yasm pkg-config cmake
```

On Windows you're on your own. In theory you might be able to get STF installed via [Cygwin](https://www.cygwin.com/) or similar, but we've never tried. In principle we will not provide any Windows installation support, but please do send a documentation pull request if you figure out what to do.

We also provide a [Docker](http://docker.com/) container in the [Docker Hub](https://hub.docker.com/) as [devicefarmer/stf](https://hub.docker.com/r/devicefarmer/stf). You can use our [Dockerfile](Dockerfile) as guidance if you'd prefer to do the installation yourself.
The [docker-compose.yaml](docker-compose.yaml) runs STF units as separate services. See the [Compose setup guide](docker/compose/README.md) for configuration and startup instructions.
For Kubernetes, see the [Helm deployment guide](kubernetes/helm/README.md).
For automated device reservations, see the [STF coordinator guide](doc/coordinator.md).

You should now be ready to [build](#building) or [run](#running) STF.

Note that while Mac OS can be used for development, it doesn't provide a very reliable experience in production due to (presumed) bugs in ADB's Mac OS implementation. We use [CoreOS](https://coreos.com/) but any Linux or BSD distribution should do fine.

## Installation

As mentioned earlier, you must have all of the [requirements](#requirements) installed first. Then you can simply install via NPM:

```bash
npm install -g @devicefarmer/stf
```

Now you're ready to [run](#running). For development, though, you should [build](#building) instead.

## Building

To build a container from this checkout, use Docker with BuildKit:

```bash
docker build -t stf:local .
docker run --rm stf:local
```

The Dockerfile supports `linux/amd64` and `linux/arm64`. Build tools stay in separate stages. The runtime contains Node.js, production dependencies, GraphicsMagick and a headless Java runtime. STF runs as an unprivileged user with read-only access to the application files in `/app`. Dependency installation is cached independently of application sources. It runs `npm ci`, so the image gets the versions recorded in `package-lock.json`; a source tree without that file falls back to `npm install`. The bundled AAB-to-APK tool requires amd64.

For custom health checks inside STF containers, replace `wget` with a Node.js probe like the one in [Docker Compose](docker-compose.yaml). Derived images that use `npm` or compile native modules should do so in a build stage and copy the resulting files into the runtime image. To refresh Ubuntu packages in a local build, pass `--no-cache-filter runtime-base` to `docker buildx build`.

To use a custom npm registry or credentials, pass an npm config as a BuildKit secret:

```bash
docker build --secret id=npmrc,src="$HOME/.npmrc" -t stf:local .
```

The config file is mounted only for npm build steps and is not copied into image layers. The Ubuntu build excludes `.npmrc` files from its context via `Dockerfile.dockerignore`. Without the secret, npm uses its defaults. Host environment variables referenced by the file (such as `${NPM_TOKEN}`) are not forwarded.

Secret contents do not invalidate the build cache; after changing the config, rebuild with `docker buildx build --no-cache-filter dependencies,production-dependencies,build --secret id=npmrc,src="$HOME/.npmrc" --load -t stf:local .`.

After you've got all the [requirements](#requirements) installed, it's time to fetch the rest of the dependencies.

First, fetch all NPM modules:

```bash
npm ci
```

`npm ci` installs exactly the versions recorded in `package-lock.json`, as CI and the Docker image do. `npm install` works as well; it also updates `package-lock.json` when `package.json` asks for something the lockfile does not have.

Then compile the TypeScript sources in `lib/`, which `bin/stf` runs from:

```bash
node build.mts compile
```

You may also wish to link the module so that you'll be able to access the `stf` command directly from the command line:

```bash
npm link
```

You should now have a working installation for local development.

## Running

STF comprises several independent processes that must normally be launched separately. Deploy them with the [Compose setup guide](docker/compose/README.md); [DEPLOYMENT.md](doc/DEPLOYMENT.md) covers the older route with one [systemd](http://www.freedesktop.org/wiki/Software/systemd/) unit per process.

For development purposes, however, there's a helper command to quickly launch all required processes along with a mock login implementation. Note that you **must** have RethinkDB running first.

If you don't have RethinkDB set up yet, to start it up, go to the folder where you'd like RethinkDB to create a `rethinkdb_data` folder in (perhaps the folder where this repo is) and run the following command:

```bash
rethinkdb
```

_Note: if it takes a long time for RethinkDB to start up, you may be running into [rethinkdb/rethinkdb#4600](https://github.com/rethinkdb/rethinkdb/issues/4600) (or [rethinkdb/rethinkdb#6047](https://github.com/rethinkdb/rethinkdb/issues/6047)). This usually happens on macOS Sierra. To fix this on macOS, first run `scutil --get HostName` to check if the HostName variable is unset. RethinkDB needs it to generate a server name for your instance. If you find that it's empty, running `sudo scutil --set HostName $(hostname)` has been confirmed to fix the issue on at least one occasion. See the issues for more complete solutions._

You should now have RethinkDB running locally. Running the command again in the same folder will reuse the data from the previous session.

An administrator level is available in STF in addition of the native user one, with increased rights on some features (e.g.  booking & partitioning systems, management of users & devices, ...). The corresponding built-in administrator user has the following default credentials:
- name: `administrator`
- email: `administrator@fakedomain.com`

Another built-in object exists, this is the root standard group to which the users and devices belong the first time they register to the STF database, its default name is `Common`

These built-in objects are created in the STF database if they do not already exist 

Of course, you can override the default values of these built-in objects by settings the following environment variables before to initialize the STF database through `stf local` or `stf migrate` commands:
-	root standard group name: `STF_ROOT_GROUP_NAME` 
-	administrator user name: `STF_ADMIN_NAME`
-	administrator user email: `STF_ADMIN_EMAIL`

You're now ready to start up STF itself:

```bash
stf local
```

Later, if you want to change the values of these built-in objects, for example to change the identity of the administrator user, you must follow the below instructions or you are likely to encounter data inconsistency issues:
1. stop the STF server (without stop the RethinkDB database)
2. It is recommended to make a backup of the database (in case of inconsistency problem during migration)
3. set environment variables to new desired values for built-in objects
4. if you change the administrator identity, make sure the user does not exist in the database yet, if it does you need to delete it first via the UI or RestFul API
5. run the `stf migrate` command
   * If you get an STF error like `ERR/db:api..` (e.g. you tried to change the name of the current administrator or the new administrator already exists in the database), it means that no changes have been made to the database that remain consistent
   * otherwise you get a STF message telling you the built-in objects have been updated successfully
6. Finally if all went well you are now ready to start STF itself:

```bash
stf local
```

After the [webpack](http://webpack.github.io/) build process has finished (which can take a small while) you should have your private STF running on [http://localhost:7100](http://localhost:7100). If you had devices connected before running the command, those devices should now be available for use. If not, you should see what went wrong from your console. Feel free to plug in or unplug any devices at any time.

Note that if you see your device ready to use but without a name or a proper image, we're probably missing the data for that model in [our device database](https://github.com/devicefarmer/stf-device-db). Everything should work fine either way.

If you want to access STF from other machines, you can add the `--public-ip` option for quick testing.

```bash
stf local --public-ip <your_internal_network_ip_here>
```

### iOS devices on macOS

On a Mac, `stf local` also lists booted iOS simulators and USB-connected iPhones next to your Android devices, so one STF page serves both. It's on by default on macOS; pass `--no-ios` to turn it off. Devices are discovered when STF starts, so boot your simulators and connect your iPhones first, and restart `stf local` to pick up new ones. This only runs on a macOS host with `stf local`; it isn't part of the Docker images.

![An iPhone simulator and an Android emulator in the same STF device list](doc/mac-ios-media/device-list.png)

You'll need Xcode with its command line tools, since STF uses `xcrun simctl` for simulators and `xcrun devicectl` for iPhones. A small Swift helper for simulator input is compiled on first use and kept in `~/.stf-ios-mac`.

A USB iPhone also needs:

- iOS 17 or later, with the Mac trusted on the phone and Developer Mode turned on
- the phone unlocked, and its developer disk image mounted (opening the device in Xcode does this)
- Python 3: on first use, STF creates a Python environment in `~/.stf-ios-mac` and installs [pymobiledevice3](https://github.com/doronz88/pymobiledevice3) there for touch, buttons, rotation and logs

What each kind of device supports:

| Feature | Simulator | iPhone |
| --- | --- | --- |
| Live screen | Yes | Yes |
| Touch, long press and swipe | Yes | Yes |
| Typing, Home and Lock | Yes | Yes |
| Rotation | Yes | Yes |
| Device logs | Yes | Yes |
| App installation | Yes | Yes |
| Power | Reboot and shut down | Reboot |
| Element inspector | Yes, with Appium | No |

Rotation turns the device itself, so apps lay themselves out again as if the phone had been turned, which helps catch landscape layout bugs. The Logs tab streams the unified log, with Apple's levels mapped to logcat priorities and the process name in the Tag column.

![Controlling an iPhone simulator in STF](doc/mac-ios-media/ios-control.png)

![The iPhone simulator rotated to landscape with Safari open](doc/mac-ios-media/ios-landscape.png)

![The Logs tab streaming the iPhone's unified log](doc/mac-ios-media/ios-logs.png)

### Element inspector

The Inspector tab captures the current screen's UI hierarchy, shows it as a filterable tree, and lists [Appium](https://appium.io/) locators for the selected element, each with a copy button and the number of elements it matches on screen. Turn on **Select element** and click the live screen to pick an element; the click highlights the element and isn't sent to the device.

![The inspector with the Fitness icon picked on an iPhone simulator](doc/mac-ios-media/ios-inspector.png)

![The inspector with the Chrome icon picked on an Android emulator](doc/mac-ios-media/android-inspector.png)

- Android offers `id`, `accessibility id`, `-android uiautomator`, `xpath` and `class name` locators. It needs nothing extra, since STF reads the hierarchy with `uiautomator dump`.
- iOS simulators offer `accessibility id`, `-ios predicate string`, `-ios class chain`, `xpath` and `class name` locators, and need Appium with the XCUITest driver:

  ```bash
  npm install -g appium
  appium driver install xcuitest
  ```

  STF starts Appium the first time you inspect a simulator and stops it with the device. Set `STF_IOS_APPIUM` to use an `appium` binary that isn't on your `PATH`. The first capture takes 20–40 seconds while WebDriverAgent starts; later ones take a few seconds.
- Physical iPhones can't be inspected, because that would need a signed WebDriverAgent.

## Updating

To update your development version, simply pull the repo and run `npm ci` and `node build.mts compile` again. `npm ci` replaces `node_modules` with the versions in `package-lock.json`, so leftovers from an older checkout do not linger.

## FAQ

### Can I deploy STF to actual servers?

Yes, see the [Compose setup guide](docker/compose/README.md). [DEPLOYMENT.md](doc/DEPLOYMENT.md) describes the older systemd + Docker route.

### Will I have to change battery packs all the time?

No, not all the time. Aside from a single early failure we had within only a few months, all of our devices were doing fine for about two years. However, having reached the 2-3 year mark, several devices have started to experience visibly expanded batteries. Expanded batteries should be replaced as soon as possible. Note that this issue isn't specific to STF, it's just what happens over time. You should be prepared to replace the batteries every now and then. In any case, we consider 2 years per battery pack to be fairly good value for a device lab.

You should set up your devices so that the display is allowed to turn off entirely after a short timeout. 30 seconds or so should do just fine, STF will wake it up when necessary. Otherwise you risk reducing the lifetime of your device.

Note that you may have a problem if your USB hubs are unable to both provide enough power for charging and support a data connection at the same time (data connections require power, too). This can cause a device to stop charging when being used, resulting in many charging cycles. If this happens you will just need to [get a better USB hub](#recommended-hardware).

### Is the system secure?

It's possible to run the whole user-facing side behind HTTPS, but that's pretty much it. All internal communication between processes is insecure and unencrypted, which is a problem if you can eavesdrop on the network. See our [quick note about security](#a-quick-note-about-security).

### Can I just put the system online, put a few devices there and start selling it?

Yes and no. See "[Is the system secure?](#is-the-system-secure)". The system has been built in an environment where we are able to trust our users and be confident that they're not going to want to mess with others. In the current incarnation of the system a malicious user with knowledge of the inner workings will, for instance, be able to control any device at any time, whether it is being used by someone or not. Pull requests are welcome.

### Once I've got the system running, can I pretty much leave it like that or is manual intervention required?

In our experience the system runs just fine most of the time, and any issues are mostly USB-related. You'll usually have to do something about once a week.

The most common issue is that a device will lose all of its active USB connections momentarily. You'll get errors in the logs but the worker process will either recover or get respawned, requiring no action on your side.

Below are the most common errors that do require manual intervention.

* One device worker keeps getting respawned all the time
  - Rebooting the device usually helps. If the device stays online for long enough you might be able to do it from the UI. Otherwise you'll have to SSH into the server and run `adb reboot` manually.
  - This could be a sign that you're having USB problems, and the device wishes to be moved elsewhere. The less complex your setup is the fewer problems you're going to experience. See [troubleshooting](#troubleshooting).
  - We're working on adding periodic automatic restarts and better graceful recovery to alleviate the issue.
* A whole group of devices keeps dying at once
  - They're most likely connected to the same USB hub. Either the hub is bad or you have other compatibility issues. In our experience this usually happens with USB 3.0 hubs, or you may have a problem with your USB extension card. See [recommended hardware](#recommended-hardware).
* A device that should be online is not showing up in the list or is showing up as disconnected
  - See [troubleshooting](#troubleshooting).

### Why is the screen black in some apps?

Apps can protect a window from screenshots and screen recording (`FLAG_SECURE`). Login, payment and video apps often do this. What STF shows depends on the Android version:

* Android 11 and older: the screen shows protected windows like any other window.
* Android 12 and newer: protected windows are black, because Android no longer lets tools like STF show them. If it's your own app, turn `FLAG_SECURE` off in your test builds.

### How do I uninstall STF from my device?

When you unplug your device, all STF utilities except STFService stop running automatically. It doesn't do any harm to force stop or uninstall it.

To uninstall the STFService, run the following command:

```bash
adb uninstall jp.co.cyberagent.stf
```

You may also wish to remove our support binaries, although as mentioned before they won't run unless the device is actually connected to STF. You can do this as follows:

```bash
adb shell rm /data/local/tmp/minicap \
  /data/local/tmp/minicap.so \
  /data/local/tmp/minitouch \
  /data/local/tmp/minirev
```

Your device is now clean.

## Troubleshooting

### I plugged in a new device but it's not showing up in the list.

There can be various reasons for this behavior. Some especially common reasons are:

* USB debugging is not enabled
  - Enable it.
* USB debugging is enabled but the USB connection mode is wrong
  - Try switching between MTP and PTP modes and see if the device appears. This happens fairly often on Mac OS but almost never on Linux.
* You don't have the ADB daemon running
  - Make sure ADB is running with `adb start-server`.
* You haven't authorized the ADB key yet
  - Check your device for an authentication dialog. You may need to unplug and then plug the device back in to see the dialog.
* ADB hasn't whitelisted the manufacturer's vendor ID
  - [Add it yourself](https://github.com/apkudo/adbusbini) or wait for the new version that removes the stupid whitelisting feature to be deployed.
* Insufficient power supply
  - If you're using a USB hub, try a [powered hub](#recommended-hardware) instead (one that comes with a separate AC adapter).
  - Even if you're using a powered hub, there might not actually be enough power for all ports simultaneously. [Get a better hub](#recommended-hardware) or use fewer ports.
  - Your device is too power hungry, can happen with tablets. [Get a better hub](#recommended-hardware).
* Insufficient USB host controller resources
  - On Linux, use `dmesg` to check for this error
  - If you've only got 9-12 devices connected and an Intel (Haswell) processor, it's most likely an issue with the processor. If your BIOS has an option to disable USB 3.0, that might help. If not, you're screwed and must get a PCIE extension card with onboard controllers.
* Your powered USB hub does not support the device
  - Can happen with older devices and newer Battery Charging spec compatible hubs. [Get a more compatible hub](#recommended-hardware).
* The USB cable is bad
  - It happens. Try another one.
* The USB hub is broken
  - This, too, happens. Just try a new one.
* The device might not have a unique USB serial number, causing STF to overwrite the other device instead
  - This has never happened to us so far, but we do have one dirt-cheap Android 4.4 device whose serial number is the wonderfully unique "0123456789ABCDEF". Presumably if we had more than one unit we would have a problem.

### A device that was previously connected no longer shows up in the list.

Again, there can be various reasons for this behavior as well. Some common reasons are:

* The device ran out of power
  - You can see the last reported power level in the device list, unless there was a lengthy power outage preventing the battery level from being reported.
* Someone accidentally disabled USB debugging remotely
  - Yes, it happens.
* An OS update disabled USB debugging
  - Yes, it happens. Especially on Fire OS.
* Someone touched the USB cable just the wrong way causing a disconnection
  - Happens easily.
* Your PCIE USB extension card died
  - Yes, it happens.
* Temporary network issues
  - Can't help with that.
* Someone removed the device physically.
  - Or that.
* You're on Mac OS
  - There's a bug in ADB's Mac OS implementation that causes devices to be lost on error conditions. The problem is more pronounced when using USB hubs. You have to unplug and then plug it back in again.
* The USB hub broke
  - Happens. Just try a new one.

### Remote debugging (i.e. `adb connect`) disconnects while I'm working.

If you're using STF locally, the most common cause is that you're not filtering the devices STF is allowed to connect to. The problem is that once you do `adb connect`, STF sees a new device and tries to set it up. Unfortunately since it's already connected via USB, setting up the new device causes the worker process handling the original USB device to fail. This is not a problem in production, since the devices should be connected to an entirely different machine anyway. For development it's a bit inconvenient. What you can do is give `stf local` a list of serials you wish to use. For example, if your device's serial is `0123456789ABCDEF`, use `stf local 0123456789ABCDEF`. Now you can use `adb connect` and STF will ignore the new device.

There's another likely cause if you're running STF locally. Even if you whitelist devices by serial in STF, your IDE (e.g. Android Studio) doesn't know anything about that. From the IDE's point of view, you have two devices connected. When you try to run or debug your application, Android Studio suddenly notices that two devices are now providing JDWP connections and tries to connect to them both. This doesn't really work since the debugger will only allow one simultaneous connection, which causes problems with ADB. It then decides to disconnect the device (or sometimes itself) entirely.

One more sad possibility is that your Android Studio likes to restart ADB behind the scenes. Even if you restart ADB, USB devices will soon reappear as they're still connected. The same is not true for remote devices, as ADB never stores the list anywhere. This can sometimes also happen with the Android Device Monitor (`monitor`).

## Recommended hardware

This is a list of components we are currently using and are proven to work.

### PC components

These components are for the PC where the USB devices are connected. Our operating system of choice is [CoreOS](https://coreos.com/), but any other Linux or BSD distribution should do fine. Be sure to use reasonably recent kernels, though, as they often include improvements for the USB subsystem.

Our currently favorite build is as follows. It will be able to provide 28 devices using powered USB hubs, and about 10 more if you're willing to use the motherboard's USB ports, which is usually not recommended for stability reasons. Note that our component selection is somewhat limited by their availability in Japan.

| Component | Recommendation | How many |
|-----------|------|----------|
| PC case | [XIGMATEK Nebula](http://www.xigmatek.com/product.php?productid=219) | x1 |
| Motherboard | [ASUS H97I-PLUS](https://www.asus.com/Motherboards/H97IPLUS/) | x1 |
| Processor | [Intel® Core™ i5-4460](http://ark.intel.com/products/80817/Intel-Core-i5-4460-Processor-6M-Cache-up-to-3_40-GHz) | x1 |
| PSU | [Corsair CX Series™ Modular CX430M ATX Power Supply](http://www.corsair.com/en/cx-series-cx430m-modular-atx-power-supply-430-watt-80-plus-bronze-certified-modular-psu) | x1 |
| Memory | Your favorite DDR3 1600 MHz 8GB stick | x1 |
| SSD | [A-DATA Premier Pro SP900 64GB SSD](http://www.adata.com/en/ssd/specification/171) | x1 |
| USB extension card | [StarTech.com 4 Port PCI Express (PCIe) SuperSpeed USB 3.0 Card Adapter w/ 4 Dedicated 5Gbps Channels - UASP - SATA / LP4 Power](http://www.startech.com/Cards-Adapters/USB-3.0/Cards/PCI-Express-USB-3-Card-4-Dedicated-Channels-4-Port~PEXUSB3S44V) | x1 |
| USB hub | [Plugable USB 2.0 7 Port Hub with 60W Power Adapter](http://plugable.com/products/usb2-hub7bc) | x4 |
| MicroUSB cable | [Monoprice.com 1.5ft USB 2.0 A Male to Micro 5pin Male 28/24AWG Cable w/ Ferrite Core (Gold Plated)](http://www.monoprice.com/Product?c_id=103&cp_id=10303&cs_id=1030307&p_id=5456&seq=1&format=2) | x28 |

You may also need extension cords for power.

Alternatively, if you find that some of your older devices [do not support the recommended hub](#troubleshooting), you may wish to mix the hub selection as follows:

| Component | Recommendation | How many |
|-----------|------|----------|
| USB hub | [Plugable USB 2.0 7 Port Hub with 60W Power Adapter](http://plugable.com/products/usb2-hub7bc) | x2 |
| USB hub for older devices | [System TALKS USB2-HUB4XA-BK](http://www.system-talks.co.jp/product/sgc-4X.htm) | x2-4 |

You can connect up to two of the older hubs (providing up to 8 devices total) directly to the motherboard without exhausting USB host controller resources.

We also have several "budget builds" with an [MSI AM1I](http://www.msi.com/product/mb/AM1I.html#hero-overview) motherboard and an [AMD Athlon 5350 4-core processor](http://www.amd.com/en-gb/products/processors/desktop/athlon). These builds, while significantly cheaper, sometimes completely lose the USB PCIE extension cards, and even a reboot will not always fix it. This may normally be fixable via BIOS USB settings, but unfortunately the budget motherboard has a complete lack of any useful options. Fortunately the AMD processor does not share Intel's Haswell [USB host control resource problem](#troubleshooting), so you can also just connect your hubs to the motherboard directly if you don't mind sharing the root bus.

Below is an incomplete list of some of the components we have tried so far, including unsuitable ones.

#### Tested equipment

_Note that our hardware score ratings only reflect their use for the purposes of this project, and are not an overall statement about the quality of the product._

##### USB extension cards

| Name | Score | Short explanation |
|------|-------|-------------------|
| [StarTech.com 4 Port PCI Express (PCIe) SuperSpeed USB 3.0 Card Adapter w/ 4 Dedicated 5Gbps Channels - UASP - SATA / LP4 Power](http://www.startech.com/Cards-Adapters/USB-3.0/Cards/PCI-Express-USB-3-Card-4-Dedicated-Channels-4-Port~PEXUSB3S44V) | 9/10 | Reliable, well supported chipset and good power connections |
| [StarTech.com 4 Independent Port PCI Express USB 2.0 Adapter Card](http://www.startech.com/Cards-Adapters/USB-2/Card/4-Independent-Port-PCI-Express-USB-Card~PEXUSB400) | 8/10 | Reliable |
| [玄人志向 USB3.0RX4-P4-PCIE](http://www.kuroutoshikou.com/product/interface/usb/usb3_0rx4-p4-pcie/) | 4/10 | Well supported chipset but breaks VERY easily |

Our current recommendation is [StarTech.com's PEXUSB3S44V](http://www.startech.com/Cards-Adapters/USB-3.0/Cards/PCI-Express-USB-3-Card-4-Dedicated-Channels-4-Port~PEXUSB3S44V). It provides an independent Renesas (allegedly Linux-friendliest) µPD720202 host controller for each port. Another option from the same maker is [PEXUSB400](http://www.startech.com/Cards-Adapters/USB-2/Card/4-Independent-Port-PCI-Express-USB-Card~PEXUSB400), which also works great but may offer slightly less future proofing.

Our [玄人志向 USB3.0RX4-P4-PCIE](http://www.kuroutoshikou.com/product/interface/usb/usb3_0rx4-p4-pcie/) cards have been nothing but trouble and we've mostly phased them out by now. Chipset-wise it's pretty much the same thing as StarTech's offering, but the SATA power connector is awfully flimsy and can actually physically break off. The card is also incredibly sensitive to static electricity and will permanently brick itself, which happened on numerous occasions.

##### USB hubs

| Name | Score | Short explanation |
|------|-------|-------------------|
| [Plugable USB 2.0 7 Port Hub with 60W Power Adapter](http://plugable.com/products/usb2-hub7bc) | 8/10 | High power output, high reliability |
| [Plugable USB 3.0 7-port Charging Hub with 60W Power Adapter](http://plugable.com/products/usb3-hub7bc) | 5/10 | High power output, low reliability |
| [System TALKS USB2-HUB4XA-BK USB 2.0 hub with power adapter](http://www.system-talks.co.jp/product/sgc-4X.htm) | 7/10 | High power output on two ports which complicates device positioning, low port count |
| [Anker USB 3.0 9-Port Hub + 5V 2.1A Charging Port](http://www.ianker.com/product/68ANHUB-B10A) | 2/10 | High port count, insufficient power |
| [ORICO P10-U2 External ABS 10 Port 2.0 USB HUB for Laptop/Desktop-BLACK](http://www.aliexpress.com/store/product/Orico-p10-u2-computer-usb-hub-usb-splitter-10-usb-hub-interface/105327_1571541943.html) | 3/10 | High port count, insufficient power |
| [ORICO BH4-U3-BK ABS 4 Port USB3.0 BC1.2 Charging HUB with 12V3A Power Adapter-BLACK](http://www.aliexpress.com/store/product/ORICO-BH4-U3-BK-ABS-4-Port-USB3-0-BC1-2-Charging-HUB-with-12V3A-Power/105327_2035899542.html) | 5/10 | High power output, low reliability |

The best hub we've found so far is Plugable's [USB 2.0 7 Port Hub with 60W Power Adapter](http://plugable.com/products/usb2-hub7bc). It's able to provide 1.5A per port for Battery Charging spec compliant devices, which is enough to both charge and sync even tablets (although charging will not occur at maximum speed, but that's irrelevant to us). Note that even devices that are not compliant will usually charge and sync just fine, albeit slower. The more recent USB 3.0 version has proven unreliable with the rest of our components, causing the whole hub to disconnect at times. Annoyingly the ports face the opposite direction, too. Note that ORICO also provides hubs that are identical to Plugable's offerings, the latter of which seem to be rebrands.

Unfortunately Plugable's USB 2.0 hub is not perfect either, at least for our purposes. It includes a physical on/off switch which can be especially annoying if your devices are in a regular office with occasional scheduled power outages. This will shut down the PC too, of course, but the problem is that once power comes back online, the hubs will be unable to switch themselves on and the devices won't charge, leading you to find a bunch of dead devices the next Monday.

The System TALKS USB 2.0 hub is very reliable, but has a few annoying drawbacks. First, the power adapter only provides power to two of its four ports, while the other two are powered by the host PC. The problem with this approach is that you must figure out which devices are power hungry yourself and put them on the ports with higher current. This can complicate device setup/positioning quite a bit. Another drawback is that if the host PC is turned off, only the powered ports will keep charging the connected devices. However, the hub is amazingly compatible with pretty much anything, making it the top choice for older devices that do not support the Battery Charging hubs.

Most powered USB 3.0 hubs we've tested have had a serious problem: the whole hub occasionally disconnected. This may have been caused by the specific combination of our components and/or OS, but as of yet we don't really know. Disabling USB 3.0 may help if you run into the same problem.

## Translating

Translations are managed in the [STF Transifex project](https://app.transifex.com/devicefarmer/stf-main). If you would like to translate STF into your language, please contribute there rather than editing the `po` files directly, so that your work is not overwritten by the next sync.

Transifex language codes are used as-is for the files in `res/common/lang/po` and the keys in `res/common/lang/langs.json`.

See [doc/TRANSLATING.md](doc/TRANSLATING.md) for the file layout, the status of machine translations and the list of translators.

The `json` catalogs the UI loads are not committed. `node build.mts webpack`, and so `npm install` and `node build.mts build`, compiles them from the `po` files first; run `node build.mts translate-compile` yourself if you serve the UI through webpack without building it.

When you add, change or move a translatable string in the UI, run `node build.mts translate-extract` and commit the updated `stf.pot`. `node build.mts lint`, and so CI, runs `node build.mts translate-check`, which fails when `stf.pot` does not match the sources, when `langs.json` and the catalogs disagree, or when a translation uses a placeholder its source string does not have.

The [Transifex GitHub integration](https://help.transifex.com/en/articles/6265125-github-installation-and-configuration), configured in [`transifex.yml`](transifex.yml), does the rest:

1. A new `stf.pot` on `master` is sent to Transifex.
2. Translations are sent back as a pull request that updates the `po` files. Run `node build.mts translate-contributors` after merging one to refresh the list of translators in `doc/TRANSLATING.md`.

A language Transifex sends that is not in `langs.json` fails `translate-check`, so it can be added together with its label in the same pull request.

To sync by hand instead, install the [Transifex client](https://developers.transifex.com/docs/cli), provide an API token in the `TX_TOKEN` environment variable and run:
```bash
node build.mts translate
```

It will do the following:

1. Extract all translatable strings from the UI sources to `stf.pot`.
2. Push `stf.pot` to Transifex.
3. Pull from Transifex the translations of every language that has a `po` file.
4. Compile all `po` files to the `json` catalogs the UI loads.
5. Update the list of current translators in `doc/TRANSLATING.md` from the `po` headers.

Then in order to add a language officially (only needs to be done once):

1. Add the language to `res/common/lang/langs.json`.
2. Pull the specific language with `tx pull -l <lang>`.

## Testing

See [TESTING.md](TESTING.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## History

Project was previously developed as [OpenSTF](https://github.com/openstf) and supported by [CyberAgent](https://www.cyberagent.co.jp/en/), [HeadSpin](https://performance.headspin.io/) and other individual contributors.

See [Credits](doc/CREDITS.md) for more details.

### DeviceFarmer vs OpenSTF FAQ

#### What exactly has changed?

1. Organisation on GitHub to [DeviceFarmer](https://github.com/DeviceFarmer)
1. Organisation on DockerHub to [devicefarmer](https://hub.docker.com/orgs/devicefarmer)
1. Package coordinates on npmjs are now under [@devicefarmer scope](https://www.npmjs.com/package/@devicefarmer/stf)

#### How to migrate?

It depends on how you are using STF. One or more of those changes may be needed:

* change Docker image coordinates eg. `docker pull openstf/stf` to `docker pull devicefarmer/stf`
* change npmjs package coordinates eg. `npm install -g stf` to `npm install -g @devicefarmer/stf`

#### Will version OpenSTF 3.4.2 be published to npmjs?

No. Exceptionally, on npmjs the last OpenSTF version is 3.4.1.

#### What about sponsorship?

DeviceFarmer maintenance can be supported via [GitHub Sponsors](https://github.com/sponsors/koral--), see [Support](#support).

## Support

STF is maintained in my spare time. If you find it useful and want to support ongoing maintenance, you can do so via [GitHub Sponsors](https://github.com/sponsors/koral--).

## License

See [LICENSE](LICENSE) and [NOTICE](NOTICE). NOTICE also covers the browser icons in `res/common/browser-icons/`.

Copyright © 2017 The OpenSTF Project. All Rights Reserved.

Project is a part of [OW2 consortium](https://projects.ow2.org/view/devicefarmer/).
