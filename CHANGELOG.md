# Changelog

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
