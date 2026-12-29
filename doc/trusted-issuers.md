# Trusted issuers: ID tokens from CI systems

CI systems such as GitLab CI and GitHub Actions can give each job an
[OpenID Connect](https://openid.net/connect/) ID token. The CI system signs the ID token, and the
ID token is valid for a short time only.

With this feature, the STF API accepts these ID tokens as bearer tokens. A job can use an ID token
instead of a personal access token. STF maps each ID token to an existing STF user. The job then
has the permissions of the person who started it. It does not use a shared service account.

The feature is off by default. If you do not set `--trusted-issuers-config`, the API accepts only
STF access tokens, as before.

- [Terms](#terms)
- [What an ID token can do](#what-an-id-token-can-do)
- [Turn on the feature](#turn-on-the-feature)
- [The config file](#the-config-file)
- [GitLab CI](#gitlab-ci)
- [GitHub Actions](#github-actions)
- [Responses](#responses)
- [Issuer outages](#issuer-outages)
- [Logs and troubleshooting](#logs-and-troubleshooting)
- [Security checklist](#security-checklist)

## Terms

| Term | Meaning |
|---|---|
| ID token | A signed JSON Web Token (JWT) that a CI system gives to a job. |
| Issuer | The system that signs ID tokens, for example a GitLab instance. The `iss` claim contains its URL. |
| Claim | A named value in an ID token, for example `project_path` or `actor_id`. |
| Audience | The `aud` claim. It identifies the service that the ID token is for. |
| Condition | A test on one claim, in the config file. An ID token must pass all conditions. |
| User table | A list that maps a claim value, for example a GitHub user ID, to the email of an STF user. |
| Admin operation | An API operation that only STF administrators can use. |
| Access-token operation | An operation on `/user/accessTokens`, `/user/accessTokens/{id}` or `/user/fullAccessTokens`. |

## What an ID token can do

STF handles a request with an accepted ID token as a request from the mapped STF user. These
limits apply:

- The STF user must exist already. STF never creates users from ID tokens.
- If the ID token maps to an STF administrator, STF rejects it with 401. ID tokens never give
  administrator access. Admin operations get 403.
- All access-token operations get 403. A job cannot read, create or delete the user's access
  tokens. Reason: an access token stays valid after the ID token expires.
- STF checks the user before the operation. An ID token that maps to no STF user, or to an
  administrator, gets 401 for all operations, also for admin operations and access-token
  operations.
- A job can register and delete ADB public keys (`POST` and `DELETE /user/adbPublicKeys`). With
  this, a job can add a temporary ADB key for the user who started the job, and delete the key at
  the end.
  - A key can stay registered after the job. This occurs if the job fails before it deletes the
    key. A malicious job can also leave its own key on purpose. The key does not expire with the
    ID token. It works only over ADB, and only for devices that the user has reserved. We
    recommend that you check for these keys regularly and remove them.
- If the ID token expires during the job, STF rejects new requests with it. For ADB, this has
  these effects:
  - A tunnel through the [ADB gateway](adb-gateway.md) closes. The gateway checks the ID token
    again every few seconds.
  - Remote ADB stays on until the device is released. The gateway cannot turn it off with an
    expired ID token. Direct ADB connections to the device also stay open. The user, or a job with
    a new ID token, can turn off Remote ADB or release the device earlier.
  - STF releases a device automatically if there is no activity for some time (15 minutes by
    default). But data that a client sends on a direct ADB connection is activity. Thus a job that
    keeps such a connection open can keep the device after the ID token expires.

All other operations work as they do with an access token for the same STF user. Send the ID
token in the same way as an access token:

```bash
curl -H "Authorization: Bearer $ID_TOKEN" https://stf.example.org/api/v1/user
```

STF handles a bearer value as an ID token if it has the form of a JWT: three parts of base64url
characters, separated by dots. The third part (the signature) can be empty, so that STF can reject
unsigned ID tokens. STF handles all other values as access tokens. If the feature is off, STF
handles all values as access tokens.

## Turn on the feature

Give the path of the config file to the `api` unit:

```bash
stf api --trusted-issuers-config /etc/stf/trusted-issuers.json ...
```

You can also use the environment variable `STF_API_TRUSTED_ISSUERS_CONFIG`.

`stf local` has the same option. Its environment variable is `STF_LOCAL_TRUSTED_ISSUERS_CONFIG`.
`stf local` gives the option to its `api` unit.

### Docker

Mount the directory that contains the files into the container. Then set the option to the path
in the container. For example, add these lines to the `stf-api@.service` unit in
[DEPLOYMENT.md](DEPLOYMENT.md#stf-apiservice):

```bash
  -v /etc/stf/trusted-issuers:/etc/stf/trusted-issuers:ro \
  ...
  stf api --port 3000 \
  --trusted-issuers-config /etc/stf/trusted-issuers/trusted-issuers.json \
```

The Docker Compose file and the Helm chart do not have a setting for this feature yet. For them,
mount the files into the `api` container and set `STF_API_TRUSTED_ISSUERS_CONFIG`.

### When STF reads the files

The `api` unit reads the files one time, when it starts.

- If there is a problem with the files, the unit logs all the problems and does not start. For
  example: a file is missing, a file cannot be read, a file is not valid JSON, or a file does not
  match its schema.
- If the files are correct, the unit logs each issuer and its audience:
  `Accepting ID tokens from trusted issuers: https://gitlab.example.com (audience "https://stf.example.org"), ...`
- STF does not connect to the issuers when it starts. It connects to an issuer for the first time
  when the first ID token from that issuer arrives, which can be a long time after the start.
  Until then, nothing has tested the connection: not the name in DNS, the network, the TLS
  certificate or the issuer's documents. **Thus a log without errors after a start does not show
  that ID tokens work**, and neither does the `Accepting ID tokens` line. To test an issuer, run a
  job that sends an ID token to STF, and look for `ID token accepted from <issuer>` in the log.
- If you change the files, restart the `api` unit.
- Also restart the `api` unit if an issuer moves its key list to a new URL. This URL is the
  `jwks_uri` in the issuer's discovery document. STF reads this URL one time for each issuer. It
  uses the same URL until the unit restarts.

## The config file

The config file is JSON, encoded as UTF-8. STF ignores a byte order mark at the start of the
file. STF checks the config file against
[trusted-issuers.schema.json](../lib/units/api/trusted-issuers/trusted-issuers.schema.json). STF
checks a separate user table file against
[trusted-issuers-users.schema.json](../lib/units/api/trusted-issuers/trusted-issuers-users.schema.json).

```json
{
  "version": 1,
  "trustedIssuers": [
    {
      "issuer": "https://gitlab.example.com",
      "audience": "https://stf.example.org",
      "requiredClaims": {
        "allOf": [
          { "claim": "project_path", "pathPrefix": ["mycompany", "partner-lab/device-tests"] },
          { "claim": "pipeline_source", "equals": ["web", "push"] }
        ]
      },
      "user": { "emailClaim": "user_email" }
    }
  ]
}
```

`version` must be `1`. Each entry in `trustedIssuers` has these fields:

- **`issuer`**: The URL of the issuer. It must start with `https://`. It must be exactly the same
  as the `iss` claim in the ID token, including any `/` at the end. Each issuer can be in the file
  one time only. STF gets the issuer's signing keys from
  `<issuer>/.well-known/openid-configuration`. The `issuer` field in that document must also be
  the same URL.
- **`audience`**: Must be exactly the same as the `aud` claim in the ID token. The `aud` claim can
  also be a list with one value, which must be exactly the same. STF rejects a list with more
  than one value, even if it contains this audience. Use a value that is unique to this STF
  installation, for example its URL. See the [security checklist](#security-checklist).
- **`requiredClaims.allOf`**: A list of conditions. An ID token must pass all of them. Each
  condition names one claim. The claim must be in the ID token, and its value must be a string.
  Each condition uses one of these tests:
  - **`equals`**: The claim value is exactly the same as one of the listed strings. Upper case and
    lower case are different.
  - **`pathPrefix`**: For paths that have `/` between their parts, for example GitLab's
    `project_path`. The claim value passes if it is the same as a listed prefix. It also passes if
    it starts with the prefix followed by `/`. For example, `mycompany` matches `mycompany` and
    `mycompany/app`. It does not match `mycompany-old/app`. Upper case and lower case are the
    same, but only for the letters A to Z. A value that contains a non-ASCII character never
    passes.

  Version 1 cannot exclude values. List only the values that you accept.
- **`user`**: How STF maps the ID token to an STF user. Use one of these three forms:
  - `{ "emailClaim": "user_email" }`: The claim contains the email of the STF user.
  - `{ "claim": "actor_id", "users": [ ... ] }`: STF finds the claim value in a user table in the
    config file.
  - `{ "claim": "actor_id", "usersFile": "github-users.json" }`: The same, but the user table is
    in a separate file. A relative path starts from the directory of the config file.

  Each entry in a user table has these fields:
  - `id`: STF compares this value exactly with the claim value.
  - `email`: The email of the STF user.
  - `login` (optional): Information for people who read the file. STF does not use it.

  A user table file looks like this:

  ```json
  {
    "version": 1,
    "generatedAt": "2026-12-13T07:30:00Z",
    "users": [
      { "id": "1234567", "email": "alice@example.com", "login": "alice" }
    ]
  }
  ```

### Emails must match exactly

The email from a claim or a user table must be exactly the same as the email that STF has for the
user. Upper case and lower case are different. STF does not normalise emails. STF keeps the email
that the identity provider sent when the user first signed in to STF. For STF,
`Alice@Example.com` and `alice@example.com` are different users.

### Checks on the ID token

STF also does these checks on the ID token:

- The signature must be valid.
- The ID token must have the `exp` claim and the `iat` claim.
- The ID token must not be expired. STF allows a clock difference of 30 seconds.
- The `iat` time (when the issuer made the ID token) must not be more than 30 seconds in the
  future.
- If the ID token has an `nbf` claim (not before), that time must not be more than 30 seconds in
  the future.
- The signing algorithm must be RSA (RS256, RS384, RS512, PS256, PS384, PS512) or ECDSA on P-384
  or P-521 (ES384, ES512). GitLab and GitHub use RS256. STF rejects unsigned ID tokens (`alg`
  `none`) and ID tokens signed with a shared secret (HS256, HS384, HS512).
- The header of an ID token usually has a `kid` (key ID), which names the issuer's key. If there
  is no `kid`, STF uses the issuer's key that fits the signing algorithm. If more than one key
  fits, STF rejects the ID token with `invalid_token`.

## GitLab CI

The issuer is the URL of your GitLab instance, for example `https://gitlab.example.com` or
`https://gitlab.com`.

GitLab ID tokens contain these claims, and others:

- About the GitLab user who runs the job: `user_email`, `user_id`, `user_login`.
- About the job: `project_path`, `project_id`, `namespace_path`, `namespace_id`,
  `pipeline_source`, `ref`.

For the full list, see GitLab's
[ID token documentation](https://docs.gitlab.com/ci/secrets/id_token_authentication/).

Example config entry:

```json
{
  "issuer": "https://gitlab.example.com",
  "audience": "https://stf.example.org",
  "requiredClaims": {
    "allOf": [
      { "claim": "project_path", "pathPrefix": ["mycompany", "partner-lab/device-tests"] },
      { "claim": "user_access_level", "equals": ["developer", "maintainer", "owner"] },
      { "claim": "pipeline_source", "equals": ["web", "push"] }
    ]
  },
  "user": { "emailClaim": "user_email" }
}
```

In `.gitlab-ci.yml`, request an ID token with the same audience. GitLab puts the ID token in a
variable. The name of the variable is the name of the key, here `STF_ID_TOKEN`:

```yaml
device-tests:
  id_tokens:
    STF_ID_TOKEN:
      aud: https://stf.example.org
  script:
    - curl --fail -sS -H "Authorization: Bearer $STF_ID_TOKEN" https://stf.example.org/api/v1/user
```

The ID token stays valid for the time of the job's timeout.

**Do not print the ID token.** A person who can read the job log can use a printed ID token until
it expires. So:

- Do not use `set -x` in the script.
- Do not use `curl -v`. It prints the `Authorization` header.
- Do not `echo` the variable.

### Is `user_email` safe?

`user_email` is safe only if GitLab users cannot set it to an email address that they do not own.
GitLab's documentation says that users can change it. Use `emailClaim` with `user_email` only in
one of these cases:

- GitLab confirms email addresses. GitLab.com requires confirmation. On a self-managed instance,
  the administrators choose **Off**, **Soft** or **Hard** for **Email confirmation settings**, in
  **Admin > Settings > General > New user account restrictions** (**Sign-up restrictions** in
  older versions):
  - **Off** is the default, and does not prevent impersonation. GitLab marks the address of each
    new user as verified, but does not check it. Thus "Verified" in the Admin area does not show
    that the user owns the address.
  - **Soft** prevents impersonation of the STF user only because, with this setting, current
    versions of GitLab prevent unverified users from running pipelines.
  - **Hard** does not let users sign in before they confirm their address.

  Check what your instance does when a user changes their email, not only when a user signs up.
- The emails come from your identity provider, and users cannot change them. For example, GitLab
  always copies the name and email from LDAP. GitLab's LDAP documentation says that you should use
  LDAP only if users cannot change their own `mail` attribute on the LDAP server.

In all other cases, use a user table with the `user_id` claim. `user_id` is a number that never
changes.

### Choose the `pipeline_source` values carefully

List only the values that you want to allow. Do not list `merge_request_event` unless you turn off
pipelines for forks, as described below. The reasons are:

- A person outside your project can open a merge request from a fork. By default, a member of your
  project can then run a pipeline for it in your project, with **Run pipeline** in the merge
  request.
- That pipeline uses the code and the `.gitlab-ci.yml` file of the fork, but it runs as the member
  who started it. Thus the ID token contains the `user_id` and `user_email` of the member.
- The user mapping controls which STF user an ID token maps to. It does not control which code
  runs. So code from an outside person can run as one of your STF users.
- In older versions of GitLab, the `project_path` and `namespace_id` in this ID token are those of
  your project, so conditions on them do not stop it. In current versions, they are those of the
  fork. Then the conditions stop a fork in another namespace, but not a fork in a namespace that
  you trust.

If you need `merge_request_event`, first turn off the project setting
`ci_allow_fork_pipelines_to_run_in_parent_project`, in each project that your conditions allow. It
is on by default. It is not in the GitLab UI: a Maintainer changes it with GitLab's
[projects API](https://docs.gitlab.com/api/projects/). A Maintainer can also turn it on again.

### Path conditions on GitLab

A `pathPrefix` condition trusts the owner of the path, and the owner can change. For example:

1. Your condition trusts the path `mycompany`.
2. The group `mycompany` changes its path to `mycompany-new`.
3. GitLab redirects the old path, but only until someone else takes it.
4. Another person creates a group with the path `mycompany`, or registers the username
   `mycompany`. Usernames and top-level groups use the same paths.
5. Jobs in the projects of that person now pass your condition.

To prevent this on a self-managed instance:

- Let only administrators create top-level groups. To do this, clear **Allow new users to create
  top-level groups** in **Admin > Settings > General > Account and limit**.
- This setting applies only to users that you add after you clear it. Also check which existing
  users can create groups.
- Also check who can sign up.

On GitLab.com, you cannot control these settings. If you trust only a small number of projects,
use an `equals` condition on `project_id`. The `project_id` of a project never changes.

## GitHub Actions

GitHub ID tokens contain these claims, and others:

- About the account that started the run: `actor`, `actor_id`.
- About the run: `repository`, `repository_id`, `repository_owner`, `repository_owner_id`,
  `event_name`.

For the full list, see GitHub's
[OIDC reference](https://docs.github.com/en/actions/reference/security/oidc).

GitHub ID tokens do not contain an email address. Use a user table with the `actor_id` claim.
`actor_id` is a number that never changes. The login (`actor`) can change.

### GitHub.com

The issuer for GitHub.com is `https://token.actions.githubusercontent.com`. All repositories on
GitHub.com get ID tokens from this issuer. Only your conditions limit the ID tokens to your own
repositories. Always include a condition on `repository_owner_id` or `repository_id`.

Example config entry:

```json
{
  "issuer": "https://token.actions.githubusercontent.com",
  "audience": "https://stf.example.org",
  "requiredClaims": {
    "allOf": [
      { "claim": "repository_owner_id", "equals": ["987654"] },
      { "claim": "event_name", "equals": ["push", "workflow_dispatch"] }
    ]
  },
  "user": {
    "claim": "actor_id",
    "users": [
      { "id": "1234567", "email": "alice@example.com", "login": "alice" },
      { "id": "7654321", "email": "bob@example.com", "login": "bob" }
    ]
  }
}
```

### Choose the `event_name` values carefully

List only the events that you want to allow. Do not list `pull_request_target`. The reasons are:

- A `pull_request_target` run uses the context of the base repository. Thus its ID token contains
  your organisation's `repository_owner_id`.
- But any person who can open a pull request from a fork can start a `pull_request_target` run.
- The user table controls which STF user an ID token maps to. It does not control which code runs.
  If the workflow checks out the code of the pull request, it can run code from an outside person
  as one of your STF users.

GitHub gives the same warning for `workflow_run`. Do not list it either.

If you list `pull_request`, first check this setting: your organisation must not send write
tokens to workflows from fork pull requests.

### GitHub Enterprise Server

The issuer for GitHub Enterprise Server is `https://HOSTNAME/_services/token`. Here, a user table
in a separate file can be easier to manage:

```json
{
  "issuer": "https://github.example.com/_services/token",
  "audience": "https://stf.example.org",
  "requiredClaims": {
    "allOf": [
      { "claim": "repository_owner_id", "equals": ["12", "34"] },
      { "claim": "event_name", "equals": ["push", "workflow_dispatch"] }
    ]
  },
  "user": { "claim": "actor_id", "usersFile": "github-enterprise-users.json" }
}
```

### The workflow

In the workflow, give the `id-token: write` permission. Then request an ID token with your
audience. If you do not give an audience, GitHub uses the URL of the repository owner. STF does
not accept that audience.

```yaml
permissions:
  contents: read
  id-token: write

jobs:
  device-tests:
    runs-on: ubuntu-latest
    steps:
      - name: Call STF
        run: |
          STF_ID_TOKEN=$(curl --fail -sS \
            -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
            "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=https://stf.example.org" | jq -r .value)
          curl --fail -sS -H "Authorization: Bearer $STF_ID_TOKEN" \
            https://stf.example.org/api/v1/user
```

In JavaScript actions, `core.getIDToken('https://stf.example.org')` from `@actions/core` does the
same thing.

**Do not print the ID token.** A person who can read the log can use a printed ID token until it
expires. Do not use `set -x`, `curl -v` or `echo`. A job can request a new ID token at any time.

### Make the user table

The user table maps the numeric GitHub ID of each person to their STF email.

- If your organisation uses SAML single sign-on, an organisation owner can get a list of external
  identities from GitHub's GraphQL API:
  - For SAML on the organisation: `organization.samlIdentityProvider.externalIdentities`.
  - For SAML on the enterprise, including Enterprise Managed Users with SAML:
    `enterprise.ownerInfo.samlIdentityProvider`.

  Each identity contains the linked GitHub account: `user.databaseId` is the `actor_id`, and
  `user.login` is the login. It also contains `samlIdentity.nameId`, which is the name of the
  person in the identity provider. This is usually their email, but it depends on the identity
  provider.
- If your organisation does not use single sign-on, get the ID from `GET /users/{username}` (the
  `id` field). Get the email from your own records.

Make the user table again when people join or leave. STF reads it only when it starts.

#### Example script

The script below is an example for a GitHub.com organisation that has SAML on the organisation.
**This script was not tested with a real organisation.** Read it, change it as necessary, and
check its output before you use it.

Limits:

- It works only for SAML on the organisation. SAML on the enterprise, Enterprise Managed Users and
  GitHub Enterprise Server need a different query.
- It works only if STF users sign in to STF through the same identity provider. The email that STF
  has for each user must be the same as the NameID in the identity provider. The script writes each
  NameID exactly as it receives it, because STF matches emails exactly.
- It needs [`gh`](https://cli.github.com/) and [`jq`](https://jqlang.org/). It also needs a token
  from an organisation owner, with the `read:org` or `admin:org` scope.

What it does:

- If it finds no users, it stops. It does not write the file.
- If a NameID is not an email address, it stops. It does not write the file. Reason: STF does not
  start with such a user table.
- It replaces the file only if the list of users changed. Then it prints a line that starts with
  `changed`. A scheduled job can use this line to restart the `api` unit.

```bash
#!/usr/bin/env bash
# Example: makes an STF user table from the SAML identities of a GitHub.com organisation.
# Needs a token from an organisation owner (read:org or admin:org scope).
set -euo pipefail
ORG=example-org
OUT=/etc/stf/github-users.json

users=$(mktemp)
tmp=$(mktemp "$OUT.XXXXXX")
trap 'rm -f "$users" "$tmp"' EXIT

gh api graphql --paginate -F org="$ORG" -f query='
  query($org: String!, $endCursor: String) {
    organization(login: $org) {
      samlIdentityProvider {
        externalIdentities(first: 100, after: $endCursor, membersOnly: true) {
          pageInfo { hasNextPage endCursor }
          nodes { samlIdentity { nameId } user { login databaseId } }
        }
      }
    }
  }' \
| jq -s '[ .[].data.organization
           | (.samlIdentityProvider // error("no SAML identity provider visible for this org"))
           | .externalIdentities.nodes[]
           | select(.user != null)
           | {id: (.user.databaseId | tostring), email: .samlIdentity.nameId, login: .user.login} ]
         | sort_by(.id)' > "$users"

# STF does not start with an empty user table or an invalid email. So stop here.
jq -e 'length > 0' "$users" > /dev/null || { echo "no users found" >&2; exit 1; }
if jq -e 'map(select((.email // "") | test("^[^\\s@]+@[^\\s@]+$") | not)) | length > 0' \
     "$users" > /dev/null; then
  echo "some NameIDs are not email addresses:" >&2
  jq -r '.[] | select((.email // "") | test("^[^\\s@]+@[^\\s@]+$") | not) | .login' "$users" >&2
  exit 1
fi

# Keep the emails exactly as the identity provider sends them. STF matches emails exactly.
if [ -f "$OUT" ] && jq -e --slurpfile new "$users" '.users == $new[0]' "$OUT" > /dev/null; then
  echo unchanged
  exit 0
fi
jq --arg now "$(date -u +%FT%TZ)" '{version: 1, generatedAt: $now, users: .}' "$users" > "$tmp"
chmod 640 "$tmp"   # Also use chgrp to give the file to the group that STF runs as.
mv "$tmp" "$OUT"
echo "changed: restart the api unit to load it"
```

## Responses

| Status | When | `description` in the body |
|---|---|---|
| 401 | The ID token fails a check. Or it maps to no STF user, or to an STF administrator. | `Bad Credentials` (the same as for a bad access token) |
| 403 | The request is for an access-token operation. | `Forbidden: access-token routes aren't available to ID-token requests` |
| 403 | The request is for an admin operation. | `Forbidden: privileged operation (admin)` |
| 503 | STF needs keys from the issuer that it cannot get at this time. | `Service Unavailable: the token cannot be checked now; try again later` |

A 503 response has a `Retry-After` header. It gives the number of seconds until STF tries the
issuer again (minimum 1). A CI script can wait for this time and then try again. It can use the
same ID token if the ID token is still valid.

STF can also answer 503 for another reason, which is not related to ID tokens. This 503 also
occurs with access tokens. Its description starts with `Server too busy`, and it has no
`Retry-After` header. A CI script can try again after a short wait.

A 401 response does not tell which check failed. The STF log gives this information. See
[Logs and troubleshooting](#logs-and-troubleshooting).

## Issuer outages

In this section:

- *Fresh keys* are keys that STF got from the issuer less than 10 minutes ago.
- *Stale keys* are keys that STF got 10 minutes ago or more.

### Normal operation

- STF gets the discovery document and the keys of an issuer when the first ID token from that
  issuer arrives. Then STF keeps the keys in a cache.
- When the keys become stale, the next ID token from that issuer makes STF get the keys again.
- If an ID token names a key that STF does not have, STF also gets the keys again. This occurs
  when the issuer changes its keys. If the new list does not contain the key, the ID token gets
  401 `no_matching_key`.
- But STF gets the keys for an unknown key at most once in 30 seconds. In the 30 seconds after STF
  gets the keys, STF cannot know if an unknown key is false or new. So the ID token gets 503
  `last_fetch_too_recent`, and STF does not contact the issuer. `Retry-After` gives the time until
  STF can get the keys again. Reason for the limit: anyone can send an ID token that names an
  unknown key. Without the limit, they could make STF send a request to the issuer for each of
  their requests.

  Thus a job can get 503 just after the issuer changes its keys. This occurs only if the issuer
  starts to use the new key less than 30 seconds after STF got the keys, so the chance is small.
  If an issuer publishes a new key at least 10 minutes before it uses it, this does not occur.
- Each request to an issuer has a timeout of 5 seconds.

### When STF cannot get the keys

If a request to an issuer fails, STF waits 30 seconds before it connects to that issuer again.
These rules apply until a request succeeds:

- STF accepts ID tokens signed with a fresh key, as usual.
- If the issuer does not answer (no answer, a timeout, a TLS error such as an untrusted
  certificate, HTTP 429 or HTTP 5xx), STF continues to use stale keys, with two limits:
  - only for 1 hour after the first failed request, and
  - only while the keys are less than 24 hours old.

  Other ID tokens get 503.
- If the issuer answers with something that STF cannot use, STF does not use stale keys. Examples:
  a redirect, another HTTP error, a document that is not valid, or a document with a different
  issuer. This is usually a configuration problem, not an outage. ID tokens that need a stale key
  get 503.

Thus a configuration problem with an issuer causes 503 responses, not 401 responses. The log
shows an error.

## Logs and troubleshooting

### What STF logs

- STF never logs an ID token.
- Before STF logs a value from an ID token or from an issuer, it puts the value in quotes. It also
  escapes control characters and invisible characters, and cuts the value to 200 characters.
- STF does not log one line for each request. It logs changes and summaries. This keeps the log
  easy to read when there are many requests.
- All lines come from the `api:trusted-issuers` logger, but not the lines at startup.

STF logs these lines:

- **Accepted ID tokens** (info): One line for each ID token, not for each request. The line
  contains:
  - the issuer and the email of the STF user;
  - the state of the keys: `keys=fresh`, or `keys=stale` with the age of the keys;
  - claims that identify the job, for example `project_path` and `pipeline_id` for GitLab, or
    `repository` and `run_id` for GitHub;
  - who ran the job: `user_id` for GitLab, and `actor_id` and `actor` for GitHub. The IDs never
    change. With `emailClaim`, they show which account ran the job, even if its email address
    turns out to belong to someone else.

  Example: `ID token accepted from https://gitlab.example.com for "alice@example.com" keys=fresh ...`
- **Refusals (401, 403 and 503)**: For each issuer and each reason code, STF logs the first
  refusal in each minute, with the details. STF only counts the other refusals. 401 and 403 lines
  are info. 503 lines are warnings. They give the cause and the `Retry-After` time, but no claims,
  because STF could not check the signature.
- **Summaries**: For each issuer, at most one summary each minute. A summary contains the counts
  of the events that STF did not log one by one: refusals by status and reason code, and requests
  that used stale keys. The counts do not include the refusals that STF logged one by one.
  `since` is the time of the first counted event. STF writes a summary with the next request for
  that issuer after the minute ends, accepted or refused, or with the next change in the issuer
  state. Until then, the counts are not in the log.

  Example: in one minute, 4 ID tokens get 401 `not_in_table`. STF logs the first refusal. With
  the next request after the minute, STF writes
  `Trusted issuer summary for https://gitlab.example.com: since <time>: 401 not_in_table x3`.
- **Issuer state**: STF logs a line when a request to the issuer fails, when it stops using the
  keys in the cache, and when the issuer becomes available again:
  - Warning: STF cannot reach the issuer, but it has keys in the cache that it can still use.
  - Error: STF cannot reach the issuer and has no keys that it can use, so all ID tokens from
    the issuer get 503. Either the 1-hour grace period or the 24-hour age limit has ended, or
    STF has no keys for the issuer, for example after a restart.
  - Error: The issuer answers with something that STF cannot use.
  - Info: The issuer is available again.

### Reason codes

| Status | Code | Meaning |
|---|---|---|
| 401 | `malformed` | The ID token is not a readable JWT. |
| 401 | `no_iss` | The ID token has no `iss` claim. |
| 401 | `unknown_issuer` | The `iss` claim is not in the config file. |
| 401 | `alg_not_allowed` | STF does not accept the signing algorithm, for example `none` or HS256. |
| 401 | `bad_signature` | The signature is not correct. |
| 401 | `no_matching_key` | STF got the issuer's keys to check this ID token, and they do not contain its key ID. |
| 401 | `expired` | The `exp` time is in the past. |
| 401 | `not_yet_valid` | The `nbf` time is in the future, or the `iat` time is more than 30 seconds in the future. |
| 401 | `audience` | The `aud` claim is not the configured audience, or is a list with more than one value. |
| 401 | `missing_exp_iat` | The `exp` claim or the `iat` claim is missing. |
| 401 | `invalid_token` | A different check failed. Examples: `exp` or `iat` is not a number; no `kid`, and more than one key fits. |
| 401 | `condition_failed` | The ID token did not pass a condition in `requiredClaims`. |
| 401 | `claim_invalid` | A condition or the user mapping needs a claim, but the claim is missing or is not a string. |
| 401 | `not_in_table` | The claim value is not in the user table. |
| 401 | `unknown_user` | No STF user has the mapped email. |
| 401 | `admin_user` | The mapped STF user is an administrator. |
| 403 | `access_token_route` | The request is for an access-token operation. |
| 403 | `admin_operation` | The request is for an admin operation. |
| 503 | `issuer_unreachable` | The issuer does not answer, and STF has no keys that it can use. |
| 503 | `issuer_unusable` | STF cannot use the answer from the issuer. |
| 503 | `grace_expired` | During an outage, STF uses stale keys for 1 hour only. This hour has ended. |
| 503 | `keys_too_old` | The keys in the cache are more than 24 hours old. |
| 503 | `last_fetch_too_recent` | STF has no key with the key ID in the ID token, and got the issuer's keys less than 30 seconds ago. The issuer can be working normally. |

### Common problems

- **No errors in the log after a start, but ID tokens do not work**: STF does not connect to an
  issuer until the first ID token from that issuer arrives, which can be a long time after the
  start. See [When STF reads the files](#when-stf-reads-the-files).
- **All ID tokens get 401 `audience`**: The job requested a different audience, or more than one.
  For GitHub, make sure that the request includes `&audience=...`. For GitLab, make sure that
  `aud` in `id_tokens` is only the configured audience.
- **401 `unknown_issuer`**: The `iss` claim is different from the configured `issuer`. Often the
  difference is a `/` at the end. The log shows the `iss` claim.
- **401 `unknown_user`**: The email is not exactly the same as the email of an STF user. Compare
  the upper case and lower case letters with the email that STF shows for the user.
- **503 `last_fetch_too_recent`**: Usually, the issuer changed its keys a moment ago. Wait for the
  time in `Retry-After`, then try again. See [Normal operation](#normal-operation). If this occurs
  often, and the issuer did not change its keys, someone possibly sends false ID tokens.
- **401 `no_matching_key`**: Check that the issuer's key list contains the key that signed the ID
  token.
- **503 without a `Retry-After` header**: This 503 is not related to the ID token. See
  [Responses](#responses).
- **503, with `issuer_unusable` errors in the log**: Check the issuer URL. Then check the document
  at `<issuer>/.well-known/openid-configuration`. Its `issuer` field must be the same URL, and its
  `jwks_uri` must start with `https://`. STF does not follow redirects.
- **ID tokens get 503 `issuer_unreachable`, with a certificate error in the log**: for
  example `unable to get local issuer certificate` or `self-signed certificate in certificate
  chain`. A private CA signed the issuer's certificate. Node.js does not use the system's CA
  store by default, so adding the CA there makes curl work, but not STF. Set
  `NODE_EXTRA_CA_CERTS=/path/to/ca.pem` for the `api` unit. `stf local` passes it to all its
  units. In Docker, mount the CA file into the container and set the variable there. If Node
  cannot read the file, it writes a warning that contains `Ignoring extra certs from` and goes on
  without the CA. Make sure that the account that runs STF can read the file.

  STF treats a certificate error like an issuer that does not answer. It continues to use the
  keys that it has, within the limits in
  [When STF cannot get the keys](#when-stf-cannot-get-the-keys). Thus the error can be in the log
  while STF still accepts ID tokens.

## Security checklist

- **Add conditions for each issuer.** A shared issuer, such as GitHub.com or GitLab.com, gives ID
  tokens to the jobs of all its users. A job can request any audience. Only your conditions stop
  the jobs of other people from using your STF users. Use conditions on owner IDs, project IDs,
  project paths or events.
- **Use an audience that is unique to this STF installation**, for example its URL. Do not use the
  same audience as another service. If you do, a job can send an ID token for the other service to
  STF. A job can also send an ID token for STF to the other service. For the same reason, STF
  rejects an ID token for more than one audience: the other service could send it to STF. If a
  job calls STF and another service, request one ID token for each.
- **Protect the config files as you protect `--secret`.** A person who can change these files can
  make STF accept ID tokens for any STF user who is not an administrator. Make sure that only
  administrators can change the files. Make sure that only the account that runs STF can read
  them, because the user tables contain email addresses.
- **Map users with IDs that do not change** (GitHub `actor_id`, GitLab `user_id`). Use an email
  claim only if it meets the conditions in [Is `user_email` safe?](#is-user_email-safe).
- **Write the emails in user tables exactly as STF has them**, with the same upper case and lower
  case letters.
- **Do not print ID tokens in CI logs.**
- **Find ADB keys that jobs left and remove them.** A failed job can leave its key, and a malicious
  job can leave one on purpose. See [What an ID token can do](#what-an-id-token-can-do).
