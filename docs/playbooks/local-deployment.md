---
name: Local Deployment
description: Run LumoraLingo from source for development or install a Self-host Docker Bundle on a local Linux host.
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
pnpm turbo dev --filter=@lumoralingo/web
pnpm turbo dev --filter=@lumoralingo/backend
```

Keep local application settings in the root `.env`; see
[Environment Configuration](environment-configuration.md).

## Local Docker Installation

For a persistent local or intranet installation, build a source-free Self-host
Bundle and install it on a Linux Docker host. The host does not need the Git
repository or a Docker build context.

```powershell
./scripts/build-self-host-release.ps1 `
  -Version v0.1.0 `
  -Platform linux/amd64 `
  -InitialBaseline
```

Transfer the generated `lumora`, `lumora.sha256`, environment template, Bundle,
and adjacent checksum. On the target host:

```bash
sha256sum --check lumora.sha256
cp lumora.env.example lumora.env
# Configure secrets and absolute protected-data paths in lumora.env.
sudo bash ./lumora install <bundle.tar.gz> --env-file ./lumora.env
sudo lumora status
```

Use `linux/arm64` when the Docker host is ARM64. Build one Bundle per platform;
never run an amd64 archive through emulation as the normal installation path.

## Operations

```bash
sudo lumora update <newer-bundle.tar.gz> --dry-run
sudo lumora update <newer-bundle.tar.gz>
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

- Full Release contract: [Self-host Release](self-host-release.md)
- Offline transfer: [Offline Image Deploy](offline-image-deploy.md)
- Manual recovery: [Self-host Recovery](self-host-recovery.md)
