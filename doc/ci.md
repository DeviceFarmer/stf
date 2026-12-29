# CI

`.github/workflows/ci.yml` runs on every pull request and on pushes to
`master`. Everything runs on `ubuntu-24.04` and needs no secrets: the only
token involved is the automatic `GITHUB_TOKEN`, used to post the report.

`.github/workflows/docker.yml` builds the images on the same events, and
`prepare-release.yml` and `release.yml` cut a release between them. Neither
holds a stored credential either: both registries are reached over OIDC,
described under Releasing below.

## What runs

| Job | What it proves |
|---|---|
| `plan` | `.github/android-matrix.json` is well formed, and produces the Android matrix |
| `build` | `npm ci` and the webpack bundle all succeed, and `stf -V` runs |
| `lint` | `node build.mts lint` (eslint over `lib/`, the React/TypeScript UI in `res/app/src`, root JS, a `tsc` typecheck, plus jsonlint) |
| `unit` | `mocha` over `test/` (`lib/util`, `lib/wire`) |
| `component` | `vitest` + jsdom over the UI specs in `res/app/src/**/*.test.ts(x)` |
| `integration` | `stf local` boots against a RethinkDB service, fake devices round-trip through STF's own db layer, the Playwright web UI suite passes without any device, and maintenance mode, usage history, metrics and the cookie options work on a running STF (`test/playwright/device-less`, `cookie-leg.sh`) |
| `android` (matrix) | one leg per Android release from 5.0 to 16: boot an emulator, attach `stf local` to it, and drive it from the browser |
| `report` | aggregates everything into one sticky PR comment |

### The component tier

`npm run test:component` runs Vitest with jsdom over `res/app/src/**/*.test.ts(x)`.
It covers the protocol pieces the UI cannot work without (the `tx.*` transaction
ordering, device state derivation, screen scaling math, translation lookup) and
pure feature logic such as the logcat filters. It needs no browser, so it runs in
seconds anywhere; the Playwright tiers are what exercise the rendered UI.

## The Android matrix

The Android legs, retries and Compose emulator use
`.github/scripts/with-emulator-cleanup.sh` to stop the emulator after the test
script and its diagnostics finish. Cleanup limits `adb emu kill` to 10 seconds,
then allows 10 seconds for QEMU to exit before sending SIGTERM and another
5 seconds before SIGKILL. It checks that the selected emulator has stopped
within another 5 seconds and preserves the test script's exit status. This
prevents an emulator that acknowledges shutdown but stays alive from holding
the action open until its 50 minute step timeout.

The boot limit of the emulator action counts its tries to read `sys.boot_completed`,
so it never ends when adb waits for ever in one of them. The action therefore starts
`.github/scripts/boot-watchdog.sh` before the emulator. If the test script has not
started 2 minutes after the boot limit, that stops the emulator and the action, and the
attempt ends as after a boot timeout. It says so in the log of the step and in
`boot-watchdog.txt`. Once the test script has started, it does nothing.

The adb calls of these scripts have a time limit, because adbd can stop answering
when it restarts, and adb would then wait for ever.

Legs come from `.github/android-matrix.json`. To add or change one, edit that
file only: the matrix is generated from it and the report uses the same file to
decide which legs were required to report, so the two cannot drift apart. API
values must be unique. The flip side of that is that deleting a leg also deletes
it from the required set, so a shrunk matrix still reports all green. `plan`
only rejects an empty `include` and duplicate API values, it does not enforce a
minimum.

Each leg walks these layers in order and records the result of each, so the
report names the layer that broke rather than showing one opaque cross.
`.github/scripts/checks.mts` is where they are defined: the order, which ones
gate a leg, how a failure is worded and the report's legend all come from there,
so adding a layer is one edit rather than four.

1. `image` : a system image is actually published for that API level and arch
2. `emulator_boot` : the emulator reached `sys.boot_completed` and answers adb
3. `stf_device_present` : STF's provider registered the device
4. `stf_device_usable` : STF marked it present and ready, offered it as
   available, and handed control over
5. `subscriber_properties` : the SIM identifiers reached the device document
6. `screen_stream` : minicap frames reached the browser canvas and kept changing
7. `touch_roundtrip` : a browser tap and swipe showed up in `getevent` on the
   device itself, at the coordinates they were aimed at
8. `device_shell` : the dashboard shell widget ran a command on it
9. `h264_screen` : the browser drew the H.264 stream from scrcpy-server, and the
   stream ran without a restart while the test used it. On API 21 and 22 minicap
   may take over if the STF log names an encoder failure, or if three tries ended
   without a frame
10. `file_upload` : a file uploaded from the File Explorer arrived unchanged
11. `app_install` : an APK dropped on the dashboard was installed, and STF started it
12. `device_input` : typed text, Backspace, BACK and the mouse wheel reached that app
13. `screenshot` : a screenshot had the size of the display and showed that app
14. `device_logs` : a line logged on the device showed up in the Logs pane
15. `playwright_ui` : the rest of the web UI suite
16. `remote_adb` : `adb connect` to STF worked as adb on the device does
17. `session_cleanup` : releasing the device removed what the session left, and so did STF
   after a session that ended with `adb root`
18. `battery_metrics` : `/api/v1/metrics` had the battery the device reports
19. `screen_access` : the user of the device could open its screen stream, others could not
20. `input_access` : taps and a shell command of the user of the device arrived on it, those
   of another user did not
21. `admin_release` : an administrator could take the device from its user, in the web UI and
   through the API

The app comes from `.github/scripts/build-test-apk.sh`, which compiles one small
activity with the JDK and the build-tools of the runner. The app logs its state
(tag `stf-ci-app`), and the checks read it with adb, so they see what reached the
app and not what STF says it sent. Reading the log in STF clears it on the device,
so `device_logs` comes last and attaches the earlier log to the Playwright report.

A layer that was reached but cannot work on that Android version is recorded as
`na: <reason>` rather than as a pass. It does not fail the leg, and the report
marks it and prints the reason. `skip` still means the leg never got there, which
does fail it.

Notes that matter when changing the matrix:

- `default` (AOSP) is the smallest image and the only AOSP one published across
  the whole range. Every API from 21 to 36 has one, so the matrix has no gaps.
- API 21 (Android 5.0) is the oldest level that works. Android 4.1 to 4.4 were
  measured, not assumed; see below.
- The legs pass `profile: pixel_2` to the emulator action, which is a 1080x1920
  420dpi screen. Without a profile `avdmanager` builds a 320x640 160dpi display,
  which is smaller than the browser's device pane, so STF asks minicap for a
  virtual display larger than the real screen. Native minicap ignores that and
  streams at the real size, but the `app_process` grabber used above API 30 puts
  the unscaled capture in the top left of the larger frame, so the STF UI shows
  the device letterboxed with black to the right and below. The painted area
  measured exactly 320/435 of the pane in both axes, which is the ratio of the
  real size to the virtual one. With a display larger than the pane, minicap
  scales down instead and both grabbers agree: `1080x1920@478x850/0`.
- Everything below API 26 runs on the 32 bit `x86` image. API 21 is the first
  level with an `x86_64` image at all, and API 24's `x86_64` image never reaches
  `sys.boot_completed` on the current emulator binaries; it sat for the full 50
  minute step budget without booting. minicap and minitouch both ship `x86`
  prebuilts, so STF works fine on it.
- minitouch has to open `/dev/input/event*`. The shell user is in the `input`
  group, but on many images SELinux refuses it (measured on the arm64 ones of API
  31, 36 and 37; on 24 to 28 it does not). Without it every gesture is silently
  dropped and the device otherwise looks healthy. `open-input.sh` therefore makes
  SELinux permissive before `stf local` starts: `adb root`, `setenforce 0`,
  `adb unroot`. Leaving adbd as root would not do: STF takes root for something a
  session left behind, and switches adbd back before anybody gets the device. The
  images below API 24 run adbd as root from boot, which STF leaves alone.
- `@devicefarmer/minicap-prebuilt` only ships a native `minicap.so` up to
  `android-30`. Above that, STF's default `auto` screen grabber goes straight
  to the `app_process` apk grabber.
- A leg whose system image is not published self-skips instead of failing, and
  the report says so. The probe fails open: if `sdkmanager` cannot be read at
  all the leg still runs, because a probe that fails closed would let the whole
  matrix self-skip and report green.

### Other users

`session-checks.mts` runs after the Playwright suite. It starts with three users: the
one from the suite, another ordinary one and the administrator that `stf migrate` creates
(`STF_ADMIN_NAME` and `STF_ADMIN_EMAIL` if you changed it).

- `battery_metrics` sets a battery level with `dumpsys battery`, waits for it in
  the metrics and compares the other values with what the device says. It resets
  the battery afterwards. STF leaves out the voltage and the temperature of a
  device that reports no voltage, and the check expects that.
- `screen_access` opens the screen WebSocket with the session cookies, as a
  browser does. The other user sees the device in STF and still has to get a 403,
  and so does a visitor without a session. The device is taken with `usage: manual`
  for this, because a device in automated use is open to viewers.
- `input_access` sends a shell command and a tap over the WebSocket of the web UI, first
  as the other user and then as the user of the device. It looks on the device for the
  files that the commands write, and at `getevent` for the taps. Only those of the user
  of the device may be there, and they have to be, or the check could pass because
  nothing works. It needs the permissive SELinux, so these checks come before the
  sessions below.
- `admin_release` has the other user try to release the device, which must fail,
  and then the administrator. The screen that the first user had open must close at
  once, and not only at the check that STF repeats every 30 seconds. Before that,
  `release.spec.ts` in the Playwright suite releases the device of another user with
  the menu of the device list.

The Compose job runs `release.spec.ts` too, and has its own test of who may open the
screen (`compose_screen_access`), which fails if the provider in `docker-compose.yaml`
loses its `--screen-access-*` options.

The list of open ADB tunnels is checked in the Compose job only
(`compose_adb_gateway`), which runs the gateway that a tunnel needs.

### Remote ADB and cleanup

After the checks with other users, from API 24 on, the script takes the device
through the API and connects to it, as a remote user would, writes a file
and runs `adb root`. That restarts adbd, so the session ends without a release. While
adbd is root, the script makes SELinux enforcing again, for the rest of the checks.
Then it takes the device again: STF hands it over only after it has cleaned up and
switched adbd back. That session leaves an app, a file and a background process
behind, and releases the device. None of this may test touch, which needs the
permissive SELinux.

What it expects depends on the API level:

| | API 21 to 23 | API 24 and up |
|---|---|---|
| `adb root` | does nothing, the images run adbd as root from boot | ends the session, undone before the next one |
| `adb features` over Remote ADB | empty | lists `shell_v2` |
| `adb shell "exit 7"` | exits 0, the old protocol has no exit code | exits 7 |
| background process | started as the shell user with `su`, because STF does not kill root ones it cannot tell from services | started from a plain `adb shell` |

adbd on Android 7 and 8 now and then ends an `adb shell` without its exit code
(about 1 in 150 on an API 24 emulator), and adb then exits 255. The script asks
again in that case only, and goes by a marker in the output everywhere else
(`adb-shell.mts`, which the Playwright suite uses too).

### Android 4.1 to 4.4 are parked, and it is not the emulator's fault

All four boot, adb answers, STF's provider registers the device, and
`playwright_ui` passes. They stop at `stf_device_present`, because the device
worker dies in a restart loop with `Setup had an error TimeoutError` before
anything is written to STF's devices table. Two different causes, both from
STF's own prebuilts rather than from CI:

- API 17, 18 and 19 (Android 4.2, 4.3, 4.4) die on minitouch:

  ```
  minitouch says: "CANNOT LINK EXECUTABLE: cannot locate symbol
  "__strncpy_chk2" referenced by "/data/local/tmp/minitouch""
  ```

  `__strncpy_chk2` is a bionic FORTIFY helper that only exists from API 21. The
  binary in `@devicefarmer/minitouch-prebuilt` 1.3.2 references it, so it cannot
  link on 4.x at all, and `minitouch-nopie` and the `x86_64` build reference it
  too. minicap is unaffected: it needs only `__stack_chk`, which is why the
  screen path was fine and only touch broke.

  This is a toolchain artefact, not a source change. 1.3.2 was built with Android
  clang 21; version 1.3.0 of the same package was built with clang 9 and does not
  reference the symbol. Pinning the dependency to 1.3.0 would probably bring 4.2
  to 4.4 back, but it downgrades the touch binary for every device, not just old
  ones, so it is a product decision rather than a CI one.

- API 16 (Android 4.1) has a second, independent blocker. STFService installs
  and gets its permission granted, then its agent dies immediately:

  ```
  java.lang.UnsupportedOperationException: Unsupported singleton
  android.hardware.display.DisplayManagerGlobal
    at jp.co.cyberagent.stf.util.InternalApi.getSingleton(InternalApi.java:90)
    at jp.co.cyberagent.stf.MinitouchAgent.getScreenSize(MinitouchAgent.java:78)
  ```

  `android.hardware.display.DisplayManagerGlobal` was added in API 17, so no
  amount of fixing minitouch reaches this one. It needs a rebuilt STFService.

For the record on the floor below that: the STFService APK shipped by
`@devicefarmer/stfservice-prebuilt` declares `minSdkVersion 16` (decoded from its
manifest, version 2.5.6, targetSdk 30) and STF only uses PIE binaries from sdk 16 up (`pie: sdk.level >= 16` in
`lib/units/device/support/abi.js`), so API 15 and API 10 cannot even install the
service, although they do have published x86 images that boot. API 20 is 4.4W
and only ever shipped for wearables.

### Minor-versioned levels need current cmdline-tools

API 36.1 and all three published API 37 levels, 37.0, 37.1 and 37.2, are in the
matrix. API 37 was parked for a while, and the cause turned out to be the CI
image rather than STF or the emulator.

`ubuntu-24.04` ships Android cmdline-tools 12.0, which cannot parse a dotted API
level. `avdmanager create avd --package 'system-images;android-37.1;...'` exits 0
and writes the correct `image.sysdir.1`, but sets `target=android-0` instead of
`target=android-37.1`. That mis-configures gfxstream, the guest is offered
`ReadColorBufferDma`, and `mapper.ranchu.so` aborts:

```
Abort message: 'Assertion failed: !rcEnc->featureInfo()->hasReadColorBufferDma'
  #03 /vendor/lib64/hw/mapper.ranchu.so  GoldfishMapper::readFromHost(cb_handle_t const&)
tid: RegionSampling  >>> /system/bin/surfaceflinger <<<  signal 6 (SIGABRT)
```

SurfaceFlinger then crashloops, `DisplayEventReceiver.nativeInit` fails with
`status=-32`, `DisplayManagerGlobal.getInstance()` throws, and STFService dies
reflecting on it. The symptom therefore reads as an STF or STFService bug and is
not one. Measured before and after, same images, same `-gpu swiftshader_indirect`:

| image | cmdline-tools 12.0 | cmdline-tools 23.0 |
|---|---|---|
| `android-37.0;google_apis` | 8 aborts, SF started 4x | 0 aborts, SF started once |
| `android-37.1;google_apis_ps16k` | 11 aborts, SF started 5x | 0 aborts, SF started once |
| `android-37.2;google_apis_ps16k` | 11 aborts, SF started 5x | 0 aborts, SF started once |

`.github/scripts/update-cmdline-tools.sh` replaces
`$ANDROID_HOME/cmdline-tools/latest` in place. It has to be in place:
android-emulator-runner puts that exact directory on `PATH` and invokes a bare
`avdmanager`, and `sdkmanager --install "cmdline-tools;latest"` cannot overwrite
the directory it is running from, so it silently installs to a sibling
`cmdline-tools/latest-2` that nothing then uses. The update is a no-op for the
integer levels: API 36 gets `target=android-36` under both 12.0 and 23.0.

On image paths, the AOSP repo stops at `android-36;default`, so neither 36.1 nor
any API 37 level has a `default` image. 36.1 and 37.0 publish a plain
`google_apis` one; from `37.1` on Google publishes only the 16 KB page size
variant, so those legs use `google_apis_ps16k`. Plain `android-37` does not
exist. No `playstore` variant is usable here, because they block `adb root`,
without which minitouch cannot open `/dev/input`. `37.2` is additionally published only
on the `dev` SDK channel, which is why its leg carries `channel`/`channelId`;
`--channel` is cumulative, so the stable legs are unaffected. The 37.2 beta
images are deliberately left out: GA supersedes them, and Google prunes beta
images after GA, which would make the leg self-skip and report green with no
coverage.

Upstream: https://issuetracker.google.com/issues/546200928 (resolved) and
https://github.com/actions/runner-images/issues/14484 (open, so the update is
still needed on current images).

### Rotation control is dead on API 29 and up, and no check catches it

Measured across all 16 legs, not inferred. From API 29 onward each leg's
`logcat.txt` carries four hidden-API denials against the rotation entry points
plus one failed fallback, and API 21 to 28 carry none:

```
W/.cyberagent.st: Accessing hidden method
  Landroid/view/IWindowManager$Stub$Proxy;->freezeRotation(I)V
  (greylist-max-o, reflection, denied)
W/System.err: java.lang.NoSuchMethodException:
  android.view.IWindowManager$Stub$Proxy.getRotation []
  at jp.co.cyberagent.stf.compat.WindowManagerWrapper.getRotation(WindowManagerWrapper.java:66)
  at jp.co.cyberagent.stf.monitor.RotationMonitor.peek(RotationMonitor.java:54)
```

`getDefaultDisplayRotation`, `freezeRotation` and `thawRotation` are all on the
blocklist from API 29, and STFService's fallback to the older `getRotation` name
does not exist either, so `RotationMonitor` has no way to read rotation and STF's
rotate controls cannot set it. On API 28 the same reflection is allowed with a
greylist warning, which is why the split is exactly 28/29.

Two things follow, and both are deliberate:

- **No layer asserts rotation**, so all 16 legs are green while half of them
  cannot rotate. This is recorded rather than fixed because it needs a rebuilt
  STFService, exactly like the Android 4.1 and API 37 entries above. Adding a
  gating rotation check would turn 8 legs red for a product limitation this
  branch cannot fix, and adding a non-gating one would paint half the column red
  on every run without telling anyone anything new.
- **The leg logs cannot show it.** The exception is printed to `System.err`
  inside STFService on the device, so `stf-local.log` records 0 ERR and 0 FTL on
  every leg. `logcat.txt` in the leg's artifact is the only place it appears,
  which is the reason that file is collected.

## The coordinator

`.github/workflows/coordinator.yml` uses `stf coordinator` the way an Appium client
does. It runs on pull requests and pushes that touch the coordinator, the automation
leases or its own scripts, every night, and on demand. It is not part of the report
and not a required check.

On an API 36 emulator, `coordinator-checks.mts` starts Appium, a Selenium Grid with
one relay slot and the coordinator. It then creates a lease with a project token,
checks which capabilities are refused, opens a session through the lease's
`webdriverUrl`, taps an entry in the Settings app, renews the lease, replaces a
session that Appium has ended, closes one, and releases the lease. A second lease is left to
expire. After both, STF must offer the device again, without the session, the Appium
apps and a file left in `/data/local/tmp`.

The leg does not run `adb root`, because the first release would undo it and start the
device over. Appium and its driver are pinned by
`.github/scripts/appium-grid/package-lock.json`, the Grid jar by the image digest in the
`Dockerfile` next to it. Dependabot looks for new versions of both once a week, and its
pull requests start this workflow. The `coordinator-logs` artifact has the log of each
program and `source.xml`, the last page source.

To run it against an emulator, with a built checkout, RethinkDB on its default port,
Docker, Java and adb on the `PATH`, and `ANDROID_HOME` set:

```bash
export APPIUM_GRID_DIR="$HOME/.cache/appium-grid"
bash .github/scripts/install-appium-grid.sh "$APPIUM_GRID_DIR"
bash .github/scripts/coordinator-leg.sh      # STF_DEVICE_SERIAL picks the emulator
```

## Running the tests locally

```bash
npm ci                         # the versions in package-lock.json
npm test                       # lint, stf -V, then the mocha specs
```

Or one tier at a time:

```bash
npm run lint
npm run test:unit
npm run test:component
```

`npm test` used to run only the lint tasks and `stf -V`, so the mocha specs
under `test/` existed but `npm test` never ran them and still passed. It now
runs `node build.mts test` (compile, lint and `stf -V`) and then the mocha
specs, so it still needs no browser and works anywhere, which is what
CONTRIBUTING asks of it.

`test:component` is the Vitest tier. It runs in jsdom and needs no browser; CI
still runs it as its own job so the report shows it as a separate line.

`package-lock.json` is committed, so CI installs with `npm ci` and keys its
dependency cache on `package.json`, `package-lock.json` and `.nvmrc`. `npm ci`
fails when `package.json` and the lockfile disagree, so a dependency change
commits both; `package.json` is in the key so such a change cannot hide behind
a cache hit. Under `npm ci`, as under `npm install`, `prepare` does not build;
the jobs compile and bundle in their own steps, and `npm pack` and
`npm publish` still build through `prepare`. The release workflow and the
`Dockerfile` also use `npm ci`, and fall back to `npm install` for a tree
without the lockfile. `test/playwright` has no lockfile; its cache key hashes
its own `package.json`, and Dependabot raises the version there once a week.

Every job reads its Node version from `.nvmrc` (26.13.1), which is also what the
`Dockerfile` and `.semaphore/semaphore.yml` use, so CI tests the runtime the
project actually ships rather than a second version pinned in the workflow.
Node 26 ships npm 11.20.0, satisfying npm trusted publishing's 11.5.1+
requirement, so the npm publish job in `release.yml` reads `.nvmrc` as well.
`engines` still allows Node 22.18 and later, so the `unit-compat` job runs the
unit specs on 22.18.0 and 24 as well.

For the Playwright suite you need a running `stf local`:

```bash
docker run -d --name rethinkdb -p 28015:28015 rethinkdb:2.4.4-bookworm-slim
# optional, for the H.264 screen
export STF_SCRCPY_SERVER="$HOME/.cache/scrcpy-server/scrcpy-server.jar"
bash .github/scripts/fetch-scrcpy-server.sh "$STF_SCRCPY_SERVER"
bash .github/scripts/start-stf.sh            # add a serial to limit it to one device
node .github/scripts/stf-devices.mts list     # what STF thinks it has

cd test/playwright
npm install && npx playwright install chromium
npx playwright test ui.spec.ts               # no device needed
STF_DEVICE_SERIAL=emulator-5554 npx playwright test
```

`device.spec.ts` skips itself unless `STF_DEVICE_SERIAL` is set. It builds its app,
so it needs `ANDROID_HOME` with build-tools and a platform, a JDK and `zip`. For its
touch checks on an emulator, run `bash .github/scripts/open-input.sh emulator-5554`
before you start STF. After the suite, with the device free again, `node
.github/scripts/session-checks.mts emulator-5554 http://127.0.0.1:7100 out.json`
runs the Remote ADB and cleanup checks and those with other users.

## The report

Every job writes a small JSON verdict and uploads it as an artifact; `report`
downloads them all and renders one table. Matrix legs cannot pass distinct
outputs to a downstream job (they overwrite each other), so artifacts are the
only mechanism that works here.

A job that dies before writing its verdict is reported as failed rather than
disappearing from the table, which is what `EXPECTED_TIERS` and
`EXPECTED_ANDROID_FILE` in the `report` job are for.

## Flakes

Every leg gates the run and the matrix is twenty legs wide, so per-leg flake
rates multiply: a leg that fails one time in a hundred reds about one run in
five no matter how healthy STF is. Two different mechanisms deal with that, and
which one applies depends on whether the emulator was ever reached.

**Before the emulator**, the setup steps retry in place. `apt-install.sh` skips
packages that are already on the image, caps `apt-get update` at
`APT_UPDATE_TIMEOUT` seconds (120 by default) because a stalling mirror will
otherwise spend the whole step budget inside apt's own retries, and then retries
the install three times, refreshing the indexes between the tries. `build`
caches `test/playwright/node_modules` and `~/.cache/ms-playwright` for the
browser jobs, and `.github/scripts/install-playwright.sh` installs only the
Chromium binary under `retry.sh` and smoke-tests `chromium.launch()` before
touching apt at all (routing any missing library packages from
`playwright install-deps --dry-run` through `apt-install.sh`), because
`playwright install --with-deps` otherwise runs a bare `apt-get` across every
leg even when `ubuntu-24.04` already has every shared library Chromium links
against. The Android SDK packages the
emulator action needs (platform, emulator, system image) are installed ahead of
it by `install-android-sdk.sh` under `retry.sh`, because the action downloads
them once with no retry and a truncated archive from `dl.google.com` would
otherwise fail the leg before the emulator starts.

**From the emulator on**, each Android matrix leg (and the `compose` AVD leg)
is retried once. The verdict is derived,
and if it failed the leg runs a second time from a fresh AVD and the second
verdict is the one recorded. The gate is the verdict rather than the emulator
step's exit status on purpose: `android-leg.sh` never exits non-zero for a test
failure, so a leg that booted and then lost its minicap stream leaves the step
green and only the verdict knows it failed.

A retry is never silent. The leg gets a warning annotation, its verdict details
end in `(attempt 2)`, and the report prints a `Retried once after failing` line
naming the leg and how it ended, so a leg that is quietly degrading still shows
up instead of hiding behind a tick. The first attempt's logs are kept alongside
the second's in the same artifact, as `stf-logs-attempt-1` and
`checks-attempt-1.json`.

GitHub ends only the action when an attempt runs into its step timeout. The leg
script, `stf local` and the emulator go on, and the second attempt would then talk
to the old STF. So `stop-attempt.sh` first kills everything the first attempt
started, which it knows by `STF_CI_ATTEMPT` in the environment. The second attempt
of a matrix leg also gets a database of its own, because the old one still says that
the device is there and ready.

A leg whose final verdict is a failure ends as a failed job, so **Re-run failed
jobs** repeats that leg and the report. The report takes the newest verdict of each
leg, and those of the legs that passed come from the earlier run attempt. They are
kept for 3 days, and so is the front-end bundle that a leg needs. After that, use
**Re-run all jobs**.

The retry deliberately does not fire when a step before the emulator failed.
There is nothing to retry in that case, and the in-step retries above are the
fix. That case is also worth recognising in the report: an emulator step that
was **skipped** cannot have timed out booting, so the verdict says the leg never
got as far as the emulator rather than blaming the boot. Before that distinction
existed, three runs' worth of apt timeouts were reported as emulator boot
failures, which is a good way to spend an afternoon debugging the wrong thing.

## Debugging a failed leg

Every leg uploads `android-logs-api-<api>-<target>` containing `stf local`'s
full stdout, `logcat`, `getprop`, `dumpsys window`, what STF had in its devices
table, and the Playwright report. Start there rather than with the job log.

The adbd of the Android 8.1 image sometimes hangs after `adb root`, and then nothing
reaches the device through adb. That leg therefore has a shell on the serial console
(`shell_port` in `android-matrix.json`). If a check failed and adb gets no answer,
`hung-adbd.txt` has what that shell says: the threads of adbd with their stacks, its
open files, the kernel log and logcat. It also lists who has `/dev/goldfish_pipe` open.
A process that an earlier adbd started and that outlived it, so any that is not a
service or an app, keeps the new adbd from connecting to the emulator.

Under `test-results/playwright/artifacts` there are two kinds of video, and they
answer different questions:

- `session/*.webm` is the browser, recorded for the whole device group whether it
  passed or not. It shows the STF web UI, so it tells you what the operator would
  have seen, including whether the device canvas ever painted a frame.
- `device-tap.mp4` and `device-swipe.mp4` are `screenrecord` on the device
  itself, running while the browser sends the gesture. They show what the device
  actually did, which is the difference between "STF sent the touch" and "the
  touch landed". Best effort: an image without a working encoder records nothing
  and the test says so in its log rather than failing.

The leg turns on `show_touches` before the tests for the sake of that second
recording. `screenrecord` only encodes what SurfaceFlinger repaints, and a tap on
the launcher wallpaper repaints nothing, so without it the tap video is a single
frame of a static screen with no duration. The swipe was always visible because
the app drawer animates.

Each touch test also attaches its raw `getevent` capture (`getevent-tap`,
`getevent-swipe`) to the Playwright report, so a passing touch check can be read
back as actual `ABS_MT_*` lines instead of being taken on trust. Each capture is
prefixed with what the raw lines cannot say about themselves:

```
aimed at: swipe from 0.5,0.75 to 0.5,0.25
device:   /dev/input/event2
axis max: x=32767 y=32767
y landed: 0.7501 0.6995 0.6499 ... 0.2999 0.2499
```

That header matters for more than convenience. The gesture is deterministic and
the touch axes are the same 0..32767 on every image, so the raw captures are
byte-identical across legs and bind to none of them; the device node and the
resolved fractions are what tie a capture to the leg that produced it.

Traces and screenshots are still failure only, since the trace viewer already
carries per action screenshots and traces are large.

## Releasing

Releasing takes two dispatches with a pull request between them.

1. Run `Prepare release` with the version as input, for example `3.8.0`. It
   bumps `package.json`, sets the Helm chart's `appVersion` and default image
   tag to the same version, writes the `CHANGELOG.md` section from GitHub's
   generated notes, and pushes `release/v3.8.0`. It writes nothing to `master`.
   When this changes the chart, the `Kubernetes` check runs on the release pull
   request. That check builds the image from the checkout instead of pulling
   `devicefarmer/stf:3.8.0`, which `Release` has not published yet.
2. Open the pull request it links to in the job summary, label it
   `ignore-for-release`, and merge it once the checks pass.
3. Run `Release` with the same version. It tags `v3.8.0`, publishes the GitHub
   release, then publishes to npm and pushes the Docker image. Run it right
   after the merge: until it pushes `devicefarmer/stf:3.8.0`, installing the
   chart from `master` with its default image fails to pull.

The bump lands through a pull request because `master` is protected. A workflow
holding only `GITHUB_TOKEN` cannot push to it, and having the workflow open the
pull request itself would not help: a pull request opened with `GITHUB_TOKEN`
starts no workflow run, so it would arrive with no checks and could never
satisfy a required check.

The split is also why the two guards differ. `Prepare release` requires the
input to be greater than `package.json`, since it is about to do the bump.
`Release` requires it to be equal, since by then the bump has merged. `Release`
additionally refuses to run anywhere but the default branch: `release/v3.8.0`
satisfies the equality check by construction, so without that guard the
unmerged branch could be tagged and published.

`Release` reads the release body back out of `CHANGELOG.md` rather than
regenerating it. The changelog and the release then cannot drift, and a
correction made while reviewing the release pull request reaches both.

The publish jobs live in `release.yml` alongside the tag rather than in a
separate workflow keyed on the tag, because a tag pushed with `GITHUB_TOKEN`
does not start another workflow run. Jobs in the same run are not subject to
that.

Renaming `release.yml` breaks npm publishing. npm trusted publishing matches on
the exact workflow filename, so the name is part of the configuration held on
npmjs.com. `prepare-release.yml` publishes nothing and can be renamed freely.

Neither registry uses a stored credential:

- npm authenticates with a trusted publisher, configured on npmjs.com against
  this repository and `release.yml`. The job needs `id-token: write` and no
  `.npmrc`.
- Docker Hub authenticates with an OIDC connection created by an organization
  admin. `docker/login-action` picks it up from the `DOCKERHUB_OIDC_CONNECTIONID`
  repository variable.

`.semaphore/` still builds and tests, but no longer publishes. Both systems
publishing the same tag would race, and only one can win.

To keep a pull request out of the release notes and the changelog, label it
`ignore-for-release`. The release pull request itself should carry that label,
or the next release's notes open with the previous version bump.
