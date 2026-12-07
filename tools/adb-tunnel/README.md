# STF ADB gateway

## Contents

- [Destiny](#destiny)
- [Project structure](#project-structure)
- [Stack and tools](#stack-and-tools)
- [Install the gateway and CLI](#install-the-gateway-and-cli)
- [Configure a test deployment](#configure-a-test-deployment)
- [Run automated tests](#run-automated-tests)
- [Test with a physical device](#test-with-a-physical-device)

## Destiny

The gateway lets the standalone `stc` CLI list Android devices, reserve a free device and connect the local Android Debug Bridge (ADB) through the STF origin over HTTPS and WebSocket. The gateway uses the caller's permissions and STF's existing per-device Remote ADB bridge. STF shows an **ADB** badge while the tunnel is active. [CLI repository](https://github.com/DeviceFarmer/stc)

## Project structure

```text
.
├── access.mts          # Authorizes devices and resolves their configured provider routes
├── adb-guard.mts       # Validates traffic headed to the per-device bridge
├── gateway.mts         # Serves tunnel sessions over HTTP and WebSocket
├── server.mts          # Starts the gateway with operator-provided routes
├── config.example.json # Shows the gateway configuration format
├── Dockerfile          # Builds the gateway image
└── test/               # Checks the gateway and its interoperability with the standalone CLI
```

## Stack and tools

| Tool | Role |
| --- | --- |
| Node.js 22.18 or later | Runs `stc` and the gateway |
| macOS Keychain | Stores the CLI's active STF token profile |
| Android SDK Platform-Tools | Connects the local ADB daemon to the tunnel |
| `ws` | Implements the WebSocket transport |
| npm and Homebrew | Install the standalone CLI |

## Install the gateway and CLI

From the STF repository root, install the gateway dependencies.

```sh
npm --prefix tools/adb-tunnel ci --omit=optional --ignore-scripts --no-audit --no-fund
```

Build the CLI in a separate checkout. While the CLI changes are under review, check out their PR branch before running the build. [CLI pull request](https://github.com/DeviceFarmer/stc/pull/1)

```sh
npm ci
npm run build
node dist/stc.mjs --version
```

In the physical-device steps below, use `node /path/to/stc/dist/stc.mjs` in place of `stc` when testing from a checkout. Install released versions with `npm install --global @devicefarmer/stc` or, after the formula is published, `brew install devicefarmer/tap/stc`. [CLI installation](https://github.com/DeviceFarmer/stc#install), [Homebrew tap](https://github.com/DeviceFarmer/homebrew-tap)

## Configure a test deployment

Run the STF app, API and Android provider workers from this checkout with at least one ready USB-connected Android test device. Older workers must be updated before they can accept automatic ADB reservations. If a device has a reservation without an ID from before the update, release it in STF before testing. [STF deployment guide](../../doc/DEPLOYMENT.md)

| Setting | Example | Used for |
| --- | --- | --- |
| `stfUrl` | `https://stf.example.test` | The gateway calls `/api/v1/` at this origin. Use an HTTPS endpoint reachable from the gateway, such as the public TLS proxy. Plain HTTP is accepted only on loopback. |
| `publicUrl` | `https://stf.example.test` | The gateway builds WSS stream URLs from this origin. Use the same HTTPS origin as `stc auth login --server`. |
| `STF_ADB_TUNNEL_GATEWAY_URL` | `http://adb-gateway:8080` | The STF app reads tunnel status from the gateway's internal HTTP or HTTPS address. Point the app and public reverse proxy at the same gateway instance. |
| `STF_ADB_TUNNEL_GATEWAY_TOKEN` | A shared deployment secret | The app sends this bearer credential to `/internal/v1/active`. Set the same value in the gateway and the STF app to enable the ADB badge. |

Copy [`config.example.json`](config.example.json) and set the first two URLs. In `providers`, use the name STF reports, the provider's address on the private network and the exact bridge ports. Each worker takes four ports and uses the second for its ADB bridge. A provider starting at `7400` uses `7401` and `7405` for the first two workers. For a private CA, mount its bundle where needed and set `NODE_EXTRA_CA_CERTS` for the gateway and CLI. The CLI's `adb` commands also accept `--ca-file`.

Provision a dedicated service credential for the badge. Generate a random value with `openssl rand -hex 32` and supply it through your deployment's secret storage. Users sign in to `stc` with their personal STF access tokens. An unset or malformed gateway token disables the private status endpoint. A configured endpoint requires the matching service bearer. The app shows badges only for verified tunnel status.

### Docker Compose and HTTPS

Start with the root Compose file and configure authentication and the TLS proxy as in [Compose production settings](../../docker/compose/README.md#production-settings). Set the app's `--auth-url` to the HTTPS login endpoint and `--websocket-url` to `wss://stf.example.test/`. Set the auth service's `--app-url` to `https://stf.example.test/` and use the same HTTPS origin for any login callback. Replace the example hostname with the DNS name on the TLS certificate. Set `STF_IMAGE` to an STF image built from this checkout.

The default Compose file serves plain HTTP and publishes the provider port range. Add the settings below to the same `docker-compose.override.yaml` as the TLS configuration. The example uses Compose 2.24.4 or newer and one Android worker. Save the gateway JSON as `adb-gateway.json` at the repository root and set `providers` to `{"compose":{"host":"provider","adbPorts":[7401]}}`. Supply `STF_ADB_TUNNEL_GATEWAY_TOKEN` through the Compose environment to enable the badge. For a CLI-only deployment, omit both token entries and `STF_ADB_TUNNEL_GATEWAY_URL`.

```yaml
services:
  app:
    environment:
      STF_ADB_TUNNEL_GATEWAY_URL: http://adb-gateway:8080
      STF_ADB_TUNNEL_GATEWAY_TOKEN: ${STF_ADB_TUNNEL_GATEWAY_TOKEN:?Set a shared ADB status token}
  adb-gateway:
    build: ./tools/adb-tunnel
    environment:
      STF_ADB_TUNNEL_GATEWAY_TOKEN: ${STF_ADB_TUNNEL_GATEWAY_TOKEN:?Set a shared ADB status token}
    volumes:
      - ./adb-gateway.json:/etc/stf-adb/gateway.json:ro
  proxy:
    networks:
      default:
        aliases:
          - stf.example.test
  provider:
    ports: !override []
    command: >-
      stf provider --name compose --adb-host adb --public-ip 127.0.0.1
      --min-port 7400 --max-port 7403
      --screen-ws-url-pattern "wss://stf.example.test/d/compose/<%= serial %>/<%= publicPort %>/"
      --storage-url http://proxy:7100/
      --connect-sub tcp://triproxy-dev:7111
      --connect-push tcp://triproxy-dev:7113
```

Inside the Nginx TLS server for `stf.example.test`, add the locations below alongside the existing STF routes. Keep port `8080` on a private network or on host loopback and publish only `/adb-tunnel/` through the HTTPS proxy. The public route forwards the caller's authorization header. The app uses its service bearer to reach `/internal/v1/active` on the same backend port. The Compose Nginx configuration supplies `$connection_upgrade` and the Docker DNS resolver. Only the screen port is proxied for the example worker. Extend the screen routes and the JSON bridge allowlist separately when adding workers.

```nginx
location ^~ /adb-tunnel/ {
    set $adb_gateway http://adb-gateway:8080;
    proxy_pass $adb_gateway;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Authorization $http_authorization;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 3600s;
}
location = /internal/v1/active { return 404; }
location ~ ^/d/compose/[^/]+/7400/$ {
    set $adb_screen http://provider:7400;
    proxy_pass $adb_screen/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
}
```

If the TLS proxy runs directly on the same Linux host, use the stock HTTP `proxy` without the HTTPS DNS alias. Use `ports: !override` to publish `127.0.0.1:7100:7100` on `proxy` and `127.0.0.1:7400:7400` on `provider` for the example screen route. Publish `127.0.0.1:8080:8080` on `adb-gateway`. Keep the app and auth public URLs on HTTPS and point the host's public locations at those loopback backends. If the gateway cannot resolve the HTTPS hostname to the host, add `extra_hosts: ["stf.example.test:host-gateway"]` on `adb-gateway` and make sure the TLS listener is reachable from the Docker network. Keep `STF_ADB_TUNNEL_GATEWAY_URL` and `providers` on the Compose network. Keep the bridge port `7401` and the raw ADB server port `5037` private in both layouts.

Validate the merged configuration with `docker compose config --quiet`. To check host port bindings, print only the published ports for each service.

```sh
docker compose config --format json | jq '.services | map_values(.ports // [])'
```

Start the services with `docker compose up -d --wait`. From the gateway container, verify that `stfUrl` reaches the HTTPS API. This request should return HTTP 401 without a token.

```sh
docker compose exec adb-gateway node -e \
  'fetch("https://stf.example.test/api/v1/user", {redirect: "manual"}).then(r => { console.log(r.status); process.exitCode = r.status === 401 ? 0 : 1 })'
```

With the badge enabled, the private status endpoint returns HTTP 200 for the service bearer. Check it from the gateway container without printing the credential.

```sh
docker compose exec adb-gateway node -e \
  'fetch("http://127.0.0.1:8080/internal/v1/active", {headers: {Authorization: "Bearer " + process.env.STF_ADB_TUNNEL_GATEWAY_TOKEN}}).then(r => { console.log(r.status); process.exitCode = r.status === 200 ? 0 : 1 })'
```

The public HTTPS URL `https://stf.example.test/internal/v1/active` returns HTTP 404.

Outside Compose, start the gateway with `npm run adb:gateway -- --config /path/to/gateway.json --listen 127.0.0.1:8080` for a reverse proxy on the same host. Set the shared status token in both services when enabling the badge. Route `/adb-tunnel/` with its URI and authorization intact and allow WebSocket upgrades. Use `/healthz` on the gateway's internal address for readiness.

The gateway ends each session one hour after creation, including sessions carrying traffic. Run `stc adb connect DEVICE_SERIAL` again to continue. Earlier STF reservation expiry or release also ends the tunnel. The tunnel supports shell and file transfer. `adb reverse` is unsupported.

## Run automated tests

Run the gateway tests with the locked dependencies installed as above.

```sh
npm run test:adb-gateway
```

To check the standalone build against this gateway, run the following from the STF checkout on macOS or Linux with OpenSSL installed. The test uses an SDK fixture compatible with ADB protocol version 1.0.41. It reads the local ADB daemon version if a daemon is running.

```sh
STC_CLI_PATH=/path/to/stc/dist/stc.mjs npm run test:adb-gateway:interop
```

The interoperability test uses a temporary token and loopback fixtures. It lists a fixture device, checks the missing-key error, reserves the device, exchanges ADB shell packets over WSS and checks that an STF release closes the active tunnel. It also checks that a connection which fails at startup frees the device it just reserved.

Install [STF's development requirements](../../README.md#requirements) for the API, provider and UI tests. The iOS unit suite also uses Python 3.10 or later. Run from the repository root.

```sh
npm ci
npm test
npm run test:component
```

## Test with a physical device

Use a disposable Android test device and two STF accounts with access to it, one ordinary and one administrator. Use separate browser sessions. To switch the tunnel owner, use separate workstations or macOS user accounts that each run an ADB daemon with their own registered keypair. STF associates a key fingerprint with one account.

1. Create a personal access token in STF for the ordinary account. Run `stc auth login --server https://stf.example.test`, paste the token into the hidden terminal prompt and check the saved profile with `stc auth status`. Replace the example origin with your test deployment.
2. With the ordinary account that has no registered ADB keys, run `stc adb list` and choose an Android marked **Available**. Run `stc adb connect DEVICE_SERIAL`. The CLI should direct you to add the public key in **Settings → Keys → ADB Keys**. Verify the device is still available.
3. In the administrator's terminal, sign in with the administrator's token. Register its public ADB key, usually `~/.android/adbkey.pub`, then run `stc adb connect DEVICE_SERIAL --adb /path/to/platform-tools/adb`. Check that the device is reserved and displays **ADB** once the SDK connects. Using the endpoint printed by the CLI, run the SDK's `adb -s 127.0.0.1:PORT shell getprop ro.product.model`. The device should return its model and the administrator should be able to open manual control in STF while the **ADB** badge is present.
4. While the administrator owns the tunnel, look at the same device in the ordinary user's browser. It should show **Busy** and **ADB**. Press Ctrl+C in the CLI and confirm the badge and local ADB endpoint disappear. Release the STF reservation with **Stop Using**.
5. Register the ordinary account's public ADB key and connect as that account. In the administrator's browser, click **Stop Using** on the ordinary user's device. Check that `stc` exits, the endpoint disappears from `adb devices`, the badge clears and the device is available again.
6. Run `stc auth logout` in both terminals to remove the local profiles. Revoke the test tokens in STF after the session checks.

With the current CLI and gateway, STF reserves an available device provisionally while the SDK connects. If setup fails or is cancelled before the CLI confirms the connection, STF releases that new reservation. Existing reservations remain held. A device in [maintenance](../../doc/device-states.md#maintenance-maintenance) is not listed and cannot be reserved, even by an administrator, unless you already hold it. After a successful connection, **Stop Using** releases the reservation.

`adb list` aligns fields and uses color in a terminal. Set `NO_COLOR=1` to disable color. Redirected output uses TSV. `stc adb connect` also accepts an explicit `--server` with `STF_ACCESS_TOKEN` or a private `--token-file` for scripted tests.
