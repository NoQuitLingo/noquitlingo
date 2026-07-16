# LumoraLingo Self-host Release Bundle

LumoraLingo Self-host runs on one Linux Docker Compose host with the bundled
PostgreSQL service. The server does not need source code, Git, Node.js, Python,
`uv`, pnpm, or build tools. A Release Bundle carries prebuilt App, Gateway, and
PostgreSQL images together with its exact runtime files.

Supported hosts are `linux/amd64` and `linux/arm64` with Bash, Docker Engine,
Docker Compose v2, `tar`, `gzip`, `sha256sum`, `realpath`, and `flock`.

## Published Files

Use files from one Release and one platform:

```text
lumora
lumora.sha256
lumora.env.example
lumoralingo-self-host-v0.2.0-linux-amd64.tar.gz
lumoralingo-self-host-v0.2.0-linux-amd64.tar.gz.sha256
```

The adjacent checksum is mandatory for every Bundle path or HTTPS URL.

## Install

```bash
sha256sum --check lumora.sha256
cp lumora.env.example lumora.env
# Edit lumora.env. Replace DB_PASSWORD and SECRET_KEY, then configure paths,
# ports, allowed origins, HTTPS, and any optional provider keys.
sudo bash ./lumora install \
  ./lumoralingo-self-host-v0.2.0-linux-amd64.tar.gz \
  --env-file ./lumora.env
```

The installer verifies the outer checksum, safe archive layout, every internal
file checksum, Release metadata, host platform, and loaded image IDs. It then
installs the Release under `/opt/lumoralingo/releases/`, copies configuration to
`/opt/lumoralingo/shared/.env` with mode `0600`, initializes PostgreSQL, runs
Alembic to the exact Release revision, and starts the stack with `--no-build`.

After installation, use `/usr/local/bin/lumora`. The command is a symlink to the
CLI in the selected immutable Release.

## Runtime Layout

```text
/opt/lumoralingo/
  current -> releases/v0.2.0
  previous -> releases/v0.1.0
  releases/
  shared/
    .env
    runtime.env
    compose.override.yml
    maintenance/
    data/
      app/
      postgres/
      resources/
      dictionary-artifacts/
      tls/
      acme/
    cache/podcast/
    backups/
```

`current` is the selected Release. `previous` is the only rollback target and
is absent after first install. `runtime.env` is CLI-owned and records only the
active PostgreSQL image. Do not add Release or image identity to `shared/.env`.

Lifecycle commands never replace or delete `shared/.env`, App files,
dictionaries, resources, TLS files, podcast cache, database files, or backups.
They retain only current and previous immutable Release directories by default.

## Update

Inspect a newer Bundle without loading images or changing runtime state:

```bash
sudo lumora update ./lumoralingo-self-host-v0.3.0-linux-amd64.tar.gz --dry-run
```

Perform the update:

```bash
sudo lumora update ./lumoralingo-self-host-v0.3.0-linux-amd64.tar.gz
```

`update` accepts only a greater SemVer. It verifies and installs the target,
enters maintenance, stops writers, creates and verifies a safety backup, points
`previous` to the old current Release, selects the target, applies an allowed
same-major PostgreSQL image update, runs Alembic upgrade, and performs the full
health gate. Maintenance returns HTTP 503 with `Retry-After` until the selected
Release is healthy.

Use `--yes` only for non-interactive operation. It skips the ordinary prompt,
not validation or backups.

## Rollback

Preview the local previous rollback:

```bash
sudo lumora rollback --dry-run
```

Run it:

```bash
sudo lumora rollback
```

Rollback creates a verified safety backup, uses the current App image to run
Alembic downgrade to the previous Release revision, swaps `current` and
`previous`, and starts the previous Release. PostgreSQL is never downgraded.

Alembic downgrade may remove tables, columns, constraints, and data introduced
by the newer Release. The pre-rollback backup retains the newer database for
manual recovery. Rollback has no target argument and is not a general version
selector. To reactivate the newer version after rollback, run `lumora update`
with its Bundle again.

## Backup And Restore

Create a manual backup:

```bash
sudo lumora backup
```

Each backup is PostgreSQL plain SQL compressed with gzip and has a validated
sidecar manifest:

```text
lumoralingo-<UTC timestamp>-<label>.sql.gz
lumoralingo-<UTC timestamp>-<label>.sql.gz.manifest.json
```

The manifest records SHA-256, size, creation time, database name, exact Release,
Alembic revision, and PostgreSQL version. The default schedule is 02:00 UTC with
14-day retention; configure `BACKUP_SCHEDULE` and `BACKUP_RETENTION_DAYS` in
`shared/.env`.

Restore in place to the exact Release recorded by a backup:

```bash
sudo lumora restore \
  /opt/lumoralingo/shared/backups/lumoralingo-<timestamp>-manual.sql.gz
```

If cleanup removed that Release, provide its matching Bundle:

```bash
sudo lumora restore <backup.sql.gz> --bundle <matching-bundle.tar.gz>
```

Restore verifies the backup and Release, refuses a PostgreSQL major mismatch,
creates a safety backup of the current database, drops and recreates the
canonical database, imports with stop-on-error semantics, selects the backup's
Release, and runs the health gate. Restore does not migrate the backup to the
currently selected Release; update afterward as a separate operation.

## Status, Logs, And Cleanup

```bash
sudo lumora status
sudo lumora status --json
sudo lumora compose logs --tail=200 app dictionary-service gateway postgres
sudo lumora cleanup
```

Status reports current and previous Releases, source commit, platform,
maintenance, expected and observed image IDs and Alembic revision, PostgreSQL,
ingress health, latest complete backup, and Compose service state. JSON output
does not include secrets.

`cleanup` can remove only incomplete staging directories, expired complete
backup pairs, and non-current/non-previous LumoraLingo Releases and their
App/Gateway tags. It never runs global Docker prune, deletes volumes, or touches
protected data.

Run manual Compose operations through `lumora compose` so Release metadata,
HTTP/HTTPS files, user configuration, runtime PostgreSQL selection, and
`shared/compose.override.yml` are always included.

## HTTPS

Configure a DNS name and an existing certificate directory in the installation
environment before install, or edit `shared/.env` afterward:

```env
USE_HTTPS=true
HTTP_PORT=80
HTTPS_PORT=443
HTTPS_SERVER_NAME=learn.example.com
TLS_CERTS_PATH=/opt/lumoralingo/shared/data/tls
TLS_CERTIFICATE_FILE=fullchain.pem
TLS_PRIVATE_KEY_FILE=privkey.pem
CORS_ALLOWED_ORIGINS='["https://learn.example.com"]'
WS_ALLOWED_ORIGINS='["https://learn.example.com"]'
```

For Let's Encrypt, mount the complete certificate tree so relative links remain
valid:

```env
TLS_CERTS_PATH=/etc/letsencrypt
TLS_CERTIFICATE_FILE=live/learn.example.com/fullchain.pem
TLS_PRIVATE_KEY_FILE=live/learn.example.com/privkey.pem
```

### Public IP Certificate

Direct IPv4 HTTPS requires a certificate whose subject alternative name
contains the public IPv4 address. A self-signed certificate may work after a
browser exception but Android and Java clients do not trust it by default.
For a first installation without an existing certificate, install with
`USE_HTTPS=false`, issue the certificate through the running HTTP Gateway, then
enable HTTPS in `shared/.env`.

Let's Encrypt IP certificates require Certbot 5.4 or newer and are valid for
about six days. Automatic renewal is mandatory, and public TCP ports 80 and 443
must reach Gateway. Lumora serves HTTP-01 files from `<DATA_ROOT>/acme`, so
certificate issuance does not stop the application. The commands use the
default data root; substitute your configured absolute path when it differs:

```bash
sudo certbot certonly \
  --staging \
  --non-interactive \
  --agree-tos \
  --email <operator-email> \
  --preferred-profile shortlived \
  --webroot \
  --webroot-path /opt/lumoralingo/shared/data/acme \
  --ip-address <public-ip> \
  --cert-name lumoralingo-ip-staging \
  --deploy-hook '/usr/local/bin/lumora reload-tls'

sudo certbot certonly \
  --non-interactive \
  --agree-tos \
  --email <operator-email> \
  --preferred-profile shortlived \
  --webroot \
  --webroot-path /opt/lumoralingo/shared/data/acme \
  --ip-address <public-ip> \
  --cert-name lumoralingo-ip \
  --deploy-hook '/usr/local/bin/lumora reload-tls'

sudo certbot delete --cert-name lumoralingo-ip-staging --non-interactive
```

Use these operator values:

```env
USE_HTTPS=true
HTTPS_SERVER_NAME=<public-ip>
TLS_CERTS_PATH=/etc/letsencrypt
TLS_CERTIFICATE_FILE=live/lumoralingo-ip/fullchain.pem
TLS_PRIVATE_KEY_FILE=live/lumoralingo-ip/privkey.pem
CORS_ALLOWED_ORIGINS='["https://<public-ip>"]'
WS_ALLOWED_ORIGINS='["https://<public-ip>"]'
```

Apply the operator configuration:

```bash
sudo lumora compose config --quiet
sudo lumora compose up -d --no-build --remove-orphans
sudo lumora compose exec -T gateway nginx -t
sudo lumora status
```

Then prove renewal and the trusted endpoint:

```bash
sudo certbot renew --cert-name lumoralingo-ip --dry-run
sudo lumora status
curl --fail --show-error https://<public-ip>/health
```

Confirm that the Certbot installation schedules `certbot renew` at least twice
per day. The scheduler may be a systemd timer, Snap timer, or cron job depending
on how Certbot was installed.

Gateway terminates TLS, redirects public HTTP to HTTPS, and mounts certificates
read-only. Certificate issuance and renewal remain operator-owned.

## Dictionaries

The image does not include compiled dictionaries or import raw MDX/MDD files.
Supply a complete compiled artifact root under `DICTIONARY_ARTIFACTS_PATH`:

```text
registry.json
<source-id>/manifest.json
<source-id>/<compiled files>
```

The directory is read-only in `dictionary-service`. Empty, invalid, and ready
dictionary states do not block the App. Inspect details with:

```bash
sudo lumora compose exec -T dictionary-service \
  curl -fsS http://127.0.0.1:8011/readyz
```

For a configured dictionary deployment, require `dictionary_state=ready` and a
non-zero `queryable_source_count`; HTTP 200 alone also covers intentionally
unconfigured and invalid states. The artifact root must contain a
`registry.json` listing every source manifest, including manifests referenced by
nested registries such as `public-free/registry.json`.

## Remote Transcription

When `TRANSCRIPTION_REMOTE_URL` or a non-local
`TRANSCRIPTION_REMOTE_PROVIDER` is configured, set
`TRANSCRIPTION_STAGING_PUBLIC_BASE_URL` explicitly. It must be an HTTPS base URL
that the remote ASR executor can use to fetch staged mobile-upload audio from
this installation. Leaving it empty causes remote mobile transcription to be
rejected instead of exposing an unreachable loopback URL.

## Filesystem Backups

`lumora backup` protects only PostgreSQL. It does not include App files and
downloads, dictionaries, resources, TLS files, or cache. Use host snapshots or
your backup tool for at least:

```text
/opt/lumoralingo/shared/.env
/opt/lumoralingo/shared/data/app
/opt/lumoralingo/shared/data/dictionary-artifacts
/opt/lumoralingo/shared/data/resources
/opt/lumoralingo/shared/data/tls
/opt/lumoralingo/shared/backups
```

Coordinate filesystem and SQL backups if database rows refer to uploaded files.
Podcast cache is disposable.

## Failed Operations

An update, rollback, or restore failure leaves maintenance enabled. The CLI
prints the verified safety backup when one exists and these entry points:

```bash
sudo lumora status
sudo lumora compose logs --tail=200 app dictionary-service gateway postgres
sudo lumora restore <printed-safety-backup.sql.gz> --yes
```

Do not delete `shared/maintenance/enabled` merely to hide a failed migration.
First reconcile the selected Release, database revision, images, and health.
See the repository Self-host recovery playbook for manual recovery boundaries.
