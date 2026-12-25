## Bundled Backend Slot

macOS and Linux packages copy the selected files into:

- `resources/backend` inside the Electron app directory

Windows installers use the bundled Web UI instead and never include this directory. Explicit development builds can still produce both Windows executables.

Sidecar backend mode (`NOQUITLINGO_DESKTOP_BACKEND_MODE=sidecar`) looks for:

- Windows: `noquitlingo-backend.exe` then `start-backend.cmd`
- macOS/Linux: `noquitlingo-backend` then `start-backend.sh`

Recommended release flow:

1. Run the desktop app's `dist:mac` or `dist:linux` script on the target platform.
2. Packaging runs `pnpm --filter @noquitlingo/desktop build:sidecar:backend` automatically.
3. PyInstaller builds `noquitlingo-backend` and `noquitlingo-dictionary-service` from the two `scripts/desktop_sidecar_*.py` entry points. Both executables have the `.exe` suffix on Windows.

The sidecar build includes `app/` runtime and `apps/web/dist` so packaged desktop can load `http://127.0.0.1:8000` out of the box.

`start-backend.cmd` and `start-backend.sh` remain fallback launchers for custom commands.
