# Electron Shell Testing Phase 1.5 Audit

Date: 2026-05-09

Scope: Current desktop runtime smoke/e2e scripts, managed backend environment test, and desktop build workflow.

Purpose: Document what Electron shell coverage exists after Phase 1, identify runtime gaps, and recommend the smallest valuable follow-up tests before adding more desktop coverage.

## Files Reviewed

| file                                                | role                                                                                   |
| --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `apps/desktop/scripts/smoke-test.mjs`               | Launches `electron-vite preview` against a local fixture web server.                   |
| `apps/desktop/scripts/e2e-runtime.mjs`              | Launches built Electron main entry with Playwright Electron and exercises preload IPC. |
| `apps/desktop/scripts/managed-backend-env.test.mjs` | Verifies managed backend content directory environment derivation.                     |
| `.github/workflows/desktop-build.yml`               | Manual desktop build workflow for Windows plus macOS/Linux packaging matrix.           |

## Current Coverage

| area                        | current coverage                                                         | evidence                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Launch path                 | Covered for preview and built main process with a local fixture web URL. | `smoke-test.mjs` starts a fixture HTTP server and runs `pnpm --filter @lumoralingo/desktop preview`; `e2e-runtime.mjs` launches `out/main/index.js`. |
| Web URL loading             | Covered for happy path.                                                  | Smoke asserts output contains `Loading app URL: http://127.0.0.1:4173`; runtime e2e waits for `http://127.0.0.1:4175/`.                              |
| Preload bridge presence     | Covered.                                                                 | Runtime e2e evaluates `window.lumoraDesktop?.getRuntimeInfo()`.                                                                                      |
| Runtime info                | Covered for backend-off mode.                                            | Runtime e2e asserts `runtimeInfo.appUrl` and `runtimeInfo.backendMode === "off"`.                                                                    |
| Settings IPC                | Covered for positive round trip.                                         | Runtime e2e calls `saveSettingsSnapshot` and `getSettingsSnapshot`.                                                                                  |
| Task IPC                    | Covered for positive operations.                                         | Runtime e2e calls `clearTasks`, `upsertTask`, `listTasks`, and `removeTask`.                                                                         |
| File IPC                    | Covered for positive allowed-temp path operations.                       | Runtime e2e calls `getSystemPath("temp")`, `writeTextFile`, `pathExists`, and `deletePath`.                                                          |
| Deep links                  | Covered for app-level `open-url`.                                        | Runtime e2e emits `lumoralingo://player/podcast/123?from=e2e` and asserts renderer navigation.                                                       |
| Clean close                 | Covered.                                                                 | Runtime e2e closes Electron in `finally`; smoke auto-quits through `LUMORALINGO_DESKTOP_SMOKE_TEST_EXIT_AFTER_LOAD_MS`.                              |
| Managed backend content env | Covered narrowly.                                                        | `managed-backend-env.test.mjs` verifies `CONTENT_DOWNLOAD_DIR`, local EPUB, comic, and audiobook paths.                                              |
| Windows CI runtime          | Covered in manual workflow.                                              | `desktop-build.yml` Windows job runs lint, typecheck, build, smoke, e2e, then packages installer.                                                    |
| macOS/Linux packaging       | Covered for build/package only.                                          | `desktop-cross-platform` matrix runs lint, typecheck, build, and package.                                                                            |

## Gaps

| gap                                      | severity | why it matters                                                                                                | current blocker or note                                                                         |
| ---------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Sidecar backend startup readiness        | High     | Packaged desktop defaults to backend `sidecar`, but smoke/e2e force `LUMORALINGO_DESKTOP_BACKEND_MODE=off`.   | No test currently starts a fake or real backend sidecar and waits for health readiness.         |
| Dictionary sidecar readiness             | High     | Packaged desktop starts dictionary sidecar before backend and should use `/readyz`.                           | Tests force backend off and never enable dictionary `managed` or `sidecar` mode.                |
| Startup diagnostics page on boot failure | High     | `index.ts` can show diagnostic UI for missing launcher or timeout, but no test induces and asserts this path. | A deterministic missing-launcher test should avoid long health-probe timeouts.                  |
| CI failure artifacts and logs            | Medium   | Desktop failures currently depend on raw job logs; release artifacts upload only happens after packaging.     | Workflow does not upload desktop main logs, fixture output, or packaged build logs on failure.  |
| Cross-platform runtime coverage          | Medium   | macOS/Linux jobs package but do not smoke launch the runtime shell.                                           | May need platform-specific display/headless handling before enabling.                           |
| Packaged artifact launch                 | Medium   | CI packages installers but does not launch an installed/unpacked packaged app.                                | Electron-builder output may need OS-specific launch commands and signing/notarization handling. |
| Negative IPC/security cases              | Medium   | Positive trusted preload IPC is covered, but origin/frame rejection and disallowed file roots are not.        | Existing runtime e2e could add one or two negative assertions without broad refactor.           |
| Diagnostics export bundle                | Low      | Export IPC exists and includes runtime/log/settings data, but is not covered.                                 | Requires controlling save dialog or extracting archive creation behind a testable helper.       |

## Recommended Follow-Up Tasks

| priority | task                                      | smallest useful shape                                                                                                                                                                                             |
| -------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | Add desktop startup diagnostics e2e.      | Launch built main with `LUMORALINGO_DESKTOP_BACKEND_MODE=sidecar`, dictionary mode `off`, no sidecar command, and assert the diagnostics page shows `Backend launcher missing`.                                   |
| 2        | Add managed dictionary readiness fixture. | Start desktop with dictionary mode `managed`, a tiny Node fixture command, `LUMORALINGO_DESKTOP_DICTIONARY_HEALTH_URL=http://127.0.0.1:<port>/readyz`, backend mode `off`, and assert readiness log/runtime load. |
| 3        | Add managed backend readiness fixture.    | Start desktop with backend mode `managed`, a tiny Node fixture command exposing the configured health URL, and assert app load only after backend health passes.                                                  |
| 4        | Upload desktop failure diagnostics in CI. | Add `actions/upload-artifact` steps with `if: failure()` or `if: always()` for desktop logs and release/build logs.                                                                                               |
| 5        | Add one negative IPC/file assertion.      | In runtime e2e, attempt a disallowed file path operation from trusted renderer and assert rejection/false result.                                                                                                 |
| 6        | Decide macOS/Linux runtime smoke policy.  | Either add runtime smoke to the cross-platform matrix or record exact environment limitations if Electron launch is not reliable.                                                                                 |

## Recommendation

Do not expand desktop runtime tests broadly yet. The next smallest high-value increment is a deterministic diagnostics e2e for missing backend launcher, followed by fake readiness fixtures for dictionary and backend. Those tests target the current packaged-runtime blind spot without requiring real backend/database startup in CI.
