# STF CLI and ADB gateway

## Contents

- [Destiny](#destiny)
- [Project structure](#project-structure)
- [Stack and tools](#stack-and-tools)
- [Install from the checkout](#install-from-the-checkout)
- [Configure a test deployment](#configure-a-test-deployment)
- [Run automated tests](#run-automated-tests)
- [Test with a physical device](#test-with-a-physical-device)

## Destiny

`stc` lets STF users list Android devices, reserve a free device and connect their local Android Debug Bridge (ADB) through the STF origin over HTTPS and WebSocket. The gateway uses the caller's permissions and STF's existing per-device Remote ADB bridge. STF shows an **ADB** badge while the tunnel is active.

## Project structure

```text
.
├── stc.mts             # Defines the standalone CLI entry point
├── server.mts          # Starts the gateway with operator-provided routes
├── config.example.json # Shows the gateway configuration format
├── Dockerfile          # Builds the gateway image
├── packaging/          # Builds and tests local release archives and Homebrew formulas
└── test/               # Exercises the CLI and gateway with isolated fixtures
```

## Stack and tools

| Tool | Role |
| --- | --- |
| Node.js 22.18 or later | Runs `stc` and the gateway |
| macOS Keychain | Stores the CLI's active STF token profile |
| Android SDK Platform-Tools | Connects the local ADB daemon to the tunnel |
| `ws` | Implements the WebSocket transport |
| Homebrew | Installs the CLI from a checksummed archive |

## Install from the checkout

From the repository root, install the standalone CLI and gateway dependencies.

```sh
npm --prefix tools/adb-tunnel ci --omit=optional --ignore-scripts --no-audit --no-fund
npm run stc -- --version
```

On macOS, [test a local Homebrew installation](packaging/README.md#test-the-homebrew-formula) to put `stc` on `PATH`. In the commands below, `node tools/adb-tunnel/stc.mts` can be used in place of `stc`.

## Configure a test deployment

Run the STF app, API and Android provider from this checkout with at least one ready USB-connected Android test device. See the [STF deployment guide](../../doc/DEPLOYMENT.md) and the [Compose guide](../../docker/compose/README.md).

1. Copy [`config.example.json`](config.example.json) and set `stfUrl` to the STF API origin reachable from the gateway. Set `publicUrl` to the HTTPS origin used by the CLI. Replace `providers` with the provider names STF reports, their addresses on the private provider network and the explicit Remote ADB bridge ports assigned to their workers. Each worker takes four ports and uses the second for its ADB bridge. For a provider starting at port `7400`, the first two bridge ports are `7401` and `7405`.
2. Start the gateway with `npm run stc:gateway -- --config /path/to/gateway.json --listen 127.0.0.1:8080` if the proxy runs on the same host. To build the container, run `docker build -t stf-adb-gateway:review tools/adb-tunnel`. Mount the config read-only at `/etc/stf-adb/gateway.json` and put the gateway on the private network with the proxy, STF app and provider routes. The container listens on port `8080`. Point the proxy and STF app at the same single gateway instance so they share in-memory session state.
3. Route `/adb-tunnel/` on the public STF HTTPS origin to the gateway. Preserve the URI and `Authorization` header, allow WebSocket upgrades and configure a timeout suitable for long-lived connections. Keep `/internal/v1/active`, the provider bridge ports and the raw ADB server port private. Use `/healthz` on the private listener for readiness.
4. Set `STF_ADB_TUNNEL_GATEWAY_URL` on the STF app process to the gateway's private HTTP(S) origin, for example `http://adb-gateway:8080`. The app serves status for visible devices and matches each tunnel to the current reservation.

The gateway verifies STF HTTPS certificates. For a private CA, set `NODE_EXTRA_CA_CERTS` to the CA bundle on the processes that need to trust it. The CLI's `adb` commands also accept `--ca-file`. The HTTPS route for the CLI must use the same origin as the saved STF profile.

The gateway needs STF API and app components from this checkout. If a device still has an older reservation without an ID after upgrading, release it in STF before testing. The tunnel supports device ADB services such as shell and file transfer. `adb reverse` is unsupported.

## Run automated tests

Run the standalone checks with the locked dependencies installed as above. These tests use local HTTP, HTTPS and SDK fixtures and do not require a phone or Keychain credentials.

```sh
npm run test:stc
```

Install [STF's development requirements](../../README.md#requirements) for the integrated API, provider and browser tests. The iOS unit suite also uses Python 3.10 or later. Run from the repository root.

```sh
npm ci
npm test
npm run test:component
```

## Test with a physical device

Use a disposable Android test device and two STF accounts with access to it, one ordinary and one administrator. Use separate browser sessions. To switch the tunnel owner, use separate workstations or macOS user accounts that each run an ADB daemon with their own registered keypair. STF associates a key fingerprint with one account.

1. Create a personal access token in STF. Run `stc auth login --server https://stf.example.test`, paste the token into the hidden terminal prompt and check the saved profile with `stc auth status`. Replace the example origin with your test deployment.
2. For an account with no registered ADB keys, run `stc adb list` and choose an Android marked **Available**. Run `stc adb connect DEVICE_SERIAL`. The CLI should direct you to add the public key in **Settings → Keys → ADB Keys**. Verify the device is still available.
3. Register the workstation's public ADB key, usually `~/.android/adbkey.pub`, on the account that will own the tunnel. Run `stc adb connect DEVICE_SERIAL --adb /path/to/platform-tools/adb`. Check that it reserves the device without clicking **Use**. Using the endpoint printed by the CLI, run the SDK's `adb -s 127.0.0.1:PORT shell getprop ro.product.model`. The device should return its model and the owner should be able to open manual control in STF while the **ADB** badge is present.
4. While the administrator owns the tunnel, look at the same device in the ordinary user's browser. It should show **Busy** and **ADB**. Press Ctrl+C in the CLI and confirm the badge and local ADB endpoint disappear. Release the STF reservation with **Stop Using**.
5. Connect again as the ordinary account using its own token and registered ADB key. In the administrator's browser, click **Stop Using** on the ordinary user's device. Check that `stc` exits, the endpoint disappears from `adb devices`, the badge clears and the device is available again.
6. Run `stc auth logout` to remove the local profile. Revoke the test tokens in STF after the session checks.

`adb list` aligns fields and uses color in a terminal. Set `NO_COLOR=1` to disable color. Redirected output uses TSV. `stc adb connect` also accepts an explicit `--server` with `STF_ACCESS_TOKEN` or a private `--token-file` for scripted tests.
