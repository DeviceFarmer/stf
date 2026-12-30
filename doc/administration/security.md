# Secure a shared farm

STF is designed for teams that trust their users. Do not offer a farm to
the public or to people you do not trust.

The default mock login needs only a name and email, even for an administrator.
Keep the quick start on an isolated test network. Before sharing STF, replace
mock login, enable HTTPS and restrict access to internal services.

## Sign-in and CI

- **Users.** Choose an [authentication service](../DEPLOYMENT.md#stf-authservice).
  For OpenID Connect, use [`stf auth-oauth2`](../DEPLOYMENT.md#option-b-oauth-20).
  The older OpenID 2.0 login is deprecated. For Microsoft Entra ID with SAML,
  review the [signing and email claim settings](../DEPLOYMENT.md#option-d-saml-20).
- **CI jobs.** Configure [trusted issuers](../trusted-issuers.md) to let
  GitHub Actions or GitLab CI call the API with short-lived OIDC ID tokens.
  Each token must map to an existing non-admin STF user.

## Network and screen access

Keep RethinkDB, ZeroMQ, provider ports and USB ADB servers on a private
network. STF does not encrypt traffic between its services, and HTTPS at
the proxy protects traffic only as far as the proxy.
Use [your own persistent ADB keys](../../docker/compose/README.md#production-settings).
On Kubernetes, check that your network plugin enforces the chart's
[NetworkPolicies](../../kubernetes/helm/README.md#network-isolation).

For HTTPS, proxy the Android screen WebSocket over WSS on the same host as
the STF web app so the browser sends its session cookie. Set the provider's
`--screen-ws-url-pattern` to the proxied URL pattern.

WSS encrypts the stream. To authorize viewers, set both
[screen access options](../DEPLOYMENT.md#screen-access) when you first start
a standalone Android provider. Without them, anyone who can reach the screen
port can watch. Compose, Helm and `stf local` set both by default. Check their
values when changing the public URL.

| Option | Value |
| --- | --- |
| `--screen-access-origin` | The public origin the browser uses, including the scheme and any non-default port, e.g. `https://stf.example.org`. Omit the path. |
| `--screen-access-api-url` | An STF API address the provider can reach to check the viewer and device owner. |

## Between sessions

Use dedicated test devices and accounts. Sign out of test accounts and
remove sensitive files before clicking **Stop Using**. On Android,
[`--cleanup-restore-settings`](../DEPLOYMENT.md#stf-providerservice) restores
selected settings such as font size and display density on release. Other
settings, files and signed-in accounts can remain accessible to the next user.

[Deployment options](../deployment/README.md) · [Group access](../automation/testing.md#manage-access) · [All guides](../README.md)
