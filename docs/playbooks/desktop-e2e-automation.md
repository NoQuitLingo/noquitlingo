---
name: Desktop E2E Automation
description: Use when adding or maintaining Electron desktop end-to-end tests that launch the real desktop shell, preload bridge, and optional full Web page flows.
---

# Desktop E2E Automation

Use this SOP when a flow must prove behavior inside the Electron shell, not only in browser Playwright. Browser Web E2E remains responsible for detailed React business behavior; Desktop E2E verifies Electron boot, preload, origin trust, keyboard/input delivery, desktop source tagging, IPC availability, and runtime network boundaries.

## Layering

- `fixture shell E2E`: start a tiny local HTTP fixture and launch real Electron against it. Assert preload/runtime bridge, keyboard delivery, and protocol-level requests. Keep this fast enough for desktop fast gates.
- `full page E2E`: serve the real Web production build from a local HTTP server, mock only backend API routes, then launch real Electron and navigate to the target route. Use this for release/nightly/manual gates when the feature needs a true desktop plus true Web page check.
- `route performance probe`: launch real Electron against a controlled or remote route, then reuse a generic runner for auth injection, request timelines, repeated measurements, reports, and cleanup. Keep feature behavior in a small scenario module.

## Standard Flow

1. Build required runtime artifacts before launch: desktop build for every Electron E2E, and Web build for full-page E2E.
2. Start a local loopback HTTP server on a dynamic port.
3. For fixture tests, return a minimal HTML page that emits the target protocol.
4. For full-page tests, serve `apps/web/dist` statically and fail unexpected `/api/**` routes.
5. Launch Electron with `_electron.launch`, passing `LUMORALINGO_DESKTOP_WEB_URL` to the local server and disabling sidecars unless the test owns them.
6. Wait for a deterministic, route-owned ready marker before interacting with the window. Do not use `networkidle` as a proxy for user-visible completion.
7. Assert `window.lumoraDesktop.getRuntimeInfo()` exists and `runtimeInfo.appUrl` matches the configured URL.
8. Seed required desktop settings, local storage, and deterministic browser APIs before navigating to the real route.
9. Drive the user flow through Playwright keyboard/click APIs on the Electron window.
10. Assert the final protocol or IPC side effect, not only visible UI.
11. On failure, print `desktop-main.log` from the temporary user data directory.
12. Always close Electron, close the HTTP server, and remove the temporary user data directory.

## Electron Launch Defaults

Use a temp user data directory per test run and keep desktop external dependencies off by default. Keep Chromium's sandbox enabled on Windows and macOS. Linux fixture hosts may use `getElectronTestSandboxArgs()` when their test environment requires `--no-sandbox`; never hardcode that switch for every platform. On Windows, passing the switch has reproduced an Electron 43 native `0xC0000005` before Playwright's `firstWindow()`.

```text
LUMORALINGO_DESKTOP_BACKEND_MODE=off
LUMORALINGO_DESKTOP_AUTO_UPDATE=false
LUMORALINGO_DESKTOP_TRAY=false
LUMORALINGO_DESKTOP_ALLOW_MULTI_INSTANCE=true
LUMORALINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION=true
LUMORALINGO_DESKTOP_USER_DATA_DIR=<temp-dir>
LUMORALINGO_DESKTOP_APP_DATA_DIR=<temp-dir>
```

Set both temporary directory variables. Isolating only Electron `userData` does not isolate feature data stored under `app.getPath("appData")`, such as Podcast offline indexes.

Set `LUMORALINGO_DESKTOP_WEB_URL` to the local fixture URL or a wait page on the same origin as the later full-page route. A wait page is useful because it lets the test seed settings and inject init scripts before navigating to the real Web route.

## Mock Server Rules

- Mock `/api/**` explicitly and throw on unexpected API routes.
- Keep fixture payloads small but realistic: stable IDs, session IDs, timestamps, route-specific metadata, and deterministic content.
- For media-dependent flows, install a deterministic `Audio` stub before the real route loads.
- For analytics flows, assert the request body received by the local server, including event name, source, content/session IDs, position, input method, and feature-specific attributes.

## Route Performance Probes

The generic runner is `apps/desktop/scripts/route-performance-probe-lib.mjs`. A scenario owns only feature preparation and measurements:

```js
export default {
  name: "feature-route",
  appUrl: process.env.LL_PERF_APP_URL || "http://127.0.0.1:5173",
  async prepare(context) {
    // Seed storage or validate fixture prerequisites.
  },
  measurements: [
    {
      name: "open-route",
      runs: 3,
      budgetMs: 1500,
      async start(context) {
        await context.page.getByRole("link", { name: "Feature" }).click();
      },
      async waitUntil(context) {
        await context.page.getByTestId("feature-ready").waitFor();
      },
    },
  ],
};
```

The runner owns isolated Electron paths, optional API login, local-storage session installation, request correlation, min/p50/p95/max/average statistics, sanitized JSON reports, optional budgets, and teardown. Request timelines include requests that were already in flight when the measured action began.

Use three automation levels deliberately:

| Level                        | Purpose                                                                    | Policy                                                  |
| ---------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------- |
| Runner unit test             | Redaction, statistics, and request timeline semantics                      | Required in Desktop smoke CI                            |
| Deterministic local scenario | Semantic route readiness and calibrated budget against controlled fixtures | Eligible for a hard CI gate after measuring variance    |
| Real remote scenario         | Production-like account, network, and backend diagnosis                    | On-demand or scheduled report, never a required PR gate |

The Podcast Downloads scenario is `apps/desktop/scripts/podcast-downloads.performance.mjs`. Start the Web app first, then provide diagnostic credentials and the exported desktop Podcast audio map:

```powershell
$env:LL_PERF_APP_URL = "http://127.0.0.1:5173"
$env:LL_PERF_BACKEND_URL = "https://backend.example.com"
$env:LL_PERF_EMAIL = "diagnostic-user@example.com"
$env:LL_PERF_PASSWORD = "<password>"
$env:LL_PERF_CONTENT_ROOT = "C:\content"
$env:LL_PERF_PODCAST_AUDIO_MAP = "C:\temp\desktop_exported_audio_map_scope.json"
$env:LL_PERF_EXPECTED_DOWNLOADS = "7"
pnpm --filter @lumoralingo/desktop diagnose:podcast-downloads
```

The scenario measures cold direct loading plus Library to Downloads navigation and waits for the expected offline episode count. Every audio-map path must stay under `LL_PERF_CONTENT_ROOT`. It is diagnostic by default. Set `LL_PERF_ENFORCE_BUDGET=true` only with a controlled backend and calibrated `LL_PERF_BUDGET_MS`. Reports default to the system temporary directory; set `LL_PERF_OUTPUT` when a stable path is needed.

Never commit credentials, tokens, exported offline indexes, or remote diagnostic reports. Reports redact URL credentials and sensitive query parameters, but scenario metadata must also avoid account-specific values.

## Command Pattern

Fast fixture example:

```powershell
pnpm build && node scripts/<feature>-fixture.e2e.mjs
```

Full-page example:

```powershell
pnpm --filter @lumoralingo/web build && pnpm build && node scripts/<feature>-full-page.e2e.mjs
```

Performance probe examples:

```powershell
pnpm --filter @lumoralingo/desktop test:route-performance-probe
pnpm --filter @lumoralingo/desktop diagnose:route-performance -- scripts/<scenario>.mjs
```

Keep these as separate package scripts so fast gates and release/nightly gates can choose the right layer intentionally.
