# Deploy STF

For a first trial with one USB phone, follow the [quick start](../getting-started/quick-start.md).
Before sharing the farm, [plan capacity](../getting-started/requirements.md)
and [configure authentication, TLS and network access](../administration/security.md).

## Choose a deployment

| Environment | Guide |
| --- | --- |
| Linux host with Docker Compose | [Configure the services](../../docker/compose/README.md) and set `STF_PUBLIC_IP` to an address the browser can reach. The [production example](../../docker/compose/README.md#production-settings) covers HTTPS, sign-in, persistent ADB keys and remote providers. |
| Kubernetes 1.27+ with Helm 3+ | [Install the chart](../../kubernetes/helm/README.md). Enable [USB providers](../../kubernetes/helm/README.md#usb-providers), the [Appium coordinator](../../kubernetes/helm/README.md#appium-coordinator) and the [ADB gateway](../../kubernetes/helm/README.md#adb-gateway) as needed. |
| Existing systemd installation | [Configure individual units](../DEPLOYMENT.md) or [migrate to Compose](../../docker/compose/README.md#migrating-from-the-systemd-units). |

To update an existing farm, read the [upgrade guide](../administration/upgrading.md)
before replacing any images.

## Connect devices

- **USB.** Use powered hubs that can transfer data and charge all attached
  phones at once. If several phones drop offline together, check the shared
  hub and the host controller's capacity. With many phones, the controller
  can run out of resources. On Linux, `dmesg` shows these errors.
- **Batteries.** Phones that are always charging wear out their batteries.
  Check them regularly and replace a swollen battery right away. Some phones
  have a setting that limits charging, for example to 80%. For others,
  consider an external charge limiter, but check that it keeps the USB data
  connection working.
- **Android over TCP/IP.** [Connect the ADB server to the phones](../DEPLOYMENT.md#devices-connected-over-the-network)
  using your own keys. Restrict access to each phone's ADB port to the provider
  host. Turning off Wi-Fi on a phone can disconnect it from STF.
- **iPhones on Linux.** Follow the [pairing and WebDriverAgent setup guide](../../docker/ios/README.md)
  before starting the provider.

## Build a custom Docker image

The [Dockerfile](../../Dockerfile) targets `linux/amd64` and `linux/arm64`.
The bundled AAB-to-APK tool requires amd64. From the repository root, build
with BuildKit and check that the container prints the STF CLI help.

```sh
docker build -t stf:local .
docker run --rm stf:local
```

Set `STF_IMAGE=stf:local` in the Compose `.env` file to use the image.
For H.264 streaming, see [how to bundle scrcpy-server](../android-h264-screen.md#docker).
With Helm, set [`android.providerImage`](../../kubernetes/helm/README.md#android-provider-image)
to use this image only for Android providers.

For a private npm registry, add `--secret id=npmrc,src="$HOME/.npmrc"` to
the build command. BuildKit mounts the file only during npm steps. It does
not forward host variables such as `${NPM_TOKEN}` referenced in that file.
Changing credentials leaves the build cache intact. To rebuild the affected
stages, run the following command.

```sh
docker buildx build --no-cache-filter dependencies,production-dependencies,build \
  --secret id=npmrc,src="$HOME/.npmrc" --load -t stf:local .
```

To refresh Ubuntu packages, pass `--no-cache-filter runtime-base` to
`docker buildx build`. STF runs as an unprivileged user with read-only
access to `/app`. In derived images, compile native modules in a build stage
and use Node.js for [health checks](../../docker-compose.yaml).

[Security](../administration/security.md) · [Upgrades](../administration/upgrading.md) · [All guides](../README.md)
