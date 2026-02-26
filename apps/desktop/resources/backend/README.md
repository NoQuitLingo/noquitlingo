## Bundled Backend Slot

This directory is copied into packaged desktop builds as:

- `resources/backend` inside the Electron app directory

Production sidecar backend mode (`NCE_DESKTOP_BACKEND_MODE=sidecar`) looks for:

- Windows: `nce-backend.exe` then `start-backend.cmd`
- macOS/Linux: `nce-backend` then `start-backend.sh`

Recommended release flow:

1. Run desktop package command (`pnpm dist:desktop:win` or desktop app `dist:*` scripts).
2. Packaging runs `pnpm --filter @nce/desktop build:sidecar:backend` automatically.
3. Build script compiles `scripts/desktop_sidecar_backend.py` with PyInstaller and writes:
   - Windows: `nce-backend.exe`
   - macOS/Linux: `nce-backend`

The sidecar build includes `app/` runtime and `apps/web/dist` so packaged desktop can load `http://127.0.0.1:8000` out of the box.

`start-backend.cmd` and `start-backend.sh` remain fallback launchers for custom commands.
