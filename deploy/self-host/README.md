# LumoraLingo Self-Hosted Release Bundle

This directory defines the runtime boundary for a real LumoraLingo self-hosted
installation. The server does not need Git, Node.js, Python, source code, or
build tools. It only needs Docker Engine, Docker Compose v2, a Release Bundle,
runtime configuration, and user-owned data.

The Gateway serves HTTP by default so that a new installation can be accessed
directly through the server's IP address. HTTPS can be enabled when the
operator already has a domain and TLS certificates. A domain and HTTPS are not
prerequisites for the initial installation.

## What the Bundle Contains

Run `scripts/build-self-host-release.ps1` on the development machine to create
a versioned archive. The archive contains:

- `compose.yml` without any `build:` directives, plus the optional
  `compose.https.yml`;
- offline image archives for App and Gateway, plus a PostgreSQL runtime image
  pulled by immutable digest and saved under its own digest-derived tag;
- `.env.example`, database initialization files, and deployment, backup, and
  health-check scripts;
- checksums and the Release version.

The Gateway image contains the Web `dist` produced by the same Release build.
Nginx serves `index.html`, the PWA files, and static resources under `/assets/`
directly. Only API, WebSocket, dictionary-resource, and media requests are
proxied to App. Content-hashed files under `/assets/` use a one-year
`immutable` cache policy, while `index.html`, the Service Worker, and the Web
manifest use `no-cache` so clients can discover a new Release promptly after
an upgrade.

App and Gateway use the same immutable Release tag. PostgreSQL uses an
independent digest-derived tag, so rolling back the application cannot
silently downgrade the database engine. The Gateway image also contains the
Nginx configuration and the 1 MiB podcast slice-cache rules; the server does
not maintain a separate Nginx configuration.

## First-Time Installation

```bash
mkdir -p /opt/lumoralingo
tar -xzf lumoralingo-self-host-<version>.tar.gz \
  --strip-components=1 -C /opt/lumoralingo
cd /opt/lumoralingo
cp .env.example .env
# Set DB_PASSWORD, SECRET_KEY, and any required API keys.
bash scripts/deploy.sh
```

Open `http://<server-ip>:80` after deployment. The deployment script validates
and loads the image archives, starts PostgreSQL, creates a pre-migration
backup, runs Alembic migrations, executes `docker compose up --no-build`, and
performs the health checks.

## Data Ownership

By default, all persistent data is stored in visible directories beside the
Compose files:

```text
data/
  app/                    # User content, downloads, runtime data, and logs
  postgres/               # PostgreSQL data directory
  resources/              # Other read-only resources supplied by the user
  dictionary-artifacts/   # Compiled dictionaries supplied by the user
  tls/                    # Optional user-owned certificates and private keys
cache/
  podcast/                # Disposable, rebuildable Nginx podcast slice cache
backups/                  # Pre-migration and scheduled database backups
```

The host paths can be changed in `.env` with `DATA_ROOT`, `CACHE_ROOT`,
`BACKUP_ROOT`, `RESOURCE_DATA_PATH`, `DICTIONARY_ARTIFACTS_PATH`, and
`TLS_CERTS_PATH`.

Installation, upgrade, and image rollback operations **must not overwrite**
`data/`, `cache/`, `backups/`, or their user-configured equivalents. The
deployment scripts create missing directories but never clear them. The
podcast cache may be deleted by the operator; the database and dictionary
artifacts are not rebuildable caches.

## Using a Domain and HTTPS

The default configuration continues to work at `http://<server-ip>:80`. If a
domain and certificates are already available, configure the following values
in `.env`:

```env
USE_HTTPS=true
HTTPS_PORT=443
HTTPS_SERVER_NAME=learn.example.com
TLS_CERTS_PATH=./data/tls
TLS_CERTIFICATE_FILE=fullchain.pem
TLS_PRIVATE_KEY_FILE=privkey.pem
CORS_ALLOWED_ORIGINS='["https://learn.example.com"]'
WS_ALLOWED_ORIGINS='["https://learn.example.com"]'
```

Place the certificate and private key under `TLS_CERTS_PATH`. Both file
variables are paths relative to that directory. For Let's Encrypt, mount the
complete directory rather than only the symlinks under `live/`:

```env
TLS_CERTS_PATH=/etc/letsencrypt
TLS_CERTIFICATE_FILE=live/learn.example.com/fullchain.pem
TLS_PRIVATE_KEY_FILE=live/learn.example.com/privkey.pem
```

Then run:

```bash
bash scripts/deploy.sh
```

When `USE_HTTPS=true`, `scripts/compose.sh` automatically includes
`compose.https.yml`. Gateway terminates TLS on port 443, public HTTP requests
redirect to HTTPS, and Backend traffic remains HTTP inside the Docker network.
The certificate directory is mounted read-only and is never overwritten by an
installation, upgrade, or rollback.

After renewing a certificate, validate and reload Nginx:

```bash
bash scripts/compose.sh exec -T gateway nginx -t
bash scripts/compose.sh exec -T gateway nginx -s reload
curl -fsS https://learn.example.com/health
```

To use Docker-managed named volumes or existing external volumes, copy
`compose.override.yml.example` to `compose.override.yml` and create any
declared external volumes before running the deployment script. Compose
replaces the default bind mount when an override mounts a different source at
the same container target; do not use two storage locations for the same
target.

When using the `tls-certificates` external volume, populate it with the
certificate and private key first. The deployment script validates the files
through the merged Gateway mount, so it does not incorrectly depend on the
default host path.

Run all operational Compose commands through `scripts/compose.sh`. It
automatically loads `compose.override.yml` when present, ensuring that
installation, upgrade, rollback, and day-to-day operations use the same
storage configuration.

## Dictionary Artifacts

The official images do not include a default dictionary or resource pack, and
they do not import raw MDX/MDD files. The services remain healthy without a
dictionary. Dictionary-related interfaces display "No dictionaries are
available," while the rest of the application remains usable.

Dictionaries must be compiled outside the containers into a complete artifact
set and then uploaded together:

```text
data/dictionary-artifacts/registry.json
data/dictionary-artifacts/<source-id>/manifest.json
data/dictionary-artifacts/<source-id>/<compiled-database-files>
```

The root `registry.json` is the required index for a self-hosted installation.
An empty directory reports `unconfigured`. A damaged or missing index, or an
index that references missing files, reports `invalid`. Neither state prevents
App from starting, and both use the same user-facing message. Detailed status
remains available from `dictionary-service` through `/readyz`,
`/api/dictionary/sources`, and the container logs.

After uploading or replacing a complete artifact set, run:

```bash
bash scripts/compose.sh restart dictionary-service
bash scripts/health-check.sh
```

The dictionary directory is always mounted read-only inside the container.
Release Bundles and installation, upgrade, and rollback scripts never create,
modify, or delete user-owned dictionary files.

## Upgrading

1. Build a new Bundle on the development machine with a new, unique Release
   version.
2. Preserve the existing `.env`, then extract the new Bundle into the same
   stable runtime directory with `--strip-components=1`. The Bundle does not
   contain `.env`, `data/`, `cache/`, or `backups/`.
3. Set `RELEASE_VERSION` in `.env` to the new version. The deployment script
   verifies that it matches the Bundle's `RELEASE_VERSION` file.
4. Run `bash scripts/deploy.sh`.

The deployment script creates a database backup before migrations. It loads
only the images in the current Bundle, does not fetch source code or build on
the server, and does not overwrite user-owned data.

## One-Command Rollback

After a successful upgrade, the deployment script records the previous
version in `.previous-release`. Roll back to that version with:

```bash
bash scripts/rollback.sh previous
```

If deployment fails before the version markers are updated, the rollback
script treats the last successful version still stored in `.deployed-release`
as `previous`.

You can also select any already-loaded version that is known to be compatible
with the current database schema:

```bash
bash scripts/rollback.sh <version>
```

The script validates the target App and Gateway images, creates a safety backup
with Release and Alembic metadata, preserves `.env`, switches the Release, and
runs the health checks. It also handles interrupted deployments in which only
one of App or Gateway was updated, or `.env` already names the new Release
while the old containers are still running. If the target Release fails its
health checks, the script automatically restores the last successful Release.
Add `--yes` in non-interactive automation.

A one-command rollback changes only the App and Gateway images. It does not
modify `POSTGRES_IMAGE`, run `alembic downgrade`, or restore a database
automatically.

## Manual Rollback

For an audited rollback, or when the rollback script cannot be used, follow
the procedure below. If the target images have been removed, first load them
from a retained and verified target Release Bundle:

```bash
docker load --input images/lumoralingo-<version>.tar
```

Do not run `deploy.sh` from the old Bundle.

```bash
cd /opt/lumoralingo
set -a
source .env
set +a
old_version=$RELEASE_VERSION
target_version=2026.07.14.1  # Replace with the target version.
backup_root=${BACKUP_ROOT:-./backups}

# 1. Verify that the current and target Releases and the PostgreSQL image
#    are still loaded.
docker image inspect \
  "${APP_IMAGE:-lumoralingo/app}:${old_version}" \
  "${GATEWAY_IMAGE:-lumoralingo/gateway}:${old_version}" \
  "${APP_IMAGE:-lumoralingo/app}:${target_version}" \
  "${GATEWAY_IMAGE:-lumoralingo/gateway}:${target_version}" \
  "$POSTGRES_IMAGE"

# 2. Create a pre-rollback database backup.
bash scripts/compose.sh run --rm --no-deps \
  -e BACKUP_LABEL=manual-pre-rollback \
  --entrypoint /bin/sh backup-cron \
  /usr/local/bin/lumoralingo-backup

# 3. Back up .env, then change only RELEASE_VERSION=<version>.
mkdir -p "$backup_root/config"
env_snapshot="$backup_root/config/.env.before-manual-rollback"
umask 077
cp .env "$env_snapshot"
chmod 600 "$env_snapshot"
sed -i "s/^RELEASE_VERSION=.*/RELEASE_VERSION=${target_version}/" .env
chmod 600 .env
grep -Fx "RELEASE_VERSION=${target_version}" .env

# 4. Validate the merged Compose configuration and switch images.
bash scripts/compose.sh config --images
bash scripts/compose.sh config --quiet
bash scripts/compose.sh up -d --no-build --remove-orphans

# 5. Validate Nginx and the complete runtime.
bash scripts/compose.sh exec -T gateway nginx -t
bash scripts/health-check.sh

# 6. Record the versions after a successful rollback.
printf '%s\n' "$old_version" > .previous-release
printf '%s\n' "$target_version" > .deployed-release
```

If validation fails, restore the saved `.env` and start the original Release:

```bash
cp "$env_snapshot" .env
chmod 600 .env
bash scripts/compose.sh up -d --no-build --remove-orphans
bash scripts/health-check.sh
```

Do not modify `POSTGRES_IMAGE` during an application rollback. Upgrading the
PostgreSQL image is a separate database maintenance operation that requires a
backup and explicit compatibility validation. Never attach an older database
image directly to a data directory that has already been opened by a newer
version.

An image rollback does not roll back the database schema. Switch images only
when the older App is compatible with the current schema. Otherwise, stop the
services and restore the pre-upgrade backup from `backups/` into a separately
validated data directory. Do not roll back by overwriting `data/postgres/`.

For database recovery boundaries, migration from the legacy production stack,
and failure handling, see the
[self-host release playbook](../../docs/playbooks/self-host-release.md). The
legacy `deploy/scripts/prod-rollback.sh` script does not apply to this
Self-Hosted Bundle.

## Routine Checks

```bash
bash scripts/health-check.sh
bash scripts/compose.sh logs -f app dictionary-service gateway
bash scripts/compose.sh config
```
