# Quick start

Run STF on one Linux host and control a USB-connected Android phone from the same computer. If your team already runs STF, [use a device on that farm](first-device.md) instead.

## Before you start

- Install Docker Engine with Docker Compose v2, Git and OpenSSL. Check the [host requirements](requirements.md).
- Enable **USB debugging** on a test phone and have a USB data cable ready.
- For Docker Desktop, an emulator or a phone connected over the network, follow the [remote device setup](../../docker/compose/README.md#emulators-and-network-devices). For an iPhone or iPad, see the [iOS guide](../user-guide/ios.md).

> [!WARNING]
> Use an isolated test network. The default stack publishes ports, runs ADB with privileged USB access and uses HTTP with mock sign-in. Anyone who can reach the login page can sign in as any user, including the administrator. [Secure the farm](../administration/security.md) before sharing it.

## Start the farm

Use these commands **only for a new database**. Even a fresh clone can reuse the same Compose project's `rethinkdb-data` volume. If you have an existing database, [back it up and check the session secret and administrator settings](../administration/upgrading.md#before-the-upgrade) before starting Compose.

```sh
git clone --depth 1 https://github.com/DeviceFarmer/stf.git &&
cd stf &&
(umask 077 && secret=$(openssl rand -hex 32) && printf 'STF_SECRET=%s\n' "$secret" > .env) &&
docker compose up -d --wait
```

Keep `.env` private and reuse it across restarts. The [Compose guide](../../docker/compose/README.md) explains how to select an image and set a public address.

## Check the connection

The ADB image ships with a [publicly known key](../DEPLOYMENT.md#adbdservice). For regular use, [configure your own ADB keys](../../docker/compose/README.md#production-settings) and recreate the ADB container before connecting a phone.

1. Unlock the phone, connect it with the USB cable and allow USB debugging. With the default key, leave **Always allow from this computer** unchecked.
2. On the Linux host, open <http://127.0.0.1:7100> and enter a test name and email.
3. Open **Devices**, click **Use** and open an app on the live screen. Click **Stop Using** when you finish.

If the phone is missing, [check the ADB connection](../troubleshooting/README.md#missing-android-device).

## Stop or restart

Run `docker compose down` from the repository root. The database stays in its volume. Temporary uploads disappear when the storage container is removed. To start again, run `docker compose up -d --wait`.

[Use a device](first-device.md) · [Deployment options](../deployment/README.md) · [All guides](../README.md)
