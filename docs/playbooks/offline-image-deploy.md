---
name: offline-image-deploy
description: Deploy to a server without building or pulling application images on that server.
---

# Offline Image Deploy

Use the source-free Self-host Release Bundle. The local builder packages App,
Gateway, and digest-pinned PostgreSQL images with exact runtime files and layered
checksums. The server never receives source or a Docker build context.

See [Self-host Release](self-host-release.md) for the complete build, lifecycle,
verification, ownership, and migration contract.

## Build And Transfer

```powershell
./scripts/build-self-host-release.ps1 `
  -Version v0.2.0 `
  -Platform linux/amd64 `
  -InitialBaseline
```

Transfer the standalone CLI, environment template, Bundle, and adjacent
checksums:

```bash
scp dist/self-host/lumora* \
  dist/self-host/lumoralingo-self-host-v0.2.0-linux-amd64.tar.gz* \
  root@<server-ip>:/root/lumora-release/
```

## Install

```bash
cd /root/lumora-release
sha256sum --check lumora.sha256
cp lumora.env.example lumora.env
# Configure real secrets and absolute protected paths.
sudo bash ./lumora install \
  ./lumoralingo-self-host-v0.2.0-linux-amd64.tar.gz \
  --env-file ./lumora.env
sudo lumora status
```

Install verifies and loads only the images in the Bundle, then starts Compose
with `--no-build`.

## Update And Rollback

```bash
sudo lumora update <newer-bundle.tar.gz> --dry-run
sudo lumora update <newer-bundle.tar.gz>
sudo lumora rollback --dry-run
sudo lumora rollback
```

Do not extract Bundles over `/opt/lumoralingo`, edit immutable Release files, or
manually change image tags. `lumora` manages current/previous Releases, safety
backups, Alembic direction, and the independently active PostgreSQL image.

`deploy/scripts/deploy.sh --no-build` remains a legacy repository-based path
only until the one-time production cutover. Do not use it for a new Self-host
installation or mix its named-volume assumptions with the v2 shared layout.
