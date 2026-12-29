# Changelog

## 3.13.0 (2026-12-29)

### Highlights

**New**

* CI jobs can call the API with their own ID token instead of a stored access token, for example from GitLab CI or GitHub Actions (#1448). See `doc/trusted-issuers.md`.
* The browser can play the media sound of Android devices, if you turn it on with `--device-audio` (#1447).
* `--cleanup-restore-settings` puts device settings back when the device is released (#1442).
* Foldable iPhones show the active screen and can be controlled on it (#1456, #1457).
* `adb reverse` works through the ADB gateway (#1468).

**Better**

* Rotating a busy device from the page gets lost much less often (#1464).
* A provider notices within about a minute that adb stopped reporting devices, and a phone that moves to another provider stays available there (#1462, #1466).
* The network type is that of the SIM used for data (STFService 3.1.0).
* Touches count as fingers on devices that also support a pen (minitouch 1.3.5).
* iOS tools run from the npm package (#1446), and Macs show the real battery of an iPhone (#1455).

**Before you upgrade**

* Installing an app from a URL now needs a login, and the storage unit needs the new option `--api-url`. Docker Compose, the Helm chart and `stf local` set it. In your own deployment add it to `storage-temp` or `storage-s3`, or installing from a URL is refused (#1467).
* `adb reverse` over Remote ADB needs an adb server on the same host as the provider (#1468).
* Update the processors first, then all providers, then the ADB gateway.
* The new Compose file and Helm chart need the new image. Compose now uses RethinkDB 2.4.4 (#1452).

### All changes

* chore(deps): Bump node-forge from 1.4.4 to 1.5.0 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1444
* feat: play the media sound of Android devices in the browser by @koral-- in https://github.com/DeviceFarmer/stf/pull/1447
* fix(ios): start compiled iOS tools so that they run from the npm package by @koral-- in https://github.com/DeviceFarmer/stf/pull/1446
* fix(ui): keep the focus when switching between Devices and Details by @koral-- in https://github.com/DeviceFarmer/stf/pull/1445
* feat(device): add an option to put device settings back on release by @koral-- in https://github.com/DeviceFarmer/stf/pull/1442
* fix(device): follow the screen size after "wm size" by @koral-- in https://github.com/DeviceFarmer/stf/pull/1441
* fix(device): keep posture and rotation of a foldable for its owner by @koral-- in https://github.com/DeviceFarmer/stf/pull/1440
* fix(device): keep the saved rotation when a device loses power by @koral-- in https://github.com/DeviceFarmer/stf/pull/1439
* fix(device): put the saved rotation back exactly with auto-rotate on by @koral-- in https://github.com/DeviceFarmer/stf/pull/1437
* test: make two unit tests independent of the machine they run on by @koral-- in https://github.com/DeviceFarmer/stf/pull/1438
* fix(ui): offer Stop Using in the device list for a kept device by @koral-- in https://github.com/DeviceFarmer/stf/pull/1436
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1449
* fix(ios): answer every reservation early when the screen stays locked by @koral-- in https://github.com/DeviceFarmer/stf/pull/1435
* test: give slow unit test setup and shell tests enough time by @koral-- in https://github.com/DeviceFarmer/stf/pull/1450
* fix(ios): keep what is built on first use on a Mac in the home folder by @koral-- in https://github.com/DeviceFarmer/stf/pull/1451
* chore: update the RethinkDB image to 2.4.4 by @koral-- in https://github.com/DeviceFarmer/stf/pull/1452
* fix: keep a frame that comes while a foldable changes its posture by @koral-- in https://github.com/DeviceFarmer/stf/pull/1454
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1453
* fix(ios): show the real battery of an iPhone on a Mac by @koral-- in https://github.com/DeviceFarmer/stf/pull/1455
* fix(ios): stream and control the active screen of a foldable iPhone by @koral-- in https://github.com/DeviceFarmer/stf/pull/1457
* fix(ios): show and control the active screen of a foldable iPhone on a Mac by @koral-- in https://github.com/DeviceFarmer/stf/pull/1456
* test: let the first worker finish before the next one takes over by @koral-- in https://github.com/DeviceFarmer/stf/pull/1458
* chore(deps): Bump the npm-minor-and-patch group with 3 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1459
* docs: explain black screens of protected windows by @koral-- in https://github.com/DeviceFarmer/stf/pull/1460
* feat(api): accept OIDC ID tokens from trusted issuers by @amazingmo in https://github.com/DeviceFarmer/stf/pull/1448
* build(deps): update npm packages by @koral-- in https://github.com/DeviceFarmer/stf/pull/1463
* fix(device): try again when a rotation from the page is lost by @koral-- in https://github.com/DeviceFarmer/stf/pull/1464
* feat(catalog): illustrate CMF Phone 2 Pro, Redmi Note 10 Pro and Nexus 4 by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1461
* build(deps): update STFService to 3.1.0 and minitouch to 1.3.5 by @koral-- in https://github.com/DeviceFarmer/stf/pull/1465
* fix(provider): refresh silent ADB device subscriptions by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1462
* fix(provider): ignore the status of a device from its previous provider by @koral-- in https://github.com/DeviceFarmer/stf/pull/1466
* fix(storage): download only apps from a URL, for signed-in users by @koral-- in https://github.com/DeviceFarmer/stf/pull/1467
* feat: support adb reverse through the ADB gateway by @koral-- in https://github.com/DeviceFarmer/stf/pull/1468

### New Contributors

* @amazingmo made their first contribution in https://github.com/DeviceFarmer/stf/pull/1448

**Full Changelog**: https://github.com/DeviceFarmer/stf/compare/v3.12.0...v3.13.0

## 3.12.0 (2026-12-28)

### Highlights

**New**

* Android screens can be streamed as H.264 (#1251) once you add the scrcpy-server jar, see `doc/android-h264-screen.md`. They can then also be recorded to an MP4 file (#1337, #1405).
* Usage history per user, with a page in the settings and totals (#1242, #1325, #1401).
* An authenticated ADB gateway, also for Docker Compose and Helm (#1193, #1245, #1338, #1340).
* REST calls for screenshots, the UI elements, touch, text and keys (#1402, #1411, #1414).
* Device maintenance mode (#1234), file upload to the device storage (#1232) and scrolling with the mouse wheel (#1279).
* `stf local` on macOS works with iOS simulators and USB iPhones (#1284).
* SAML 2.0 login supports Microsoft Entra ID (#1241).

**Better**

* Devices are cleaned up and given back after a crashed worker or provider (#1353, #1373, #1419), and requests, installs and shell commands end with the session.
* STFService 3.0.1, adbkit 4.3.0, and new minicap, minitouch and device database (#1392, #1393, #1429).
* The storage units send a content policy with stored files (#1432).
* Translations are up to date in all 12 languages (#1430).

**Before you upgrade**

* Run `stf migrate` as usual: the usage history needs it.
* The HipChat notifier (`stf notify-hipchat`) is gone, as the service is (#1265).
* OpenID 2.0 login (`auth-openid`) is deprecated. Use `auth-oauth2` instead (#1347).

### All changes

* build(deps): bump the npm-minor-and-patch group with 3 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1207
* feat(adb): add an authenticated ADB gateway by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1193
* build(deps): bump ws from 8.22.0 to 8.23.0 in /tools/adb-tunnel by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1208
* fix(deps): bump nested ws to 8.23 for GHSA-37g9-w4hg-h9qr by @koral-- in https://github.com/DeviceFarmer/stf/pull/1209
* fix(ui): show one WDA profile message when several profiles match by @koral-- in https://github.com/DeviceFarmer/stf/pull/1211
* fix(connect): fail the connection at once when an accepted ADB key belongs to another user by @koral-- in https://github.com/DeviceFarmer/stf/pull/1210
* refactor(control): move the reboot restore into a hook by @koral-- in https://github.com/DeviceFarmer/stf/pull/1212
* fix(ios): ask for the passcode when a restarted iPhone cannot start WDA by @koral-- in https://github.com/DeviceFarmer/stf/pull/1213
* fix(api): say a device is not in use when releasing a free device by @koral-- in https://github.com/DeviceFarmer/stf/pull/1215
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1214
* fix(device): put back the device's own rotation settings when a user leaves by @koral-- in https://github.com/DeviceFarmer/stf/pull/1216
* feat(ui): offer a reload when a new UI build is deployed by @koral-- in https://github.com/DeviceFarmer/stf/pull/1217
* build(deps): bump the npm-minor-and-patch group with 3 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1219
* fix(device): toggle Wi-Fi from the shell on Android 10 and later by @koral-- in https://github.com/DeviceFarmer/stf/pull/1218
* fix(install): use a unique temp APK per install and remove it afterwards by @koral-- in https://github.com/DeviceFarmer/stf/pull/1220
* fix(device): don't crash-loop on a bad foldable posture marker by @koral-- in https://github.com/DeviceFarmer/stf/pull/1222
* fix(provider): never run two workers for one device by @koral-- in https://github.com/DeviceFarmer/stf/pull/1221
* fix(ui): mark only the holder as using a device, keep admin control by @koral-- in https://github.com/DeviceFarmer/stf/pull/1224
* fix(i18n): make translate-extract deterministic and drop line numbers by @koral-- in https://github.com/DeviceFarmer/stf/pull/1223
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1225
* fix(device): toggle Bluetooth from the shell on Android 12 and later by @koral-- in https://github.com/DeviceFarmer/stf/pull/1226
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1227
* build(deps): bump the npm-minor-and-patch group with 5 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1229
* fix(screen): drop stale Android frames for slow viewers by @chodorenko in https://github.com/DeviceFarmer/stf/pull/1231
* feat(explorer): upload files to device storage by @koral-- in https://github.com/DeviceFarmer/stf/pull/1232
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1233
* feat: add device maintenance mode by @koral-- in https://github.com/DeviceFarmer/stf/pull/1234
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1235
* build(deps): bump the npm-minor-and-patch group with 7 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1236
* fix(ios): open CoreDevice touch input when the stream starts by @koral-- in https://github.com/DeviceFarmer/stf/pull/1237
* fix(ios): fall back to AssistiveTouch when the iOS 27 Power press does not lock by @koral-- in https://github.com/DeviceFarmer/stf/pull/1239
* feat(auth-saml2): support Microsoft Entra ID without changing existing logins by @koral-- in https://github.com/DeviceFarmer/stf/pull/1241
* fix(device): keep the device's own rotation settings across an unclean --lock-rotation end by @koral-- in https://github.com/DeviceFarmer/stf/pull/1240
* fix(ios): map WDA screen taps onto a landscape window by @koral-- in https://github.com/DeviceFarmer/stf/pull/1238
* build(deps-dev): bump @tanstack/react-query from 5.108.4 to 5.108.5 in the npm-minor-and-patch group by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1243
* feat: device usage history per user by @koral-- in https://github.com/DeviceFarmer/stf/pull/1242
* build(deps): bump the npm-minor-and-patch group with 3 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1244
* feat(adb): ship the ADB gateway as stf adb-gateway with a Compose profile by @koral-- in https://github.com/DeviceFarmer/stf/pull/1245
* fix(ui): focus the device search only when switching views by @koral-- in https://github.com/DeviceFarmer/stf/pull/1248
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1247
* build(deps): bump the npm-minor-and-patch group with 7 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1249
* feat: stream the Android screen as H.264 with scrcpy-server by @koral-- in https://github.com/DeviceFarmer/stf/pull/1251
* feat(device): let only STF users who may see a device open its screen by @koral-- in https://github.com/DeviceFarmer/stf/pull/1252
* fix(app): hold H.264 frames until the device reports its rotation by @koral-- in https://github.com/DeviceFarmer/stf/pull/1253
* fix(coordinator): send the JSON charset Selenium Grid requires by @koral-- in https://github.com/DeviceFarmer/stf/pull/1254
* fix(coordinator): keep the lease when Grid answers session not created by @koral-- in https://github.com/DeviceFarmer/stf/pull/1255
* build(deps): bump the npm-minor-and-patch group with 17 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1256
* ci: ask the website to rebuild on doc changes and releases by @koral-- in https://github.com/DeviceFarmer/stf/pull/1257
* build(deps-dev): bump eslint from 10.16.0 to 10.17.0 in the npm-minor-and-patch group by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1261
* fix(storage): keep connection headers out of APK downloads by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1262
* feat(metrics): export the battery of each device to Prometheus by @koral-- in https://github.com/DeviceFarmer/stf/pull/1263
* build(deps): bump the npm-minor-and-patch group with 2 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1264
* chore(notify): remove the HipChat notifier by @koral-- in https://github.com/DeviceFarmer/stf/pull/1265
* fix(ui): put the mailto link on the email in Settings > Users by @koral-- in https://github.com/DeviceFarmer/stf/pull/1269
* build(deps-dev): bump jsdom from 31.2.0 to 31.3.0 in the npm-minor-and-patch group by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1273
* fix: spell Wi-Fi the same way everywhere by @koral-- in https://github.com/DeviceFarmer/stf/pull/1270
* fix(device): fail service requests at once when the service drops them by @koral-- in https://github.com/DeviceFarmer/stf/pull/1271
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1276
* fix(device): switch the ringer to and from silent on Android 7 and later by @koral-- in https://github.com/DeviceFarmer/stf/pull/1272
* fix(android): use active launchers after APK installation by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1260
* feat(ios): schedule WDA renewal on the signing Mac by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1258
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1277
* feat(control): scroll the device screen with the mouse wheel by @koral-- in https://github.com/DeviceFarmer/stf/pull/1279
* build(deps): bump the npm-minor-and-patch group with 7 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1280
* fix(helm): keep idle ZeroMQ connections alive in Kubernetes by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1275
* fix(processor): preserve owner claim when a device drops offline by @ShayperCool in https://github.com/DeviceFarmer/stf/pull/1281
* chore: replace Open Collective donation links with GitHub Sponsors by @koral-- in https://github.com/DeviceFarmer/stf/pull/1286
* build(deps): bump the npm-minor-and-patch group with 10 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1287
* feat(ios): run iOS simulators and USB iPhones from stf local on macOS by @Jitu1888 in https://github.com/DeviceFarmer/stf/pull/1284
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1289
* fix(cleanup): stop processes and remove files a session left behind; bump adbkit to 4.2.2 by @koral-- in https://github.com/DeviceFarmer/stf/pull/1288
* build(deps): bump the npm-minor-and-patch group with 7 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1291
* fix(device): reply when a reboot or shell command fails by @koral-- in https://github.com/DeviceFarmer/stf/pull/1292
* refactor(util): use native promises in lifecycle and simchange by @koral-- in https://github.com/DeviceFarmer/stf/pull/1293
* fix(storage): answer invalid uploads and downloads with an error by @koral-- in https://github.com/DeviceFarmer/stf/pull/1294
* fix(cleanup): kill leftover processes on Android 7 too by @koral-- in https://github.com/DeviceFarmer/stf/pull/1296
* refactor(storage,auth): use native promises by @koral-- in https://github.com/DeviceFarmer/stf/pull/1297
* docs: add a guide for AI agents and MCP servers on STF devices by @koral-- in https://github.com/DeviceFarmer/stf/pull/1295
* refactor(groups-engine,reaper,log,notify): use native promises by @koral-- in https://github.com/DeviceFarmer/stf/pull/1299
* ci: check Remote ADB, session cleanup and H.264 on every Android version by @koral-- in https://github.com/DeviceFarmer/stf/pull/1298
* fix(notify): keep the Slack notifier running when a message is refused by @koral-- in https://github.com/DeviceFarmer/stf/pull/1300
* fix(screen): recover when an H.264 stream reset hangs the encoder by @koral-- in https://github.com/DeviceFarmer/stf/pull/1302
* fix(api): answer requests that fail halfway by @koral-- in https://github.com/DeviceFarmer/stf/pull/1301
* refactor(api): use native promises for devices, users and metrics by @koral-- in https://github.com/DeviceFarmer/stf/pull/1303
* refactor(api): use native promises for groups and the current user by @koral-- in https://github.com/DeviceFarmer/stf/pull/1304
* fix(processor): log failed database writes by @koral-- in https://github.com/DeviceFarmer/stf/pull/1305
* refactor(processor,app): use native promises by @koral-- in https://github.com/DeviceFarmer/stf/pull/1306
* fix(websocket): ignore events with invalid data by @koral-- in https://github.com/DeviceFarmer/stf/pull/1308
* fix(websocket): handle failed database writes by @koral-- in https://github.com/DeviceFarmer/stf/pull/1309
* build(deps): bump the npm-minor-and-patch group with 3 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1307
* refactor(websocket): use native promises by @koral-- in https://github.com/DeviceFarmer/stf/pull/1310
* refactor(provider): use native promises by @koral-- in https://github.com/DeviceFarmer/stf/pull/1311
* refactor(device): use native promises in the startup helpers by @koral-- in https://github.com/DeviceFarmer/stf/pull/1312
* refactor(device): use native promises when installing the device tools by @koral-- in https://github.com/DeviceFarmer/stf/pull/1313
* refactor(device): use native promises in the device commands by @koral-- in https://github.com/DeviceFarmer/stf/pull/1314
* refactor(device): use native promises to control the device by @koral-- in https://github.com/DeviceFarmer/stf/pull/1315
* fix(device): stop adding an account when the device is released by @koral-- in https://github.com/DeviceFarmer/stf/pull/1316
* refactor(device): use native promises for the screen, touch and VNC by @koral-- in https://github.com/DeviceFarmer/stf/pull/1317
* refactor(db): use native promises by @koral-- in https://github.com/DeviceFarmer/stf/pull/1318
* refactor: convert the shared helpers to native promises and drop bluebird by @koral-- in https://github.com/DeviceFarmer/stf/pull/1319
* fix(auth): close the LDAP connection when a login fails early by @koral-- in https://github.com/DeviceFarmer/stf/pull/1320
* docs: describe devices connected over the network by @koral-- in https://github.com/DeviceFarmer/stf/pull/1321
* test: listen on 127.0.0.1 in unit tests by @koral-- in https://github.com/DeviceFarmer/stf/pull/1322
* fix: handle zero fake records and deleted devices in groups by @koral-- in https://github.com/DeviceFarmer/stf/pull/1324
* fix(storage): refuse uploads that are not forms and handle broken transfers by @koral-- in https://github.com/DeviceFarmer/stf/pull/1323
* feat(ui): add a usage history page to the settings by @koral-- in https://github.com/DeviceFarmer/stf/pull/1325
* perf(ui): poll for active ADB tunnels only while the page is visible by @koral-- in https://github.com/DeviceFarmer/stf/pull/1326
* fix(coordinator): let a lease replace a session that Appium ended by @koral-- in https://github.com/DeviceFarmer/stf/pull/1327
* test(ci): check maintenance, usage history, metrics and cookie options by @koral-- in https://github.com/DeviceFarmer/stf/pull/1328
* fix(device): stop logcat on the device and end late or repeated starts by @koral-- in https://github.com/DeviceFarmer/stf/pull/1329
* fix(device): limit how long preparing the device tools can take by @koral-- in https://github.com/DeviceFarmer/stf/pull/1330
* fix(db): turn Remote Debug off in the device record on release by @koral-- in https://github.com/DeviceFarmer/stf/pull/1331
* fix(device): stop an install when the device is released by @koral-- in https://github.com/DeviceFarmer/stf/pull/1332
* fix(device): end shell commands when the device is released by @koral-- in https://github.com/DeviceFarmer/stf/pull/1333
* fix(device): drop queued changes when the device is released by @koral-- in https://github.com/DeviceFarmer/stf/pull/1334
* feat(coordinator): let an operator release a lease with an unresolved session by @koral-- in https://github.com/DeviceFarmer/stf/pull/1335
* feat(app): record the H.264 screen to an MP4 file by @koral-- in https://github.com/DeviceFarmer/stf/pull/1337
* feat(local): start the ADB gateway with --adb-gateway by @koral-- in https://github.com/DeviceFarmer/stf/pull/1338
* fix(local): end the response when a service cuts it midway by @koral-- in https://github.com/DeviceFarmer/stf/pull/1339
* feat(helm): add an optional ADB gateway by @koral-- in https://github.com/DeviceFarmer/stf/pull/1340
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1342
* build(deps): bump axios from 1.21.1 to 1.23.0 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1343
* test(coordinator): run Appium sessions through a lease in CI by @koral-- in https://github.com/DeviceFarmer/stf/pull/1341
* fix(util): keep idle connections to the ADB server alive by @koral-- in https://github.com/DeviceFarmer/stf/pull/1344
* fix: keep commands to a device in the order they were sent by @koral-- in https://github.com/DeviceFarmer/stf/pull/1345
* fix(device): wait before unlocking a new rotation by @koral-- in https://github.com/DeviceFarmer/stf/pull/1346
* chore(auth): deprecate the OpenID 2.0 login by @koral-- in https://github.com/DeviceFarmer/stf/pull/1347
* build(deps): bump @devicefarmer/adbkit to 4.2.3 by @koral-- in https://github.com/DeviceFarmer/stf/pull/1348
* ci: check app install, input, screenshots and logs on every Android leg by @koral-- in https://github.com/DeviceFarmer/stf/pull/1336
* build(deps): bump the npm-minor-and-patch group across 1 directory with 2 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1350
* ci: check battery metrics, screen access and administrator release on a live device by @koral-- in https://github.com/DeviceFarmer/stf/pull/1352
* fix(device): clean up after a session that was cut off by @koral-- in https://github.com/DeviceFarmer/stf/pull/1353
* fix(ui): make Retry on the disconnected screen clickable by @koral-- in https://github.com/DeviceFarmer/stf/pull/1354
* fix(provider): start device workers again however they end by @koral-- in https://github.com/DeviceFarmer/stf/pull/1355
* fix(device): don't wait forever for a device that stopped answering by @koral-- in https://github.com/DeviceFarmer/stf/pull/1356
* fix: LDAP outage message, gateway port checks and two small server fixes by @koral-- in https://github.com/DeviceFarmer/stf/pull/1357
* fix(storage): clean up after failed uploads and image requests by @koral-- in https://github.com/DeviceFarmer/stf/pull/1358
* fix(local): tell services when a client leaves before the answer by @koral-- in https://github.com/DeviceFarmer/stf/pull/1359
* fix(provider): connect again when the ADB device tracker is lost by @koral-- in https://github.com/DeviceFarmer/stf/pull/1360
* fix(device): stop input at the start of a release and clear the clipboard by @koral-- in https://github.com/DeviceFarmer/stf/pull/1361
* ci: let Dependabot update Appium and Selenium Grid by @koral-- in https://github.com/DeviceFarmer/stf/pull/1364
* fix(device): end uploads, account requests and commands with the session by @koral-- in https://github.com/DeviceFarmer/stf/pull/1362
* fix(device): tie reboots and the remote connect state to the reservation by @koral-- in https://github.com/DeviceFarmer/stf/pull/1363
* test: check who may use a device and its screen on live stacks by @koral-- in https://github.com/DeviceFarmer/stf/pull/1365
* build(deps-dev): bump @tabler/icons-react from 3.60.0 to 3.61.0 in the npm-minor-and-patch group by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1366
* feat(ui): warn before cutting off a device connected over the network by @koral-- in https://github.com/DeviceFarmer/stf/pull/1368
* fix: name the ports in use in stf local, plus two small cleanups by @koral-- in https://github.com/DeviceFarmer/stf/pull/1367
* fix(storage): report failed uploads to the client by @koral-- in https://github.com/DeviceFarmer/stf/pull/1369
* build(deps): bump the npm-minor-and-patch group with 5 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1372
* feat(processor): give the device back after its worker crashed by @koral-- in https://github.com/DeviceFarmer/stf/pull/1373
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1370
* fix(device): refuse browser, store, forward and logcat commands once a release begins by @koral-- in https://github.com/DeviceFarmer/stf/pull/1374
* fix(device): tie Remote ADB requests, page reboots and releases to the reservation by @koral-- in https://github.com/DeviceFarmer/stf/pull/1375
* fix(device): end a release quickly when the device goes away during it by @koral-- in https://github.com/DeviceFarmer/stf/pull/1376
* fix(device): end commands that outlive their closed connection by @koral-- in https://github.com/DeviceFarmer/stf/pull/1377
* build(deps-dev): update @playwright/test requirement from ^1.62.1 to ^1.66.1 in /test/playwright in the playwright group by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1371
* fix(storage): convert app bundles uploaded at the same time separately by @koral-- in https://github.com/DeviceFarmer/stf/pull/1378
* fix(provider): do not offer a device while its worker restarts by @koral-- in https://github.com/DeviceFarmer/stf/pull/1382
* test(playwright): retry H.264 on slow emulators before judging by @koral-- in https://github.com/DeviceFarmer/stf/pull/1379
* fix(local): keep the connection when a service refuses an upload early by @koral-- in https://github.com/DeviceFarmer/stf/pull/1384
* fix(logs): show log lines in the order the device wrote them by @koral-- in https://github.com/DeviceFarmer/stf/pull/1383
* fix(device): put the rotation back after a session that was cut off by @koral-- in https://github.com/DeviceFarmer/stf/pull/1381
* fix(device): log only the program name of shell commands by @koral-- in https://github.com/DeviceFarmer/stf/pull/1380
* build(deps-dev): bump zustand from 5.1.0 to 5.1.1 in the npm-minor-and-patch group by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1385
* fix(device): take screenshots with screencap on Android 14 by @koral-- in https://github.com/DeviceFarmer/stf/pull/1386
* fix: release a device while its worker restarts by @koral-- in https://github.com/DeviceFarmer/stf/pull/1388
* fix: close small gaps while a device worker restarts by @koral-- in https://github.com/DeviceFarmer/stf/pull/1387
* ci: fewer false failures in the Android legs, and a re-run that repeats them by @koral-- in https://github.com/DeviceFarmer/stf/pull/1389
* fix(device): don't wait for a phone number that never comes by @koral-- in https://github.com/DeviceFarmer/stf/pull/1390
* fix(api): release a device that waits to go back to its owner by @koral-- in https://github.com/DeviceFarmer/stf/pull/1391
* chore: update STFService to 3.0.0 by @koral-- in https://github.com/DeviceFarmer/stf/pull/1392
* chore: update minicap, minitouch and stf-device-db by @koral-- in https://github.com/DeviceFarmer/stf/pull/1393
* fix(device): use minicap for all screenshots and limit their transfer time by @koral-- in https://github.com/DeviceFarmer/stf/pull/1394
* fix(device): reconnect touch when minitouch dies by @koral-- in https://github.com/DeviceFarmer/stf/pull/1395
* feat(app): offer Stop Using in the "Device was disconnected" dialog by @koral-- in https://github.com/DeviceFarmer/stf/pull/1397
* docs: update the comments about touch commands of STFService by @koral-- in https://github.com/DeviceFarmer/stf/pull/1398
* fix(device): say when a connected device does not answer by @koral-- in https://github.com/DeviceFarmer/stf/pull/1399
* fix(provider): report the devices as absent when the provider stops by @koral-- in https://github.com/DeviceFarmer/stf/pull/1396
* fix(device): reconnect touch when a connection to minitouch is reset by @koral-- in https://github.com/DeviceFarmer/stf/pull/1407
* fix: report the phone network type on newer Android by @koral-- in https://github.com/DeviceFarmer/stf/pull/1400
* feat(usage): add totals and pages on the server for the usage history by @koral-- in https://github.com/DeviceFarmer/stf/pull/1401
* feat(api): add a call that returns a screenshot by @koral-- in https://github.com/DeviceFarmer/stf/pull/1402
* fix(reaper): count from when a new worker is ready by @koral-- in https://github.com/DeviceFarmer/stf/pull/1403
* fix(device): stop the worker when its provider is gone by @koral-- in https://github.com/DeviceFarmer/stf/pull/1404
* feat(app): record the screen in the standalone window by @koral-- in https://github.com/DeviceFarmer/stf/pull/1405
* fix(device): limit how long a file download may stand still by @koral-- in https://github.com/DeviceFarmer/stf/pull/1406
* fix(adb-gateway): log refused ADB services and keep the tunnel for unsupported ones by @koral-- in https://github.com/DeviceFarmer/stf/pull/1408
* ci: save what adbd is doing when it hangs on Android 8.1 by @koral-- in https://github.com/DeviceFarmer/stf/pull/1409
* test: do not fail unit tests on a busy machine by @koral-- in https://github.com/DeviceFarmer/stf/pull/1410
* feat(api): add calls for touch, text and keys by @koral-- in https://github.com/DeviceFarmer/stf/pull/1411
* fix(api): tell other pages when a device is not kept anymore by @koral-- in https://github.com/DeviceFarmer/stf/pull/1412
* fix(api): always end a swipe at its target by @koral-- in https://github.com/DeviceFarmer/stf/pull/1415
* feat(api): add a call that lists the UI elements by @koral-- in https://github.com/DeviceFarmer/stf/pull/1414
* test: do not keep mocha running after the last test by @koral-- in https://github.com/DeviceFarmer/stf/pull/1413
* docs: tell how to delete old files from the S3 storage by @koral-- in https://github.com/DeviceFarmer/stf/pull/1421
* fix(app): keep the standalone window in the shape of the phone when it turns by @koral-- in https://github.com/DeviceFarmer/stf/pull/1422
* fix(device): bring the picture back when a connection to minicap is reset by @koral-- in https://github.com/DeviceFarmer/stf/pull/1420
* fix(device): clean up a session that ended together with its provider by @koral-- in https://github.com/DeviceFarmer/stf/pull/1419
* ci: end an attempt whose emulator hangs at boot by @koral-- in https://github.com/DeviceFarmer/stf/pull/1418
* feat(app): show the phone network state, operator and selection by @koral-- in https://github.com/DeviceFarmer/stf/pull/1417
* fix(device): update the phone network type while a device is connected by @koral-- in https://github.com/DeviceFarmer/stf/pull/1416
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1423
* fix(api): lift the finger of a killed API unit, and touch right after folding by @koral-- in https://github.com/DeviceFarmer/stf/pull/1424
* fix(app): keep the size of the standalone window when a phone is folded by @koral-- in https://github.com/DeviceFarmer/stf/pull/1426
* fix(device): publish the screen size of a foldable when it changes by @koral-- in https://github.com/DeviceFarmer/stf/pull/1425
* fix(ios): list a USB iPhone on a Mac when no other program uses it by @koral-- in https://github.com/DeviceFarmer/stf/pull/1427
* fix(ios): notice a passcode lock from before WebDriverAgent started by @koral-- in https://github.com/DeviceFarmer/stf/pull/1428
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1430
* chore: update adbkit to 4.3.0 and STFService to 3.0.1 by @koral-- in https://github.com/DeviceFarmer/stf/pull/1429
* chore(deps): Bump the npm-minor-and-patch group with 12 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1431
* fix(storage): send a content policy with stored files by @koral-- in https://github.com/DeviceFarmer/stf/pull/1432

### New Contributors

* @chodorenko made their first contribution in https://github.com/DeviceFarmer/stf/pull/1231
* @ShayperCool made their first contribution in https://github.com/DeviceFarmer/stf/pull/1281
* @Jitu1888 made their first contribution in https://github.com/DeviceFarmer/stf/pull/1284

**Full Changelog**: https://github.com/DeviceFarmer/stf/compare/v3.11.0...v3.12.0

## 3.11.0 (2026-12-02)

* build(deps): bump the npm-minor-and-patch group with 4 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1185
* fix(install): stop installs hanging on small APKs, missing Content-Length and stalled transfers by @koral-- in https://github.com/DeviceFarmer/stf/pull/1187
* feat(android): add foldable posture controls by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1175
* build(deps): bump the npm-minor-and-patch group with 9 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1192
* build(deps): bump the npm-minor-and-patch group with 5 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1195
* build(deps): bump cross-spawn from 7.0.6 to 7.1.2 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1196
* build(deps): bump engine.io from 6.6.11 to 6.6.13 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1197
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1190
* fix(storage): delete temporary APK after reading its manifest by @dlstjd0237 in https://github.com/DeviceFarmer/stf/pull/1191
* feat(api): allow manual usage for API reservations by @koral-- in https://github.com/DeviceFarmer/stf/pull/1198
* fix(control): reconnect cleanly after "Restart and Keep Device" by @koral-- in https://github.com/DeviceFarmer/stf/pull/1188
* build: move the runtime and CI to Node.js 26 (LTS) by @koral-- in https://github.com/DeviceFarmer/stf/pull/1186
* fix(connect): reject ADB keys registered to another account and notify UI by @koral-- in https://github.com/DeviceFarmer/stf/pull/1189
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1199
* build(deps-dev): bump the npm-minor-and-patch group with 5 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1200
* build(deps-dev): bump terser from 5.51.2 to 5.51.4 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1203
* build(deps): bump node-forge from 1.4.3 to 1.4.4 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1202
* ci(helm): let each release set the chart's default image by @koral-- in https://github.com/DeviceFarmer/stf/pull/1204
* fix(api): enforce the admin check for browser-session requests by @koral-- in https://github.com/DeviceFarmer/stf/pull/1205

### New Contributors

* @dlstjd0237 made their first contribution in https://github.com/DeviceFarmer/stf/pull/1191

**Full Changelog**: https://github.com/DeviceFarmer/stf/compare/v3.10.0...v3.11.0

## 3.10.0 (2026-11-26)

* feat(automation): add read-only viewing of automated devices by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1053
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1065
* build(deps): bump url-join from 5.1.1 to 6.0.0 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1066
* ci: harden Playwright setup, SIM boot race, and Android AVD jobs by @koral-- in https://github.com/DeviceFarmer/stf/pull/1107
* build(deps): bump minimatch from 10.2.6 to 11.0.3 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1108
* Preserve gesture order across processors by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1069
* Keep iOS WDA sessions alive during slow Appium commands by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1068
* Add a Kubernetes Helm chart by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1067
* build: drop outDir from lib/tsconfig.json so CodeQL scans lib/ by @koral-- in https://github.com/DeviceFarmer/stf/pull/1110
* chore(deps): bump @devicefarmer helper packages by @koral-- in https://github.com/DeviceFarmer/stf/pull/1111
* fix(device): handle zero-DPI headless displays without Infinity size errors by @koral-- in https://github.com/DeviceFarmer/stf/pull/1115
* fix(api): include description in getUser response by @koral-- in https://github.com/DeviceFarmer/stf/pull/1113
* fix(websocket): prevent MaxListenersExceededWarning and refcount channel subscriptions by @koral-- in https://github.com/DeviceFarmer/stf/pull/1114
* fix(pathutil): resolve hoisted dependencies from ancestor node_modules by @koral-- in https://github.com/DeviceFarmer/stf/pull/1112
* feat(browsers): replace stf-browser-db with curated official SVGs and trademark notice by @koral-- in https://github.com/DeviceFarmer/stf/pull/1116
* fix(auth-oauth2): mount session middleware when --oauth-state is enabled by @koral-- in https://github.com/DeviceFarmer/stf/pull/1117
* feat(auth): add configurable --cookie-same-site and --cookie-secure for iframe embeds by @koral-- in https://github.com/DeviceFarmer/stf/pull/1118
* fix(screen): handle screen WebSocket error events without crashing worker by @koral-- in https://github.com/DeviceFarmer/stf/pull/1119
* fix(auth): never redirect to a protocol-relative URL after login by @koral-- in https://github.com/DeviceFarmer/stf/pull/1121
* Reduce the Ubuntu runtime image with multi-stage builds by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1070
* feat(ui): automatically reconnect Socket.IO, device trackers, and control stream on restart by @koral-- in https://github.com/DeviceFarmer/stf/pull/1120
* build(deps-dev): bump jsdom from 30.1.3 to 31.0.0 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1122
* Require both architecture digests before publishing Docker tags by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1123
* docs(api): document GET /user/devices/{serial} and GET /user/accessTokens (#783) by @jeffrey-graham in https://github.com/DeviceFarmer/stf/pull/1109
* docs: document --cookie-same-site and --cookie-secure by @koral-- in https://github.com/DeviceFarmer/stf/pull/1126
* docs(browsers): make browser icon attribution match the fetch tool by @koral-- in https://github.com/DeviceFarmer/stf/pull/1127
* fix(auth): reject --cookie-same-site none when COOKIE_SECURE=false by @koral-- in https://github.com/DeviceFarmer/stf/pull/1128
* build: track package-lock.json and install with npm ci by @koral-- in https://github.com/DeviceFarmer/stf/pull/1129
* build(deps): bump the npm-minor-and-patch group with 3 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1130
* fix(deps): clear the transitive dependency alerts by @koral-- in https://github.com/DeviceFarmer/stf/pull/1131
* build(deps): bump the npm-minor-and-patch group with 5 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1133
* fix(clipboard): read the clipboard through the agent on Android 10+ by @koral-- in https://github.com/DeviceFarmer/stf/pull/1132
* build(deps-dev): bump @tabler/icons-react from 3.51.0 to 3.52.0 in the npm-minor-and-patch group by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1137
* feat(ios)!: use CoreDevice on iOS 27+ with WDA for earlier versions by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1124
* fix: relaunch the dead agent and deliver the device.identify reply by @koral-- in https://github.com/DeviceFarmer/stf/pull/1134
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1138
* fix(websocket): wait for the user's own join to persist before denying by @koral-- in https://github.com/DeviceFarmer/stf/pull/1135
* docs(browsers): take the DuckDuckGo icon from its Apache-2.0 Android repo by @koral-- in https://github.com/DeviceFarmer/stf/pull/1141
* fix(processor): keep a late leave from freeing a device that was taken again by @koral-- in https://github.com/DeviceFarmer/stf/pull/1140
* docs(browsers): take the DuckDuckGo icon as an SVG instead of converting it by @koral-- in https://github.com/DeviceFarmer/stf/pull/1142
* fix(websocket): require ownership for every Android device command by @koral-- in https://github.com/DeviceFarmer/stf/pull/1143
* build(deps-dev): bump the npm-minor-and-patch group with 5 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1144
* feat: report SIM card changes to a webhook by @metatrongya in https://github.com/DeviceFarmer/stf/pull/1139
* feat(coordinator): add persistent device leases for Appium by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1125
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1147
* fix(ui): animate the device list Customize button by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1146
* build(deps): bump the npm-minor-and-patch group with 4 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1148
* docs: ship the full Apache-2.0 text in LICENSE and move notices to NOTICE by @koral-- in https://github.com/DeviceFarmer/stf/pull/1150
* docs(deployment): give all stf-auth unit examples access to RethinkDB by @koral-- in https://github.com/DeviceFarmer/stf/pull/1149
* docs: document device states (#677) by @koral-- in https://github.com/DeviceFarmer/stf/pull/1151
* feat(ui): add smooth navigation and theme transitions by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1152
* fix(ios): report recovering after an accepted restart or power off by @koral-- in https://github.com/DeviceFarmer/stf/pull/1154
* fix(provider): register devices in unknown adb states (recovery, no permissions, …) by @koral-- in https://github.com/DeviceFarmer/stf/pull/1156
* Fix using for absent devices, require online status to reserve, drop unused ready state by @koral-- in https://github.com/DeviceFarmer/stf/pull/1157
* docs(api): describe the device object in the Swagger spec by @koral-- in https://github.com/DeviceFarmer/stf/pull/1155
* fix(processor): restore a rebooted device with its usage and timeout by @koral-- in https://github.com/DeviceFarmer/stf/pull/1158
* feat(ui): use the DeviceFarmer logo in STF by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1145
* build(deps): bump the npm-minor-and-patch group with 8 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1159
* build(deps-dev): bump z-schema from 6.0.2 to 12.7.0 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1160
* build(deps-dev): bump js-yaml from 4.3.2 to 5.5.0 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1161
* fix(install): retry after uninstall on INSTALL_FAILED_UPDATE_INCOMPATIBLE by @koral-- in https://github.com/DeviceFarmer/stf/pull/1162
* fix(device): reply to identify only after the identify screen shows by @koral-- in https://github.com/DeviceFarmer/stf/pull/1163
* build(deps): bump DeviceFarmer helper packages by @koral-- in https://github.com/DeviceFarmer/stf/pull/1164
* build(deps): bump the npm-minor-and-patch group with 10 updates by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1165
* feat(ios): show WDA expiry and support on-demand renewal by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1153
* fix: keep a rebooting device for its previous user in the web UI by @koral-- in https://github.com/DeviceFarmer/stf/pull/1167
* docs(coordinator): say how to generate project tokens by @koral-- in https://github.com/DeviceFarmer/stf/pull/1168
* fix(install): push the APK again before retrying after uninstall by @koral-- in https://github.com/DeviceFarmer/stf/pull/1170
* fix(websocket): keep a late leave from cancelling a newer invite by @koral-- in https://github.com/DeviceFarmer/stf/pull/1171
* fix(ios): stop the old CoreDevice stream when a screen session ends by @koral-- in https://github.com/DeviceFarmer/stf/pull/1172
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1173
* build(deps-dev): bump @tanstack/react-query from 5.108.2 to 5.108.3 in the npm-minor-and-patch group by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1174
* build(deps): bump @devicefarmer/adbkit to 4.2.1 by @koral-- in https://github.com/DeviceFarmer/stf/pull/1176
* fix(control): keep typing hotkeys out of text fields by @koral-- in https://github.com/DeviceFarmer/stf/pull/1177
* fix(ui): simplify iPhone health badges in the device grid by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1169
* feat(api): list and delete adb public keys, reject keys owned by others by @koral-- in https://github.com/DeviceFarmer/stf/pull/1178
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1179
* fix: adb key API review follow-ups by @koral-- in https://github.com/DeviceFarmer/stf/pull/1180
* feat(ios): sleep the screen between device reservations by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1166
* fix(ios): find the WDA profile when Xcode signed it with a wildcard App ID by @koral-- in https://github.com/DeviceFarmer/stf/pull/1181
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1182
* fix(app): serve the UI entry bundle with a content-based ETag by @koral-- in https://github.com/DeviceFarmer/stf/pull/1183

### New Contributors

* @jeffrey-graham made their first contribution in https://github.com/DeviceFarmer/stf/pull/1109
* @metatrongya made their first contribution in https://github.com/DeviceFarmer/stf/pull/1139

**Full Changelog**: https://github.com/DeviceFarmer/stf/compare/v3.9.0...v3.10.0

## 3.9.0 (2026-10-26)

* Replace the AngularJS web UI with React by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/1027
* fix: name downloaded screenshots after the resource instead of undefined by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/1029
* Bump typescript to 7.0.2 by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/1030
* fix(ci): skip stale CI reports instead of failing by @koral-- in https://github.com/DeviceFarmer/stf/pull/1039
* Migrate the repo to TypeScript by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/1031
* Bump @types/yauzl from 2.10.3 to 3.4.0 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1042
* Bump @types/node to 26.6.3 by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/1044
* Sync translations with Transifex and complete all languages by @koral-- in https://github.com/DeviceFarmer/stf/pull/1038
* Check translations in CI and sync them through the Transifex GitHub integration by @koral-- in https://github.com/DeviceFarmer/stf/pull/1040
* Point the Transifex CLI at the integration's resource by @koral-- in https://github.com/DeviceFarmer/stf/pull/1046
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1047
* fix(install): wait for the pushed APK to reach full size before installing by @jozenstar in https://github.com/DeviceFarmer/stf/pull/1045
* Ship the web UI in arm64 Docker images by @koral-- in https://github.com/DeviceFarmer/stf/pull/1049
* Bump url-join from 5.0.0 to 5.1.1 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1050
* feat(ios): add experimental Linux iPhone support by @mdub1na in https://github.com/DeviceFarmer/stf/pull/1048
* ci(android): retry the SDK installs before the emulator action by @koral-- in https://github.com/DeviceFarmer/stf/pull/1051
* Updates for project STF by @transifex-integration[bot] in https://github.com/DeviceFarmer/stf/pull/1052
* docs: present Compose as the main deployment route by @koral-- in https://github.com/DeviceFarmer/stf/pull/1054
* refactor: bring the browser, app store and wiki data into stf by @koral-- in https://github.com/DeviceFarmer/stf/pull/1055
* feat(device): pick the screen grabber automatically by @koral-- in https://github.com/DeviceFarmer/stf/pull/1056
* fix(local): pass serial filter through to the provider by @koral-- in https://github.com/DeviceFarmer/stf/pull/1057
* feat(deps): move to adbkit 4, adbkit-apkreader 4 and stf-syrup 2 by @koral-- in https://github.com/DeviceFarmer/stf/pull/1058
* Bump Node to 22.23.4 for CVE-2026-111497 by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/1059
* Bump gettext-parser from 9.1.1 to 10.0.0 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1060
* fix(deps): depend on @types/debug directly by @koral-- in https://github.com/DeviceFarmer/stf/pull/1062
* ci(docker): give the workflow a read-only token by default by @koral-- in https://github.com/DeviceFarmer/stf/pull/1063
* feat(device): move to stf-device-db 2.0.0 and show hardware specs by @koral-- in https://github.com/DeviceFarmer/stf/pull/1061

### New Contributors

* @transifex-integration[bot] made their first contribution in https://github.com/DeviceFarmer/stf/pull/1047
* @jozenstar made their first contribution in https://github.com/DeviceFarmer/stf/pull/1045
* @mdub1na made their first contribution in https://github.com/DeviceFarmer/stf/pull/1048

**Full Changelog**: https://github.com/DeviceFarmer/stf/compare/v3.8.0...v3.9.0

## 3.8.0 (2026-09-23)

* feat(api): add an admin only Prometheus metrics endpoint by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/893
* Bump minitouch-prebuilt to 1.3.1 by @koral-- in https://github.com/DeviceFarmer/stf/pull/894
* Use minirev-prebuilt package instead of vendored binaries by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/895
* Bump minitouch-prebuilt to 1.3.2 by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/896
* Fix the specs that could never run, and run them from npm test by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/897
* Add a GitHub Actions test matrix for Android 5.0 to 16 by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/898
* Fix validateDate reading the global event instead of its parameter by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/909
* Stop the Enable KVM step racing udev by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/910
* Take eslint from 173 warnings to zero by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/911
* Replace the for..in in urlutil.addParams with Object.assign by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/915
* Un-mute the six autofixable rules res/ had muted by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/914
* Un-mute the last four rules res/.eslintrc had muted by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/916
* Select on focus in textFocusSelect, and stop clobbering drag-selects by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/917
* Reset the ADB key form when the add panel closes by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/918
* Turn the store account sign in spinner back on by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/919
* Wait for control instead of retrying on a timer in RemoteDebugCtrl by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/920
* Stop the uninstall button opening the accordion it sits in by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/921
* Depend on stfservice-prebuilt instead of vendoring the APK by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/922
* Move the version update wiring out of the socket factory by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/923
* Report an emulator teardown hang as a warning, not a silent timeout by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/924
* Drop the onLoadEvent directive rather than test dead code by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/925
* Add Android 16.1 and 17 legs by updating cmdline-tools by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/928
* Do not let one shutdown observer keep a unit alive by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/929
* Clear ready when a device goes absent by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/930
* Collapse the owned-device preamble and the auto-group envelope by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/931
* Cut releases from a workflow instead of the Releases UI by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/927
* Restore a device to its owner after a reboot, opt in by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/932
* Drop the language provider that nothing reads by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/934
* Bump protobufjs from 5.0.3 to 8.8.0 by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/935
* Consolidate the dependabot bumps that hold the test baseline by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/936
* Bump eslint to 10 and migrate to flat config by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/937
* Drop the dead NativeUrlService by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/942
* Save logs in the format the save-log modal shows by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/943
* Consolidate the remaining dependabot bumps and raise the Node floor by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/945
* Drop the niceTab directive that renders nothing by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/944
* Pick a fast apt mirror in CI instead of hardcoding one by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/950
* Stop the fatal-message modal leaking its device-info interval by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/951
* Put the device name in the browser tab title by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/953
* Remember and aspect lock the standalone window geometry by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/952
* Retry the flaky halves of CI instead of widening the token by @koral-- in https://github.com/DeviceFarmer/stf/pull/954
* Consolidate eight of the ten new dependabot bumps by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/965
* Call the EventEmitter constructor so eventemitter3 5 can register devices by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/966
* Make install from URL work, on both storage backends by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/969
* Consolidate eight of the nine new dependabot bumps by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/980
* Bump yargs from 7.1.2 to 18.1.0 by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/982
* Migrate to bluebird 3 and keep stf local exiting cleanly by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/967
* Cover the mock auth unit's basic auth path by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/981
* Post the CI report on pull requests from forks by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/983
* Drop the unreferenced request-progress dependency by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/986
* Fix three small defects found while upstreaming by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/985
* Consolidate all 10 Dependabot upgrades from 16 September by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/998
* Stop clearing ready when a device goes absent by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/997
* Run separate STF services in Compose with Android 16 CI by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/999
* Consolidate all 10 Dependabot upgrades from 17 September by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/1011
* Bump imports-loader from 4.0.1 to 5.0.0 by @dependabot[bot] in https://github.com/DeviceFarmer/stf/pull/1012
* Update stfservice-prebuilt version to 2.5.8 by @koral-- in https://github.com/DeviceFarmer/stf/pull/1013
* Delete semaphore CI directory by @koral-- in https://github.com/DeviceFarmer/stf/pull/1014
* Serve fonts and images as webpack assets, not url-loader by @koral-- in https://github.com/DeviceFarmer/stf/pull/1015
* Fill the blank IMEI, IMSI, ICCID and Number rows by asking the shell agent by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/1000
* Remember selected tabs and support bottom tab placement by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/1016
* Preserve device thumbnail aspect ratios in icon view by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/1017
* Disable ES modules in html-loader to fix [object Module] template rendering by @koral-- in https://github.com/DeviceFarmer/stf/pull/1020
* Bound emulator shutdown in Android CI by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/1019
* fix: replace deprecated Promise.defer() and Promise.settle() with new Promise() by @koral-- in https://github.com/DeviceFarmer/stf/pull/1018
* Take csurf's default export so the app and auth units start by @koral-- in https://github.com/DeviceFarmer/stf/pull/1021
* fix(ci): retry the whole adb root block in the Compose leg by @koral-- in https://github.com/DeviceFarmer/stf/pull/1022
* fix: pick repeated upload fields by submission order, not completion order by @koral-- in https://github.com/DeviceFarmer/stf/pull/1023
* fix: accept both csurf export shapes across the declared range by @koral-- in https://github.com/DeviceFarmer/stf/pull/1024
* fix: accept known adb keys on signature so adb connect stops reporting failure by @koral-- in https://github.com/DeviceFarmer/stf/pull/1025

**Full Changelog**: https://github.com/DeviceFarmer/stf/compare/v3.7.9...v3.8.0

## 3.7.9 (2026-07-08)

* Update OS image from ubuntu2204 to ubuntu2404 by @koral-- in https://github.com/DeviceFarmer/stf/pull/891
* Update @devicefarmer/adbkit dependency version to 3.3.9 by @koral-- in https://github.com/DeviceFarmer/stf/pull/890

## 3.7.8 (2026-06-30)

* fix response status code of the createUserAccessToken API in swagger file. by @cpascal in https://github.com/DeviceFarmer/stf/pull/872
* fix: Promise.settle's parameter in stream.js by @chujDK in https://github.com/DeviceFarmer/stf/pull/875
* Update OS image from ubuntu2204 to ubuntu2404 by @koral-- in https://github.com/DeviceFarmer/stf/pull/886
* Update OS image from Ubuntu 20.04 to 22.04 by @koral-- in https://github.com/DeviceFarmer/stf/pull/885
* fix: recover devices stuck after losing the registration ack by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/888

## 3.7.7 (2025-07-23)

* Update APK to 2.5.4 by @koral-- in https://github.com/DeviceFarmer/stf/pull/861
* fix security issues by @denis99999 in https://github.com/DeviceFarmer/stf/pull/863
* Update STFService APK to 2.5.5 by @koral-- in https://github.com/DeviceFarmer/stf/pull/870

## 3.7.6 (2025-05-23)

* add saml audience option and manage required options by @denis99999 in https://github.com/DeviceFarmer/stf/pull/843
* update built-in objects in the database by @denis99999 in https://github.com/DeviceFarmer/stf/pull/846
* Update supported versions by @denis99999 in https://github.com/DeviceFarmer/stf/pull/849
* Add update option to install-packages on npmjs CI by @koral-- in https://github.com/DeviceFarmer/stf/pull/856
* Update minicap from 2.7.2 to 2.7.3 by @denis99999 in https://github.com/DeviceFarmer/stf/pull/857
* update Dockerfile for arm64 by @denis99999 in https://github.com/DeviceFarmer/stf/pull/855
* feat: Display STF version in Web UI by @matanbaruch in https://github.com/DeviceFarmer/stf/pull/858

## 3.7.5 (2025-02-28)

* Update changelog, fix version number consistency by @koral-- in https://github.com/DeviceFarmer/stf/pull/842

## 3.7.4 (2025-02-20)

* improve saml authentication by @denis99999 in https://github.com/DeviceFarmer/stf/pull/836

## 3.7.3 (2025-02-11)

* fix bug by completing the PR https://github.com/DeviceFarmer/stf/pull/650 by @denis99999 in https://github.com/DeviceFarmer/stf/pull/824
* Add musl installation to Dockerfile by @koral-- in https://github.com/DeviceFarmer/stf/pull/826
* improve device state consistency by @denis99999 in https://github.com/DeviceFarmer/stf/pull/831
* fix: remove progressed from call as it prohibits the system from working by @slankes in https://github.com/DeviceFarmer/stf/pull/827
* Log reasons for phone reservation cancellations by @jupe in https://github.com/DeviceFarmer/stf/pull/833

## 3.7.2 (2025-01-13)

* Upgrading STF for security reasons by @denis99999 in https://github.com/DeviceFarmer/stf/pull/813
* fix all vulnerabilities in the production code by @denis99999 in https://github.com/DeviceFarmer/stf/pull/817
* migrates to webpack 4 to enforce security by @denis99999 in https://github.com/DeviceFarmer/stf/pull/818
* upgrades to webpack 5 to enforce security by @denis99999 in https://github.com/DeviceFarmer/stf/pull/819
* Add support for arm64 to Dockerfile by @koral-- in https://github.com/DeviceFarmer/stf/pull/821

## 3.7.1 (2024-09-20)

* option to cleanup tmp folder during cleanup phase by @jupe in https://github.com/DeviceFarmer/stf/pull/772
* fix SDK<34 STFService installation  by @jupe in https://github.com/DeviceFarmer/stf/pull/804
* fix bug on deprecation warning using sass by @denis99999 in https://github.com/DeviceFarmer/stf/pull/808

## 3.7.0 (2024-08-12)

* Update minicap to 2.7.2 by @koral-- in https://github.com/DeviceFarmer/stf/pull/787
* Update STF Service APK to 2.5.3 by @koral-- in https://github.com/DeviceFarmer/stf/pull/788
* fix bug on email separator by @denis99999 in https://github.com/DeviceFarmer/stf/pull/792
* Allow group name change by @denis99999 in https://github.com/DeviceFarmer/stf/pull/795
* Add maintenance banner on UI by @denis99999 in https://github.com/DeviceFarmer/stf/pull/797
* fix bug on user name management by @denis99999 in https://github.com/DeviceFarmer/stf/pull/799

## 3.6.8 (2024-04-04)

* grant STFService permissions to be able to use features by @jupe in https://github.com/DeviceFarmer/stf/pull/765
* Update STFService.apk to 2.5.2 by @koral-- in https://github.com/DeviceFarmer/stf/pull/766
* Update version to 3.6.8 by @koral-- in https://github.com/DeviceFarmer/stf/pull/767

## 3.6.7 (2024-03-23)

* Add Dockerfile for arm64 by @im-0 in https://github.com/DeviceFarmer/stf/pull/712
* Add more CLI options for `stf local` to support reverse proxies by @im-0 in https://github.com/DeviceFarmer/stf/pull/714
* Fix the description in Dockerfile-debian-arm64 by @im-0 in https://github.com/DeviceFarmer/stf/pull/713
* Fix mobile browser detection so that "Desktop mode" works as expected by @im-0 in https://github.com/DeviceFarmer/stf/pull/715
* Update STFService.apk to 2.4.12 by @koral-- in https://github.com/DeviceFarmer/stf/pull/718
* Update STF Service APK to 2.4.12 by @denis99999 in https://github.com/DeviceFarmer/stf/pull/717
* Bump browserify-sign from 4.2.1 to 4.2.2 by @dependabot in https://github.com/DeviceFarmer/stf/pull/720
* Bump word-wrap from 1.2.3 to 1.2.5 by @dependabot in https://github.com/DeviceFarmer/stf/pull/722
* Bump semver from 7.5.1 to 7.5.2 by @dependabot in https://github.com/DeviceFarmer/stf/pull/721
* fix bug on cookie using https by @denis99999 in https://github.com/DeviceFarmer/stf/pull/752
* Implement enable/disable bluetooth of devices by @jupe in https://github.com/DeviceFarmer/stf/pull/754
* Update STF service APK to 2.5.0 by @koral-- in https://github.com/DeviceFarmer/stf/pull/755
* fix syrup require by @jupe in https://github.com/DeviceFarmer/stf/pull/756
* UI support to cleanup bluetooth bonded devices by @jupe in https://github.com/DeviceFarmer/stf/pull/757
* options to disable bluetooth and/or clean bonded (paired) devices by @jupe in https://github.com/DeviceFarmer/stf/pull/758
* Update STFService APK to 2.5.1 by @koral-- in https://github.com/DeviceFarmer/stf/pull/761
* Update version to 3.6.7 in package.json by @koral-- in https://github.com/DeviceFarmer/stf/pull/762

## 3.6.6 (2023-08-18)

* fix bug on taking control of a device: set a lock for exclusive access by @denis99999 in https://github.com/DeviceFarmer/stf/pull/650
* Update STF Service APK to 2.4.10 by @denis99999 in https://github.com/DeviceFarmer/stf/pull/661
* Explorer directory fix by @tyopoyt in https://github.com/DeviceFarmer/stf/pull/670
* add support of node version 20.3.0 by @denis99999 in https://github.com/DeviceFarmer/stf/pull/672
* update oauth2 to get contact information by @denis99999 in https://github.com/DeviceFarmer/stf/pull/673
* Update the documentation of SAML 2.0 authentication by @denis99999 in https://github.com/DeviceFarmer/stf/pull/675
* update saml2 to get contact information and service provider metadata by @denis99999 in https://github.com/DeviceFarmer/stf/pull/674
* cookies' generic removing by @denis99999 in https://github.com/DeviceFarmer/stf/pull/676
* fix docker url of STF by @denis99999 in https://github.com/DeviceFarmer/stf/pull/682
* Update dependencies by @koral-- in https://github.com/DeviceFarmer/stf/pull/694
* Update STFService app to 2.4.12 by @koral-- in https://github.com/DeviceFarmer/stf/pull/695

## 3.6.5 (2023-03-30)

* stf: Device name related updates by @sirmordred in https://github.com/DeviceFarmer/stf/pull/516
* Fix adbkit API invocations by @koral-- in https://github.com/DeviceFarmer/stf/pull/524
* use the fork of the please-update-dependencies package by @denis99999 in https://github.com/DeviceFarmer/stf/pull/522
* Revert "Fix adbkit API invocations (#524)" by @koral-- in https://github.com/DeviceFarmer/stf/pull/528
* fix bug on screen grabber management by @denis99999 in https://github.com/DeviceFarmer/stf/pull/554
* add contributors by @denis99999 in https://github.com/DeviceFarmer/stf/pull/555
* add frame rate management by @denis99999 in https://github.com/DeviceFarmer/stf/pull/558
* Update DEPLOYMENT.md by @denis99999 in https://github.com/DeviceFarmer/stf/pull/569
* fix deprecated warnings on Buffer class by @denis99999 in https://github.com/DeviceFarmer/stf/pull/580
* Upload the ipa files for the iOS platform by @mankoffs in https://github.com/DeviceFarmer/stf/pull/583
* fix #592 Fix marketName issue by @jsjs4013 in https://github.com/DeviceFarmer/stf/pull/593
* Bump passport from 0.4.1 to 0.6.0 by @dependabot in https://github.com/DeviceFarmer/stf/pull/581
* Fixing the link to get the package swagger-node-runner from ssh to https by @Energoblock in https://github.com/DeviceFarmer/stf/pull/607
* Update rethinkdb to 2.4.2 in docker compose sample by @koral-- in https://github.com/DeviceFarmer/stf/pull/611
* Enable device market name by @MykytaIvshkn in https://github.com/DeviceFarmer/stf/pull/601
* move off screen password autofill by @Ristakis in https://github.com/DeviceFarmer/stf/pull/610
* Bump moment from 2.29.3 to 2.29.4 by @dependabot in https://github.com/DeviceFarmer/stf/pull/596
* Update device-db to 1.3.0 by @koral-- in https://github.com/DeviceFarmer/stf/pull/619
* Bump decode-uri-component from 0.2.0 to 0.2.2 by @dependabot in https://github.com/DeviceFarmer/stf/pull/622
* Bump debug from 2.6.9 to 3.1.0 by @dependabot in https://github.com/DeviceFarmer/stf/pull/627
* fix bug on port forwarding feature by @denis99999 in https://github.com/DeviceFarmer/stf/pull/629
* fix spelling mistakes in API file by @denis99999 in https://github.com/DeviceFarmer/stf/pull/630
* Bump cookiejar from 2.1.3 to 2.1.4 by @dependabot in https://github.com/DeviceFarmer/stf/pull/632
* Release 3.6.5 by @koral-- in https://github.com/DeviceFarmer/stf/pull/649

## 3.6.4 (2022-04-27)

* Downgrade adbkit to 2.11.3 by @koral-- in https://github.com/DeviceFarmer/stf/pull/520

## 3.6.3 (2022-04-26)

* Fix build error on arm platform by @C0reFast in https://github.com/DeviceFarmer/stf/pull/212
* Changed ng-context-menu coordinates by @koral-- in https://github.com/DeviceFarmer/stf/pull/227
* add rest API for update Device note by @jupe in https://github.com/DeviceFarmer/stf/pull/222
* Upgrade to GitHub-native Dependabot by @dependabot-preview in https://github.com/DeviceFarmer/stf/pull/239
* Remove npm install from Debian x64 Dockerfile by @koral-- in https://github.com/DeviceFarmer/stf/pull/260
* Minicap update to support more devices (included Android 12) by @pcrepieux in https://github.com/DeviceFarmer/stf/pull/262
* Update STFService APK to 2.4.7 by @koral-- in https://github.com/DeviceFarmer/stf/pull/265
* Bump dns-packet from 1.3.1 to 1.3.4 by @dependabot in https://github.com/DeviceFarmer/stf/pull/261
* Bump @devicefarmer/adbkit-monkey from 1.0.1 to 1.1.0 by @dependabot in https://github.com/DeviceFarmer/stf/pull/242
* Bump hosted-git-info from 2.4.2 to 2.8.9 by @dependabot in https://github.com/DeviceFarmer/stf/pull/257
* Bump url-parse from 1.4.7 to 1.5.1 by @dependabot in https://github.com/DeviceFarmer/stf/pull/253
* Bump gm from 1.23.0 to 1.23.1 by @dependabot in https://github.com/DeviceFarmer/stf/pull/247
* Bump gulp-angular-gettext from 2.2.0 to 2.3.0 by @dependabot in https://github.com/DeviceFarmer/stf/pull/249
* Bump lodash from 4.17.20 to 4.17.21 by @dependabot in https://github.com/DeviceFarmer/stf/pull/256
* Bump url-loader from 0.5.9 to 0.6.2 by @dependabot in https://github.com/DeviceFarmer/stf/pull/243
* [Security] Bump y18n from 3.2.1 to 3.2.2 by @dependabot-preview in https://github.com/DeviceFarmer/stf/pull/217
* Bump phantomjs-prebuilt from 2.1.14 to 2.1.16 by @dependabot in https://github.com/DeviceFarmer/stf/pull/241
* Bump proxy-addr from 1.1.4 to 2.0.7 by @dependabot in https://github.com/DeviceFarmer/stf/pull/263
* Bump transliteration from 1.6.2 to 2.2.0 by @dependabot in https://github.com/DeviceFarmer/stf/pull/246
* Bump passport-oauth2 from 1.4.0 to 1.5.0 by @dependabot in https://github.com/DeviceFarmer/stf/pull/269
* Bump semver from 5.7.1 to 7.3.5 by @dependabot-preview in https://github.com/DeviceFarmer/stf/pull/235
* Bump json-loader from 0.5.4 to 0.5.7 by @dependabot in https://github.com/DeviceFarmer/stf/pull/270
* Bump gulp-pug from 3.3.0 to 4.0.1 by @dependabot in https://github.com/DeviceFarmer/stf/pull/272
* Bump template-html-loader from 0.0.3 to 0.0.4 by @dependabot in https://github.com/DeviceFarmer/stf/pull/277
* Bump gulp-jsonlint from 1.2.0 to 1.3.2 by @dependabot in https://github.com/DeviceFarmer/stf/pull/275
* --net host is no longer needed for stf-provider by @petemyron in https://github.com/DeviceFarmer/stf/pull/165
* Bump serve-favicon from 2.4.3 to 2.5.0 by @dependabot in https://github.com/DeviceFarmer/stf/pull/285
* Bump style-loader from 0.13.2 to 0.23.1 by @dependabot in https://github.com/DeviceFarmer/stf/pull/274
* Bump karma-chrome-launcher from 2.2.0 to 3.1.0 by @dependabot in https://github.com/DeviceFarmer/stf/pull/276
* Bump karma-junit-reporter from 1.2.0 to 2.0.1 by @dependabot in https://github.com/DeviceFarmer/stf/pull/287
* Bump openid from 2.0.6 to 2.0.9 by @dependabot in https://github.com/DeviceFarmer/stf/pull/288
* Add cmake to main Dockerfile by @koral-- in https://github.com/DeviceFarmer/stf/pull/292
* Bump path-parse from 1.0.5 to 1.0.7 by @dependabot in https://github.com/DeviceFarmer/stf/pull/308
* Bump url-parse from 1.5.1 to 1.5.3 by @dependabot in https://github.com/DeviceFarmer/stf/pull/310
* Bump jszip from 3.2.2 to 3.7.1 by @dependabot in https://github.com/DeviceFarmer/stf/pull/309
* Update STFService.apk to 2.4.8 by @koral-- in https://github.com/DeviceFarmer/stf/pull/328
* upgrade from stretch to buster the Docker image for x86_64 by @denis99999 in https://github.com/DeviceFarmer/stf/pull/385
* upgrade from stretch to buster the Docker image for armhf by @denis99999 in https://github.com/DeviceFarmer/stf/pull/386
* Bump axios from 0.21.1 to 0.21.4 by @dependabot in https://github.com/DeviceFarmer/stf/pull/330
* Bump follow-redirects from 1.14.4 to 1.14.7 by @dependabot in https://github.com/DeviceFarmer/stf/pull/401
* Bump passport-oauth2 from 1.5.0 to 1.6.1 by @dependabot in https://github.com/DeviceFarmer/stf/pull/329
* update minicap-prebuilt version to 2.7.1 by @denis99999 in https://github.com/DeviceFarmer/stf/pull/405
* :bug: Fix: Increase PID retrieval timeout for edge-cases by @mark-omarov in https://github.com/DeviceFarmer/stf/pull/419
* Bump follow-redirects from 1.14.7 to 1.14.8 by @dependabot in https://github.com/DeviceFarmer/stf/pull/435
* Bump simple-get from 3.1.0 to 3.1.1 by @dependabot in https://github.com/DeviceFarmer/stf/pull/436
* Bump url-parse from 1.5.3 to 1.5.7 by @dependabot in https://github.com/DeviceFarmer/stf/pull/443
* Fix deploy to dockerhub by @koral-- in https://github.com/DeviceFarmer/stf/pull/448
* Update STF Service APK to v2.4.9 by @koral-- in https://github.com/DeviceFarmer/stf/pull/482
* upgrade node to latest version v17.9.0 by @denis99999 in https://github.com/DeviceFarmer/stf/pull/500
* update semaphore files for consistency with upgrading node to latest tag by @denis99999 in https://github.com/DeviceFarmer/stf/pull/505
* Bump aws-sdk from 2.1110.0 to 2.1117.0 by @dependabot in https://github.com/DeviceFarmer/stf/pull/511
* Release 3.6.2 by @koral-- in https://github.com/DeviceFarmer/stf/pull/515
* Downgrade adbkit to 3.2.1 by @koral-- in https://github.com/DeviceFarmer/stf/pull/519

## 3.6.1 (2021-03-11)

### Fixes

- Revert adbkit upgrade

## 3.6.0 (2021-03-09)

### Fixes

- Fix AAB installation fails when /tmp is on different mountpoint than storage-temp save directory [#139](https://github.com/DeviceFarmer/stf/pull/139)

### Enhancements

- Update dependency versions

## 3.5.0 (2020-10-18)

### Fixes

- Update dependency versions
- Fix minicap disconnection on getting file [#97](https://github.com/DeviceFarmer/stf/pull/97)
- Fix icons displaying [#59](https://github.com/DeviceFarmer/stf/pull/59). Thanks @Cookies52!

### Enhancements

- Add .aab installation support [#103](https://github.com/DeviceFarmer/stf/pull/103). Thanks @nghiaviminh!
- Change jpeg-turbo dependency to `@julusian/jpeg-turbo` [#90](https://github.com/DeviceFarmer/stf/pull/90)
- Add Android 11 support

## 3.4.3 (2020-07-21)

### Misc

- Changed dependencies to equivalents using **@devicefarmer** scope

## 3.4.2 (2020-05-31)

### Fixes

- Fixed SAML_ID_PROVIDER_CERT_PATH in example SAML auth provider unit [#1061](https://github.com/openstf/stf/pull/1061). Thanks @mitchtech!
- Fixed Chinese characters handling [#1204](https://github.com/openstf/stf/pull/1204). Thanks @xu-duqing!

### Enhancements

- Updated STFService.apk, minitouch and minicap to support Android 10. Thanks @denis99999 and @pcrepieux!
- Added addAdbPublicKey endpoint [#770](https://github.com/openstf/stf/pull/770). Thanks @neofreko!
- Added pt_BR translation [#1038](https://github.com/openstf/stf/pull/1038). Thanks @esmiralha!
- Added market name to device properties [#1002](https://github.com/openstf/stf/pull/1002).
- Added [group feature](https://github.com/openstf/stf/blob/master/doc/GroupFeature.pdf) [#1056](https://github.com/openstf/stf/pull/1056). Thanks @denis99999!
- Added validation for filter.pid/ filter.tid/ filter.data input objects [#1074](https://github.com/openstf/stf/pull/1074). Thanks @lukzeg!
- Added opening device view via reselecting device from device view [#1077](https://github.com/openstf/stf/pull/1077). Thanks @lukzeg!
 - Added device logs separation [#1095](https://github.com/openstf/stf/pull/1095). Thanks @lukzeg!
 - Updated NodeJS to 8.9.3 [#1169](https://github.com/openstf/stf/pull/1169).
 - Added alternative dockerfiles for armhf and x86_64 architectures [#1174](https://github.com/openstf/stf/pull/1174), [#1191](https://github.com/openstf/stf/pull/1191). Thanks @denis99999 and @petemy[...]
 - Added touchMove error handling [#1189](https://github.com/openstf/stf/pull/1189). Thanks @att55!
 

## 3.4.1 (2019-05-03)

### Fixes

- Updated [adbkit-apkreader](https://github.com/openstf/adbkit-apkreader) to fix an APK manifest parsing issue on applications processed by 360 encryption services, which changes the `application` key[...]
- Updated [adbkit](https://github.com/openstf/adbkit) to public key parsing on recent versions of ADB. Thanks @codeskyblue!

### Enhancements

- Exposed the [`ZMQ_IPV6`](http://api.zeromq.org/3-3:zmq-ctx-set#toc5) environment variable, making it possible to enable IPv6 for ZeroMQ. Thanks @aokhotin!

## 3.4.0 (2018-08-09)

### Enhancements

- Android 9.0 is now supported. This feature was sponsored by [HeadSpin](https://headspin.io/).
- The OAuth2 unit now supports state tokens. Thanks @quangola!
- [STFService.apk](https://github.com/openstf/STFService.apk) can now display the identity activity (red screen) automatically if a device gets disconnected from USB (or ADB), which can make maintenan[...]

### Fixes

- Use `ps -lef` instead of `ps` to list pids on Android 8.x. In new versions, `ps` doesn't return anything. Thanks @thinkhy!

## 3.3.1 (2018-07-14)

### Fixes

- Fixed ADB's new device states (`connecting`, `authorizing`) not being recognized by STF. Thanks @obrie!
- Updated [STFService.apk](https://github.com/openstf/STFService.apk) to fix an issue on high aspect ratio devices like the Mi Mix 2 where a portion of the screen may not have been visible.
- Updated [adbkit-apkreader](https://github.com/openstf/adbkit-apkreader) to resolve issues with certain APK files that were unparseable and therefore could not be installed. The issue was with long s[...]
- Updated [minitouch](https://github.com/openstf/minitouch) to fix touch detection issues on Meizu Pro7 Plus.

## 3.3.0 (2018-03-25)

### Enhancements

- Added a new column to the device list that displays the OpenGL ES version of each device. Note that you may have to reset the columns once if you can't see it. Thanks @koral--!
- Added a new `--no-screen-reset` option to disable the default behavior of resetting rotation and returning to the home screen after a user stops using a device. Thanks @0rzech!
- Added a new `--saml-id-provider-callback-url` option to the auth-saml2 unit. Thanks @0rzech!

### Fixes

- Fixed a setup issue with TPS650.
- Fixed an issue where most uploads would fail due to a breaking configuration change in a dependency.
- Updated [minitouch](https://github.com/openstf/minitouch) to fix multitouch issues on some devices that require the `BTN_TOUCH` kernel event. Lifting a contact while having and keeping one held down[...]

## 3.2.0 (2017-12-06)

### Enhancements

- Android 8.1 is now supported.
- The network column in the device list is now based on a value that gets updated in real time. The format of the column has changed slightly due to this change.
- The `--mute-master` option now accepts the values `never` (default), `inuse` (only when a device is being used), and `always` (mute pre-emptively during setup phase). For backwards compatibility, `-[...]
- The battery level and battery temperature columns are now filterable with comparison operators.
- Log output now includes a timestamp.

### Fixes

- Fixed an issue on Windows where our device binaries may have failed to install due to an `Out of fallback locations` error caused by a faulty mode check. Thanks @iqianxing!

## 3.1.0 (2017-08-31)

### Enhancements

- Android 8.0 is now supported. Please note that Android O developer previews are no longer officially supported, though they may or may not still work.

## 3.0.1 (2017-08-21)

### Fixes

- Updated [adbkit](https://github.com/openstf/adbkit) to fix `RangeError: Index out of range` errors when parsing newer APKs that use UTF-8 encoding for their string pools.

## 3.0.0 (2017-08-09)

### Enhancements

- Added support for Android O Developer Preview 1 (note that any later previews are not supported yet)
- You can now set screen JPEG quality with the `SCREEN_JPEG_QUALITY` environment variable at launch time. Can be useful for slow networks.
- Switched to [yargs](http://yargs.js.org) for option parsing to make it easier to modify the CLI.
- Almost all command line options can now be specified with environment variables.
- Internal commands are now hidden from help output but can still be used.
- Running the `stf` binary without a command now errors and shows help output (previously there was no output whatsoever).
- Improved help messages for various options.
- Added an app switch key. Thanks @koral--!

### Fixes

- Fixed Lenovo A806 and most likely other cheap Lenovo devices as well by updating [adbkit](https://github.com/openstf/adbkit).
- Fixed ZUK Z1, Z2 and others by adding an alternate install location for our binaries, since `/data/local/tmp` is mounted as noexec on those devices. Thanks @dkw72n!
- Updated [adbkit-apkreader](https://github.com/openstf/adbkit-apkreader) to resolve issues with certain APK files that were unparseable and therefore failed installation. We've only seen a single a s[...]
- Updated [adbkit-apkreader](https://github.com/openstf/adbkit-apkreader) to resolve another unrelated parsing issue with slightly malformed manifest files.
- Updated [adbkit](https://github.com/openstf/adbkit) to resolve an issue where trailing spaces in an adb public key would cause an error during adb connect.
- Updated [adbkit](https://github.com/openstf/adbkit) to resolve issues with log parsing on Android 7.0 and later, caused by Android no longer transforming `\n` to `\r\n`.
- Updated [adbkit](https://github.com/openstf/adbkit) to resolve an issue with recent versions of ADB that include a null byte in `adbkey.pub`, which was causing validation to fail.
- Fixed [minitouch](https://github.com/openstf/minitouch) on Blackberry PRIV.

### Misc

- We now use [please-update-dependencies](https://github.com/sorccu/please-update-dependencies) to check for outdated dependencies when running from source. It's a super quick local check that compare[...]

### Breaking changes

- Node v6.9.x or later is now required. Earlier versions will not work. To avoid a sudden flood of issues about this change, [please-update-dependencies](https://github.com/sorccu/please-update-depend[...]
- The `-C` shortcut for the `--no-cleanup` option has been removed due to the switch to [yargs](http://yargs.js.org). Please use the full `--no-cleanup` option instead.
- Although likely not used by anyone, it was possible to give multiple ZeroMQ endpoints to options such as `--connect-push` by separating them with commas. This is still possible but now works in a di[...]
- The `--devices` option of `stf doctor` has been removed due to unnecessary complexity.

## 2.3.0 (2016-11-09)

Minor release addressing the following:

### Fixes

- Fixed [minicap](https://github.com/openstf/minicap) on various devices running Android 4.2, incl. Qumo Quest 405, Yoga Tablet 8 etc. There may still be some that do not work, as 4.2 was customized p[...]

## 2.2.0 (2016-11-09)

Minor release addressing the following:

### Fixes

- Fixed [minicap](https://github.com/openstf/minicap) on some/all Samsung devices running Android 5.1.1, which did not work previously. Thanks to @dkw72n for tracking down the issue and coming up with[...]

### Misc

- The [openstf/stf-armv7l](https://hub.docker.com/r/openstf/stf-armv7l/) Docker image is being built again. Our previous armv7l build server died and [Scaleway](https://www.scaleway.com/) did not have[...]

## 2.1.0 (2016-10-24)

Minor release addressing the following:

### Enhancements

- Android 7.1 support!

### Fixes

- [STFService.apk](https://github.com/openstf/STFService.apk) now uses abstract sockets instead of TCP sockets. This fixes stability issues with devices connected in RNDIS mode.
- Updated [adbkit](https://github.com/openstf/adbkit) to fix `logcat` issues on newer Android versions.
- General reliability improvements in [adbkit](https://github.com/openstf/adbkit).
- Fixed [minitouch](https://github.com/openstf/minitouch) on Alcatel Idol 3.

## 2.0.1 (2016-07-29)

No changes, just a retag due to issues with NPM tags.

## 2.0.0 (2016-07-29)

Major release addressing the following:

### Enhancements

- Added a simple [REST API](doc/API.md). Huge thanks to @vbanthia!
    * Also, we have an example showing [how to use the API with Appium](https://github.com/openstf/stf-appium-example).

### Breaking changes

- The API server is a new app unit that must be added to your deployment. Please see the [deployment guide](doc/DEPLOYMENT.md) for up to date instructions.

## 1.2.0 (2016-07-22)

Minor release addressing the following:

### Enhancements

* Added Android N Developer Preview 5 support (earlier only available by building from master).
* Added an easier to access button to stop using a device from the control screen. Thanks [@miss0110](https://github.com/miss0110)!
* Updated the official Docker image to Ubuntu 16.04 and Node v6.3.0.
* Added a `--no-cleanup` option to disable the default behavior of apps getting cleaned up automatically when a user stops using the device.
* Added ESLint rules for easily checking pull requests.
* Added a Slack notifier unit.
* Added an `stf doctor` command to check and output external dependencies. Very useful for issues.
* Added an OpenID auth unit. Thanks [@codeskyblue](https://github.com/codeskyblue)!
* Added optional HTTP Basic auth to the mock auth unit, for when you can't set up a proper auth adapter but still want at least a tiny bit of added security.
* Considerably smaller and up to date official [Docker image for armv7l](https://hub.docker.com/r/openstf/stf-armv7l/) with automated nightly builds on [Scaleway](https://www.scaleway.com/). May occas[...]
* Added instructions for using [Google OAuth 2.0](https://developers.google.com/identity/protocols/OAuth2) login to the deployment guide, making it possible to sign in using your Google account.
* Added a configurable username field to the LDAP auth unit. Thanks [@bananayong](https://github.com/bananayong)!
* Updated and added various translations.

### Fixes

* Fixed screen area not being visible in latest versions of Chrome.
* Fixed Meizu Note 2 and similar devices which did not work due to non-standard output.
* Fixed ports getting leaked causing the provider unit to completely run out of ports if devices die a lot. Thanks [@skyline-gleb](https://github.com/skyline-gleb)!

## 1.1.1 (2016-01-13)

Patch release addressing the following:

### Fixes
- [Disabled Nagle Algorithm in adbkit connection](https://github.com/openstf/adbkit/issues/41) to improve remote debugging speed

## 1.1.0 (2016-01-04)

Minor release addressing the following:

### Enhancements
- Android 6.0 support
- Added translation support for Chinese, Korean, Russian and Spanish
- Added File Explorer feature in device controller where you can access device file system
- Added optional storage-s3 unit which can store storage data in Amazon S3 bucket instead of local
- Now, "Notes" column of device list is editable.
- Experimental armv7l support
- Added [stf-setup-examples](https://github.com/openstf/setup-examples) using [Vagrant](https://www.vagrantup.com/) and [Virtual Box](https://www.virtualbox.org/)

### Fixes
- [DEPLOYMENT doc ](https://github.com/openstf/stf/blob/master/doc/DEPLOYMENT.md) fixes
