---
name: offline-image-deploy
description: Use when deploying to servers with unstable network by building the app image locally, transferring it over SCP/rsync, loading it on the server, and running compose without server-side builds.
---

# offline-image-deploy

The preferred offline deployment is the source-free Self-host Release Bundle.
Build App and Gateway locally, include the pinned PostgreSQL runtime image, send
one versioned archive, and run the bundled deployment script. See
`docs/playbooks/self-host-release.md` for ownership, migration, and rollback
contracts.

## Local Build

```powershell
./scripts/build-self-host-release.ps1 -Version 2026.07.14.1
```

Transfer the generated archive:

```bash
scp dist/self-host/lumoralingo-self-host-2026.07.14.1.tar.gz \
  root@<server-ip>:/opt/lumoralingo/releases/
```

## Server Install

```bash
mkdir -p /opt/lumoralingo
tar -xzf /opt/lumoralingo/releases/lumoralingo-self-host-2026.07.14.1.tar.gz \
  --strip-components=1 -C /opt/lumoralingo
cd /opt/lumoralingo
cp .env.example .env
# configure secrets and stable persistent paths
bash scripts/deploy.sh
```

The script verifies `SHA256SUMS`, runs `docker load`, applies migrations, and
starts Compose with `--no-build`. The server never receives a Docker build
context or repository checkout.

## Verification

```bash
bash scripts/health-check.sh
docker compose --env-file .env -f compose.yml config --images
docker compose --env-file .env -f compose.yml ps
```

## Rollback

Keep prior bundles and loaded version tags. Change `RELEASE_VERSION` to a
compatible prior tag and run `docker compose ... up -d --no-build`. Image
rollback does not reverse database migrations; use the pre-migration backup when
schema compatibility is not guaranteed.

## Legacy Path

`deploy/scripts/deploy.sh --no-build` remains available only for installations
that still run from a server-side repository checkout. Do not use that path for
new Self-host installs, and do not mix its named-volume assumptions with the
visible Self-host data directories.
