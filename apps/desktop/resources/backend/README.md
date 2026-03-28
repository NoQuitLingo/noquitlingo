## Bundled Backend Slot

This directory is copied into packaged desktop builds as:

- `resources/backend` inside the Electron app directory

Production sidecar backend mode (`LUMORALINGO_DESKTOP_BACKEND_MODE=sidecar`) looks for:

- Windows: `lumoralingo-backend.exe` then `start-backend.cmd`
- macOS/Linux: `lumoralingo-backend` then `start-backend.sh`

Recommended release flow:

1. Run desktop package command (`pnpm dist:desktop:win` or desktop app `dist:*` scripts).
2. Packaging runs `pnpm --filter @lumoralingo/desktop build:sidecar:backend` automatically.
3. Build script compiles `scripts/desktop_sidecar_backend.py` with PyInstaller and writes:
   - Windows: `lumoralingo-backend.exe`
   - macOS/Linux: `lumoralingo-backend`

The sidecar build includes `app/` runtime and `apps/web/dist` so packaged desktop can load `http://127.0.0.1:8000` out of the box.

`start-backend.cmd` and `start-backend.sh` remain fallback launchers for custom commands.
