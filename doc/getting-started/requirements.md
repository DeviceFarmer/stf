# Plan capacity for STF

## Docker Compose

For the [quick start](quick-start.md), use a Linux host with Docker Engine,
Compose v2, Git and OpenSSL. Connect an Android phone with USB debugging enabled
using a data cable. For emulators or network devices, follow the
[Compose guide](../../docker/compose/README.md#emulators-and-network-devices).

These are starting estimates for one host running the prebuilt images,
RethinkDB and one USB provider. STF has no benchmarked hardware minimum.

| Workload | vCPUs | RAM | Free disk space |
| --- | ---: | ---: | ---: |
| Trial with one physical Android phone | 2 | 6 GiB | 20 GiB |
| Small shared Android farm | 4 | 8 GiB | 40 GiB on SSD |

[Compose](../../docker-compose.yaml) sets the RethinkDB cache to 2048 MB.
Leave memory for the OS, containers and device workers. Run `docker stats`
while streaming the number of screens you expect to use at once. Allow extra
capacity for emulators, builds, Appium and retained recordings.

## Kubernetes

The [Helm chart](../../kubernetes/helm/README.md#prerequisites) requires
Kubernetes 1.27 or later and Helm 3 or later. With the
[default values](../../kubernetes/helm/values.yaml), the running pods request
the following resources after migration.

| Components | CPU request | Memory request |
| --- | ---: | ---: |
| 12 core services, proxy and bundled RethinkDB | 425m | 1824 MiB |
| Each additional [Android USB provider](../../kubernetes/helm/README.md#usb-providers) with its ADB server | 50m | 256 MiB |

The bundled database also requests a 5 GiB volume. These requests cover pod
scheduling only. Budget separately for the cluster, images, logs, optional
services and the load from active devices.

[Deployment options](../deployment/README.md) · [Run from source](../development/local.md) · [All guides](../README.md)
