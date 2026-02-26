# Desktop Development (Electron)

## Overview

Desktop support is implemented as an Electron shell under `apps/desktop`.

- `apps/desktop/src/main/index.ts`: window lifecycle and URL loading
- `apps/desktop/src/preload/index.ts`: secure preload bridge
- `apps/desktop/src/renderer/index.html`: fallback page when web service is unreachable

The desktop app loads:

- development default: `http://127.0.0.1:5173`
- packaged default: `http://127.0.0.1:8000`

## Run Desktop in Dev

```bash
pnpm dev:desktop
```

This starts backend, web, and desktop together.

## Build Desktop

```bash
pnpm build:desktop
```

Build output is generated in `apps/desktop/out`.

## Environment Variables

- `NCE_DESKTOP_WEB_URL`: override web entry URL loaded by Electron
- `NCE_DESKTOP_OPEN_DEVTOOLS=true`: open DevTools automatically in development

## Notes

- Desktop app currently acts as a shell around existing web/backend services.
- If target URL is unavailable at startup, Electron retries and then shows local fallback page.
