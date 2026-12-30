# Upgrade STF

## Before the upgrade

1. Read the [release notes](../../CHANGELOG.md) for each release since your
   installed version. Use an STF image from 3.13.0 or later with the Compose
   file and Helm chart from 3.13.0.
2. Finish active sessions and back up RethinkDB. The
   [Compose guide](../../docker/compose/README.md) includes backup and restore
   commands. Compose uses RethinkDB 2.4.4. If you still run 2.3,
   [copy the data before conversion](../DEPLOYMENT.md#upgrading-from-rethinkdb-23).
   RethinkDB 2.3 cannot reopen the converted data.
3. Keep the session secret (`STF_SECRET` in Compose) and database volume
   across the upgrade. On Kubernetes, also preserve the device state claims.
4. With Compose, check that `STF_ADMIN_NAME` and
   `STF_ADMIN_EMAIL` match the [current root group owner](../../docker/compose/README.md#migrating-from-the-systemd-units).
   Compose supplies defaults if you omit them. A different email can cause
   the migration to replace the administrator and delete the old account
   and its access tokens.
   With Helm, leave `bootstrap.adminName` and `bootstrap.adminEmail` empty
   to keep the current owner.

## Migrate and restart

Run `stf migrate` before starting the new services. Docker Compose and the
[Helm chart](../../kubernetes/helm/README.md#database-migration-and-upgrades)
run it by default. For a manual upgrade, stop all units, run the migration
with the new version and restart the units.

For a rolling upgrade to 3.13.0, update processors first, then all providers,
then the ADB gateway. Running old and new processors together can leave gaps
in [device usage history](../DEPLOYMENT.md#upgrading-to-a-version-with-device-usage-history).

## Check app installation and ADB

- Installing an app from a URL requires authentication. In custom deployments,
  pass [`--api-url`](../DEPLOYMENT.md#stf-storage-tempservice) to `storage-temp`
  or `storage-s3` so it can reach STF's API. Compose, Helm and `stf local`
  set it for you. Without it, URL installs return HTTP 501 even if file
  uploads work.
- If you use [`adb reverse` through the ADB gateway](../adb-gateway.md#how-a-tunnel-works),
  the provider and its ADB server must run on the same host. The default
  Compose and Helm deployments run them separately.

[Run from source](../development/local.md) · [Troubleshooting](../troubleshooting/README.md) · [All guides](../README.md)
