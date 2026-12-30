# Viewing automated devices

Devices reserved through `POST /api/v1/user/devices` carry `usage: automation`,
unless the request sets `"usage": "manual"`.
STF shows them as **Automated**. Group members can open the device in view-only
mode, including in the standalone view, without interrupting the test.
Android shows the live screen. On iOS devices and simulators, STF pauses
interactive video until the automation reservation ends. For video during
a test on Linux, see [Appium video settings](ios-provider.md#interactive-screen).

## Running a test

[Reserve a device for the test](automation/testing.md#reserve-a-device-for-a-test)
before connecting Appium, WDA or ADB. A direct connection alone does not set
the **Automated** status. Close the test session before releasing its reservation,
even if the test fails.

## Watching a session

Open an Automated device from its card, name or status. Its link includes
`?mode=watch`, so opening it in a new tab or refreshing it retains view-only mode,
even if the test finishes before the page loads. STF does not send an ownership
request. Show/hide remains available, and the information pane can be read.
Touch, keyboard, hardware buttons, rotation, uploads and interaction panes are
disabled.

These restrictions also apply to the automation owner and administrators.
For reservations without a lease, administrators can choose **Stop Automation**
on the Devices page or **Release reservation** in the viewer. After confirmation,
STF releases the reservation. Stop the external Appium session separately.

After a test ends in the open viewer, it shows **Automation finished**. Opening
or refreshing a watch link when no test is running shows **View only** instead.
A free device does not stream its screen until you press **Use** to request
manual control. After that request succeeds, the page leaves watch mode and
enables control without a refresh. STF does not acquire the device automatically,
including when another test starts immediately afterwards. If you already have
manual access, **Use** leaves watch mode without requesting ownership again.

After a standalone viewer takes manual control, its opener releases that
confirmed reservation when the popup closes. Refreshing the popup keeps the
reservation. Cleanup checks its current owner, reservation ID and device channel,
so it does not release a replacement acquired in another tab. Keep
the opener open for this cleanup; closing the whole browser relies on the usual
server timeout. These conditional releases require the updated provider's
reservation IDs; legacy API release requests remain supported.

A lost iPhone screen connection shows **Reconnecting…** until a new frame arrives.
Android shows **Screen disconnected**, and an unavailable device shows
**Device offline**. These indicators distinguish a stopped stream from the last
live frame. Intentionally hiding the screen or ending the reservation does not
show a connection warning.

## Access and enforcement

The websocket unit checks the device group, current channel, readiness and
automation state before forwarding manual device commands. Join notifications
block input during the interval before ownership is stored in the database.
Denied transactions receive a cancellation response. Validated manual input
permissions are cached for at most 100 ms; ownership, device and group
notifications invalidate them immediately. Reads must agree with observed
permission changes before input resumes. Other device commands are checked
separately and do not reuse cached input permissions. Packets retain their order within each device channel.

Each channel has a bounded queue and a two-second lookup deadline. A stalled
or overloaded channel cancels its pending requests and resets its incomplete
gesture, without disconnecting unrelated devices. Reset messages identify the
old gesture so they cannot cancel a newer owner's input. A fresh gesture can
resume after authorization recovers. Outside automation, administrators with
access to the device group can send input to another user's manual reservation.
Those packets carry the current owner's reservation ID; the reservation check
does not require the sender to be that owner. This preserves existing
administrator access on Android and iOS. Automation still rejects manual input,
including administrator input. If the connection reaches
its limit for tracking permission changes, it denies further commands; refresh
the page to reconnect after the database catches up.

Run `stf migrate` when upgrading to create the device channel index. Deploy
websocket units and providers from the same build: during a rolling upgrade,
update websocket units first, then release devices and restart their providers.
Protected providers reject touch packets without the acknowledged reservation
and server-generated gesture identity; the browser API remains unchanged. The
identity includes its issue time. Providers accept a new gesture for ten seconds,
allowing at most five seconds of clock lead, so keep websocket and provider host
clocks synchronized. A gesture that has already been accepted can continue beyond
that interval, including a long press. Idle connection sources are recycled only
after their known gesture IDs have expired. A burst of more than 128 sources can
temporarily reach the limit until an idle source becomes eligible for recycling.

Gesture queues bound pending prefixes and wait for the previous gesture from the
same connection to finish. A different connection takes over immediately.
On disconnect or denied input, a source-order cancellation fence discards the
affected waiting gestures together, before any of them can be promoted. It does
not cancel a higher gesture counter, a different connection or another reservation.
Missing sequence numbers can be skipped after Down when enough safe continuation
packets are waiting; a missing first Down is not skipped. Sequence gaps expire
without imposing a long-press timeout. Normal Android gesture completion commits
pending releases without resetting unrelated VNC contacts. Web and VNC input
still share contact numbers; abort cleanup can reset the shared touch consumer.

[Conditional release requests](API.md#delete-userdevicesserial) supply both
`reservationId` and `deviceChannel`. They fail if the reservation changed.

The iOS screen endpoint authenticates the viewer and checks the STF API.
During automation it reports the device status without streaming frames.

The STF viewer stops the Android stream when automation ends. Configure
[screen access](DEPLOYMENT.md#screen-access) on standalone Android providers
to check viewing permissions for both JPEG and H.264 streams.

See the [Android demonstration](automation-media/README.md#android).
