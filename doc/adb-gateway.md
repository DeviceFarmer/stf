# ADB gateway

## Contents

- [Purpose](#purpose)
- [How a tunnel works](#how-a-tunnel-works)
- [Install the CLI](#install-the-cli)
- [Run the gateway with stf local](#run-the-gateway-with-stf-local)
- [Run the gateway with Docker Compose](#run-the-gateway-with-docker-compose)
- [Run the gateway on Kubernetes](#run-the-gateway-on-kubernetes)
- [Run the gateway elsewhere](#run-the-gateway-elsewhere)
- [Options](#options)
- [Run automated tests](#run-automated-tests)
- [Test with a physical device](#test-with-a-physical-device)

## Purpose

The gateway lets developers use farm devices with their own Android Debug Bridge (ADB), Android Studio and Gradle. The standalone [`stc` CLI](https://github.com/DeviceFarmer/stc) lists Android devices, reserves a free one and connects the local ADB to it through the STF origin over HTTPS and WebSocket. Developers need only the HTTPS origin, not access to the provider ports, and every tunnel runs with the caller's STF access token and permissions.

When the STF app can read the gateway's tunnel list using a [shared status token](#run-the-gateway-elsewhere), the device card shows an **ADB** badge during the connection. Tunnels also work without the badge.

## How a tunnel works

1. `stc` sends the user's STF access token to `/adb-tunnel/` on the STF origin, which the proxy routes to the gateway.
2. The gateway checks the device and the user's registered ADB keys with the STF API, reserves the device if it is free and turns on its Remote ADB.
3. The gateway bridges a WebSocket stream to the provider's Remote ADB port for that device, and `stc` connects the local ADB to a port on the developer's machine.
4. While the tunnel is open, the gateway rechecks every few seconds that the user still holds the device. **Stop Using** in STF, an expired reservation or a revoked token ends the tunnel.
5. When the last tunnel of the reservation ends, the gateway turns Remote ADB off again if it turned it on for that reservation. The reservation stays until the user releases it with **Stop Using**. A revoked token is the exception: the tunnel ends, but STF no longer accepts that token to turn Remote ADB off, so it stays on until **Stop Using**.

Each tunnel ends one hour after it was opened; run `stc adb connect DEVICE_SERIAL` again to continue. Shell, installs, file transfer, debugging and `adb reverse` work through the tunnel.

With `adb reverse`, apps on the device can connect to a server on your computer, for example `adb reverse tcp:8081 tcp:8081` for a development server. The forwards are removed when the tunnel ends. The providers need STF 3.13.0 or newer, so update them before the gateway. It also needs a provider that uses an ADB server on its own host. If `--adb-host` points to another host, as in Docker Compose and the Helm chart, `adb reverse` fails with `adb reverse needs an adb server on the same host as the bridge`.

## Install the CLI

Install `stc` with Node.js 22.18 or later, or with Homebrew. See the [CLI documentation](https://github.com/DeviceFarmer/stc#install) for signing in and connecting.

```sh
npm install --global @devicefarmer/stc
brew install devicefarmer/tap/stc
```

Each user creates a personal access token in STF and registers their public ADB key, usually `~/.android/adbkey.pub`, under **Settings → Keys → ADB Keys**.

## Run the gateway with stf local

`stf local --adb-gateway` starts the gateway next to the other units, routes `/adb-tunnel/` to it and turns on the badge with a token that it generates at each start. The gateway listens on `127.0.0.1:7107`; change the port with `--adb-gateway-port`.

```sh
stf local --adb-gateway
stc adb connect DEVICE_SERIAL --server http://localhost:7100 --token-file FILE
```

Give `--server` the same host as `--public-ip` (`localhost` by default), because `stc` rejects a stream address with another host. `stc` accepts plain HTTP only on loopback, so `stf local` refuses to start with `--adb-gateway` and any other `--public-ip`, unless `--app-url` is the HTTPS address of a proxy in front of STF. Don't add `--allow-remote`: STF would list the local endpoint of each tunnel as another device.

## Run the gateway with Docker Compose

The root Compose file has an `adb-gateway` service in the `adb-gateway` profile, and its Nginx proxy routes `/adb-tunnel/` to it. Set a random status token for the badge and start the stack with the profile.

```sh
echo "STF_ADB_TUNNEL_GATEWAY_TOKEN=$(openssl rand -hex 32)" >> .env
docker compose --profile adb-gateway up -d
```

The same token in the `app` service turns on the badge; without it the gateway still tunnels, only the badge stays off. To keep the profile on, add `COMPOSE_PROFILES=adb-gateway` to `.env`.

`stc` accepts plain HTTP only on loopback, so the default plain HTTP setup serves `stc` on the Compose host itself (`stc adb connect DEVICE_SERIAL --server http://127.0.0.1:7100 --token-file FILE`). For other machines, put STF behind TLS as in [Compose production settings](../docker/compose/README.md#production-settings) and tell the gateway its public origin.

```sh
echo "STF_ADB_GATEWAY_PUBLIC_URL=https://stf.example.org/" >> .env
```

Add `~^/adb-tunnel/ adb-gateway:8080;` to the `$stf_backend` map of your TLS Nginx configuration, as in [`nginx.conf`](../docker/compose/nginx.conf). The gateway keeps calling the API over the private port 7100 of the `proxy` service. Users then sign in with `stc auth login --server https://stf.example.org`.

The service knows the stock `compose` provider and its ports 7400 to 7500. For providers on other hosts, override its command in `docker-compose.override.yaml` and list every provider. Keep the provider ports reachable from the gateway, and keep port 8080 of the gateway private.

The stock Compose file also publishes the provider ports 7400 to 7500 on every host interface, because browsers load screen streams from them. The Remote ADB ports that the gateway turns on are in the same range. Remote ADB accepts only the ADB keys of the device's current user, but the gateway does not hide these ports. To limit who can reach them, publish the range only on the interface your users' browsers use, or firewall it.

```yaml
services:
  provider:
    ports: !override
      - "10.0.0.5:7400-7500:7400-7500"
```

```yaml
services:
  adb-gateway:
    command: >-
      stf adb-gateway --listen 0.0.0.0:8080
      --stf-url http://proxy:7100/ --allow-http-stf-url
      --public-url https://stf.example.org/
      --provider compose=provider:7400-7500
      --provider lab-2=10.0.0.12:7400-7700
```

## Run the gateway on Kubernetes

The Helm chart runs the gateway when `adbGateway.enabled` is `true`, with the chart's Android providers and the route in its proxy. See [ADB gateway](../kubernetes/helm/README.md#adb-gateway) in the chart's guide.

## Run the gateway elsewhere

The gateway is the `stf adb-gateway` unit of the STF package and image. Run one instance per deployment: the badge reads the tunnel list from the gateway's memory.

```sh
STF_ADB_TUNNEL_GATEWAY_TOKEN=... stf adb-gateway \
  --listen 127.0.0.1:8080 \
  --stf-url https://stf.example.org/ \
  --public-url https://stf.example.org/ \
  --provider lab-1=10.0.0.11:7400-7700
```

- Route `/adb-tunnel/` of the public origin to the gateway with WebSocket upgrades and the `Authorization` header intact. Keep the gateway's own port private; `/healthz` on it answers readiness checks.
- Name each provider as STF does (its `--name`), with an address that the gateway can reach and the provider's `--min-port` and `--max-port`. The provider hands each device four ports and uses the second one for Remote ADB, so the gateway only ever dials those ports.
- For the badge, set the same `STF_ADB_TUNNEL_GATEWAY_TOKEN` in the gateway and the `app` unit, and point the app at the gateway with `STF_ADB_TUNNEL_GATEWAY_URL` (for example `http://127.0.0.1:8080`). The app reads the tunnel list from the gateway's private `/internal/v1/active`, which must not be published.
- For a private CA, set `NODE_EXTRA_CA_CERTS` for the gateway. The CLI also accepts `--ca-file`.

## Options

Every option can also come from an environment variable with the `STF_ADB_GATEWAY_` prefix, for example `STF_ADB_GATEWAY_PUBLIC_URL`, or from a JSON file given with `--config`. Command line options and environment variables override the file.

| Option | Config key | Default | Purpose |
| --- | --- | --- | --- |
| `--listen` | | `127.0.0.1:8080` | Address of the gateway, `HOST:PORT` |
| `--stf-url` | `stfUrl` | | Origin of the STF API, HTTPS or loopback HTTP |
| `--allow-http-stf-url` | `allowHttpStfUrl` | `false` | Accept a plain HTTP `--stf-url` on a private network |
| `--public-url` | `publicUrl` | | Public origin that `stc` connects to, HTTPS or loopback HTTP |
| `--provider` | `providers` | | `NAME=HOST:MIN_PORT-MAX_PORT`, once per provider |
| `--session-ttl` | `sessionTtlMs` | `3600000` | Longest tunnel lifetime in milliseconds, at most 2147483647 (24.8 days) |
| `--max-sessions` | `maxSessions` | `128` | Most tunnels open at once |
| `--poll-interval` | `pollMs` | `2000` | How often an open tunnel rechecks the device, in milliseconds, at most 60000 |

In the file, a provider has a `host` and either `minPort` and `maxPort` or an explicit `adbPorts` list.

```json
{
  "stfUrl": "https://stf.example.org/",
  "publicUrl": "https://stf.example.org/",
  "providers": {
    "lab-1": {"host": "10.0.0.11", "minPort": 7400, "maxPort": 7700}
  }
}
```

## Run automated tests

The gateway's unit tests run with `npm run test:unit`, or alone after `node build.mts compile`.

```sh
npm run test:adb-gateway
```

To check a build of the CLI against this gateway with fixtures instead of a device, run the interoperability test on macOS or Linux with OpenSSL installed.

```sh
STC_CLI_PATH=/path/to/stc/dist/stc.mjs npm run test:adb-gateway:interop
```

The Compose job in CI starts the `adb-gateway` profile, connects the released `stc` to an emulator through the proxy and checks `adb shell`, the badge and that Remote ADB is off after the tunnel closes (`compose_adb_gateway` in `test/playwright/compose.spec.ts`).

## Test with a physical device

Use a disposable Android test device and two STF accounts with access to it, one ordinary and one administrator, in separate browser sessions. To switch the tunnel owner, use separate workstations or macOS user accounts that each run an ADB daemon with their own registered key pair: STF ties a key fingerprint to one account.

1. Create a personal access token in STF for the ordinary account. Run `stc auth login --server https://stf.example.org`, paste the token at the hidden prompt and check the saved profile with `stc auth status`.
2. With the ordinary account that has no registered ADB keys, run `stc adb list` and choose a device marked **Available**. Run `stc adb connect DEVICE_SERIAL`. The CLI should ask you to add the public key under **Settings → Keys → ADB Keys**, and the device should still be available.
3. Sign in as the administrator in another terminal, register its public ADB key and run `stc adb connect DEVICE_SERIAL`. The device should be reserved and show **ADB** once the SDK connects. Run `adb -s 127.0.0.1:PORT shell getprop ro.product.model` with the endpoint the CLI printed; the device should answer with its model.
4. In the ordinary user's browser, the same device should show **Busy** and **ADB**. Press Ctrl+C in the CLI: the badge and the local endpoint should disappear and Remote ADB should be off in the device's details, while the device stays reserved. Release it with **Stop Using**.
5. Register the ordinary account's key and connect as that account. In the administrator's browser, click **Stop Using** on the device. `stc` should exit, the endpoint should leave `adb devices`, the badge should clear and the device should be available again.
6. Run `stc auth logout` in both terminals and revoke the test tokens in STF.

If connecting fails or is cancelled before the CLI confirms the connection, STF releases a reservation that the gateway made for it; existing reservations stay. A device in [maintenance](device-states.md#maintenance-maintenance) is not listed and cannot be reserved, even by an administrator, unless you already hold it.

See also: [AI agents and MCP servers](ai-agents.md).
