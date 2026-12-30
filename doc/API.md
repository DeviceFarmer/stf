# STF API

## Overview

STF API is a RESTful API which allows you to reserve and release any STF device. Internally STF uses [Swagger](http://swagger.io/) interface for its API implementation. For those who don't know about Swagger, Swagger provides specifications for RESTful apis. By using it you can generate documentation and client SDKs in various language automatically for Swagger-enabled apps. This gives you power to use STF APIs in any language of your favorite. You can read more about Swagger [here](http://swagger.io/getting-started/).

## Swagger documentation

Swagger documentation for the API is available [here](https://vbanthia.github.io/angular-swagger-ui).

## APIs

- [Authentication](#authentication)
- [Devices](#devices)
- [User](#user)
- [Usage history](#usage-history)

A few [examples](#examples) are also provided. The archived [stf-appium-example](https://github.com/DeviceFarmer/stf-appium-example) repository has an older, more advanced example of using the API with Appium.

### Authentication

STF uses OAuth 2.0 for authentication. In order to use the API, you will first need to generate an access token. Access tokens can be easily generated from the STF UI. Just go to the **Settings** tab and generate a new access token in **Keys** section. Don't forget to save this token somewhere, you will not be able to see it again.

The access token must be included in every request.

CI jobs can use an OIDC ID token from GitLab CI or GitHub Actions in place of an access token, if the operator has configured its issuer. The job then acts as the STF user who started it. See [Trusted issuers](trusted-issuers.md).

Using cURL:

```bash
curl -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/user
```

Using Node.js:

```js

var Swagger = require('swagger-client');

var SWAGGER_URL = 'https://stf.example.org/api/v1/swagger.json';
var AUTH_TOKEN  = 'xx-xxxx-xx';

// Without Promise
var client = new Swagger({
  url: SWAGGER_URL
, authorizations: {
    accessTokenAuth: new Swagger.ApiKeyAuthorization('Authorization', 'Bearer ' + AUTH_TOKEN, 'header')
  }
, success: function() {
    client.user.getUser(function(user) {
      console.log(user.obj)
    })
 }
});

// Using Promise
var clientWithPromise = new Swagger({
  url: SWAGGER_URL
, usePromise: true
, authorizations: {
    accessTokenAuth: new Swagger.ApiKeyAuthorization('Authorization', 'Bearer ' + AUTH_TOKEN, 'header')
  }
})

clientWithPromise.then(function(api) {
  api.user.getUser()
    .then(function(res) {
      console.log(res.obj.user.email)
      // vishal@example.com
    })
})
```

### Pretty printing output

Please use [jq](https://stedolan.github.io/jq/manual/) for pretty printing. It's very easy to use:

```sh
curl -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/devices | jq .
```

It also provides much more complex patterns for retrieving and/or filtering data.

### Devices

See [Device states](device-states.md) for the meaning of the device fields, such as `present`,
`status`, `ready`, `owner`, `using`, `claimed` and `maintenance`.

#### GET /devices

List **all** STF devices (including disconnected or otherwise inaccessible devices).

```bash
GET /api/v1/devices
```

Using cURL:

```bash
curl -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/devices
```

Using Node.js:

```js
clientWithPromise.then(function(api) {
  api.devices.getDevices()
    .then(function(res) {
      console.log(res.obj.devices.length)
      // 50
    })
})

// OR
clientWithPromise.then(function(api) {
  api.devices.getDevices({fields: 'serial,using,ready'})
    .then(function(res) {
      console.log(res.obj.devices)
      // [ { serial: 'xxxx', using: false, ready: true },
      //   { serial: 'yyyy', using: false, ready: true }]
    })
})
```

#### GET /devices/{serial}

Returns information about a specific device.

```bash
GET /api/v1/devices/{serial}
```

Using cURL:

```bash
curl -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/devices/xxxxxxxxx
```

Using Node.js:

```js
clientWithPromise.then(function(api) {
  api.devices.getDeviceBySerial({serial: 'xxxx'})
    .then(function(res) {
      console.log(res.obj.device.serial)
      // xxxx
    })
})

// OR
clientWithPromise.then(function(api) {
  api.devices.getDeviceBySerial({serial: 'xxxx', fields: 'serial,using,ready'})
    .then(function(res) {
      console.log(res.obj.device)
      // { serial: 'xxxx', using: false, ready: true }
    })
})
```

#### PUT /devices/{serial}/maintenance

Administrators only. Puts a device into maintenance, for example when it is stuck on a system
dialog and tests keep failing on it. Nobody but an administrator taking the device by hand can
use it from then on. Automation reservations and ADB reservations
(`POST /api/v1/user/devices/{serial}/adbReservation`) are refused to everyone, administrators
included. An administrator's own registered ADB key still works. Whoever holds the device keeps it
until they release it. See [Maintenance](device-states.md#maintenance-maintenance).

```bash
PUT /api/v1/devices/{serial}/maintenance
```

Using cURL:

```bash
curl -X PUT --header "Content-Type: application/json" --data '{"reason":"Stuck on a system dialog"}' -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/devices/xxxxxxxxx/maintenance
```

The `reason` is required, 1 to 500 characters. Calling it again replaces the reason.

#### DELETE /devices/{serial}/maintenance

Administrators only. Takes a device out of maintenance, so everyone can use it again.

```bash
curl -X DELETE -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/devices/xxxxxxxxx/maintenance
```

### User

#### GET /user

Returns information about yourself (the authenticated user).

```bash
GET /api/v1/user
```

Using cURL:

```bash
curl -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/user
```

Using Node.js:

```js
clientWithPromise.then(function(api) {
  api.user.getUser()
    .then(function(res) {
      console.log(res.obj.user.email)
      // vishal@example.com
    })
})
```

#### GET /user/devices

Returns a list of devices currently being used by the authenticated user.

```bash
GET /api/v1/user/devices
```

Using cURL:

```bash
curl -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/user/devices
```

Using Node.js:

```js
clientWithPromise.then(function(api) {
  api.user.getUserDevices()
    .then(function(res) {
      console.log(res.obj.devices.length)
      // 1
    })
})

// OR
clientWithPromise.then(function(api) {
  api.user.getUserDevices({fields: 'serial,using,ready'})
    .then(function(res) {
      console.log(res.obj.devices)
      // [ { serial: 'xxxx', using: true, ready: true } ]
    })
})
```

#### POST /user/devices

Reserves a device for the authenticated user. By default, `usage` is
`automation` and the STF UI is view only, even for the owner. Group members
can [watch an Android session](automation-viewer.md). STF pauses interactive
video on iOS devices and simulators during automation.

For a direct reservation, `timeout` is the idle timeout in milliseconds.
Omit it to use the provider's group timeout. Save `owner.reservationId` and
`deviceChannel` from the response to [release this reservation](#delete-userdevicesserial).

To reserve a device for someone to use by hand in the STF UI, send
`"usage": "manual"`. The device is then reserved like the UI's **Use** button
and its `usage` stays `null`. `"manual"` cannot be combined with `leaseId` or
`screenLifecycle`.

A device in maintenance is refused with `403` and "Device is under maintenance", except to an
administrator who sends `"usage": "manual"`. `POST /api/v1/user/devices/{serial}/adbReservation`
refuses it to administrators too.

```bash
POST /api/v1/user/devices
```

Using cURL:

```bash
curl -X POST --header "Content-Type: application/json" --data '{"serial":"EP7351U3WQ"}' -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/user/devices
```

Using Node.js:

```js
var device = {serial: 'EP7351U3WQ', timeout: 900000}

clientWithPromise.then(function(api) {
  return api.user.addUserDevice({device: device})
    .then(function(res) {
      console.log(res.obj)
      // { success: true, owner: { reservationId: '...', ... }, deviceChannel: '...', ... }
    })
})
.catch(function(err) {
  console.log(err)
})
```

#### GET /user/devices/{serial}

Returns information about a specific device owned by the authenticated user.

```bash
GET /api/v1/user/devices/{serial}
```

Using cURL:

```bash
curl -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/user/devices/{serial}
```

Using Node.js:

```js
clientWithPromise.then(function(api) {
  return api.user.getUserDeviceBySerial({serial: 'xxxx'})
    .then(function(res) {
      console.log(res.obj.device.serial)
      // xxxx
    })
})
.catch(function(err) {
  console.log(err)
})

// OR
clientWithPromise.then(function(api) {
  return api.user.getUserDeviceBySerial({serial: 'xxxx', fields: 'serial,using,ready'})
    .then(function(res) {
      console.log(res.obj.device)
      // { serial: 'xxxx', using: true, ready: true }
    })
})
.catch(function(err) {
  console.log(err)
})
```

#### DELETE /user/devices/{serial}

Releases a device owned by the authenticated user. Close the test session before
releasing its reservation, including in cleanup after a failed test. Release
coordinator-managed devices through the coordinator so it can verify transport
and session cleanup.

```bash
DELETE /api/v1/user/devices/{serial}
```

For CI, pass both `reservationId` and `deviceChannel` as query parameters to
release only the reservation the job acquired. If the reservation changes,
STF can return HTTP 409. Never retry without the parameters, as that could
release a newer reservation.

The examples use the original [POST response](#post-userdevices). Set
`RESERVATION_ID` to `owner.reservationId` and `DEVICE_CHANNEL` to `deviceChannel`.

```bash
curl --fail --get -X DELETE -H "Authorization: Bearer YOUR-TOKEN-HERE" \
  --data-urlencode "reservationId=${RESERVATION_ID:?}" \
  --data-urlencode "deviceChannel=${DEVICE_CHANNEL:?}" \
  https://stf.example.org/api/v1/user/devices/EP7351U3WQ
```

The same request with Node.js uses the two environment variables.

```js
clientWithPromise.then(function(api) {
  var reservationId = process.env.RESERVATION_ID
  var deviceChannel = process.env.DEVICE_CHANNEL
  if (!reservationId || !deviceChannel) {
    throw new Error('Missing reservation ID or device channel')
  }
  return api.user.deleteUserDeviceBySerial({serial: 'EP7351U3WQ', reservationId, deviceChannel})
    .then(function(res) {
      console.log(res.obj)
      // { success: true, description: 'Device successfully removed' }
    })
})
.catch(function(err) {
  console.error(err)
  process.exitCode = 1
})
```

#### Automation leases

Only configured STF service accounts can create or renew managed automation
leases. Set `STF_API_AUTOMATION_LEASE_ACCOUNTS` on each API replica to a
comma-separated list of exact account emails. An empty list disables managed
capture and renewal. Requests without a `leaseId` use the existing reservation API.

To create a managed lease, include a unique `leaseId` in
`POST /api/v1/user/devices`. The response echoes that ID. Use the same account
and lease ID for renewal and release. A former service account can release its
existing lease after removal from the list. Each capture needs a new lease ID.

| Method | STF API path | JSON body |
| --- | --- | --- |
| POST | `/api/v1/user/devices/{serial}/automation/renew` | `{"leaseId":"example-lease","timeout":180000}` |
| POST | `/api/v1/user/devices/{serial}/automation/release` | `{"leaseId":"example-lease"}` |

Managed capture and renewal timeouts are in milliseconds, up to 73 minutes.
The provider fixes an absolute deadline of 24 hours and 73 minutes from
capture. Renewal cannot extend it. Test clients call the
[coordinator API](coordinator.md), which also enforces the worker's own
duration limit. Operators release coordinator leases through that API so it
can confirm Appium cleanup before handing the device back.

A successful release waits for the matching provider cleanup and its durable
database receipt. STF keeps the latest release receipt for each device. Repeating
that exact release with the original account can return the receipt after the
device has changed owners. It leaves the current reservation intact.

#### POST /user/devices/{serial}/remoteConnect

Allows you to retrieve the remote debug URL (i.e. an `adb connect`able address) for a device the authenticated user controls.

_Note that if you haven't added your ADB key to STF yet, the device may be in unauthorized state after connecting to it for the first time. We recommend you make sure your ADB key has already been set up properly before you start using this API. You can add your ADB key from the settings page, or by connecting to a device you're actively using in the UI and responding to the dialog that appears._

```bash
POST /api/v1/user/devices/{serial}/remoteConnect
```

Using cURL:

```bash
curl -X POST -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/user/devices/{serial}/remoteConnect
```

Using Node.js:

```js
clientWithPromise.then(function(api) {
  return api.user.remoteConnectUserDeviceBySerial({serial: 'CB5125LBYM'})
    .then(function(res) {
      console.log(res.obj.remoteConnectUrl)
      // $PROVIDER_IP:16829
    })
})
.catch(function(err) {
  console.log(err)
  // {"success":false,
  //  "description":"Device is not owned by you or is not available"}' }
})
```

#### DELETE /api/v1/user/devices/{serial}/remoteConnect

Disconnect a remote debugging session.

```bash
DELETE /api/v1/user/devices/{serial}/remoteConnect
```

Using cURL:

```bash
curl -X DELETE -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/user/devices/{serial}/remoteConnect
```

Using Node.js:

```js
clientWithPromise.then(function(api) {
  return api.user.remoteDisconnectUserDeviceBySerial({serial: 'CB5125LBYM'})
    .then(function(res) {
      console.log(res.obj)
      // { success: true,
    //     description: 'Device remote disconnected successfully' }
    })
})
.catch(function(err) {
  console.log(err)
  // {"success":false,"description":"Device is not owned by you or is not available"}
})
```

#### GET /user/devices/{serial}/screenshot

Takes a screenshot of a device you are using and returns the picture itself, in full size and in the
current orientation. It is a JPEG, or a PNG from an iPhone (see `Content-Type`).

```bash
GET /api/v1/user/devices/{serial}/screenshot
```

Using cURL:

```bash
curl -f -o screenshot.jpg -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/user/devices/{serial}/screenshot
```

Errors are JSON, so `-f` keeps them out of the file.

* `?reservationId=` is optional: the call then fails with 409 unless this reservation still has the
  device. Use it when several scripts share an account. The ID is `owner.reservationId` in the
  answer of `POST /user/devices`.
* Direct Android reservations support both modes. iOS devices and simulators require
  `"usage": "manual"`. During iOS automation or a coordinator lease on either platform,
  this call returns 409. Use Appium for the screenshot.
* It can take up to 75 seconds until a call fails with 504. If the device disconnects meanwhile, the
  answer comes at once.
* The call answers 501 if the API unit runs without `--storage-url`, see
  [DEPLOYMENT.md](DEPLOYMENT.md#stf-apiservice).
* The picture also stays in the storage of STF, like the screenshots taken in the UI.

#### POST /user/devices/{serial}/input/...

Taps, swipes, types or presses a key on a device you are using.

```bash
POST /api/v1/user/devices/{serial}/input/tap
POST /api/v1/user/devices/{serial}/input/swipe
POST /api/v1/user/devices/{serial}/input/text
POST /api/v1/user/devices/{serial}/input/key
```

Using cURL:

```bash
curl -X POST -H "Authorization: Bearer YOUR-TOKEN-HERE" -H "Content-Type: application/json" --data '{"x": 540, "y": 1200}' https://stf.example.org/api/v1/user/devices/{serial}/input/tap
```

| Call | Body |
| --- | --- |
| `tap` | `{"x": 540, "y": 1200}`. With `"duration": 1000` it is a long press of that many milliseconds, up to 5000 |
| `swipe` | `{"from": {"x": 540, "y": 1800}, "to": {"x": 540, "y": 600}, "duration": 300}`. The duration is optional, from 50 to 5000 |
| `text` | `{"text": "hello"}`, up to 1000 characters. Android can type ASCII characters, line breaks and tabs |
| `key` | `{"key": "back"}`. One of `home`, `back`, `app_switch`, `menu`, `enter`, `del`, `forward_del`, `tab`, `escape`, `dpad_up`, `dpad_down`, `dpad_left`, `dpad_right`, `dpad_center`, `page_up`, `page_down`, `move_home`, `move_end`, `volume_up`, `volume_down`, `volume_mute`, `power`, `wakeup` and `sleep` |

* Coordinates are pixels of the [screenshot](#get-userdevicesserialscreenshot) in the current
  orientation, from its top left corner. A point outside the screen is refused with 400, and the
  answer tells the current size.
* `Tap sent` means just that: the device does not confirm input. Take a screenshot to see what
  happened.
* `?reservationId=` and reservations for `automation` work as for the screenshot.
* A device has one touch at a time. During a touch from the API another one can answer 409. A touch
  in the browser ends the one from the API, and the other way round.
* If you close the connection during a swipe or a long press, the finger is lifted at once.
* On a foldable that was folded or unfolded since STF started to use it, a touch starts only when all
  of it has arrived, and takes one second at most. For some seconds after folding, and after
  reserving a device that was folded with its screen off, touches may have no effect.
* An iPhone only has the keys `home`, `del` and `enter`. It takes touches below iOS 27, and in
  simulators. Everything else answers 501.

#### GET /user/devices/{serial}/uiTree

Lists the visible elements of the screen of a device you are using, for example to find out where to
tap.

```bash
GET /api/v1/user/devices/{serial}/uiTree
```

Using cURL:

```bash
curl -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/user/devices/{serial}/uiTree
```

```json
{
  "success": true,
  "description": "UI tree",
  "screen": {"width": 1080, "height": 2400},
  "elements": [
    {
      "type": "android.widget.TextView",
      "id": "android:id/title",
      "text": "Battery",
      "bounds": {"x": 189, "y": 1290, "width": 172, "height": 74}
    }
  ],
  "truncated": false
}
```

* Bounds are pixels of the screenshot, as the input calls take them, cut at the edge of the screen.
  Elements without an ID, a text and a description are left out unless they are clickable.
* `clickable` is only there when it is true. A text is often inside of the clickable element, and a
  tap on the text works as well.
* The answer has up to 1000 elements and 1000 characters of a text. `truncated` tells whether
  something was left out.
* Android needs the screen to be still for a moment, so during a video or an animation the answer can
  be 500. Try again then. This uses `uiautomator dump`, which can disturb UI Automator tests, such as
  those of Appium, on the same device.
* On a foldable that was folded or unfolded since STF started to use it, bounds can be wrong.
* `?reservationId=` and reservations for `automation` work as for the screenshot.
* Of the iPhones only simulators can do this, others answer 501. The first call can take minutes until
  WebDriverAgent is ready: it answers 504 after 60 seconds, so try again.

#### GET /user/accessTokens

Returns the titles of all valid access tokens for the authenticated user.

```bash
GET /api/v1/user/accessTokens
```

Using cURL:

```bash
curl -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/user/accessTokens
```

Using Node.js:

```js
clientWithPromise.then(function(api) {
  return api.user.getUserAccessTokens()
    .then(function(res) {
      console.log(res.obj)
      // { success: true, titles: [ 'token-1', 'token-2' ] }
    })
})
.catch(function(err) {
  console.log(err)
})
```

#### Adb public keys

An adb client gets into the devices you control through remote connect when its key is registered
to you. These endpoints manage those keys, so automation that only has an access token can clean
up after itself.

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| GET | `/api/v1/user/adbPublicKeys` | | Title and fingerprint of each of your keys |
| POST | `/api/v1/user/adbPublicKeys` | `{"publickey":"<contents of adbkey.pub>","title":"ci-runner"}` | `200` with the key's title and fingerprint when it is yours (also when it already was), `409` when it belongs to another user, `400` when it can not be parsed |
| DELETE | `/api/v1/user/adbPublicKeys/{fingerprint}` | | `200` when removed, `404` when you have no such key |

```bash
curl -X POST -H "Authorization: Bearer YOUR-TOKEN-HERE" -H "Content-Type: application/json" \
  --data "{\"publickey\": \"$(cat ~/.android/adbkey.pub)\", \"title\": \"ci-runner\"}" \
  https://stf.example.org/api/v1/user/adbPublicKeys

curl -H "Authorization: Bearer YOUR-TOKEN-HERE" https://stf.example.org/api/v1/user/adbPublicKeys
# {"success":true,"description":"Adb Public Keys Information",
#  "adbPublicKeys":[{"title":"ci-runner","fingerprint":"8e:4f:...:1d"}]}

curl -X DELETE -H "Authorization: Bearer YOUR-TOKEN-HERE" \
  https://stf.example.org/api/v1/user/adbPublicKeys/8e:4f:...:1d
```

A removed key stops working for new adb connections right away. Connections that are already open
stay open until they close or the device is released.

### Usage history

Each time a user takes a device and later releases it (or it times out, disconnects or is taken
over), STF records a session. The endpoints below return the sessions that overlap the time window
`[from, to)`: started before `to`, and still open or ended after `from`. Without `from` and `to`
the window is the last 30 days. Times are RFC 3339 date-times such as `2026-12-01T00:00:00Z`; a
`+02:00` offset has to be URL-encoded as `%2B02:00`. `from` must be before `to`, otherwise the
answer is `400`.

`durationSeconds` is the length of the whole session, not clipped to the window; an open session
(`open: true`, no `end`) is counted up to now. `email` and `name` are `null` for a user who has
since been deleted. Add `format=csv` to get a `text/csv` attachment (`stf-usage.csv`) with the
columns `id,serial,model,manufacturer,platform,provider,email,name,usage,automation,start,end,durationSeconds,endReason`.
Only the `format` parameter selects CSV: the `Accept` header is ignored. Times outside the years
1400 to 9999 are refused with `400`, including a `to` whose default `from` (30 days earlier) would
fall before 1400.

Without more parameters you get all sessions of the window, the oldest first. On a busy farm that is
a lot of data for a long window, so you can ask for a part of them:

- `limit` and `offset` return one page. `total` in the answer is the number of sessions on all pages.
  Give the same `from` and `to` for every page: their defaults move with the time.
- `sort` is one of `start` (default), `end`, `duration`, `device`, `serial`, `name` and `email`;
  `order` is `asc` (default) or `desc`.
- `search` selects the sessions whose device name, serial, user name or email contains a text. With a
  leading `!` it selects the other ones. Search and sorting take the name of a deleted user as
  `Deleted user`.

They work for CSV too, so leave them out to export everything.

The **Usage** tab in the STF settings shows the same history with [totals](#get-usagetotals) per
device and per user.

#### GET /usage

Administrators only. Returns the sessions of all users. Optional filters: `email`, `serial`.

```bash
GET /api/v1/usage
```

Using cURL:

```bash
curl -H "Authorization: Bearer YOUR-TOKEN-HERE" \
  "https://stf.example.org/api/v1/usage?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z&email=alice@example.com"
# {"success":true,"description":"Device Usage Sessions","sessions":[
#   {"id":"7c1e...","serial":"emulator-5554","email":"alice@example.com","name":"Alice",
#    "start":"2026-12-01T10:00:00.000Z","end":"2026-12-01T10:30:00.000Z","endReason":"released",
#    "usage":null,"automation":false,"model":"Pixel 8","manufacturer":"Google",
#    "platform":"Android","provider":"provider-1","durationSeconds":1800,"open":false}],"total":1}

curl -H "Authorization: Bearer YOUR-TOKEN-HERE" -o stf-usage.csv \
  "https://stf.example.org/api/v1/usage?format=csv"
```

#### GET /user/usage

Returns your own sessions. Same parameters as `GET /usage` except `email`.

```bash
GET /api/v1/user/usage
```

Using cURL:

```bash
curl -H "Authorization: Bearer YOUR-TOKEN-HERE" "https://stf.example.org/api/v1/user/usage?serial=emulator-5554"
# {"success":true,"description":"Device Usage Sessions","sessions":[
#   {"id":"9a02...","serial":"emulator-5554","email":"alice@example.com","name":"Alice",
#    "start":"2026-12-08T09:12:00.000Z","usage":"automation","automation":true,
#    "model":"Pixel 8","manufacturer":"Google","platform":"Android","provider":"provider-1",
#    "durationSeconds":420,"open":true}],"total":1}
```

#### GET /usage/totals

Administrators only. Returns the number of sessions and the time in use, per device and per user, for
the same window and with the same `email` and `serial` filters as `GET /usage`. Unlike
`durationSeconds`, `seconds` counts only the part of each session inside the window. Devices without
a session are not listed. All deleted users share one entry whose `email` is `null`.

```bash
GET /api/v1/usage/totals
```

Using cURL:

```bash
curl -H "Authorization: Bearer YOUR-TOKEN-HERE" \
  "https://stf.example.org/api/v1/usage/totals?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z"
# {"success":true,"description":"Device Usage Totals","totals":{"sessions":3,"seconds":5400,
#   "devices":[{"serial":"emulator-5554","model":"Pixel 8","manufacturer":"Google",
#     "sessions":3,"users":2,"seconds":5400}],
#   "users":[{"email":"alice@example.com","name":"Alice","sessions":2,"devices":1,"seconds":3600},
#     {"email":null,"name":null,"sessions":1,"devices":1,"seconds":1800}]}}
```

#### GET /user/usage/totals

Returns the totals of your own sessions. Same parameters as `GET /usage/totals` except `email`.

```bash
GET /api/v1/user/usage/totals
```

## Examples

### Using Shell

#### Dependencies
- [jq](https://stedolan.github.io/jq/)

```bash
#!/usr/bin/env bash

set -euxo pipefail

if [ "$DEVICE_SERIAL" == "" ]; then
    echo "Please specify device serial using ENV['DEVICE_SERIAL']"
    exit 1
fi

if [ "$STF_URL" == "" ]; then
    echo "Please specify stf url using ENV['STF_URL']"
    exit 1
fi

if [ "$STF_TOKEN" == "" ]; then
    echo "Please specify stf token using using ENV['STF_TOKEN']"
    exit 1
fi

function add_device
{
    response=$(curl -X POST -H "Content-Type: application/json" \
                 -H "Authorization: Bearer $STF_TOKEN" \
                 --data "{\"serial\": \"$DEVICE_SERIAL\"}" $STF_URL/api/v1/user/devices)

    success=$(echo "$response" | jq .success | tr -d '"')
    description=$(echo "$response" | jq .description | tr -d '"')

    if [ "$success" != "true" ]; then
        echo "Failed because $description"
        exit 1
    fi

    echo "Device $DEVICE_SERIAL added successfully"
}

function remote_connect
{
    response=$(curl -X POST \
                 -H "Authorization: Bearer $STF_TOKEN" \
                $STF_URL/api/v1/user/devices/$DEVICE_SERIAL/remoteConnect)

    success=$(echo "$response" | jq .success | tr -d '"')
    description=$(echo "$response" | jq .description | tr -d '"')

    if [ "$success" != "true" ]; then
        echo "Failed because $description"
        exit 1
    fi
    remote_connect_url=$(echo "$response" | jq .remoteConnectUrl | tr -d '"')

    adb connect $remote_connect_url

    echo "Device $DEVICE_SERIAL remote connected successfully"
}

function remove_device
{
    response=$(curl -X DELETE \
                 -H "Authorization: Bearer $STF_TOKEN" \
                $STF_URL/api/v1/user/devices/$DEVICE_SERIAL)

    success=$(echo "$response" | jq .success | tr -d '"')
    description=$(echo "$response" | jq .description | tr -d '"')

    if [ "$success" != "true" ]; then
        echo "Failed because $description"
        exit 1
    fi

    echo "Device $DEVICE_SERIAL removed successfully"
}
```

### Using NodeJs
#### Connect to a device and retrieve its remote debug URL

```js
// stf-connect.js

var Swagger = require('swagger-client');

var SWAGGER_URL = 'https://stf.example.org/api/v1/swagger.json';
var AUTH_TOKEN  = 'xx-xxxx-xx';

// Using Promise
var client = new Swagger({
  url: SWAGGER_URL
, usePromise: true
, authorizations: {
    accessTokenAuth: new Swagger.ApiKeyAuthorization('Authorization', 'Bearer ' + AUTH_TOKEN, 'header')
  }
})

var serial = process.argv.slice(2)[0]

client.then(function(api) {
  return api.devices.getDeviceBySerial({
    serial: serial
  , fields: 'serial,present,status,ready,using,owner,claimed,claimedByYou'
  }).then(function(res) {
      // check if device can be added or not
      var device = res.obj.device
      if (!device.present || device.status !== 3 || !device.ready || device.using ||
          device.owner || (device.claimed && !device.claimedByYou)) {
        console.log('Device is not available')
        return
      }

      // add device to user
      return api.user.addUserDevice({
        device: {
          serial: device.serial
        , timeout: 900000
        }
      }).then(function(res) {
        if (!res.obj.success) {
          console.log('Could not add device')
          return
        }

        // get remote connect url
        return api.user.remoteConnectUserDeviceBySerial({
          serial: device.serial
        }).then(function(res) {
          console.log(res.obj.remoteConnectUrl)
        })
      })
  })
})
```

```bash
node stf-connect.js xxxx
# $PROVIDR_IP:16829
```

#### Disconnect a device once you no longer need it

```js
var Swagger = require('swagger-client');

var SWAGGER_URL = 'https://stf.example.org/api/v1/swagger.json';
var AUTH_TOKEN  = 'xx-xxxx-xx';

var client = new Swagger({
  url: SWAGGER_URL
, usePromise: true
, authorizations: {
    accessTokenAuth: new Swagger.ApiKeyAuthorization('Authorization', 'Bearer ' + AUTH_TOKEN, 'header')
  }
})

var serial = process.argv.slice(2)[0]

client.then(function(api) {  
  return api.user.getUserDevices({
    serial: serial
  , fields: 'serial,present,ready,using,owner'
  }).then(function(res) {
      // check if user has that device or not
      var devices = res.obj.devices
      var hasDevice = false

      devices.forEach(function(device) {
        if(device.serial === serial) {
          hasDevice = true;
        }
      })

      if (!hasDevice) {
        console.log('You do not own that device')
        return
      }

      return api.user.deleteUserDeviceBySerial({
        serial: serial
      }).then(function(res) {
        if (!res.obj.success) {
          console.log('Could not disconnect')
          return
        }
        console.log('Device disconnected successfully!')
      })
  })
})
```

```bash
node stf-disconnect.js xxxx
# Device disconnected successfully!
```
