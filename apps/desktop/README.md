# NCE Desktop

Electron desktop shell for the existing web app.

## Dev

```bash
pnpm dev:desktop
```

This command starts:

- backend (`@nce/backend`) on `http://127.0.0.1:8000`
- web (`@nce/web`) on `http://127.0.0.1:5173`
- desktop shell (`@nce/desktop`)

## Environment Variables

- `NCE_DESKTOP_WEB_URL`: override URL loaded by desktop app
- `NCE_DESKTOP_OPEN_DEVTOOLS=true`: open devtools automatically in development

## Build

```bash
pnpm build:desktop
```

This builds Electron main/preload bundles under `apps/desktop/out`.
