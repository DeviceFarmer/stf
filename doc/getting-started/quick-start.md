# Quick start

Run STF on one Linux host and control a USB-connected Android phone from the same computer. If your team already runs STF, [use a device on that farm](first-device.md) instead.

## Before you start

- Install Docker Engine with Docker Compose v2, Git and OpenSSL. Check the [host requirements](requirements.md).
- Enable **USB debugging** on a test phone. Unlock it and connect it with a USB data cable.
- For Docker Desktop, an emulator or a phone connected over the network, follow the [remote device setup](../../docker/compose/README.md#emulators-and-network-devices). For an iPhone, see the [iOS guide](../user-guide/ios.md).

> [!WARNING]
> Use an isolated test network. The default stack publishes ports, runs ADB with privileged USB access and uses HTTP with mock sign-in. Anyone who can reach the login page can sign in as any user, including the administrator. [Secure the farm](../administration/security.md) before sharing it.

## Start the farm

From a directory where you want to create a fresh checkout, clone STF, generate a session secret and start the services.

```sh
git clone --depth 1 https://github.com/DeviceFarmer/stf.git &&
cd stf &&
(umask 077 && secret=$(openssl rand -hex 32) && printf 'STF_SECRET=%s\n' "$secret" > .env) &&
docker compose up -d --wait
```

If you already have a checkout, check that `.env` in the repository root defines `STF_SECRET` and run `docker compose up -d --wait` there. Keep that file private and reuse it across restarts. The [Compose guide](../../docker/compose/README.md) explains how to select an image and set a public address.

## Check the connection

1. On the phone, accept the USB debugging prompt for the farm's ADB server.
2. On the Linux host, open <http://127.0.0.1:7100> and enter a test name and email.
3. Open **Devices**, click **Use** and open an app on the live screen. Click **Stop Using** when you finish.

If the phone is missing, [check the ADB connection](../troubleshooting/README.md#missing-android-device).

## Stop or restart

Run `docker compose down` from the repository root. The database stays in its volume. Temporary uploads disappear when the storage container is removed. To start again, run `docker compose up -d --wait`.

[Use a device](first-device.md) · [Deployment options](../deployment/README.md) · [All guides](../README.md)
