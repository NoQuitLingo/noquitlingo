## Bundled Backend Slot

This directory is copied into packaged desktop builds as:

- `resources/backend` inside the Electron app directory

Production sidecar backend mode (`NCE_DESKTOP_BACKEND_MODE=sidecar`) looks for:

- Windows: `nce-backend.exe` then `start-backend.cmd`
- macOS/Linux: `nce-backend` then `start-backend.sh`

Recommended release flow:

1. Build backend runtime executable/script for target OS.
2. Place launcher binary/script in this folder before running `dist`.
3. Ensure launcher keeps backend on `127.0.0.1:8000` or update desktop env vars.

For development this folder can stay as placeholders.
