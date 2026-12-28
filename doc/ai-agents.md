# AI agents and MCP servers

## Contents

- [Purpose](#purpose)
- [Route A: ADB tunnel and mobile-mcp](#route-a-adb-tunnel-and-mobile-mcp)
- [Route B: remote connect over the REST API](#route-b-remote-connect-over-the-rest-api)
- [Route C: appium-mcp through coordinator leases](#route-c-appium-mcp-through-coordinator-leases)
- [Security](#security)
- [Troubleshooting](#troubleshooting)

## Purpose

A Model Context Protocol (MCP) server gives an AI agent tools such as "take a screenshot" or "tap here". STF has no MCP server of its own. You point an existing one at an STF device instead.

| Route | Platforms | What you need |
| --- | --- | --- |
| A (recommended) | Android | [ADB gateway](adb-gateway.md), the `stc` CLI, [mobile-mcp](https://github.com/mobile-next/mobile-mcp) |
| B | Android | The REST API and the [provider ports](#route-b-remote-connect-over-the-rest-api) reachable from the client |
| C | Android and iOS | A [coordinator](coordinator.md) with Selenium Grid and Appium, [appium-mcp](https://github.com/appium/appium-mcp) |

Tested with: STF `master` newer than release 3.11.0, stc 0.1.0, mobile-mcp 1.0.23, appium-mcp 3.3.12, Appium 4.1.0, UiAutomator2 10.8.2, XCUITest driver 13.11.2, Selenium Grid 4.55.0, December 2026. Android ran on emulators, iOS on a physical iPhone with iOS 27.2 and WebDriverAgent 16.15.0. The commands pin `mobile-mcp` and `appium-mcp` to these versions, because both change often.

## Route A: ADB tunnel and mobile-mcp

mobile-mcp lists devices through `adb`, so a device that `stc` tunnels to your local ADB shows up in it like a cable-connected one. The tunnel runs over HTTPS through the STF origin. It needs no provider ports and no `adb reverse`.

Taps, button presses and text input through Remote ADB need an STF version newer than 3.11.0. On 3.11.0 and older they fail with `device server did not start`, while listing devices, screenshots and launching apps still work.

1. Set up the gateway and the CLI as in [ADB gateway](adb-gateway.md#install-the-cli). Register your public ADB key under **Settings → Keys → ADB Keys**.
2. Sign in, pick a device and connect.

```sh
stc auth login --server https://stf.example.org
stc adb list
stc adb connect DEVICE_SERIAL
```

`stc auth login` and `stc adb list` keep the login in the macOS Keychain and work only on macOS. On other systems, copy the serial from the STF device list, save the access token in a file that belongs to you with mode `0600`, and connect with it:

```sh
stc adb connect DEVICE_SERIAL --server https://stf.example.org --token-file FILE
```

`stc` prints `Connected DEVICE_SERIAL as 127.0.0.1:PORT. Ctrl+C disconnects.` and keeps running. Leave it open.

3. Check that ADB sees the device.

```sh
adb devices -l
```

4. Add mobile-mcp to your MCP client. For Claude Code:

```sh
claude mcp add mobile-mcp -e MOBILEMCP_DISABLE_TELEMETRY=1 -- npx -y @mobilenext/mobile-mcp@1.0.23
```

Add `-s project` to write a `.mcp.json` in the current directory instead. For other clients, add this to the `mcpServers` section of the client's configuration:

```json
{
  "mcpServers": {
    "mobile-mcp": {
      "command": "npx",
      "args": ["-y", "@mobilenext/mobile-mcp@1.0.23"],
      "env": {"MOBILEMCP_DISABLE_TELEMETRY": "1"}
    }
  }
}
```

5. Name the device in your prompt, for example "Use the device `127.0.0.1:PORT`". The tunnel device is listed under that ID, and the tools that act on a device take it. Without it, the agent may pick another device that ADB sees.

To try it without an interactive session, `claude -p "PROMPT" --mcp-config .mcp.json --strict-mcp-config --allowedTools mcp__mobile-mcp__mobile_list_available_devices`. Put the prompt before `--allowedTools`, which takes several values, and always give `-p` an allowed tool list, or the MCP tools are denied. `--mcp-config .mcp.json` works only if you added the server with `-s project`.

6. When you finish, press Ctrl+C in the `stc` terminal. The tunnel also ends after one hour. If you use **Stop Using** in STF while the tunnel is open, `stc` prints `STF tunnel stream closed; select the device again to reconnect` and exits. Ctrl+C alone keeps the device reserved and mobile-mcp's server running on it, so release the device in STF too. [Cleanup](#security) runs on release.

STF also releases a device after 15 minutes without input or ADB traffic, which ends the tunnel. An MCP server that is open but idle does not count. Operators set this with the provider option `--group-timeout`, in seconds.

`MOBILEMCP_DISABLE_TELEMETRY=1` turns off mobile-mcp's usage data and its `get_more_tools` tool, which sends the agent's text to the developers. mobile-mcp also has tools for cloud device providers, which STF does not use.

## Route B: remote connect over the REST API

Use this only when you cannot run `stc`. The API reserves a device and returns an address for `adb connect`. Remote ADB also needs your public ADB key under **Settings → Keys → ADB Keys**, as in route A.

Save the access token in `STF_TOKEN_FILE` with an editor and run `chmod 600` on the file, then put the token in a private curl config file. This keeps it out of the shell history and the process list:

```sh
(rm -f stf.conf; umask 077; printf 'header = "Authorization: Bearer %s"\n' "$(cat STF_TOKEN_FILE)" > stf.conf)
curl --config stf.conf -X POST \
  --json '{"serial":"DEVICE_SERIAL","timeout":600000}' \
  https://stf.example.org/api/v1/user/devices
curl --config stf.conf -X POST \
  https://stf.example.org/api/v1/user/devices/DEVICE_SERIAL/remoteConnect
adb connect REMOTE_CONNECT_URL
```

`timeout` is optional. It releases the device after that many milliseconds without activity, here 10 minutes, instead of the provider's default. The STF UI shows a device reserved this way as view only. To let a person signed in to the same account control it there too, add `"usage":"manual"`.

`REMOTE_CONNECT_URL` is the `remoteConnectUrl` field of the second response. Then use mobile-mcp as in route A, with the address you passed to `adb connect` as the device ID. The STF version note from route A applies here too, because both routes use Remote ADB.

When done, disconnect and release the device with these commands, in this order:

```sh
adb disconnect REMOTE_CONNECT_URL
curl --config stf.conf -X DELETE https://stf.example.org/api/v1/user/devices/DEVICE_SERIAL/remoteConnect
curl --config stf.conf -X DELETE https://stf.example.org/api/v1/user/devices/DEVICE_SERIAL
```

The last call waits until STF has cleaned the device. That usually takes a few seconds, but can take about a minute, so don't set a short client timeout.

See [`POST /user/devices`](API.md#post-userdevices) and [`remoteConnect`](API.md#post-userdevicesserialremoteconnect) in the API reference.

Route B needs the provider ports (7400 to 7700 by default, 7400 to 7500 in the stock Compose file) reachable from the client. Operators often limit them to the browsers' network (see [ADB gateway](adb-gateway.md#run-the-gateway-with-docker-compose)), so prefer route A.

## Route C: appium-mcp through coordinator leases

appium-mcp drives Android and iOS through any Appium server. Here it talks to the [coordinator](coordinator.md), which hands out a device as a lease and relays WebDriver calls to Grid. Set up the coordinator first and keep its URL and a project token at hand. The examples use `https://coordinator.example.org` and a token file `PROJECT_TOKEN_FILE` that only you can read (mode `0600`). Never give an agent the operator token.

Ask the operator to raise the coordinator option `--upstream-timeout-seconds`, for example to 110. By default, a WebDriver command that takes longer than 30 seconds ends the lease, and the first session on a device can take that long. Keep it below 120 seconds, because appium-mcp stops waiting then and sends the command again.

appium-mcp 3.3.12 sends the coordinator token only on session creation. Every later command gets `401`, which appium-mcp reports as `WebDriverError: [object Object]`. A small loopback proxy that adds the token to every request fixes this.

### Start the auth proxy

Save this as `auth-proxy.mjs`. It needs Node and no packages.

```js
// Loopback proxy: adds the coordinator token to WebDriver calls of leases, nothing else.
import http from 'node:http'
import https from 'node:https'
import {readFileSync} from 'node:fs'
import {pipeline} from 'node:stream'

const port = Number(process.argv[2] || 8091)
const target = new URL(process.env.COORDINATOR_URL)
const token = readFileSync(process.env.COORDINATOR_TOKEN_FILE, 'utf8').trim()
const client = target.protocol === 'https:' ? https : http
const hosts = [`127.0.0.1:${port}`, `localhost:${port}`]
const allowed = /^\/api\/v1\/leases\/[0-9a-f-]+\/webdriver(\/|$)/
http.createServer((req, res) => {
  const refuse = (code, text) => res.writeHead(code).end(text)
  // Browsers send Origin or Sec-Fetch-Site, appium-mcp sends neither.
  if (!hosts.includes(req.headers.host) || req.headers.origin || req.headers['sec-fetch-site']) {
    return refuse(403, 'Forbidden')
  }
  if (!URL.canParse(req.url, target)) return refuse(400, 'Bad request')
  const {pathname, search} = new URL(req.url, target)
  // An encoded slash or backslash could leave the allowed path once a server decodes it.
  if (!allowed.test(pathname) || /%2f|%5c/i.test(pathname)) return refuse(403, 'Forbidden')
  const upstream = client.request({
    host: target.hostname, port: target.port || undefined, method: req.method,
    path: target.pathname.replace(/\/$/, '') + pathname + search,
    headers: {...req.headers, host: target.host, authorization: `Bearer ${token}`}
  }, up => {
    res.writeHead(up.statusCode, up.headers)
    pipeline(up, res, () => {})
  })
  upstream.on('error', error => {
    if (res.headersSent) res.destroy()
    else refuse(502, String(error))
  })
  res.on('close', () => { if (!res.writableFinished) upstream.destroy() })
  req.pipe(upstream)
}).listen(port, '127.0.0.1')
```

Start it and leave it running:

```sh
COORDINATOR_URL=https://coordinator.example.org COORDINATOR_TOKEN_FILE=PROJECT_TOKEN_FILE \
  node auth-proxy.mjs 8091
```

If a private CA signed the coordinator's certificate, add `NODE_EXTRA_CA_CERTS=/path/to/ca.pem` to the proxy command. curl does not read that variable: add the line `cacert = "/path/to/ca.pem"` to the curl config files in this guide. `stc adb` commands take `--ca-file /path/to/ca.pem`. `stc auth` has no such option, so set `NODE_EXTRA_CA_CERTS` for it.

The proxy keeps the token out of the tool arguments and cannot list, request or release leases. It refuses requests from web pages, but any local process can use it, so run it on a machine you trust and stop it when you are done.

### Add appium-mcp

appium-mcp 3.3.12 needs Node.js 22.23.4, 24.22.1 or 26.12.1, or a later release of the same major version (for 26, any later version).

Allow only the proxy as a server. appium-mcp otherwise accepts any HTTP or HTTPS URL. The coordinator adds the lease's capabilities (`platformName`, `automationName` and so on) itself, so appium-mcp needs no capability settings. If you change the proxy port, change it in the regex too.

```sh
claude mcp add appium-mcp \
  -e REMOTE_SERVER_URL_ALLOW_REGEX='^http://127\.0\.0\.1:8091/api/v1/leases/[0-9a-f-]+/webdriver$' \
  -e REMOTE_SERVER_ENABLE_DIRECT_CONNECT=false \
  -e NO_UI=1 \
  -- npx -y appium-mcp@3.3.12
```

Or as JSON:

```json
{
  "mcpServers": {
    "appium-mcp": {
      "command": "npx",
      "args": ["-y", "appium-mcp@3.3.12"],
      "env": {
        "REMOTE_SERVER_URL_ALLOW_REGEX": "^http://127\\.0\\.0\\.1:8091/api/v1/leases/[0-9a-f-]+/webdriver$",
        "REMOTE_SERVER_ENABLE_DIRECT_CONNECT": "false",
        "NO_UI": "1"
      }
    }
  }
}
```

iOS leases use the same proxy and settings. [Request a device](#request-a-device) lists what differs.

### Prepare the renew script

WebDriver traffic does not renew a lease. An active lease lasts 180 seconds, so a separate process has to renew it. Save this as `renew.sh` before you request a device, and run `chmod +x renew.sh`. It keeps trying after a network error or a 5xx answer, and stops when the token is refused (401 or 403) or the lease has ended (404, 409 or 410).

```sh
#!/bin/sh
# usage: renew.sh LEASE_ID [INTERVAL_SECONDS]
: "${COORDINATOR_URL:?}" "${CURL_CONFIG:?}"
while :; do
  code=$(curl -s -m 20 -o /dev/null -w '%{http_code}' --config "$CURL_CONFIG" -X POST \
    -H 'Content-Type: application/json; charset=utf-8' -d '{}' \
    "${COORDINATOR_URL%/}/api/v1/leases/$1/renew")
  echo "$(date +%T) renew $code"
  case $code in 401|403|404|409|410) exit 1 ;; esac
  sleep "${2:-30}"
done
```

### Request a device

Send a request, poll it until it has a `leaseId`, then poll the lease until it is `active`. See [Request and use a device](coordinator.md#request-and-use-a-device).

Keep the token out of the process list with a private curl config file:

```sh
(rm -f curl.conf; umask 077; printf 'header = "Authorization: Bearer %s"\n' "$(cat PROJECT_TOKEN_FILE)" > curl.conf)
KEY=agent-$(node -p 'crypto.randomUUID()')
curl --fail --config curl.conf \
  -H 'Content-Type: application/json; charset=utf-8' -H "Idempotency-Key: $KEY" \
  -d "{\"runId\":\"$KEY\",\"runner\":\"appium\",\"platform\":\"Android\",\"maxDurationSeconds\":1800}" \
  https://coordinator.example.org/api/v1/requests
curl --fail --config curl.conf \
  https://coordinator.example.org/api/v1/requests/REQUEST_ID
curl --fail --config curl.conf \
  https://coordinator.example.org/api/v1/leases/LEASE_ID
```

Use a new random key for each request. A repeated key returns the earlier request for 7 days, or HTTP 409 if the payload changed. Two agents that use the same key and project token get the same lease, and the first one to finish releases the device under the other.

For iOS, send `"platform":"iOS"`. Two things differ from Android:

- The request stays `queued` until STF reports a WebDriverAgent signing profile that is valid for `maxDurationSeconds` plus five minutes. The report must be less than an hour old, so keep the clocks of the coordinator and the iOS provider in sync.
- Unlock the iPhone before you request it, and use one without a passcode. STF can report a locked iPhone as ready. The session then starts, but apps don't open. If locking and unlocking from STF work on that iPhone, the operator can let STF wake it for each lease with [`--auto-screen-sleep`](ios-provider.md#health-signing-and-recovery).

Start renewing as soon as the lease is `active`:

```sh
COORDINATOR_URL=https://coordinator.example.org CURL_CONFIG=curl.conf ./renew.sh LEASE_ID 30 &
echo $! > renew.pid
```

The last argument is the interval. It must not exceed the lease's `heartbeatIntervalSeconds`. Operators can change the 180-second lifetime and the 30-second heartbeat with the coordinator options `--lease-ttl-seconds` and `--heartbeat-interval-seconds`.

### Create the session

Ask the agent to call `appium_session_management` with these arguments. Use the proxy host, not the host in `webdriverUrl`.

```json
{
  "action": "create",
  "platform": "general",
  "remoteServerUrl": "http://127.0.0.1:8091/api/v1/leases/LEASE_ID/webdriver"
}
```

No `capabilities` are needed. The coordinator adds the lease's capabilities to the request, and the app need not be named. Then tell the agent to open the app with `appium_app_lifecycle`, first `terminate`, then `activate`. The `id` is the package name on Android and the bundle ID on iOS, for example `com.apple.Preferences`. The lease pins `noReset`, so an app that is already running is not brought to the front by the session itself, and `forceAppLaunch` is not accepted.

### Why `platform=general`

With `platform` set to `android` or `ios`, appium-mcp adds capabilities of its own, and the coordinator refuses them:

- It sets `appium:newCommandTimeout` to 300. The lease pins it to 120. The coordinator answers `A requested capability conflicts with the allocated connection`.
- It adds `appium:settings[...]` defaults. These are not on the coordinator's list of accepted options. The coordinator answers `A requested capability is unsupported or has an invalid value`.

`general` passes the capabilities through unchanged. If an app you name is not installed, Appium refuses the session and the lease stays active, so you can retry.

### Limitations

- Renewing cannot extend a lease past `maxDurationSeconds`, 1800 seconds in the example. The lease's `deadlineAt` shows when it ends. The coordinator allows up to 21600 seconds (6 hours) by default.
- After more than 120 seconds without a command, the Appium session ends. The lease pins `newCommandTimeout` to 120, and renewing the lease does not change that. The lease stays active, so the agent can `create` a new session on the same device. On versions up to 3.11.0, the new `create` fails with `Lease already has an Appium session`: release the lease and request a new one.
- A command that takes longer than the coordinator's `--upstream-timeout-seconds` (30 by default) ends the lease, even while you renew it. The coordinator answers 502 and quarantines the lease until it has cleaned up. appium-mcp retries after a 502, so the agent sees only `Lease is no longer active`. Request a new device.
- Restarting the coordinator ends every lease. `renew.sh` then gets HTTP 409 and stops. Request a new device.
- If you stop renewing, the lease expires after 180 seconds. The next command fails with `Lease is no longer active`.

### Release

1. Ask the agent to delete the session with `appium_session_management` and `"action": "delete"`.
2. Stop the renew loop.
3. Release the lease. The coordinator answers HTTP 202 and cleans the device before it returns to the pool.

```sh
kill "$(cat renew.pid)"
curl --fail --config curl.conf -X DELETE \
  https://coordinator.example.org/api/v1/leases/LEASE_ID
```

Stop the proxy and delete `curl.conf` when you no longer need them. appium-mcp deletes sessions it created when the client disconnects.

## Security

The agent gets about the same access as a person at the device.

- Create a dedicated STF account for agents. An access token has no limits of its own: it reaches every device in the account's [groups](GroupFeature.pdf). New users and new devices start in the `Common` group, so remove the account from it and add it to a group with only test devices. For route C, give each agent its own coordinator project token, never the operator token.
- Keep tokens in files, the MCP client's environment or its configuration, not in prompts, chat or command lines. Anything the agent sees can leak into its output or logs. An agent that can run commands on your computer can read token files that your user can read, so run it as another user or in a container. Delete the token and curl config files when you are done.
- Text on the device's screen, such as a web page, a message or a notification, can carry instructions that the agent follows (prompt injection). Open only content you trust, and don't let the agent approve its own risky actions.
- In routes A and B, anything that can run `adb` on your computer has a full shell on the device. In route C the agent gets what Appium allows. In all routes, use devices without personal data, accounts or work profiles.
- Keep device cleanup on (it is by default). When an Android device is released, STF uninstalls apps the agent installed. Versions newer than 3.11.0 also stop processes left running in the background, such as mobile-mcp's device server, and remove new files from `/data/local/tmp`.
- Don't let the agent run `adb root`. It restarts `adbd`, which ends the session. Versions newer than 3.11.0 then clean up and switch `adbd` back before anyone else gets the device. With older ones, reserve the device again, remove what the agent left, and release it.
- STF does not clean iPhones. Apps, their data and changed settings stay for the next user, and the last app stays open.
- On Android, cleanup is not a factory reset. Most changed settings, data in apps that were already installed and files in other folders, such as `/sdcard`, stay for the next user. Operators can empty more folders with the provider option `--cleanup-folder`, and have some settings put back with [`--cleanup-restore-settings`](DEPLOYMENT.md#stf-providerservice).
- A provider started with `--no-cleanup` leaves mobile-mcp's device server and `/data/local/tmp/mobilecli.*` on the device, and the server can break the next user's Appium session. There, remove them before you release the device: `adb -s DEVICE shell "pkill -f '[D]eviceServer'; rm -rf /data/local/tmp/mobilecli.*"`.
- Release devices when the work ends. As a safety net, set a short `timeout` in route B and a short `maxDurationSeconds` in route C. Route A uses the provider's idle timeout.
- Restrict `REMOTE_SERVER_URL_ALLOW_REGEX` to the proxy URL as above, so a prompt cannot point appium-mcp at another server. It checks only a `remoteServerUrl` that the agent passes. Without one, `platform=android` or `ios` starts a local driver for devices connected to your computer.
- Set `REMOTE_SERVER_ENABLE_DIRECT_CONNECT=false`. Without it, a server reply could move the session to a host that the allow-regex never checked. HTTP redirects are not checked either, so use only a coordinator you trust.
- Set `MOBILEMCP_DISABLE_TELEMETRY=1` for mobile-mcp.
- Prefer route A to route B, which needs the provider ports open to the client.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| `adb devices` shows the endpoint as `unauthorized` | The public ADB key is not registered under **Settings → Keys → ADB Keys**. |
| mobile-mcp lists no device | The `stc` process has ended, or mobile-mcp cannot find `adb`. Set `ANDROID_HOME`. |
| `Device "127.0.0.1:PORT" not found` | The tunnel ended, or the device was released with **Stop Using** or after 15 idle minutes. Run `stc adb connect DEVICE_SERIAL` again. |
| The tunnel closes after an hour | This is the tunnel lifetime. Run `stc adb connect DEVICE_SERIAL` again. |
| `device server did not start within 5s` on a tap, button press or text input | STF is 3.11.0 or older. See the note in route A. |
| `UiAutomation not connected` when creating an Appium session | A mobile-mcp server is still running on the device. Versions newer than 3.11.0 stop it on release, unless the provider runs with `--no-cleanup` or the server was started outside an STF session, for example over ADB on the provider host. Stop it with `adb -s DEVICE shell "pkill -f '[D]eviceServer'; rm -rf /data/local/tmp/mobilecli.*"`. |
| `WebDriverError: [object Object]`, or `401` after the session was created | appium-mcp is not using the auth proxy. Check `remoteServerUrl`. |
| `A requested capability conflicts with the allocated connection` | You used `platform=android` or `ios`. Use `platform=general`. |
| `A requested capability is unsupported or has an invalid value` | A capability is not accepted, for example `appium:settings[...]`. See the accepted list in [coordinator.md](coordinator.md#request-and-use-a-device). |
| `A session is either terminated or not started` | The session ended, usually after 120 seconds idle. Create a new one on the same lease. |
| `Lease already has an Appium session` | The lease's session is still running, or Grid doesn't confirm that it ended. Delete that session first. If that doesn't help, release the lease and request a new one. |
| An iOS request stays `queued` | The iPhone is busy or not ready, no Grid slot has its UDID and iOS version, or its signing report is missing, too old or expires too soon. See [Request a device](#request-a-device). |
| `Unable to launch … because the device was not, or could not be, unlocked` | The iPhone is locked. Unlock it and activate the app again. |
| `Lease is no longer active` | The renew loop stopped, its interval was too long, the lease reached `maxDurationSeconds`, or a command took longer than the coordinator's `--upstream-timeout-seconds`. Request a new device. |
| `Invalid remoteServerUrl "…" … Pass a valid http(s) URL without a query or fragment` | The URL does not match `REMOTE_SERVER_URL_ALLOW_REGEX`. Use the proxy URL. |
| The proxy answers 502 with `self-signed certificate` or `unable to verify the first certificate` | A private CA signed the coordinator's certificate. See [Start the auth proxy](#start-the-auth-proxy). |
| The proxy answers 403 | The path is not a lease's WebDriver path, the `Host` header is not `127.0.0.1:PORT` or `localhost:PORT`, or the request has an `Origin` or `Sec-Fetch-Site` header, as requests from a browser do. |
