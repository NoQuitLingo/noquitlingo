# NCE Desktop

Electron desktop shell for the existing web app.

## Dev

```bash
pnpm dev:desktop
```

This command starts:

- backend (`@nce/backend`) on `http://127.0.0.1:8000`
- web (`@nce/web`) on fixed `http://127.0.0.1:5173` (strict port)
- desktop shell (`@nce/desktop`)

## Environment Variables

- `NCE_DESKTOP_WEB_URL`: override URL loaded by desktop app
- `NCE_DESKTOP_OPEN_DEVTOOLS=true`: open devtools automatically in development
- `NCE_DESKTOP_MANAGED_BACKEND=true`: let Electron start/stop backend process
- `NCE_DESKTOP_BACKEND_CMD`: backend startup command (default: `uv run python -m app.main`)
- `NCE_DESKTOP_BACKEND_HEALTH_URL`: backend readiness probe URL (default: `http://127.0.0.1:8000/api/performance`)

When managed backend mode is enabled, startup logs are written to:

- `%APPDATA%/../Local/<app>/logs/desktop-main.log` (Windows)

## Build

```bash
pnpm build:desktop
```

This builds Electron main/preload bundles under `apps/desktop/out`.

## Package Installer

```bash
pnpm dist:desktop:win
```

Generated installer artifacts are output to `apps/desktop/release`.
