---
name: Local Deployment
description: Run NoQuitLingo from source for development or install the manifest-driven single-host Docker runtime.
---

# Local Deployment

## Source Development

Use the repository development commands when changing code:

```powershell
pnpm install
uv sync
./scripts/dev.ps1
```

Or start individual Turbo packages:

```bash
pnpm turbo dev --filter=@noquitlingo/web
pnpm turbo dev --filter=@noquitlingo/backend
```

Keep local application settings in the root `.env`; see
[Environment Configuration](environment-configuration.md).

## Local Docker Installation

For a persistent local or intranet installation, build App/Gateway images and a
small Release descriptor. The Linux host does not need the Git repository or a
Docker build context.

```powershell
./scripts/build-self-host-release.ps1 `
  -Version v0.1.0 `
  -Platform linux/amd64 `
  -InitialBaseline
```

Install the host Runtime, then transfer the generated manifest, bootstrap, and
single App/Gateway image archive. On the target host:

```bash
sudo bash ./deploy/self-host/install-runtime.sh ./deploy/self-host
cp ./deploy/self-host/.env.example lumora.env
# Configure secrets and absolute protected-data paths in lumora.env.
sudo lumora install <release-manifest.json> \
  --image-archive <images.tar.gz> \
  --env-file ./lumora.env
sudo lumora status
```

Use `linux/arm64` when the Docker host is ARM64. Build images per platform;
never use emulation as the normal installation path.

## Operations

```bash
sudo lumora update <release-manifest.json> --image-archive <images.tar.gz>
sudo lumora backup
sudo lumora rollback --dry-run
sudo lumora status --json
```

Use `sudo lumora compose` for manual Compose inspection and execution so the
selected Release, user configuration, PostgreSQL runtime image, HTTPS overlay,
and operator override remain consistent.

## Collocation Cache

After a collocation prompt or schema change, inspect and clear persisted results
inside the selected App container, then restart the backend:

```bash
sudo lumora compose exec -T app \
  python scripts/clear_collocation_cache.py --dry-run
sudo lumora compose exec -T app \
  python scripts/clear_collocation_cache.py --yes
sudo lumora compose restart app
sudo lumora status
```

Run cache regeneration during a low-traffic window.

## References

- Full Release contract: [Single-host Deployment](self-host-release.md)
- Offline transfer: [Offline Image Deploy](offline-image-deploy.md)
- Manual recovery: [Self-host Recovery](self-host-recovery.md)
