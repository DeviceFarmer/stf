# Deployment

> [!NOTE]
> For new deployments, use the Docker Compose setup: [docker-compose.yaml](../docker-compose.yaml) and the [Compose setup guide](../docker/compose/README.md). This document describes the older systemd + Docker route, which is still supported for existing installations.

So you've got STF running via `stf local` and now you'd like to deploy it to real servers. While there are of course various ways to set everything up, this document will focus on a [systemd](http://www.freedesktop.org/wiki/Software/systemd/) + [Docker](https://www.docker.com/) deployment. Even if you've got a different setup, you should be able to use the configuration files as a rough guide. The archived [Setup Examples](https://github.com/DeviceFarmer/setup-examples) repository shows an older virtual setup with [Vagrant](https://www.vagrantup.com/) and [VirtualBox](https://www.virtualbox.org/). But before going there, it is highly recommended that you read this document thoroughly.

STF consists of multiple independent processes communicating via [ZeroMQ](http://zeromq.org/) and [Protocol Buffers](https://github.com/google/protobuf). We call each process a "unit" to match systemd terminology.

The core topology is as follows.

![Rough core topology](topo-v1.png?raw=true)

Each unit and its function will be explained later in the document.

## Assumptions

For this example deployment, the following assumptions will be made. You will need to adjust them as you see fit. Note that this deployment was designed to be relatively easy to set up without external tools, and may not be optimal. They're also configured so that you can run everything on a single host if required.

* You have [systemd](http://www.freedesktop.org/wiki/Software/systemd/) running on each host
* You have [Docker](https://www.docker.com/) running on each host
  - Docker 29 and later no longer set the legacy `--link` environment variables. STF finds RethinkDB through `RETHINKDB_PORT_28015_TCP`, so the units below pass it explicitly. Units written for older Docker versions without that line fail to connect to the database after a Docker upgrade.
  - Variables in `/etc/environment` only fill in the `${...}` placeholders in the unit files. They don't reach the containers unless a unit passes them with `-e`.
* Each host has an `/etc/environment` (a la [CoreOS](https://coreos.com/)) file with `COREOS_PRIVATE_IPV4=MACHINE_IP_HERE`. This is used to load the machine IP address in configuration files.
  - You can create the file yourself or alternatively replace `${COREOS_PRIVATE_IPV4}` manually as required.
* You're deploying [devicefarmer/stf:latest](https://registry.hub.docker.com/u/devicefarmer/stf/). There's also a fixed tag for each release if you're feeling less adventurous.
* You want to access the app at https://stf.example.org/. Change to the actual URL you want to use.
* You have RethinkDB running on `rethinkdb.stf.example.org`. Change to the actual address/IP where required.
  - You may also use SRV records by giving the url in `srv+tcp://rethinkdb-28015.skydns.stf.example.org` format.
* You have two static IPs available for the main communication bridges (or "triproxies"), or are able to figure out an alternate method. In this example we'll use `devside.stf.example.org` and `appside.stf.example.org` as easy to remember addresses.
  - You can also use SRV records as mentioned above.

## Roles

Since we're dealing with actual physical devices, some units need to be deployed to specific servers to make sure that they actually connect with the devices. We currently use [fleet](https://github.com/coreos/fleet), but in this example deployment we'll just assume that you already know how you wish to deploy and distribute the systemd units.

### Provider role

The provider role requires the following units, which must be together on a single or more hosts.

* [adbd.service](#adbdservice)
* [stf-provider@.service](#stf-providerservice)

### App role

The app role can contain any of the following units. You may distribute them as you wish, as long as the [assumptions above](#assumptions) hold. Some units may have more requirements, they will be listed where applicable.

* [rethinkdb-proxy-28015.service](#rethinkdb-proxy-28015service)
* [stf-app@.service](#stf-appservice)
* [stf-auth@.service](#stf-authservice)
* [stf-log-rethinkdb.service](#stf-log-rethinkdbservice)
* [stf-migrate.service](#stf-migrateservice)
* [stf-processor@.service](#stf-processorservice)
* [stf-provider@.service](#stf-providerservice)
* [stf-reaper.service](#stf-reaperservice)
* [stf-storage-plugin-apk@.service](#stf-storage-plugin-apkservice)
* [stf-storage-plugin-image@.service](#stf-storage-plugin-imageservice)
* [stf-storage-temp@.service](#stf-storage-tempservice)
* [stf-triproxy-app.service](#stf-triproxy-appservice)
* [stf-triproxy-dev.service](#stf-triproxy-devservice)
* [stf-websocket@.service](#stf-websocketservice)
* [stf-api@.service](#stf-apiservice)
* [stf-groups-engine.service](#stf-groups-engineservice)

### Database role

The database role requires the following units, UNLESS you already have a working RethinkDB server/cluster running somewhere. In that case you simply will not have this role, and should point your [rethinkdb-proxy-28015.service](#rethinkdb-proxy-28015service) to that server instead.

* [rethinkdb.service](#rethinkdbservice)

### Proxy role

The proxy role ties all HTTP-based units together behind a common reverse proxy. See [nginx configuration](#nginx-configuration) for more information.

## Support units

These external units are required for the actual STF units to work.

### `adbd.service`

You need to have a single `adbd.service` unit running on each host where you have devices connected.

The docker container comes with a default, insecure ADB key for convenience purposes, so that you won't have to accept a new ADB key on your devices each time the unit restarts. This is insecure because anyone in possession of the insecure key will then be able to access your device without any prompt, assuming they have physical access to it. This may or may not be a problem for you. See [devicefarmer/adb](https://registry.hub.docker.com/u/devicefarmer/adb/) for more information if you'd like to provide your own keys.

```ini
[Unit]
Description=ADB daemon
After=docker.service
Requires=docker.service

[Service]
TimeoutStartSec=0
Restart=always
RestartSec=3
ExecStartPre=/usr/bin/docker pull devicefarmer/adb:latest
ExecStartPre=-/usr/bin/docker kill %p
ExecStartPre=-/usr/bin/docker rm %p
ExecStart=/usr/bin/docker run --rm \
  --name %p \
  --privileged \
  -p 5037:5037 \
  -v /dev/bus/usb:/dev/bus/usb \
  devicefarmer/adb:latest
ExecStop=/usr/bin/docker exec %p adb kill-server
```

### `rethinkdb.service`

As mentioned before, you only need this unit if you do not have an existing RethinkDB cluster. This configuration is provided as an example, and will get you going, but is not very robust or secure.

If you need to expand your RethinkDB cluster beyond one server you may encounter problems that you'll have to solve by yourself, we're not going to help with that. There are many ways to configure the unit, this is just one possibility! Note that if you end up not using `--net host`, you will then have to give `rethinkdb` the `--canonical-address` option with the server's real IP, and expose the necessary ports somehow. The unit below only opens the driver port (28015) to the network; a cluster also needs `--bind-cluster all`. Without `--net host`, the admin page also needs `--bind-http all` and `-p 127.0.0.1:8080:8080`.

You will also have to:

1. Modify the `--cache-size` as you please. It limits the amount of memory RethinkDB uses and is given in megabytes, but is not an absolute limit! Real usage can be slightly higher.

2. Check whether there is a newer release than `rethinkdb:2.4.4-bookworm-slim`. We don't use `rethinkdb:latest` here because then you might occasionally have to manually rebuild your indexes after an update and not even realize it, bringing the whole system effectively down.

3. The `AUTHKEY` environment variable is only for convenience when linking. So, the first time you set things up, you will have to open the admin page after starting the unit and run the command below. The page has no login and only listens on the database server itself, so from another machine use a tunnel such as `ssh -L 8080:127.0.0.1:8080 DB_SERVER_IP` and open http://127.0.0.1:8080.
```javascript
r.db('rethinkdb').table('users').get('admin').update({password:'yourBrandNewKey'})
```
OR, you can initialize rethinkdb with an initial key before starting the unit. The command keeps running, so stop it with Ctrl+C once it prints `Server ready`:
```bash
docker run --rm -v /srv/rethinkdb:/data rethinkdb:2.4.4-bookworm-slim rethinkdb --initial-password yourBrandNewKey
```

More information can be found [here](https://rethinkdb.com/docs/security/). You will then need to replace `YOUR_RETHINKDB_AUTH_KEY_HERE_IF_ANY` in the the rest of the units with the real authentication key.

Here's the unit configuration itself.

```ini
[Unit]
Description=RethinkDB
After=docker.service
Requires=docker.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull rethinkdb:2.4.4-bookworm-slim
ExecStartPre=-/usr/bin/docker kill %p
ExecStartPre=-/usr/bin/docker rm %p
ExecStartPre=/bin/mkdir -p /srv/rethinkdb
ExecStartPre=/usr/bin/chattr -R +C /srv/rethinkdb
ExecStart=/usr/bin/docker run --rm \
  --name %p \
  -v /srv/rethinkdb:/data \
  -e "AUTHKEY=YOUR_RETHINKDB_AUTH_KEY_HERE_IF_ANY" \
  --net host \
  rethinkdb:2.4.4-bookworm-slim \
  rethinkdb --bind-driver all \
    --cache-size 8192 \
    --no-update-check
ExecStop=-/usr/bin/docker stop -t 10 %p
```

#### Upgrading from RethinkDB 2.3

Earlier versions of this guide used `rethinkdb:2.3`. RethinkDB 2.4 converts its data on the first start, and going back to 2.3 with converted data isn't supported, so make a copy first:

1. Stop all STF units, then `rethinkdb.service`.
2. Copy the data directory, for example `cp -a /srv/rethinkdb /srv/rethinkdb-2.3`. To go back, put this copy in place and use the old image again.
3. Change both places in the unit that name the image, run `systemctl daemon-reload` and start `rethinkdb.service`. In a cluster, stop all servers and upgrade them together, because 2.3 and 2.4 can't be mixed.
4. Run `stf migrate`, then start the other units.

If the admin page reports outdated indexes afterwards, they keep working. You can rebuild them with `rethinkdb index-rebuild`, which needs the RethinkDB Python driver; the image doesn't include it. The [RethinkDB migration guide](https://rethinkdb.com/docs/migration/) has the details.

### `rethinkdb-proxy-28015.service`

You need a single instance of the `rethinkdb-proxy-28015.service` unit on each host where you have another unit that needs to access the database. Having a local proxy simplifies configuration for other units and allows the `AUTHKEY` to be specified only once.

Note that the `After` condition also specifies the [rethinkdb.service](#rethinkdbservice) unit just in case you're on a low budget and want to run the RethinkDB unit on the same server as the rest of the units, which by the way is NOT recommended at all.

The unit runs [devicefarmer/ambassador](https://github.com/DeviceFarmer/docker-ambassador), which is kept for existing systemd deployments. The Compose setup connects to RethinkDB directly and doesn't need it.

```ini
[Unit]
Description=RethinkDB proxy/28015
After=docker.service rethinkdb.service
Requires=docker.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/ambassador:latest
ExecStartPre=-/usr/bin/docker kill %p
ExecStartPre=-/usr/bin/docker rm %p
ExecStart=/usr/bin/docker run --rm \
  --name %p \
  -e "AUTHKEY=YOUR_RETHINKDB_AUTH_KEY_HERE_IF_ANY" \
  -p 28015 \
  -e RETHINKDB_PORT_28015_TCP=tcp://rethinkdb.stf.example.org:28015 \
  devicefarmer/ambassador:latest
ExecStop=-/usr/bin/docker stop -t 10 %p
```

## Main units

These units are required for proper operation of STF. Unless mentioned otherwise, each unit can have multiple running instances (possibly on separate hosts) if desired.

### `stf-app@.service`

**Requires** the `rethinkdb-proxy-28015.service` unit on the same host.

The app unit provides the main HTTP server and it serves all static resources including images, scripts and stylesheets.

This is a template unit, meaning that you'll need to start it with an instance identifier. In this example configuration the identifier is used to specify the exposed port number (i.e. `stf-app@3100.service` runs on port 3100). You can have multiple instances running on the same host by using different ports.

```ini
[Unit]
Description=STF app
After=rethinkdb-proxy-28015.service
BindsTo=rethinkdb-proxy-28015.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  --link rethinkdb-proxy-28015:rethinkdb \
  -e "RETHINKDB_PORT_28015_TCP=tcp://rethinkdb:28015" \
  -e "SECRET=YOUR_SESSION_SECRET_HERE" \
  -p %i:3000 \
  devicefarmer/stf:latest \
  stf app --port 3000 \
    --auth-url https://stf.example.org/auth/mock/ \
    --websocket-url wss://stf.example.org/
ExecStop=-/usr/bin/docker stop -t 10 %p-%i
```

You may have to change the `--auth-url` depending on which authentication method you choose.

### `stf-auth@.service`

You have multiple options here. STF currently provides authentication units for [OAuth 2.0](http://oauth.net/2/) and [LDAP](https://en.wikipedia.org/wiki/Lightweight_Directory_Access_Protocol), plus a mock implementation that simply asks for a name and an email address. All of them read from the database (for example to look up the contact shown on the login page via `/auth/contact`), so every auth unit needs access to RethinkDB.

#### Option A: Mock auth

**Requires** the `rethinkdb-proxy-28015.service` unit on the same host.

With the mock auth provider the user simply enters their name and email and the system trusts those values. This is what the development version uses by default. Obviously not very secure, but very easy to set up if you can trust your users.

This is a template unit, meaning that you'll need to start it with an instance identifier. In this example configuration the identifier is used to specify the exposed port number (i.e. `stf-auth@3200.service` runs on port 3200). You can have multiple instances running on the same host by using different ports.

**NOTE:** Don't forget to change the `--auth-url` option in the `stf-app` unit. For mock auth, the value should be `https://stf.example.org/auth/mock/`.

```ini
[Unit]
Description=STF mock auth
After=rethinkdb-proxy-28015.service
BindsTo=rethinkdb-proxy-28015.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  --link rethinkdb-proxy-28015:rethinkdb \
  -e "RETHINKDB_PORT_28015_TCP=tcp://rethinkdb:28015" \
  -e "SECRET=YOUR_SESSION_SECRET_HERE" \
  -p %i:3000 \
  devicefarmer/stf:latest \
  stf auth-mock --port 3000 \
    --app-url https://stf.example.org/
ExecStop=-/usr/bin/docker stop -t 10 %p-%i
```

#### Option B: OAuth 2.0

**Requires** the `rethinkdb-proxy-28015.service` unit on the same host.

We'll set up [Google's OAuth 2.0 provider](https://developers.google.com/identity/protocols/OpenIDConnect#appsetup) as an example, allowing users to log in with their Google accounts. You must be able to sign up for the API and configure the authorized URLs by yourself, we won't help you. You can see the callback URL in the unit config below. Proceed once you've received the client id and client secret.

Note that if you use another OAuth 2 provider that uses a self-signed cert, you may have to add `-e "NODE_TLS_REJECT_UNAUTHORIZED=0"` to the `docker run` command. Don't forget to end the line with `\`.

This is a template unit, meaning that you'll need to start it with an instance identifier. In this example configuration the identifier is used to specify the exposed port number (i.e. `stf-auth@3200.service` runs on port 3200). You can have multiple instances running on the same host by using different ports.

**NOTE:** Don't forget to change the `--auth-url` option in the `stf-app` unit. For OAuth 2.0, the value should be `https://stf.example.org/auth/oauth/`.

```ini
[Unit]
Description=STF OAuth 2.0 auth
After=rethinkdb-proxy-28015.service
BindsTo=rethinkdb-proxy-28015.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  --link rethinkdb-proxy-28015:rethinkdb \
  -e "RETHINKDB_PORT_28015_TCP=tcp://rethinkdb:28015" \
  -e "SECRET=YOUR_SESSION_SECRET_HERE" \
  -e "OAUTH_AUTHORIZATION_URL=https://accounts.google.com/o/oauth2/v2/auth" \
  -e "OAUTH_TOKEN_URL=https://www.googleapis.com/oauth2/v4/token" \
  -e "OAUTH_USERINFO_URL=https://www.googleapis.com/oauth2/v3/userinfo" \
  -e "OAUTH_CLIENT_ID=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.apps.googleusercontent.com" \
  -e "OAUTH_CLIENT_SECRET=BBBBBBBBBBBBBBBBBBBBBBBB" \
  -e "OAUTH_CALLBACK_URL=https://stf.example.org/auth/oauth/callback" \
  -e "OAUTH_SCOPE=openid email" \
  -p %i:3000 \
  devicefarmer/stf:latest \
  stf auth-oauth2 --port 3000 \
    --app-url https://stf.example.org/
ExecStop=-/usr/bin/docker stop -t 10 %p-%i
```

**NOTE:** The older OpenID 2.0 login (`stf auth-openid`, or `--auth-type openid` in `stf local`) is deprecated. Use `stf auth-oauth2` as above instead; it also works with OpenID Connect providers.

#### Option C: LDAP

**Requires** the `rethinkdb-proxy-28015.service` unit on the same host, like the other auth options.

See `stf auth-ldap --help` and change one of the unit files above as required, keeping the `rethinkdb-proxy-28015.service` dependency and the `--link` and `RETHINKDB_PORT_28015_TCP` settings.

**NOTE:** Don't forget to change the `--auth-url` option in the `stf-app` unit. For LDAP, the value should be `https://stf.example.org/auth/ldap/`.

#### Option D: SAML 2.0

**Requires** the `rethinkdb-proxy-28015.service` unit on the same host.

This is one of the multiple options for authentication provided by STF. It uses [SAML 2.0](http://saml.xml.org/saml-specifications) protocol. If your company uses [Okta](https://www.okta.com/) or some other SAML 2.0 supported id provider, you can use it.

This is a template unit, meaning that you'll need to start it with an instance identifier. In this example configuration the identifier is used to specify the exposed port number (i.e. `stf-auth@3200.service` runs on port 3200). You can have multiple instances running on the same host by using different ports.

**NOTE:** Don't forget to change the `--auth-url` option in the `stf-app` unit. For SAML 2.0, the value should be `https://stf.example.org/auth/saml/`. Regarding the Service Provider (SP) Metadata, it can be accessed via the path `/auth/saml/metadata`, so for instance using the URL `https://stf.example.org/auth/saml/metadata`.

STF takes the user's email from the `email` or `mail` attribute (or `urn:oid:0.9.2342.19200300.100.1.3`). Users are stored by email, so keep the attribute stable. Without that attribute, it uses the `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress` claim, then the NameID if its format is `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress`, which STF asks for. NameIDs in other formats are never used as the email, even when they look like one.

By default STF asks the identity provider for password authentication (`urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport`). To ask for other authentication context classes, list them in `--saml-id-provider-authn-context` (`STF_AUTH_SAML2_SAML_ID_PROVIDER_AUTHN_CONTEXT`), separated by commas, or repeat the option. To leave the choice to the identity provider, set `--saml-id-provider-disable-requested-authn-context` (`STF_AUTH_SAML2_SAML_ID_PROVIDER_DISABLE_REQUESTED_AUTHN_CONTEXT=true`).

**Microsoft Entra ID:** set `--saml-id-provider-disable-requested-authn-context`, or users who sign in with MFA or without a password get error AADSTS75011. Entra ID signs only the assertion by default, while STF also wants the response signed, so every login fails with `Invalid document signature`. In the enterprise application's SAML certificate settings, set the signing option to "Sign SAML response and assertion". Alternatively, start STF with `--no-saml-id-provider-want-authn-response-signed` (`STF_AUTH_SAML2_SAML_ID_PROVIDER_WANT_AUTHN_RESPONSE_SIGNED=false`); it still checks the assertion's signature. Entra ID's default claims work as they are: STF reads the email from its `emailaddress` claim, which Entra ID fills from the user's `mail`. For users without a `mail` (such as cloud-only accounts without a mailbox), the claim is missing and STF falls back to the NameID, which is the user principal name by default and may differ from their email. If that user principal name is another user's `mail`, both of them sign in as the same STF user. To avoid that, give every user a `mail`, or map the claim to a source every user has.

```ini
[Unit]
Description=STF SAML 2.0 auth
After=rethinkdb-proxy-28015.service
BindsTo=rethinkdb-proxy-28015.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  --link rethinkdb-proxy-28015:rethinkdb \
  -e "RETHINKDB_PORT_28015_TCP=tcp://rethinkdb:28015" \
  -v /srv/ssl/id_provider.cert:/etc/id_provider.cert:ro \
  -e "SECRET=YOUR_SESSION_SECRET_HERE" \
  -e "SAML_ID_PROVIDER_ENTRY_POINT_URL=YOUR_ID_PROVIDER_ENTRY_POINT" \
  -e "SAML_ID_PROVIDER_ISSUER=YOUR_ID_PROVIDER_ISSUER" \
  -e "SAML_ID_PROVIDER_CALLBACK_URL=YOUR_ID_PROVIDER_CALLBACK_URL" \
  -e "SAML_ID_PROVIDER_CERT_PATH=/etc/id_provider.cert" \
  -p %i:3000 \
  devicefarmer/stf:latest \
  stf auth-saml2 --port 3000 \
    --app-url https://stf.example.org/
ExecStop=-/usr/bin/docker stop -t 10 %p-%i
```

#### Other options

See `stf -h` for other possible options.

### `stf-migrate.service`

**Requires** the `rethinkdb-proxy-28015.service` unit on the same host.

This unit migrates the database to the latest version, which pretty much means creating tables and setting up indexes. Schema changes do not require a migration unless a new index is introduced.

This is a oneshot unit, meaning that it shuts down after it's done.

Run it after every upgrade, before the new version of the other units starts. Only this unit (and `stf local`, which runs it on start) creates tables and indexes; the other units expect them to exist. For example, the device usage history needs the `deviceUsage` table, so processors and the reaper of a version that records it fail to record anything until `stf migrate` has run.

#### Upgrading to a version with device usage history

* Stop all units, run `stf migrate`, then start the new version everywhere (a full-stop upgrade). A rolling upgrade works too, but while old and new processors run side by side some sessions are recorded late, cut short or not at all; a session that an older processor hands to someone else is closed as `lost` rather than continued in the new owner's name.
* History starts at the upgrade. A device that is held while you upgrade is not recorded until it is next taken or its owner's join is repeated, and then only from that point.
* The reaper deletes sessions that ended more than 365 days ago; see `--usage-retention-days` in [`stf-reaper.service`](#stf-reaperservice).

```ini
[Unit]
Description=STF migrate
After=rethinkdb-proxy-28015.service
BindsTo=rethinkdb-proxy-28015.service

[Service]
EnvironmentFile=/etc/environment
Type=oneshot
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p
ExecStartPre=-/usr/bin/docker rm %p
ExecStart=/usr/bin/docker run --rm \
  --name %p \
  --link rethinkdb-proxy-28015:rethinkdb \
  -e "RETHINKDB_PORT_28015_TCP=tcp://rethinkdb:28015" \
  -e "STF_ROOT_GROUP_NAME=YOUR_ROOT_GROUP_NAME_HERE" \
  -e "STF_ADMIN_NAME=YOUR_ADMIN_NAME_HERE" \
  -e "STF_ADMIN_EMAIL=YOUR_ADMIN_EMAIL_HERE" \
  devicefarmer/stf:latest \
  stf migrate
```

### `stf-processor@.service`

**Requires** the `rethinkdb-proxy-28015.service` unit on the same host.

The processor is the main workhorse of STF. It acts as a bridge between the devices and the app, and nearly all communication goes through it. You may wish to have more than one instance running. The processor also owns the optional [SIM card change notifications](#sim-card-change-notifications).

This is a template unit, meaning that you'll need to start it with an instance identifier. In this example the identifier has no special purpose, but having it allows you to start more than one unit on the same host.

```ini
[Unit]
Description=STF processor
After=rethinkdb-proxy-28015.service
BindsTo=rethinkdb-proxy-28015.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  --link rethinkdb-proxy-28015:rethinkdb \
  -e "RETHINKDB_PORT_28015_TCP=tcp://rethinkdb:28015" \
  devicefarmer/stf:latest \
  stf processor %p-%i \
    --connect-app-dealer tcp://appside.stf.example.org:7160 \
    --connect-dev-dealer tcp://devside.stf.example.org:7260
ExecStop=-/usr/bin/docker stop -t 10 %p-%i
```

### SIM card change notifications

Two optional settings, both off by default, make STF report SIM card changes to an external webhook. The provider notices that the card in a connected device changed, and the processor delivers the event.

On the **provider**, `--sim-refresh-interval` (env `STF_PROVIDER_SIM_REFRESH_INTERVAL`) is how often in milliseconds phone/SIM info is re-read while a device stays connected, so that a swap is noticed without a reconnect. The default `0` reads it only when the device connects, apart from the network type, which is also read again when the network changes; the smallest accepted value is `10000`. The setting is passed on to every device unit.

On the **processor**, `--sim-change-webhook-url` (env `STF_PROCESSOR_SIM_CHANGE_WEBHOOK_URL`) is the URL a JSON event is POSTed to whenever a device's ICCID is inserted, removed or replaced. With `--sim-change-webhook-secret` (env `STF_PROCESSOR_SIM_CHANGE_WEBHOOK_SECRET`) every request is signed in the `X-STF-Signature` header with `sha256=` followed by the HMAC-SHA256 of the raw body, so the receiver can verify authenticity. Delivery is best effort: three attempts with a one-second delay, then the failure is logged and dropped. STF does not queue or store events anywhere.

```json
{
  "event": "sim.changed",
  "change": "replaced",
  "serial": "TA93003ELZ8",
  "model": "Pixel 8",
  "manufacturer": "Google",
  "previous": {"iccid": "8944012345678", "imsi": "310260000000000", "imei": null},
  "current": {"iccid": "8944087654321", "imsi": "310260111111111", "imei": "867400022047199"},
  "timestamp": "2026-11-19T12:00:00.000Z"
}
```

Known limitations on phones with more than one SIM slot:

- STF tracks a single ICCID per device: the card of the **default mobile-data subscription**, which is not necessarily the one in slot 1.
- A card in the other slot is invisible; swapping or removing it sends no event.
- When Android switches the default data subscription (for example after the other card is removed), the remaining card is reported as `inserted` even though it never moved.
- `imei` follows the slot, so it can change between events for the same phone.
- A physical swap is usually reported as `removed` followed by `inserted` up to half a minute later, while the new card finishes loading, rather than as a single `replaced` event.

The event body contains the IMSI and IMEI; treat delivered events as sensitive.

### `stf-provider@.service`

**Requires** the `adbd.service` unit on the same host.

The provider unit connects to ADB and start worker processes for each device. It then sends and receives commands from the processor.

After a minute without a device list update, the provider opens a fresh ADB subscription to catch any missed connections or disconnections. It keeps the old subscription until the new one returns a complete list. Devices whose state is unchanged keep their sessions.

When a phone moves between ADB servers, a delayed disconnect from its previous provider must not take it offline. Upgrade the processors before the Android providers so that they can check which provider currently serves the phone. Processors still accept disconnects from older providers without this check.

If the provider loses its connection to ADB, it connects again, and devices that are still there keep their sessions. If ADB itself does not answer for 10 seconds, all devices of the provider go away until it does. After 2 minutes the provider exits with an error, so run it with a restart policy, as below.

While somebody uses a device, `/data/local/tmp/stf-session-v1` on the device lists the apps, files and processes that were there before. If the provider or its host goes down in that time, the next provider uses the list to clean up before anybody else gets the device, also if the device moved to another provider. Apps that you installed by hand in between are removed as well. To keep them, delete the file before you connect the device to STF again. A provider that has been running all the time knows the list without the file, so restart it as well. With `--no-cleanup`, the provider deletes the file and leaves the device as it is.

By default, settings that a user changed stay for the next one, except for the rotation. Add `--cleanup-restore-settings` to put these back to what they were before the session:

- Wi-Fi and airplane mode (airplane mode only on Android 11 and later). STF leaves both alone on devices that `adb` reaches over the network, as it could lose them.
- the HTTP proxy set with `adb shell settings put global http_proxy`
- the ringer mode
- the font size (only on Android 7 and later)
- the screen size and density set with `adb shell wm`

STF reads the settings each time somebody gets the device, and puts them back when the device is released, or cleaned up after its worker or the provider ended. It can't tell who changed a setting: what an operator changes on a device while somebody uses it is undone as well. Make such changes while nobody uses the device. Other settings, such as mobile data and the language, stay as they are.

The name of the provider shows up in the device list, making it easier to see where the physical devices are located. In this configuration the name is set to the hostname.

This is a template unit, meaning that you'll need to start it with an instance identifier. In this example configuration the identifier is used to specify the provider ID, which can then be matched against in the [nginx](http://nginx.org/) configuration later on. The ID should be unique and persistent. This is only one way to set things up, you may choose to do things differently if it seems sketchy.

Note that you cannot have more than one provider unit running on the same host, as they would compete over which one gets to control the devices. In the future we might add a negotiation protocol to allow for relatively seamless upgrades.

Furthermore, if you're using a self-signed cert, you may have to add `-e "NODE_TLS_REJECT_UNAUTHORIZED=0"` to the `docker run` command. Don't forget to end the line with `\`.

`--net host` is no longer required since newer Docker versions allow port ranges to be specified.

```ini
[Unit]
Description=STF provider
After=adbd.service
BindsTo=adbd.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
RestartSec=3
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  --link adbd:adbd \
  -p 15000-25000:15000-25000 \
  devicefarmer/stf:latest \
  stf provider \
    --name "%H/%i" \
    --connect-sub tcp://devside.stf.example.org:7250 \
    --connect-push tcp://devside.stf.example.org:7270 \
    --storage-url https://stf.example.org/ \
    --public-ip ${COREOS_PRIVATE_IPV4} \
    --min-port=15000 \
    --max-port=25000 \
    --heartbeat-interval 10000 \
    --screen-ws-url-pattern "wss://stf.example.org/d/%i/<%= serial %>/<%= publicPort %>/" \
    --adb-host adbd
ExecStop=-/usr/bin/docker stop -t 10 %p-%i
```

Optional: to stream Android screens as H.264, add the scrcpy-server jar and the `--screen-codec`, `--screen-h264-*` and `--scrcpy-server` options. See [Android H.264 screen](android-h264-screen.md).

Optional: to let viewers listen to the media sound of Android 12+ devices, add the same jar and `--device-audio`. See [Sound of Android devices](device-audio.md).

#### Devices connected over the network

STF can also use devices that `adb` reaches over TCP/IP instead of USB. STF does not connect to them itself: the ADB server must be connected to a device before the provider can see it. This is slower than USB, so prefer a cable where you can.

1. Make the device listen for ADB connections on a fixed port. For example, connect it by USB, run `docker exec adbd adb -s <serial> tcpip 5555` on the provider host, and unplug it.
2. Tell the ADB container which devices to connect to. In `adbd.service`, add this line above `devicefarmer/adb:latest`:

   ```
     -e "ADB_CONNECT=192.168.1.123:5555,192.168.1.124:5555" \
   ```

   It takes a list of `host[:port]` entries separated by commas or spaces; the port defaults to 5555. The container connects to them when it starts and tries again every 30 seconds, so a device that dropped off comes back by itself once it can be reached. Set `ADB_CONNECT_INTERVAL` to change the number of seconds. This needs a `devicefarmer/adb` image from 2026-12-06 or later.
3. Add `--allow-remote` to the `stf provider` command. Without it the provider ignores every device whose serial contains a colon and logs `Filtered out remote device`.
4. Run `systemctl daemon-reload` and restart both units.

The first time, accept the ADB key of the container on the device, unless the device already trusts it. In STF the serial of such a device is its address, such as `192.168.1.123:5555`, so give each device a fixed IP address. Do not keep the same device connected by USB, or STF lists it twice.

Reconnecting can't help when the device itself stops listening. The mode set by `adb tcpip` normally ends when the device reboots, and a device whose Wi-Fi is turned off can't be reached. STF users can do both from the control page, which warns them first, and someone then has to set the device up again.

Anyone who can reach the device's port and has a key it trusts can control the device. The default key of the image is public, so [use your own keys](https://github.com/DeviceFarmer/docker-adb#security) and keep these devices on a network that only the provider host can reach.

These steps are not meant for *Wireless debugging* in the developer options of Android 11 and later, which needs pairing and uses a port that changes. On Android 17, [ADB Wi-Fi 2.0](https://android-developers.googleblog.com/2026/09/wireless-debugging-adb-wifi-2.html) also turns it off by itself on a network the device does not trust, and on again on a network the user allowed. The announcement does not say whether `adb tcpip` connections are affected.

#### Screen access

By default the provider streams a device's screen to anyone who can reach its screen WebSocket port, in JPEG or H.264. To let only STF users who may see the device open it, add both options:

```
    --screen-access-api-url http://stf-api.internal:3700 \
    --screen-access-origin https://stf.example.org \
```

* `--screen-access-api-url` is an STF API address the provider can reach. The provider asks it who the viewer is and who owns the device.
* `--screen-access-origin` is the web origin users open STF at, without a path. A browser must open the screen from that origin. The provider compares it as browsers send it, so `https://STF.example.org:443/` matches `https://stf.example.org`, and it refuses to start with a path. A viewer from another origin is logged as a warning.

A viewer then needs the STF session cookie or an access token (`Authorization: Bearer`, without an `Origin` header), and one of:

* it owns the device;
* it is an administrator, who may control a device someone else owns;
* the device is used by automation, which anyone may watch.

Nobody sees a device that nobody owns. When the owner releases the device or another user takes it, every screen opened under the previous owner closes with code 1008, and the STF page opens the screen again for whoever may see it next. Open screens are checked again every 30 seconds; one that fails two checks in a row, for example after its user loses access, closes the same way. A device worker checks at most 8 viewers at a time and answers 503 to more.

The browser sends its session cookie to the screen WebSocket only when the screen is served from the same host as STF, on any port. This holds for screens proxied under the STF origin, as with the `--screen-ws-url-pattern` above, and for `stf local`. A provider that serves its screen from a host of its own gets no cookie, and every browser viewer is refused.

`stf local` sets both options for its own API and app URL; turn the check off with `--no-screen-access`. The Docker Compose file sets them too. The Helm chart sets them unless `android.screenAccess` is `false`.

### `stf-reaper.service`

**Requires** the `rethinkdb-proxy-28015.service` unit on the same host.

The reaper unit receives heartbeat events from device workers, and marks lost devices as absent until a heartbeat is received again. The purpose of this unit is to ensure the integrity of the present/absent flag in the database, in case a provider shuts down unexpectedly or another unexpected failure occurs. It loads the current state from the database on startup and keeps patching its internal view as events are routed to it.

Note that it doesn't make sense to have more than one reaper running at once, as they would just duplicate the events.

The reaper also looks after the device usage history every 5 minutes: it closes sessions nobody ended (a processor that was down, a device that never came back) and deletes sessions that ended more than `--usage-retention-days` days ago (365 by default; `0` keeps the history forever). `stf local` takes the same option.

```ini
[Unit]
Description=STF reaper
After=rethinkdb-proxy-28015.service
BindsTo=rethinkdb-proxy-28015.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p
ExecStartPre=-/usr/bin/docker rm %p
ExecStart=/usr/bin/docker run --rm \
  --name %p \
  --link rethinkdb-proxy-28015:rethinkdb \
  -e "RETHINKDB_PORT_28015_TCP=tcp://rethinkdb:28015" \
  devicefarmer/stf:latest \
  stf reaper dev \
    --connect-push tcp://devside.stf.example.org:7270 \
    --connect-sub tcp://appside.stf.example.org:7150 \
    --heartbeat-timeout 30000 \
    --usage-retention-days 365
ExecStop=-/usr/bin/docker stop -t 10 %p
```

### `stf-storage-plugin-apk@.service`

The APK storage plugin loads raw blobs from the main storage unit and allows additional actions to be performed on APK files, such as retrieving the `AndroidManifest.xml`.

This is a template unit, meaning that you'll need to start it with an instance identifier. In this example configuration the identifier is used to specify the exposed port number (i.e. `stf-storage-plugin-apk@3300.service` runs on port 3300). You can have multiple instances running on the same host by using different ports.

Furthermore, if you're using a self-signed cert, you may have to add `-e "NODE_TLS_REJECT_UNAUTHORIZED=0"` to the `docker run` command. Don't forget to end the line with `\`.

```ini
[Unit]
Description=STF APK storage plugin
After=docker.service
Requires=docker.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  -p %i:3000 \
  devicefarmer/stf:latest \
  stf storage-plugin-apk --port 3000 \
    --storage-url https://stf.example.org/
ExecStop=-/usr/bin/docker stop -t 10 %p-%i
```

### `stf-storage-plugin-image@.service`

The image storage plugin loads raw blobs from the main storage unit and and allows images to be resized using parameters.

This is a template unit, meaning that you'll need to start it with an instance identifier. In this example configuration the identifier is used to specify the exposed port number (i.e. `stf-storage-plugin-image@3400.service` runs on port 3400). You can have multiple instances running on the same host by using different ports.

Furthermore, if you're using a self-signed cert, you may have to add `-e "NODE_TLS_REJECT_UNAUTHORIZED=0"` to the `docker run` command. Don't forget to end the line with `\`.

```ini
[Unit]
Description=STF image storage plugin
After=docker.service
Requires=docker.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  -p %i:3000 \
  devicefarmer/stf:latest \
  stf storage-plugin-image --port 3000 \
    --storage-url https://stf.example.org/
ExecStop=-/usr/bin/docker stop -t 10 %p-%i
```

### `stf-storage-temp@.service`

This is a template unit, meaning that you'll need to start it with an instance identifier. In this example configuration the identifier is used to specify the exposed port number (i.e. `stf-storage-temp@3500.service` runs on port 3500). Currently, **you cannot have more than one instance of this unit**, as both temporary files and an in-memory mapping is used. Using a template unit makes it easy to set the port.

```ini
[Unit]
Description=STF temp storage
After=docker.service
Requires=docker.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStartPre=/bin/mkdir -p /mnt/storage
ExecStartPre=/bin/chmod 777 /mnt/storage
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  -v /mnt/storage:/data \
  -p %i:3000 \
  devicefarmer/stf:latest \
  stf storage-temp --port 3000 \
    --api-url http://stf-api.internal:3700 \
    --save-dir /data
ExecStop=-/usr/bin/docker stop -t 10 %p-%i
```

`--api-url` is an STF API address the unit can reach. It asks the API who wants to install an app from a URL, and downloads it only for users who are signed in and for access tokens. Without the option, installing from a URL is off and answers 501; uploading a file still works. A file that cannot be an app, because it is not a ZIP archive like every APK, is refused. The 3.12.0 image and older ones do not know this option.

### `stf-triproxy-app.service`

This unit provides the `appside.stf.example.org` service mentioned earlier. Its purpose is to send and receive requests from the app units, and distribute them across the processor units. It's "dumb" in that it contains no real logic, and you rarely if ever need to upgrade the unit.

We call it a triproxy because it deals with three endpoints instead of the usual two.

You may have more than one instance running simultaneously, and then give a comma separated list to the provider. For simplicity we're using a normal unit here.

```ini
[Unit]
Description=STF app triproxy
After=docker.service
Requires=docker.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p
ExecStartPre=-/usr/bin/docker rm %p
ExecStart=/usr/bin/docker run --rm \
  --name %p \
  --net host \
  devicefarmer/stf:latest \
  stf triproxy app \
    --bind-pub "tcp://*:7150" \
    --bind-dealer "tcp://*:7160" \
    --bind-pull "tcp://*:7170"
ExecStop=-/usr/bin/docker stop -t 10 %p
```

### `stf-triproxy-dev.service`

This unit provides the `devside.stf.example.org` service mentioned earlier. Its purpose is to send and receive requests from the provider units, and distribute them across the processor units. It's "dumb" in that it contains no real logic, and you rarely if ever need to upgrade the unit.

We call it a triproxy because it deals with three endpoints instead of the usual two.

You may have more than one instance running simultaneously, and then give a comma separated list to the provider. For simplicity we're using a normal unit here.

```ini
[Unit]
Description=STF dev triproxy
After=docker.service
Requires=docker.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p
ExecStartPre=-/usr/bin/docker rm %p
ExecStart=/usr/bin/docker run --rm \
  --name %p \
  --net host \
  devicefarmer/stf:latest \
  stf triproxy dev \
    --bind-pub "tcp://*:7250" \
    --bind-dealer "tcp://*:7260" \
    --bind-pull "tcp://*:7270"
ExecStop=-/usr/bin/docker stop -t 10 %p
```

### `stf-websocket@.service`

**Requires** the `rethinkdb-proxy-28015.service` unit on the same host.

The websocket unit provides the communication layer between client-side JavaScript and the server-side ZeroMQ+Protobuf combination. Almost every action in STF goes through the websocket unit.

This is a template unit, meaning that you'll need to start it with an instance identifier. In this example configuration the identifier is used to specify the exposed port number (i.e. `stf-websocket@3600.service` runs on port 3600). You can have multiple instances running on the same host by using different ports.

Furthermore, if you're using a self-signed cert, you may have to add `-e "NODE_TLS_REJECT_UNAUTHORIZED=0"` to the `docker run` command. Don't forget to end the line with `\`.

```ini
[Unit]
Description=STF websocket
After=rethinkdb-proxy-28015.service
BindsTo=rethinkdb-proxy-28015.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  --link rethinkdb-proxy-28015:rethinkdb \
  -e "RETHINKDB_PORT_28015_TCP=tcp://rethinkdb:28015" \
  -e "SECRET=YOUR_SESSION_SECRET_HERE" \
  -p %i:3000 \
  devicefarmer/stf:latest \
  stf websocket --port 3000 \
    --storage-url https://stf.example.org/ \
    --connect-sub tcp://appside.stf.example.org:7150 \
    --connect-push tcp://appside.stf.example.org:7170
ExecStop=/usr/bin/docker stop -t 10 %p-%i
```

### `stf-api@.service`

**Requires** the `rethinkdb-proxy-28015.service` unit on the same host.

The api unit provides all the major RESTful APIs for STF. Users can generate their personal access token from STF UI and can use that token to access these api from any interface.

This is a template unit, meaning that you'll need to start it with an instance identifier. In this example configuration the identifier is used to specify the exposed port number (i.e. `stf-api@3700.service` runs on port 3700). You can have multiple instances running on the same host by using different ports.

`--storage-url` is where the unit reads the pictures for `GET /user/devices/{serial}/screenshot`: the public address of STF, or the storage unit itself. Without it that call answers 501, and all others work.

```ini
[Unit]
Description=STF api
After=rethinkdb-proxy-28015.service
BindsTo=rethinkdb-proxy-28015.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  --link rethinkdb-proxy-28015:rethinkdb \
  -e "RETHINKDB_PORT_28015_TCP=tcp://rethinkdb:28015" \
  -e "SECRET=YOUR_SESSION_SECRET_HERE" \
  -p %i:3000 \
  devicefarmer/stf:latest \
  stf api --port 3000 \
  --storage-url https://stf.example.org/ \
  --connect-sub tcp://appside.stf.example.org:7150 \
  --connect-push tcp://appside.stf.example.org:7170 \
  --connect-sub-dev tcp://devside.stf.example.org:7250 \
  --connect-push-dev tcp://devside.stf.example.org:7270
ExecStop=-/usr/bin/docker stop -t 10 %p-%i
```

Optional: to let CI jobs call the API with OIDC ID tokens from GitLab CI or GitHub Actions instead of access tokens, mount a config file into the container and add `--trusted-issuers-config` (or set `STF_API_TRUSTED_ISSUERS_CONFIG`). `stf local` takes the same option. See [Trusted issuers](trusted-issuers.md).

### `stf-groups-engine.service`

**Requires** the `rethinkdb-proxy-28015.service` unit on the same host.

The groups-engine unit is the core of the device booking/partitioning system, it is made of four main functions ensuring in particular the consistency of operations ordered by the client side on groups (i.e. a group is an association of users, devices and a specification of time):

-	groups’ scheduler: triggered each second to manage lifecycle of groups: updates group state and group schedule dates, removes terminated groups, etc.

-	groups’ watcher: relied on changefeeds mechanism of rethinkdb database, so taking actions on group creation, updating and removing: notifies API unit and front-end UI, releases device control, updates device current group, etc.

-	devices’ watcher: relied on changefeeds mechanism of rethinkdb database, so taking actions on device creation, updating and removing: notifies front-end UI, releases device control, etc.

-	users’ watcher: relied on changefeeds mechanism of rethinkdb database, so taking actions on user creation, updating and removing: notifies front-end UI, etc.

Note that it doesn't make sense to have more than one `groups-engine.service` unit running at once.

```ini
[Unit]
Description=STF groups engine
After=rethinkdb-proxy-28015.service
BindsTo=rethinkdb-proxy-28015.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p
ExecStartPre=-/usr/bin/docker rm %p
ExecStart=/usr/bin/docker run --rm \
  --name %p \
  --link rethinkdb-proxy-28015:rethinkdb \
  -e "RETHINKDB_PORT_28015_TCP=tcp://rethinkdb:28015" \
  -e "SECRET=YOUR_SESSION_SECRET_HERE" \
  devicefarmer/stf:latest \
  stf groups-engine \
  --connect-sub tcp://appside.stf.example.org:7150 \
  --connect-push tcp://appside.stf.example.org:7170 \
  --connect-sub-dev tcp://devside.stf.example.org:7250 \
  --connect-push-dev tcp://devside.stf.example.org:7270
ExecStop=-/usr/bin/docker stop -t 10 %p
```

## Optional units

These units are optional and don't affect the way STF works in any way.

### `stf-log-rethinkdb.service`

**Requires** the `rethinkdb-proxy-28015.service` unit on the same host.

Allows you to store device log events into RethinkDB.

Note that it doesn't make sense to have more than one instance of this unit running at once as you'd just record the same events twice.

```ini
[Unit]
Description=STF RethinkDB log recorder
After=rethinkdb-proxy-28015.service
BindsTo=rethinkdb-proxy-28015.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p
ExecStartPre=-/usr/bin/docker rm %p
ExecStart=/usr/bin/docker run --rm \
  --name %p \
  --link rethinkdb-proxy-28015:rethinkdb \
  -e "RETHINKDB_PORT_28015_TCP=tcp://rethinkdb:28015" \
  devicefarmer/stf:latest \
  stf log-rethinkdb \
    --connect-sub tcp://appside.stf.example.org:7150
ExecStop=-/usr/bin/docker stop -t 10 %p
```

### `stf-notify-slack.service`

The optional [Slack](https://slack.com/) notifier unit can be enabled to push STF notifications to a public or private Slack channel. To use it, generate an [API Token](https://api.slack.com/docs/oauth-test-tokens) and select or create a destination channel. Run `stf notify-slack --help` for additional configuration options.

Even if you don't use Slack, you can use the code as a base for implementing a new notifier.

Running multiple instances of this unit at once results in message duplication and is not advised.

```ini
[Unit]
Description=STF Slack notifier
After=docker.service
BindsTo=docker.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p
ExecStartPre=-/usr/bin/docker rm %p
ExecStart=/usr/bin/docker run --rm \
  --name %p \
  -e "SLACK_TOKEN=YOUR_SLACK_TOKEN_HERE" \
  -e "SLACK_CHANNEL=YOUR_SLACK_CHANNEL_HERE" \
  devicefarmer/stf:latest \
  stf notify-slack \
    --connect-sub tcp://appside.stf.example.org:7150
ExecStop=-/usr/bin/docker stop -t 10 %p
```

### `stf-storage-s3@.service`

If you want to store data such as screenshots and apk files into [Amazon S3](https://aws.amazon.com/s3/) instead of locally, then you can use this optional unit. Before using this you will need to setup your amazon account and get proper credentials for S3 bucket. You can read more about this at [AWS documentation](https://aws.amazon.com/s3/).

** NOTE** If you are using this storage, you will not need [stf-storage-temp@.service](#stf-storage-tempservice) unit, since both do the same thing. Only the storage location is different.

This is a template unit, meaning that you'll need to start it with an instance identifier. In this example configuration the identifier is used to specify the exposed port number (i.e. `stf-storage-s3@3500.service` runs on port 3500). Currently, **you cannot have more than one instance of this unit**, as both temporary files and an in-memory mapping is used. Using a template unit makes it easy to set the port.

```ini
[Unit]
Description=STF s3 storage
After=docker.service
Requires=docker.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull devicefarmer/stf:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  -p %i:3000 \
  devicefarmer/stf:latest \
  stf storage-s3 --port 3000 \
    --api-url http://stf-api.internal:3700 \
    --bucket YOUR_S3_BUCKET_NAME_HERE \
    --profile YOUR_AWS_CREDENTIALS_PROFILE \
    --endpoint YOUR_BUCKET_ENDPOING_HERE
ExecStop=-/usr/bin/docker stop -t 10 %p-%i
```

STF never deletes anything from the bucket, so screenshots, app packages and other files pile up there. The [stf-storage-temp@.service](#stf-storage-tempservice) unit deletes a file 10 minutes after its last use, and STF does not need files for longer. Let S3 delete them with a [lifecycle rule](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lifecycle-mgmt.html). One day is the shortest time it offers. Save this as `lifecycle.json`:

```json
{
  "Rules": [
    {
      "ID": "delete-stf-files",
      "Status": "Enabled",
      "Filter": {},
      "Expiration": {"Days": 1}
    }
  ]
}
```

Then apply it:

```bash
aws s3api put-bucket-lifecycle-configuration \
  --bucket YOUR_S3_BUCKET_NAME_HERE \
  --lifecycle-configuration file://lifecycle.json
```

The rule deletes **everything** in the bucket that is older than a day, so use a bucket that only STF writes to. The command also replaces all lifecycle rules the bucket already has. If versioning is on, S3 keeps the deleted files as old versions; add `"NoncurrentVersionExpiration": {"NoncurrentDays": 1}` to the rule to delete those too. With other S3-compatible storage, check whether it supports lifecycle rules, and add `--endpoint-url` with the endpoint you gave to the unit. Add `--profile` if the credentials are not in the default profile.

### `swagger-ui@.service`

**Requires** the main HTTP server on the same host.

If you want to play with STF API against your STF platform using swagger UI tool through a web access, then you can use this optional unit. In this example, the unit requires to put the STF swagger file `api_v1.yaml` to the `/opt/stf/swagger` folder of the host. You can have multiple instances running on the same host by using different ports.

```ini
[Unit]
Description=Swagger UI (runs on %i port)
After=docker.service
BindsTo=docker.service

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull swaggerapi/swagger-ui:latest
ExecStartPre=-/usr/bin/docker kill %p-%i
ExecStartPre=-/usr/bin/docker rm %p-%i
ExecStart=/usr/bin/docker run --rm \
  --name %p-%i \
  -e "VALIDATOR_URL=null" \
  -e "SWAGGER_JSON=/foo/api_v1.yaml" \
  -p %i:8080 \
  -v /opt/stf/swagger:/foo \
  swaggerapi/swagger-ui:latest
ExecStop=/usr/bin/docker stop -t 2 %p-%i
```

## Nginx configuration

Now that you've got all the units ready, it's time to set up [nginx](http://nginx.org/) to tie all the processes together with a clean URL.

So, to recap, our example setup is as follows:

| Unit | IP | Port |
|------|----|------|
| [stf-app@3100.service](#stf-appservice) | 192.168.255.100 | 3100 |
| [stf-auth@3200.service](#stf-authservice) | 192.168.255.150 | 3200 |
| [stf-storage-plugin-apk@3300.service](#stf-storage-plugin-apkservice) | 192.168.255.100 | 3300 |
| [stf-storage-plugin-image@3400.service](#stf-storage-plugin-imageservice) | 192.168.255.100 | 3400 |
| [stf-storage-temp@3500.service](#stf-storage-tempservice) | 192.168.255.100 | 3500 |
| [stf-websocket@3600.service](#stf-websocketservice) | 192.168.255.100 | 3600 |
| [stf-api@3700.service](#stf-apiservice) | 192.168.255.100 | 3700 |
| [swagger-ui@.service](#swagger-uiservice) | 192.168.255.100 | 3800 |

Furthermore, let's assume that we have the following providers set up:

| Unit | IP | Identifier |
|------|----|------------|
| [stf-provider@floor4.service](#stf-providerservice) | 192.168.255.200 | floor4 |
| [stf-provider@floor8.service](#stf-providerservice) | 192.168.255.201 | floor8 |

Our base nginx configuration for `stf.example.org` would then be:

```nginx
daemon off;
worker_processes 4;

events {
  worker_connections 1024;
}

http {
  upstream stf_app {
    server 192.168.255.100:3100 max_fails=0;
  }

  upstream stf_auth {
    server 192.168.255.150:3200 max_fails=0;
  }

  upstream stf_storage_apk {
    server 192.168.255.100:3300 max_fails=0;
  }

  upstream stf_storage_image {
    server 192.168.255.100:3400 max_fails=0;
  }

  upstream stf_storage {
    server 192.168.255.100:3500 max_fails=0;
  }

  upstream stf_websocket {
    server 192.168.255.100:3600 max_fails=0;
  }

  upstream stf_api {
    server 192.168.255.100:3700 max_fails=0;
  }
  
  upstream swagger_ui {
    server 192.168.255.100:3800 max_fails=0;
  }

  types {
    application/javascript  js;
    image/gif               gif;
    image/jpeg              jpg;
    text/css                css;
    text/html               html;
  }

  map $http_upgrade $connection_upgrade {
    default  upgrade;
    ''       close;
  }

  server {
    listen 80;
    server_name stf.example.org;
    return 301 https://$server_name$request_uri;
  }

  server {
    listen 443 ssl;
    server_name stf.example.org;
    keepalive_timeout 70;
    root /dev/null;

    # https://mozilla.github.io/server-side-tls/ssl-config-generator/
    ssl_certificate /etc/nginx/ssl/cert.pem;
    ssl_certificate_key /etc/nginx/ssl/cert.key;
    ssl_session_timeout 5m;
    ssl_session_cache shared:SSL:10m;
    ssl_dhparam /etc/nginx/ssl/dhparam.pem;
    ssl_protocols TLSv1 TLSv1.1 TLSv1.2;
    ssl_ciphers 'ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:DHE-DSS-AES128-GCM-SHA256:kEDH+AESGCM:ECDHE-RSA-AES128-SHA256:ECDHE-ECDSA-AES128-SHA256:ECDHE-RSA-AES128-SHA:ECDHE-ECDSA-AES128-SHA:ECDHE-RSA-AES256-SHA384:ECDHE-ECDSA-AES256-SHA384:ECDHE-RSA-AES256-SHA:ECDHE-ECDSA-AES256-SHA:DHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA:DHE-DSS-AES128-SHA256:DHE-RSA-AES256-SHA256:DHE-DSS-AES256-SHA:DHE-RSA-AES256-SHA:AES128-GCM-SHA256:AES256-GCM-SHA384:AES128-SHA256:AES256-SHA256:AES128-SHA:AES256-SHA:AES:CAMELLIA:DES-CBC3-SHA:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!aECDH:!EDH-DSS-DES-CBC3-SHA:!EDH-RSA-DES-CBC3-SHA:!KRB5-DES-CBC3-SHA';
    ssl_prefer_server_ciphers on;

    #add_header Strict-Transport-Security max-age=15768000;

    #ssl_stapling on;
    #ssl_stapling_verify on;
    #ssl_trusted_certificate /etc/nginx/ssl/cert.pem;

    resolver 8.8.4.4 8.8.8.8 valid=300s;
    resolver_timeout 10s;

    # Handle stf-provider@floor4.service
    location ~ "^/d/floor4/([^/]+)/(?<port>[0-9]{5})/$" {
      proxy_pass http://192.168.255.200:$port/;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection $connection_upgrade;
      proxy_set_header X-Forwarded-For $remote_addr;
      proxy_set_header X-Real-IP $remote_addr;
    }

    # Handle stf-provider@floor8.service
    location ~ "^/d/floor8/([^/]+)/(?<port>[0-9]{5})/$" {
      proxy_pass http://192.168.255.201:$port/;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection $connection_upgrade;
      proxy_set_header X-Forwarded-For $remote_addr;
      proxy_set_header X-Real-IP $remote_addr;
    }

    location /auth/ {
      proxy_pass http://stf_auth/auth/;
    }

    location /api/ {
      proxy_pass http://stf_api/api/;
      # Automation captures and releases can wait up to 90 s for a provider.
      proxy_read_timeout 120s;
    }

    location /s/image/ {
      proxy_pass http://stf_storage_image;
    }

    location /s/apk/ {
      proxy_pass http://stf_storage_apk;
    }

    location /s/ {
      client_max_body_size 1024m;
      client_body_buffer_size 128k;
      proxy_pass http://stf_storage;
    }

    location /socket.io/ {
      proxy_pass http://stf_websocket;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection $connection_upgrade;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Real-IP $http_x_real_ip;
    }

    location /swaggerui/ {
      proxy_pass http://swagger_ui/;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Real-IP $http_x_real_ip;
    }

    location / {
      proxy_pass http://stf_app;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Real-IP $http_x_real_ip;
    }
  }
}

```

Here's one possible unit configuration for `nginx.service`:

```ini
[Unit]
Description=STF nginx public load balancer
After=docker.service
Requires=docker.service
ConditionPathExists=/srv/ssl/stf.example.org.crt
ConditionPathExists=/srv/ssl/stf.example.org.key
ConditionPathExists=/srv/ssl/dhparam.pem
ConditionPathExists=/srv/nginx/nginx.conf

[Service]
EnvironmentFile=/etc/environment
TimeoutStartSec=0
Restart=always
ExecStartPre=/usr/bin/docker pull nginx:1.17.4
ExecStartPre=-/usr/bin/docker kill %p
ExecStartPre=-/usr/bin/docker rm %p
ExecStart=/usr/bin/docker run --rm \
  --name %p \
  --net host \
  -v /srv/ssl/stf.example.org.crt:/etc/nginx/ssl/cert.pem:ro \
  -v /srv/ssl/stf.example.org.key:/etc/nginx/ssl/cert.key:ro \
  -v /srv/ssl/dhparam.pem:/etc/nginx/ssl/dhparam.pem:ro \
  -v /srv/nginx/nginx.conf:/etc/nginx/nginx.conf:ro \
  nginx:1.17.4 \
  nginx
ExecStop=/usr/bin/docker stop -t 2 %p
```

Start everything up and you should be good to go.

## Embedding STF in an iframe (cookie options)

By default STF sends its session cookie and its `XSRF-TOKEN` cookie exactly as it always has, without a `SameSite` attribute set by STF. A page on another origin that embeds STF in an `<iframe>` ([#710](https://github.com/DeviceFarmer/stf/issues/710)) will therefore not have those cookies sent along with cross-site requests, and login fails. Two options change this:

| Option | Values | Environment variable |
|--------|--------|----------------------|
| `--cookie-same-site` | `lax`, `strict`, `none` | `COOKIE_SAME_SITE` or `STF_COOKIE_SAME_SITE` |
| `--cookie-secure` / `--no-cookie-secure` | boolean | `COOKIE_SECURE` or `STF_COOKIE_SECURE` (`true`/`1`/`yes`, `false`/`0`/`no`) |

Both are unset by default. Unset means the cookie attributes are unchanged from before the options existed. The options also read the per-command prefixed variables, for example `STF_APP_COOKIE_SAME_SITE` and `STF_AUTH_MOCK_COOKIE_SECURE`, which take precedence over the unprefixed ones. For a cross-site iframe use `--cookie-same-site none`; with that value the `XSRF-TOKEN` cookie is marked `Secure` automatically when the request arrives over HTTPS, and the session cookie is marked `Secure` by `cookie-session` under the same condition.

Where the options apply:

* `stf app` (the same options are read for the session cookie and the `XSRF-TOKEN` cookie).
* `stf auth-mock` and `stf auth-ldap`.
* `stf local` accepts the options and passes them on to the app unit and, when `--auth-type` is `mock` or `ldap`, to the auth unit.
* `stf auth-oauth2`, `stf auth-openid` and `stf auth-saml2` do not accept these options, so their cookies are unchanged. Use them in a cross-site iframe only if their own cookie behaviour is acceptable to you.

**HTTPS is required for `SameSite=None`.** Browsers discard `SameSite=None` cookies that are not `Secure`, so the iframe only works when STF is served over HTTPS. `--cookie-same-site none` together with `--no-cookie-secure` (or `COOKIE_SECURE=false` in the environment) is rejected at startup. Setting `--cookie-secure` while a request reaches STF over plain HTTP makes the cookie library fail with `Cannot send secure cookie over unencrypted connection`.

In the usual deployment TLS is terminated by a reverse proxy and the STF units themselves speak plain HTTP. The proxy must then send `X-Forwarded-Proto: https` (in nginx, `proxy_set_header X-Forwarded-Proto $scheme;`; the example configuration below does not include this line). STF reads the header through Express `trust proxy`, which `stf app` always enables. `stf auth-mock` and `stf auth-ldap` enable it only when `--cookie-same-site none` or `--cookie-secure`/`--no-cookie-secure` is set. With `none`, these units log a warning at startup reminding you of the HTTPS requirement.

Example for `stf-app@.service` and `stf-auth@.service` behind a TLS proxy:

```
stf app --port 3000 \
  --auth-url https://stf.example.org/auth/mock/ \
  --websocket-url wss://stf.example.org/ \
  --cookie-same-site none
```

STF itself sets no `X-Frame-Options` or `frame-ancestors` header; if your proxy adds one, it must allow the embedding origin.
