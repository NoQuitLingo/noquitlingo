# Local-first — executed Desktop and integration qualification

## Verdict

**Scoped Desktop checks pass; the complete change range is NOT release-qualified.**
The user authorized Desktop E2E/integration execution and fixes after the prior
[source-only delivery](2026-10-04-local-first-final-report.md). This report supersedes
that report's execution-ban/status statements, not its historical delivery record.

- Checkout: `C:/work/lumoralingo-local-first`, branch `feat/product-local-first`.
- Baseline HEAD: `5c445c5e3695dbd3e20ebbdc39f9b4997e7c492f`; qualification fixes are included in the local commit containing this report.
- The user explicitly requested that local commit after receiving the red-suite results. Committing is not release qualification.
- The original checkout and paired Worker source were not changed.
- No push, PR, merge, production deployment, or personal-database migration.
- All validation agents finished; full results were consumed. No test was silently
  skipped/quarantined to obtain green results, and no global timeout was widened.

## Executed results

Counts are per run, not additive unique coverage.

| Check                                            | Result                                                                           | Evidence / scope                                                                                                                                           |
| ------------------------------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm test:desktop:smoke`                        | **PASS**, exit 0, 25.9s                                                          | Real Electron/preload/SQLite/IPC smoke; pointer suite 9/9                                                                                                  |
| `pnpm test:desktop:e2e`                          | **PASS**, exit 0, 30.4s                                                          | Shell runtime and Context Inspector                                                                                                                        |
| Desktop production-renderer cache E2E, prepared  | **PASS**, exit 0, 132.5s                                                         | Seven observations; denial withdrawal, no 3s request loop, explicit Retry readmission                                                                      |
| Desktop production-renderer cache E2E, natural   | **PASS**, exit 0, 76.6s                                                          | Seven observations; ordinary 5s population opportunity, abrupt process kill, same-account restart                                                          |
| Actual FastAPI + Electron Library hub diagnostic | **PASS**, exit 0, 27.384s                                                        | Public registration/login/subscription, RSS book visible, default public category links, active navigation, backend HTTP 200; no unhandled renderer errors |
| Desktop, Shared, API typechecks                  | **PASS**, exit 0                                                                 | Strictness retained                                                                                                                                        |
| Complete API suite                               | **PASS**, 236 tests / 25 files                                                   | Optional request-options fixture expectations corrected                                                                                                    |
| Focused durable local-data suite                 | **PASS**, 311 tests / 17 files                                                   | SQLite/IndexedDB domain contracts; not full-suite stress qualification                                                                                     |
| Home UI read model                               | **PASS**, 14 tests                                                               | Real local SQLite, admission/denial/revalidation/Retry and account epochs                                                                                  |
| Retained PDF cache bridge + chapter delivery     | **PASS**, 191 tests                                                              | Exact manifest key and v3 fixture corrections                                                                                                              |
| `pnpm local-data:check`                          | **PASS**, 27 regression tests                                                    | 114 consumer/helper files; 19 feature registrations; finite seams retained                                                                                 |
| Seven backend local regression modules           | **PASS**, 70 tests, 21.630s                                                      | PDF history/migration/atomic replay, records, learning, Clips, lists, retained projections                                                                 |
| Two EPUB integration modules                     | **PASS**, 82 tests; 78 skipped, 106.179s                                         | SQLite/local/fake-S3 matrix; PostgreSQL variants not opted in                                                                                              |
| Actual PostgreSQL Reading/Clip contract modules  | **PASS**, 13 tests, no skips, 25.773s                                            | Owned `postgres:17-alpine`, isolated schemas, independent connections; container/volume removed                                                            |
| **Complete Shared suite**                        | **FAIL**, 2,387 passed, **61 failed** across 19 files; **1 unhandled rejection** | 37.17s; full failing-node inventory retained                                                                                                               |
| **Complete integration marker layer**            | **FAIL**, 2,607 passed, **34 failed**, 2,239 skipped                             | Four workers, 1,633.084s; completed, not timed out                                                                                                         |
| Maintained real-backend Home + Library journey   | **NOT QUALIFIED**                                                                | Initial attempt failed on empty Home rails; existing runner also assumes obsolete default navigation/Beta availability                                     |

All Desktop gate commands used `LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION=false`.
Prepared and natural cache runs used **61,100ms real elapsed aging**, actual
production Web bundles, Electron and main-process business SQLite. Both reported
zero renderer errors and unexpected API routes. Their HTTP APIs are fixtures:
they are not real-backend/offline-packaged-shell proofs.

## Fixes made during qualification

1. **Home denial/recovery:** confirmed 403/404/410 writes a durable resource-local
   restriction without deleting historical data. Query cannot keep displaying a
   previously admitted value after restriction. Only a successful, validated,
   explicit acquisition removes the restriction; ordinary revalidation cannot
   bypass it. Credential/transport/5xx failures preserve admitted metadata.
   Real close/reopen, invalid replacement and A→B→A regression cases pass.
2. **Credential expiry:** token removal supports synchronous `TokenStorage`
   implementations, rather than calling `.catch()` on `void`. Existing generation
   fences and separate local admission remain intact.
3. **IndexedDB point reads:** bounded unique scoped primary-key gets replace
   collection scans for exact-ID queries. Parent/search filters, keyset ordering,
   exclusive continuation, account isolation and empty-ID behavior are covered.
   This does **not** resolve the remaining full-suite preparation timeout.
4. **Type safety:** explicit domain generics, narrowed stored JSON, optional
   signals/cursors and discriminated playback context fix compilation without
   disabling checks. Repository-pinned formatting stayed in the edited scope.
5. **Test composition/fixtures:** Home observes its real local owner rather than
   obsolete screen-cache state. Desktop persistence probes follow actual business
   SQLite records/checkpoints. Known favorites/playlists requests have explicit
   fixture routes; unknown APIs still fail. Retention ETags, PDF empty-parameter
   keys, v3 negotiation and allowed schedule status are corrected. Request
   savepoints preserve fixture seeds during rollback; atomicity assertions remain.
6. **Boundary guard:** type-only fetch signatures no longer look like runtime
   network access. A negative test confirms a type assertion cannot conceal a
   runtime global fetch. No new directory/owner exemption was introduced.
7. **Live runner hygiene:** diagnostic account email/password are not inherited
   by Vite or Electron. Authentication remains owned by the runner.

## Commit-time gate feedback

The normal commit hook was attempted twice. The first stopped at staged
formatting in `localData/features/library.ts`; scoped pinned Prettier corrected
that formatting-only difference. The second passed seven gates: staged
formatting, Python Ruff format/lint, Desktop typecheck, filesystem IPC, renderer
polish and IPC security. Its `pnpm test:ci` gate then failed at the i18n
product-copy guard for `packages/shared/src/localData/features/statistics.ts:146`
(`a.date.localeCompare(b.date)`). The complete Web/Mobile checks and the planned
bootstrap E2E did not finish; this is not a successful full frontend gate.

The user explicitly selected **Commit with bypass** after that failure. The local
commit uses a one-command `core.hooksPath` override; configured hooks are not
changed. This bypass is recorded, not a passing gate or a test quarantine. The
i18n violation was not changed as part of this commit and remains a blocker.
Evidence: `.local/desktop-qualification/commit-format-initial.log` and
`commit-hook-blocked.log`.

## Actual-backend evidence and limitations

The usual backend at `http://127.0.0.1:8000` was not listening. Instead, an owned
actual FastAPI app used fresh isolated SQLite/content/home directories and a
synthetic account. Provider/database environment was sanitized and dotenv loading
was disabled. Public auth, feed preview/subscription validation, persistence and
all API responses stayed production code. Only upstream RSS document transport
was controlled; the maintained fixture's ASR substitution was unused.

The focused diagnostic exercised the real Electron renderer's audiobook library
and Books/Audiobooks navigation against that server. Default Comics is opt-in
Beta; Podcasts is a separate top-level destination, not a Library category.
This was a **separate, explicitly scoped diagnostic**, not a green replacement for
the maintained four-domain Home journey. Original failed attempts were preserved.

The RSS-only account had one visible audiobook but zero counts in the Home source
summary, so no-history Home hid empty rails. Investigate the intended RSS/Home
projection and provide correctly populated fixtures before qualifying Home entry.
The maintained live runner must also be reconciled with current public/Beta IA.
Personal account state was untouched. Owned servers exited cleanly, both loopback
listeners closed, and successful Electron profiles were removed. Failed synthetic
cache profiles/logs were retained as diagnostic evidence, not reused as green runs.

The Python fixture uses SQLite 3.50.4 with DELETE journaling because it lacks the
WAL-reset fix; it is **not a Desktop release interpreter qualification**. Real
Electron SQLite checks used the installed Electron runtime's SQLite owner.

## Remaining blockers / next order

1. **Shared full gate — 61 failures + unhandled rejection.** Migrate missing local
   runtime test compositions, then independently resolve Comic/PDF restoration,
   identity/request/lookup/activity assertions, media 304/repair/cancellation and
   IndexedDB preparation under full-suite load. Do not assume every failure is
   an obsolete fixture. The unhandled media cancellation assertion expects
   `obsolete` but receives `delivery-terminal`.
2. **Backend full integration — 34 failures.** Thirty still expect old `no-store`
   on eligible retained content; two expect an unencoded PDF revision in cover
   URLs. Two metadata/cover validation loops expect 422 but receive 200 and need
   case-level diagnosis before attribution. Some assertions are stale, but the
   complete suite is red. Preserve error/control `no-store` and authority checks.
3. **Real-backend Home qualification.** Establish appropriate inventory and
   supported public/Beta entry paths; investigate the observed RSS-only summary
   gap. Repeat the maintained journey without substituting the hub diagnostic.
4. **Release-level boundaries still unrun:** full backend fast gate; Web/Mobile
   gates; paired Worker tests; packaged Desktop Remote/Local-Only and sidecar
   lifecycle; populated Local-Only revision-26 upgrade; latest-production-backup
   migration rehearsal; rebuilt non-debuggable Mobile; PDF shell/full/Range bytes;
   complete domain/offline and real writer→backend→other-client journeys.
5. **Commit hook / full frontend gate:** resolve the date comparator's i18n guard
   violation and rerun `pnpm test:ci` plus the planned bootstrap E2E. The approved
   one-time local-commit bypass does not resolve this failure.

Original plan acceptance boxes remain open for these boundaries. No release,
whole-product completion, or cross-platform parity claim follows from this run.

## Reproduction and evidence

Key maintained commands used (Git Bash, from the task checkout):

```bash
cd /e/github/lumoralingo-local-first
export LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION=false
pnpm test:desktop:smoke
pnpm test:desktop:e2e
pnpm --filter @lumoralingo/desktop test:e2e:cache
pnpm --filter @lumoralingo/desktop exec node scripts/client-cache-first-paint.e2e.mjs
pnpm --filter @lumoralingo/desktop typecheck
pnpm --filter @lumoralingo/api test
pnpm --filter @lumoralingo/api typecheck
pnpm --filter @lumoralingo/shared typecheck
pnpm local-data:check
# These two complete checks remain red:
pnpm --filter @lumoralingo/shared test
uv run --no-sync pytest tests/integration -n 4 --dist=loadfile \
  -m "integration and not external and not manual" \
  -o "addopts=-vv --tb=short -ra" \
  --junitxml=.local/desktop-qualification/backend-integration-xdist-final.xml
```

The owned live hub diagnostic used an ignored controller/fixture, not a new
maintained full-journey gate. Its exact invocation and cleanup metadata are in the
local evidence. Reproducing actual PostgreSQL tests requires the recorded owned
container/schema setup; default SQLite selection is not equivalent coverage.

Local-only logs, JUnit, exact commands, exits and timings:
`C:/work/lumoralingo-local-first/.local/desktop-qualification/`.
No raw logs, credentials, synthetic databases or test profiles are tracked.

Important evidence files:

- `desktop-smoke-final.log`, `desktop-e2e-final.log`, matching metadata JSON.
- `desktop-cache-prepared-final-retry.json`, `desktop-cache-natural-final.json`.
- `desktop-live-owned-hub-result.json` and its owned fixture's `desktop.log`.
- `api-test-final-fixed.log`, `local-data-check-final-fixed.log`.
- `commit-format-initial.log`, `commit-hook-blocked.log`.
- `shared-tests-final-recheck.log`, `shared-tests-final-recheck-failures.md`.
- `backend-local-regressions-final.xml`, `backend-epub-modules-final.xml`.
- `backend-postgres.xml`, `backend-postgres-result.json`, cleanup metadata.
- `backend-integration-xdist-final.xml`, `backend-integration-xdist-final-failures.json`.

The initial serial integration attempt timed out at 1,800s and had only provisional
progress counts. It was not reported as a completed gate; the later four-worker
run above supplies final results. All initial failures were retained alongside
retests. Smoke console-log replay encountered a GBK encoding error after the
actual command had exited 0 and saved evidence; no test result was overridden.

The session self-evolution audit is complete. Reusable findings are represented
in the point-read and AST regression sources; no duplicate local guidance or
new tracked playbook policy was added.
