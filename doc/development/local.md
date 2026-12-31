# Run STF from source

Use this setup to develop STF on your workstation. To try the prebuilt images with a USB phone, follow the [Compose quick start](../getting-started/quick-start.md).

## Prerequisites

Use npm and the version of Node.js in [.nvmrc](../../.nvmrc) to match CI. If you use nvm, run `nvm install` and `nvm use` from the repository root. The [package](../../package.json) requires at least Node.js 22.18.0. Some [development dependencies](../../package-lock.json) require a newer release.

Install ADB, RethinkDB, GraphicsMagick, ZeroMQ, Protocol Buffers and a C++ toolchain. The [Dockerfile](../../Dockerfile) lists the Ubuntu build dependencies. On macOS, install the Xcode command line tools, Android SDK Platform-Tools and the following Homebrew packages.

```sh
brew install rethinkdb graphicsmagick zeromq protobuf yasm nasm pkg-config cmake ninja
```

## Start the services

> [!WARNING]
> Use an isolated test network or block incoming connections before starting STF. The default services can listen beyond localhost, and mock sign-in requires only a user's name and email. `--public-ip` sets the address in URLs and does not restrict network access.

1. Run `rethinkdb` in a separate terminal in the directory where you want to keep `rethinkdb_data`.
2. Connect your Android devices and accept the USB debugging prompt. On macOS, also [connect iPhones and boot simulators](../user-guide/ios.md#macos) before starting STF.
3. From the repository root, install the locked dependencies and start STF.

   ```sh
   npm ci
   npm run local
   ```

4. Wait for the UI build, then open <http://localhost:7100> and [try a device](../getting-started/first-device.md).

`npm run local` compiles TypeScript and translations, runs database migrations and starts STF. To connect from another computer on the isolated network, run `npm run local -- --public-ip HOST_IP` and open `http://HOST_IP:7100`.

After updating the checkout, rerun `npm ci`. If `res/build` exists, run `npm run build` before restarting to refresh the prebuilt UI.

To use the published package with the same native dependencies, run `npm install -g @devicefarmer/stf`, then `stf local`. For [local ADB tunnels](../adb-gateway.md#run-the-gateway-with-stf-local), pass `--adb-gateway` to `stf local` or run `npm run local -- --adb-gateway` from source.

## Administrator and root group settings

Set these environment variables before the first migration to override the defaults.

| Variable | Default |
| --- | --- |
| `STF_ROOT_GROUP_NAME` | `Common` |
| `STF_ADMIN_NAME` | `administrator` |
| `STF_ADMIN_EMAIL` | `administrator@fakedomain.com` |

> [!WARNING]
> Changing the administrator's email removes the old account and its access tokens. Choose an address that has no STF account. STF rejects changes to the administrator's name alone.

To change an existing installation, stop STF, keep RethinkDB running and back up the database. Export the new values in the shell that will run the migration. With a global install, run `stf migrate`. From a fresh checkout, use the following commands.

```sh
npm ci
node build.mts compile
./bin/stf migrate
```

Review the migration logs before restarting. Keep the environment of the running services consistent with the new settings.

## Check a change

Run `npm test` for lint, CLI checks and unit tests. Run `npm run test:component` separately for UI components. See [testing](../../TESTING.md) and [CI](../ci.md) for the emulator suite and instructions for debugging failures.

## Build a UI component

Shared components are in `res/app/src/components`: primitives such as Button in `ui`, and composites made of them in `composite`. Run `npm run storybook` to see them next to their design references. The [ui-component skill](../../.claude/skills/ui-component/SKILL.md) describes how to add one, step by step. In Claude Code, run `/ui-component <name>` to follow it.

[Contribution guide](../../CONTRIBUTING.md) · [Translations](../TRANSLATING.md) · [All guides](../README.md)
