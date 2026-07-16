---
name: Self-host Release
description: Build, validate, transfer, install, update, roll back, restore, or operate the source-free Self-host Release Bundle.
---

# Self-host Release

## Contract

Self-host v2 targets one Linux Docker Compose host with bundled PostgreSQL.
Release Bundles are source-free and platform-specific for `linux/amd64` and
`linux/arm64`. The server needs Bash, Docker Engine, Docker Compose v2, `tar`,
`gzip`, `sha256sum`, `realpath`, and `flock`; HTTPS URL installs also need
`curl`.

The authoritative runtime template is `deploy/self-host/`. The operator guide
shipped in every Bundle is `deploy/self-host/README.md`. Manual failure recovery
is in [Self-host Recovery](self-host-recovery.md).

The stable runtime layout is:

```text
/opt/lumoralingo/
  current -> releases/<version>
  previous -> releases/<version>
  releases/<version>/
  shared/
    .env
    runtime.env
    compose.override.yml
    maintenance/enabled
    data/{app,postgres,resources,dictionary-artifacts,tls,acme}/
    cache/podcast/
    backups/
```

`shared/.env` and protected files are user-owned. `shared/runtime.env` is
CLI-owned and stores only the active PostgreSQL image. Lifecycle code must not
source the user environment, rewrite it after install, delete volumes, or run
global Docker prune.

## Build

Formal builds require a clean Git worktree, exact SemVer with `v`, one Alembic
head, and either the latest Release manifest or an explicit first baseline.

First formal Release:

```powershell
./scripts/build-self-host-release.ps1 `
  -Version v0.2.0 `
  -Platform linux/amd64 `
  -InitialBaseline
```

Later Release:

```powershell
./scripts/build-self-host-release.ps1 `
  -Version v0.3.0 `
  -Platform linux/amd64 `
  -PreviousManifest dist/self-host/lumoralingo-self-host-v0.2.0-linux-amd64/release-manifest.json
```

Build each platform separately. If Alembic head changed since the previous
manifest, the builder runs a real PostgreSQL upgrade/downgrade/upgrade gate.
Official images never include local CPU OCR dependencies.

`-AllowDirty` and `-Force` are for local development candidates only. Never
distribute a rebuilt version number.

Published assets are:

```text
lumora
lumora.sha256
lumora.env.example
lumoralingo-self-host-<version>-linux-amd64.tar.gz
lumoralingo-self-host-<version>-linux-amd64.tar.gz.sha256
lumoralingo-self-host-<version>-linux-arm64.tar.gz
lumoralingo-self-host-<version>-linux-arm64.tar.gz.sha256
```

The Bundle carries App, Gateway, and digest-pinned PostgreSQL images. App and
Gateway tags include Release and architecture. The PostgreSQL tag is independent
of the App Release so App rollback never downgrades the database engine.

## Verification

Fast contract checks:

```powershell
uv run pytest tests/test_self_host_metadata_cli.py tests/test_self_host_release_builder.py tests/test_self_host_release_bundle.py tests/test_self_host_rollback_script.py tests/test_self_host_lifecycle_lock.py -q
uv run ruff check scripts/self_host_metadata.py scripts/self_host_migration_gate.py tests/test_self_host_metadata_cli.py tests/test_self_host_release_builder.py tests/test_self_host_release_bundle.py tests/test_self_host_rollback_script.py tests/test_self_host_lifecycle_lock.py
docker run --rm -v "${PWD}:/mnt:ro" -w /mnt koalaman/shellcheck:stable deploy/self-host/lumora deploy/self-host/scripts/backup.sh deploy/self-host/gateway/entrypoint.sh scripts/self_host_bundle_smoke.sh
```

Run Linux lifecycle tests on Linux because Windows skips them:

```bash
uv run pytest tests/test_self_host_rollback_script.py tests/test_self_host_lifecycle_lock.py -q
```

Full amd64 lifecycle and HTTPS smoke:

```powershell
./scripts/test-self-host-bundle.ps1 `
  -BundlePath dist/self-host/lumoralingo-self-host-v0.2.0-linux-amd64.tar.gz `
  -UpdateBundlePath dist/self-host/lumoralingo-self-host-v0.3.0-linux-amd64.tar.gz `
  -Platform linux/amd64
```

The lifecycle smoke proves install, valid JSON status, maintenance 503, verified
backup, forward-only update, previous rollback, exact-Release in-place restore,
database restoration, protected-path sentinels, user configuration preservation,
and temporary self-signed HTTPS with HTTP redirect.

Arm64 fresh-install smoke under Docker Desktop QEMU or a native ARM host:

```powershell
./scripts/test-self-host-bundle.ps1 `
  -BundlePath dist/self-host/lumoralingo-self-host-v0.3.0-linux-arm64.tar.gz `
  -Platform linux/arm64
```

The arm64 smoke must start PostgreSQL, App, dictionary-service, and Gateway. Do
not replace it with image inspection because architecture-specific Python,
Calibre, 7-Zip, and system binaries must execute.

## Operations

First install:

```bash
sha256sum --check lumora.sha256
cp lumora.env.example lumora.env
sudo bash ./lumora install <bundle.tar.gz> --env-file ./lumora.env
```

Normal lifecycle:

```bash
sudo lumora update <newer-bundle.tar.gz> --dry-run
sudo lumora update <newer-bundle.tar.gz>
sudo lumora rollback --dry-run
sudo lumora rollback
sudo lumora backup
sudo lumora restore <backup.sql.gz> [--bundle <matching-bundle.tar.gz>]
sudo lumora status [--json]
sudo lumora cleanup
```

Use `lumora compose` for every manual Compose action. It always includes the
selected Release, `shared/.env`, Release bootstrap, `runtime.env`, optional HTTPS
overlay, and `shared/compose.override.yml`.

Mutating lifecycle commands and `lumora compose` hold an exclusive host lock.
A concurrent invocation fails before touching runtime state; `lumora status`
remains available for observation.

Update only accepts a greater SemVer. It verifies current revision, target
metadata, images, Compose, platform, same PostgreSQL major, and non-decreasing
PostgreSQL server version before entering maintenance. It then stops writers,
creates a verified safety backup, selects target/current and source/previous,
runs exact Alembic upgrade, and disables maintenance only after health passes.

Rollback has no target argument. It creates a verified backup and uses the
current App image to downgrade to the previous Release revision before swapping
the symlinks. Downgrade may discard newer data. PostgreSQL remains at the active
same-major image.

Restore validates the SQL.gz manifest and exact Release, creates a safety backup,
recreates the canonical database, imports with `ON_ERROR_STOP`, selects the
backup Release, and verifies its revision and health. Cross-major restore is
refused.

## Health And Maintenance

A successful lifecycle command verifies:

- App and Gateway image IDs against Release metadata;
- PostgreSQL readiness and supported major;
- observed Alembic revision against the selected Release;
- App database readiness and dictionary-service reachability;
- Gateway `nginx -t`;
- configured HTTP or HTTPS `/health`;
- the built Web root.

`shared/maintenance/enabled` is mounted into Gateway. During maintenance public
traffic receives HTTP 503 with `Retry-After`. The directory must be traversable
by the Nginx worker (`0755`) and the marker readable (`0644`). A failed database
operation deliberately leaves it enabled.

## Protected Data

| Data                   | Default path                       | Lifecycle rule                       |
| ---------------------- | ---------------------------------- | ------------------------------------ |
| User config            | `shared/.env`                      | written once by install              |
| Runtime PostgreSQL ref | `shared/runtime.env`               | atomically CLI-managed               |
| Compose override       | `shared/compose.override.yml`      | always preserved and merged          |
| App files              | `shared/data/app`                  | never deleted or rolled back         |
| PostgreSQL files       | `shared/data/postgres`             | PostgreSQL and explicit restore only |
| Resources              | `shared/data/resources`            | read-only mount                      |
| Dictionaries           | `shared/data/dictionary-artifacts` | read-only mount                      |
| TLS                    | configured `TLS_CERTS_PATH`        | read-only mount                      |
| ACME challenges        | `<DATA_ROOT>/acme`                 | disposable HTTP-01 webroot           |
| Podcast cache          | `shared/cache/podcast`             | preserved but disposable             |
| SQL backups            | `shared/backups`                   | pair-based retention only            |

SQL backup does not include filesystem data. Operators need host-level backups
for App uploads/downloads, dictionaries, resources, TLS, config, and SQL backup
files. Database rollback or restore can leave unreferenced files or references to
files that no longer exist.

## HTTPS

`USE_HTTPS=true` adds `compose.https.yml`. Gateway owns TLS termination and HTTP
redirect; App remains HTTP-only on the private network. Mount the full Let's
Encrypt tree rather than individual `live/` symlinks:

```env
USE_HTTPS=true
HTTPS_SERVER_NAME=learn.example.com
TLS_CERTS_PATH=/etc/letsencrypt
TLS_CERTIFICATE_FILE=live/learn.example.com/fullchain.pem
TLS_PRIVATE_KEY_FILE=live/learn.example.com/privkey.pem
```

After renewal:

```bash
sudo lumora compose exec -T gateway nginx -t
sudo lumora compose exec -T gateway nginx -s reload
sudo lumora status
```

### Public IP Certificates

`server_name` does not establish HTTPS by itself. Direct IPv4 HTTPS also needs
a published 443 port and a trusted certificate whose subject alternative name
contains the IPv4 address. A self-signed certificate may work after a browser
exception but Android and Java clients reject it with `Trust anchor for
certification path not found`.

Let's Encrypt IP certificates require Certbot 5.4 or newer and the `shortlived`
profile. They are valid for about six days, so automatic renewal is mandatory.
The shipped [Self-host operator guide](../../deploy/self-host/README.md#public-ip-certificate)
is the command-level source of truth. Inspect generated Gateway configuration
with `nginx -T` or `/etc/nginx/runtime/servers.conf`; never edit files inside
the container.
