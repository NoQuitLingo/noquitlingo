---
name: Self-host Release
description: Use when building, validating, transferring, installing, upgrading, rolling back, or migrating the source-free Self-host Release Bundle.
---

# Self-host Release

## Goal

Production and future self-host users run the same artifact: a versioned bundle
containing prebuilt images and runtime-only Compose files. Source code and build
toolchains remain on the development machine.

The authoritative template is `deploy/self-host/`; the user-facing instructions
shipped in every bundle are `deploy/self-host/README.md`.

## Boundary

The development machine owns:

- source code and Git history;
- App and Gateway image builds plus packaging the digest-pinned PostgreSQL runtime;
- release version assignment and checksums;
- creation of the compressed Release Bundle.

The server owns only:

- the extracted runtime bundle and `.env`;
- Docker images loaded from that bundle;
- user data under `data/`, `cache/`, and `backups/`, or paths/volumes selected by
  the operator.

The server must not require Git, a repository checkout, Node, Python, `uv`, pnpm,
or a Docker build context.

## Immutable Images

Every release has a unique application version and builds two targets from the
root `Dockerfile`, sharing one `web-builder` stage:

- `lumoralingo/app:<version>` from target `app`;
- `lumoralingo/gateway:<version>` from target `gateway`.

The App image also runs `dictionary-service`; this keeps one Python runtime while
preserving separate service processes. The Gateway image owns the Web `dist` and
its Nginx config, including authenticated 1 MiB podcast slice caching. Nginx
serves the SPA shell, PWA files, and hashed `/assets/` files directly; API,
WebSocket, dictionary-asset, and media routes continue to proxy to the App.
Hashed assets are immutable for one year, while `index.html`, the Service Worker,
and the Web manifest use `no-cache`. The PostgreSQL source must remain
digest-pinned and is retagged with a digest-derived runtime tag. Its tag is
intentionally independent from `RELEASE_VERSION`, so an App rollback cannot
silently downgrade the database engine.

Never reuse a version for a distributed release. `-Force` exists only for a local
failed/repeated build before distribution.

## Build

From Windows PowerShell on the development machine:

```powershell
./scripts/build-self-host-release.ps1 -Version 2026.07.14.1
```

Optional parameters:

```powershell
./scripts/build-self-host-release.ps1 `
  -Version 2026.07.14.1 `
  -Platform linux/amd64 `
  -WithContentOcrLocalCpu
```

Output:

```text
dist/self-host/
  lumoralingo-self-host-<version>/
  lumoralingo-self-host-<version>.tar.gz
```

The directory contains `SHA256SUMS` for the image archive. Record the printed
bundle SHA-256 separately when transferring it.

## Runtime Layout And Ownership

The default bind mounts are:

| Host path | Container path | Ownership |
| --- | --- | --- |
| `data/app` | `/var/lib/lumoralingo` | user content and app state |
| `data/app/logs` | `/app/logs` | app logs |
| `data/postgres` | `/var/lib/postgresql/data` | database |
| `data/resources` | `/app/resources:ro` | optional user resources |
| `data/dictionary-artifacts` | `/app/dictionary-artifacts:ro` | compiled dictionaries |
| `data/tls` | `/etc/lumoralingo/tls:ro` | optional user-owned TLS certificates |
| `cache/podcast` | `/var/cache/nginx` | reproducible slice cache |
| `backups` | `/backups` | SQL backups |

`.env` can replace every host root. `compose.override.yml.example` demonstrates
named/external volumes. Compose override entries replace mounts by container
target; verify the merged result with `bash scripts/compose.sh config` before
deploying. Use this wrapper for every manual Compose operation so an existing
`compose.override.yml` is never omitted during rollback or maintenance.

Release scripts may create missing directories but must never clear, replace, or
seed user-owned data. Cache deletion is an explicit operator action, never an
upgrade side effect.

## Optional HTTPS

The base Compose remains direct HTTP/IP compatible. When `USE_HTTPS=true`,
`scripts/compose.sh` automatically adds `compose.https.yml`; the Gateway owns TLS
termination on port 443, redirects public HTTP requests to HTTPS, and forwards
the verified request scheme to the internal App. FastAPI remains HTTP-only on the
private Compose network. Do not mount certificates into the App container.

For a normal certificate directory beside Compose:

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

Place the certificate and key under `TLS_CERTS_PATH`. File variables are paths
relative to that directory. Mount the whole directory, not individual Let's
Encrypt symlinks; for example:

```env
TLS_CERTS_PATH=/etc/letsencrypt
TLS_CERTIFICATE_FILE=live/learn.example.com/fullchain.pem
TLS_PRIVATE_KEY_FILE=live/learn.example.com/privkey.pem
```

`deploy.sh` rejects HTTPS deployment when the server name is unsafe or either
file is missing/unreadable. It checks inside a temporary Gateway container after
all Compose overrides are merged, so a populated named/external TLS volume works
without a duplicate host bind path. The Gateway entrypoint renders the HTTPS
server only after the read-only mount is available and runs `nginx -t` before
starting. HTTPS mode probes `https://127.0.0.1/health` inside the container, so
all public HTTP paths can redirect without depending on public DNS.

After certificate renewal:

```bash
bash scripts/compose.sh exec -T gateway nginx -t
bash scripts/compose.sh exec -T gateway nginx -s reload
curl -fsS https://learn.example.com/health
```

Certificate files and keys are user-owned data. Bundle extraction, deployment,
rollback, and image recreation must not overwrite `TLS_CERTS_PATH`.

## Dictionary States

Self-host sets:

```env
DICTIONARY_SERVICE_PROFILE=self-host
DICTIONARY_LOCAL_IMPORT_ENABLED=false
DICTIONARY_BASE_DIR=/app/empty-dictionaries
DICTIONARY_ARTIFACTS_DIR=/app/dictionary-artifacts
```

The root artifact directory is read-only and requires a complete `registry.json`
when non-empty. Runtime states are:

| State | Meaning | Service readiness |
| --- | --- | --- |
| `ready` | at least one queryable entry source | HTTP 200 |
| `unconfigured` | artifact root is empty | HTTP 200 |
| `invalid` | registry/artifact validation failed | HTTP 200 |
| `unavailable` | main App cannot reach dictionary-service | App remains up |

Web and Mobile intentionally use one copy for all non-ready states:

- title: `暂无可用词典`
- description: `完成词典配置后，即可查询单词释义、例句和发音。`

Operational detail remains available from dictionary `/readyz`, source-list
runtime metadata, and logs. A missing or bad dictionary must not block unrelated
learning features.

## Install And Upgrade Flow

On the server:

```bash
mkdir -p /opt/lumoralingo
tar -xzf lumoralingo-self-host-<version>.tar.gz \
  --strip-components=1 -C /opt/lumoralingo
cd /opt/lumoralingo
cp .env.example .env
# preserve or enter real secrets and persistent absolute paths
bash scripts/deploy.sh
```

The script:

1. validates Docker, Compose, required secrets, version, and archive checksum;
2. creates only missing persistent directories;
3. runs `docker load` and verifies all referenced images exist;
4. starts PostgreSQL and creates a pre-migration logical backup;
5. runs `alembic upgrade head` in a one-off App container;
6. runs `bash scripts/compose.sh up -d --no-build`;
7. waits for PostgreSQL, dictionary-service, App, and Gateway health;
8. validates `nginx -t` and the end-to-end health path.

Always extract upgrades into the same stable runtime directory. The Bundle has a
versioned top-level folder for transfer safety; `--strip-components=1` replaces
runtime files without containing or deleting `.env`, `data/`, `cache/`, or
`backups/`. Update `.env` `RELEASE_VERSION`; the deploy script rejects a mismatch
with the Bundle metadata.

## Rollback

Self-host rollback is deliberately split into image rollback and database
recovery. The supported one-command path switches only the versioned App and
Gateway images. It never runs `alembic downgrade`, changes `POSTGRES_IMAGE`,
drops a schema, or restores a database automatically.

### One-command image rollback

After a successful upgrade, `deploy.sh` records the old version in
`.previous-release`. Roll back to it interactively with:

```bash
bash scripts/rollback.sh previous
```

If a deploy fails before rotating the markers, `rollback.sh` detects the stale
`.deployed-release` value and treats that last-known-good release as `previous`.
This also reconciles partial App/Gateway replacement and the state where `.env`
already names the attempted release while the old containers are still running.

Or select any compatible version whose App and Gateway images are already
loaded:

```bash
bash scripts/rollback.sh <version>
```

For non-interactive automation, append `--yes`. The script:

1. verifies the running version, target version, target images, PostgreSQL image,
   Docker, and Compose;
2. creates a labelled pre-rollback SQL backup with Release and Alembic metadata;
3. stores a mode-0600 copy of `.env` under
   `${BACKUP_ROOT:-./backups}/config/`;
4. atomically updates only `RELEASE_VERSION` in `.env`;
5. recreates services with `--no-build` and the same HTTPS/volume overlays;
6. waits for dictionary-service, App, and Gateway, validates Nginx and runs the
   full health check;
7. updates `.deployed-release` and `.previous-release` only after success;
8. restores the saved configuration with the last-known-good release and
   recreates it automatically if the target fails health checks.

The first Self-host install has no `.previous-release`; pass an explicit version
or use the retained Legacy stack during the initial cutover rollback window.

### Manual image rollback

Use these steps when auditing the script, recovering without it, or selecting an
older compatible release manually:

If the target images were pruned, first verify the retained target Release Bundle
and run `docker load --input images/lumoralingo-<version>.tar` from that Bundle.
Do not run its `deploy.sh`, because manual image rollback must not replay an old
deployment or migration flow.

```bash
cd /opt/lumoralingo
set -a
source .env
set +a
old_version=$RELEASE_VERSION
target_version=2026.07.14.1  # replace with the target release
backup_root=${BACKUP_ROOT:-./backups}

# 1. Confirm the original, target, and unchanged PostgreSQL images are loaded.
docker image inspect \
  "${APP_IMAGE:-lumoralingo/app}:${old_version}" \
  "${GATEWAY_IMAGE:-lumoralingo/gateway}:${old_version}" \
  "${APP_IMAGE:-lumoralingo/app}:${target_version}" \
  "${GATEWAY_IMAGE:-lumoralingo/gateway}:${target_version}" \
  "$POSTGRES_IMAGE"

# 2. Take a safety backup before changing the running App.
bash scripts/compose.sh run --rm --no-deps \
  -e BACKUP_LABEL=manual-pre-rollback \
  --entrypoint /bin/sh backup-cron \
  /usr/local/bin/lumoralingo-backup

# 3. Save .env securely, then edit only RELEASE_VERSION=<version>.
mkdir -p "$backup_root/config"
env_snapshot="$backup_root/config/.env.before-manual-rollback"
umask 077
cp .env "$env_snapshot"
chmod 600 "$env_snapshot"
sed -i "s/^RELEASE_VERSION=.*/RELEASE_VERSION=${target_version}/" .env
chmod 600 .env
grep -Fx "RELEASE_VERSION=${target_version}" .env

# 4. Inspect the exact merged HTTP/HTTPS/volume configuration.
bash scripts/compose.sh config --images
bash scripts/compose.sh config --quiet

# 5. Switch the already-loaded App and Gateway images.
bash scripts/compose.sh up -d --no-build --remove-orphans

# 6. Verify containers, Nginx, database connectivity, dictionary state and ingress.
bash scripts/compose.sh exec -T gateway nginx -t
bash scripts/health-check.sh

# 7. After success, record the running and previous versions.
printf '%s\n' "$old_version" > .previous-release
printf '%s\n' "$target_version" > .deployed-release
```

If verification fails, restore the saved `.env` with
`cp "$env_snapshot" .env && chmod 600 .env`, then run
`bash scripts/compose.sh up -d --no-build --remove-orphans`, and repeat the health
checks. Do not run the Bundle `deploy.sh` after an image rollback unless the
extracted Bundle metadata and `.env` `RELEASE_VERSION` match again; extract the
next intended Bundle first.

`POSTGRES_IMAGE` must remain unchanged during an App rollback. Image rollback
does not reverse Alembic migrations. The target App must be declared compatible
with the current Compose runtime contract and database schema before either the
manual or one-command path is used.

Treat a PostgreSQL image change as a separate database-engine upgrade: take and
verify backups, follow PostgreSQL's supported upgrade path, validate the new data
directory, and only then update `POSTGRES_IMAGE`. Never test an older PostgreSQL
image against a data directory already opened by a newer engine.

Before a release, classify its migration compatibility:

- if the previous App supports the new schema, an image-only rollback is valid;
- otherwise stop the stack and restore the pre-migration SQL backup into a
  separately verified PostgreSQL data directory before switching traffic.

Never roll back by copying files over a live `data/postgres` directory. App data,
dictionaries, TLS certificates, and backups remain user-owned through either
rollback path. Database recovery remains an operator-controlled procedure: stop
write-producing services and restore a selected logical backup into a separately
verified PostgreSQL data directory before switching traffic. The Legacy
`deploy/scripts/prod-rollback.sh` must not be used against the Self-host layout.

## One-time Legacy Production Cutover

The old `deploy/docker-compose.yml` is a repository-based legacy stack with named
volumes and host-mounted source resources. Cut it over once; do not mutate the old
checkout in place.

1. From the old checkout, record the old stack's fully resolved Compose config
   using its actual Compose files and env, plus volume names, image tags, `.env`,
   and Alembic revision. Do not use the new Bundle's `scripts/compose.sh` for this
   inventory.
2. Create a final logical database backup and a separate backup of the old
   `app-data` volume.
3. Stop old write-producing services. Do not copy a mounted database filesystem
   while PostgreSQL is running.
4. Copy the stopped `app-data` contents into the new `DATA_ROOT/app`. Copy compiled
   dictionary artifacts, including root `registry.json`, into
   `DATA_ROOT/dictionary-artifacts`. Do not migrate `podcast-cache`; it is
   reproducible.
5. Initialize the new bind-mounted PostgreSQL directory, restore the logical
   backup, then run the new `deploy.sh` so it backs up and migrates the restored
   database.
6. Verify login, content counts, one existing download, dictionary state, podcast
   Range playback, and `scripts/health-check.sh` before retiring the old stack.
7. Keep the old volumes and checkout read-only until the rollback window closes;
   then remove source from the server through an explicit operator action.

If copying the legacy app volume with a helper container, mount the source
read-only and perform the copy only while the old app is stopped. Always inspect
the resolved source volume and absolute destination before running the command.

## Verification Gates

Static and contract checks:

```powershell
./.venv/Scripts/python.exe -m pytest tests/test_self_host_release_bundle.py -q
./.venv/Scripts/python.exe -m pytest tests/test_dictionary_microservice_app.py tests/test_dictionary_microservice_routes.py tests/test_dictionary_source_api.py -q
docker compose --env-file deploy/self-host/.env.example -f deploy/self-host/compose.yml config --quiet
```

Before publishing, also build the real bundle and smoke-test an empty dictionary
root with isolated ports/directories. Recreate containers and verify a sentinel
under app data, the PostgreSQL record, and dictionary artifacts survive. Check
`nginx -V` for `http_slice_module` and `http_auth_request_module`, then run
`nginx -t`. Verify `/assets/` is served from the Gateway with an immutable cache
header, a deep SPA route returns `index.html` with `no-cache`, and `/api/` plus
`/ws/` still reach the App rather than the SPA fallback.
