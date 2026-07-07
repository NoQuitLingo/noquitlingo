---
name: Desktop E2E Automation
description: Use when adding or maintaining Electron desktop end-to-end tests that launch the real desktop shell, preload bridge, and optional full Web page flows.
---

# Desktop E2E Automation

Use this SOP when a flow must prove behavior inside the Electron shell, not only in browser Playwright. Browser Web E2E remains responsible for detailed React business behavior; Desktop E2E verifies Electron boot, preload, origin trust, keyboard/input delivery, desktop source tagging, IPC availability, and runtime network boundaries.

## Layering

- `fixture shell E2E`: start a tiny local HTTP fixture and launch real Electron against it. Assert preload/runtime bridge, keyboard delivery, and protocol-level requests. Keep this fast enough for desktop fast gates.
- `full page E2E`: serve the real Web production build from a local HTTP server, mock only backend API routes, then launch real Electron and navigate to the target route. Use this for release/nightly/manual gates when the feature needs a true desktop plus true Web page check.

## Standard Flow

1. Build required runtime artifacts before launch: desktop build for every Electron E2E, and Web build for full-page E2E.
2. Start a local loopback HTTP server on a dynamic port.
3. For fixture tests, return a minimal HTML page that emits the target protocol.
4. For full-page tests, serve `apps/web/dist` statically and fail unexpected `/api/**` routes.
5. Launch Electron with `_electron.launch`, passing `LUMORALINGO_DESKTOP_WEB_URL` to the local server and disabling sidecars unless the test owns them.
6. Wait for a deterministic ready marker before interacting with the window.
7. Assert `window.lumoraDesktop.getRuntimeInfo()` exists and `runtimeInfo.appUrl` matches the configured URL.
8. Seed required desktop settings, local storage, and deterministic browser APIs before navigating to the real route.
9. Drive the user flow through Playwright keyboard/click APIs on the Electron window.
10. Assert the final protocol or IPC side effect, not only visible UI.
11. On failure, print `desktop-main.log` from the temporary user data directory.
12. Always close Electron, close the HTTP server, and remove the temporary user data directory.

## Electron Launch Defaults

Use a temp user data directory per test run and keep desktop external dependencies off by default:

```text
LUMORALINGO_DESKTOP_BACKEND_MODE=off
LUMORALINGO_DESKTOP_AUTO_UPDATE=false
LUMORALINGO_DESKTOP_TRAY=false
LUMORALINGO_DESKTOP_ALLOW_MULTI_INSTANCE=true
LUMORALINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION=true
LUMORALINGO_DESKTOP_USER_DATA_DIR=<temp-dir>
```

Set `LUMORALINGO_DESKTOP_WEB_URL` to the local fixture URL or a wait page on the same origin as the later full-page route. A wait page is useful because it lets the test seed settings and inject init scripts before navigating to the real Web route.

## Mock Server Rules

- Mock `/api/**` explicitly and throw on unexpected API routes.
- Keep fixture payloads small but realistic: stable IDs, session IDs, timestamps, route-specific metadata, and deterministic content.
- For media-dependent flows, install a deterministic `Audio` stub before the real route loads.
- For analytics flows, assert the request body received by the local server, including event name, source, content/session IDs, position, input method, and feature-specific attributes.

## Command Pattern

Fast fixture example:

```powershell
pnpm build && node scripts/<feature>-fixture.e2e.mjs
```

Full-page example:

```powershell
pnpm --filter @lumoralingo/web build && pnpm build && node scripts/<feature>-full-page.e2e.mjs
```

Keep these as separate package scripts so fast gates and release/nightly gates can choose the right layer intentionally.
