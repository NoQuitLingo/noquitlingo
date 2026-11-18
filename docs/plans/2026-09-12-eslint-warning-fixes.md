# ESLint warning fixes — 2026-09-12

## Result

Baseline: `6bd1c5ed` (the warning inventory was unchanged from `32b835df`).

**Three reproduced problems fixed; ten regression/countercheck cases added;
42 warnings removed without suppressions.** No features, persisted data, account
routing, API schemas, dependency versions, lint rules, or test gates were removed
or changed to make checks pass.

| Web lint category       |  Before |  After | Removed |
| ----------------------- | ------: | -----: | ------: |
| Hooks                   |      50 |     24 |      26 |
| Fast Refresh boundaries |      42 |     42 |       0 |
| Explicit `any`          |      21 |      5 |      16 |
| **Total warnings**      | **113** | **71** |  **42** |
| Errors                  |       0 |      0 |       — |

Both inventories cover 877 Web files with caching disabled. Warning counts are
not bug counts: most changes below clarify dependencies or test types.

## Reproduced problems and bounded fixes

### Settings dispatcher freshness

`apps/web/src/context/GlobalContext.tsx`

A replaced synced-preference action was ignored until settings changed, because
the context memo captured an old `updateSetting`. The new regression failed on
the original implementation: the first write still called the old dispatcher.

`updateSetting` now depends on the individual update action and the explanation
locale used for normalization; the context memo includes this callback. It does
not depend on the freshly allocated whole synced-preferences object.

Tests cover action replacement with unchanged settings, account replacement, and
normalization against the latest explanation locale. Existing tests still cover
local-only backend settings and English learning-language enforcement. The account
countercheck passed before the fix too; this is **not a demonstrated cross-account
write incident**.

### Dictionary history readiness

`apps/web/src/components/reading/WordInspector.tsx`

When dictionary data changed from null to available without an `isInspecting`
change, history never started loading. The new desired-state regression failed
with zero history requests on the original implementation.

The history effect now depends on a readiness boolean, not the entire streaming
result. Counterchecks verify one request across partial dictionary updates and
rejection of a result from a retired lookup source. Existing loading/logging,
unavailable-dictionary, provenance, and lazy-usage tests still pass.

### Review audio replay on UI language changes

`apps/web/src/views/ReviewQueue.tsx`

With automatic pronunciation enabled, changing only the UI locale replayed the
same English sentence. A real-provider regression observed two play calls instead
of one. Removing the explicit `locale` dependency alone **did not fix it**.

Automatic playback now uses a Web React 19.2 Effect Event to read current feedback
and observation callbacks. The effect's explicit triggers are the review session,
item ID, sentence text, and auto-pronunciation preference. A final ownership audit
added a countercheck for a new session reviewing the same sentence, so suppressing
locale-only playback does not suppress a genuine new review. Explicit playback
remains unchanged.
The activity memo receives its translated title as a direct input.

Tests verify that locale changes update the activity title without replaying
speech, new items still play, the preference still enables/disables automatic
playback, and unmount stops the owned session.

## Corrected triage assumption and risks tested

The original triage inferred stable translation callbacks from our adapter's
`useCallback([i18n])`. Installed **react-i18next 17.0.13** actually returns a
language-scoped i18n wrapper (`useTranslation` / `createI18nWrapper`), so our `t`
and `formatMessage` callbacks change on language switches as well as `formatter`.
The maintained internationalization playbook now records this pitfall.

The Favorites real-provider locale test **already passed before the fix**:
metadata became German without reloading list data, and playback retained the
Favorites entry point with localized attribution. This was not a confirmed stale
formatter bug. Its helper/renderer dependencies are now explicit so correctness
does not depend on indirect callback refreshes. Test Podcast actions and sets use
stable references to avoid manufacturing unrelated invalidation.

## Behavior-preserving cleanup

- Destructure individual actions in `useWordExplainer` and `SourceLibraryView`
  rather than depending on freshly allocated view-model objects.
- Complete translation dependencies in Favorites, Downloads, and Podcast Review
  event callbacks; do not add locale-dependent closures to request effects.
- Remove unused dependency entries from Sentence Study and playlist loaders.
- Capture the owned TTS session in cleanup for Review, Audiobook, and Comic.
  No session replacement or playback ownership contract was changed.
- Remove two obsolete Favorites/Downloads polling closures. Final lint exposed
  redundant dependencies referring to them; a call-site audit found no callers
  (the Downloads ref was only assigned, never invoked). The active desktop-local
  transcription coordinator, progress callbacks, and pending-job resumption are
  retained. No working poller was disabled.
- Remove the dictionary result predicate's unnecessary `any`; its API response
  already supplies the result type.
- Replace all 15 explicit test `any` annotations with bounded bridge/fixture
  contracts, typed mocks, or an explicit legacy-storage boundary. Legacy and
  malformed-input cases remain tested. The PDF mock now resets legacy-renderer
  availability without replacing its mock function with `undefined`.

## Verification

All final checks passed; no test was quarantined, disabled, or given extra
retries/timeouts. Logs and synthetic runtime data are ignored under
`.local/eslint-warning-fixes/` and `.local/upgrade-e2e/`.

| Check                                                   | Result                                                                                                                        |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Focused settings / inspector / favorites / review tests | 56 tests passed, including ten added cases                                                                                    |
| `pnpm test:ci` over the final code                      | 16/16 tasks successful; 12 unchanged dependency/mobile tasks reused valid Turbo cache                                         |
| Uncached Web ESLint                                     | 0 errors, 71 warnings                                                                                                         |
| Web production build                                    | Passed, including PDF worker bundle and PWA precache contracts                                                                |
| Full cold-start browser E2E, retries zero               | 96 passed; 10 existing environment-gated cases skipped in this configuration                                                  |
| Current Activity browser E2E with probe enabled         | 10 passed; one opposite-configuration check skipped                                                                           |
| Desktop smoke                                           | Passed, including SQLite cache and runtime contracts                                                                          |
| Desktop runtime / Context Inspector E2E                 | Passed                                                                                                                        |
| Desktop Podcast full-player / Review activity           | Passed                                                                                                                        |
| Desktop Podcast clip workflow                           | Passed; local media protocol, zero remote source requests, 4.108-second M4A/AAC clip, review completed                        |
| Isolated real FastAPI + Web integration                 | Registration/login and both EPUB and Podcast clip browser tests passed; final health healthy, database connected, zero errors |
| Scoped Prettier / `git diff --check`                    | Passed                                                                                                                        |

The default browser configuration's skips are eight probe-gated cases and two
live-backend cases; the separate probe and isolated-backend runs exercise those
modes. The probe-enabled run also includes two tests enabled in both modes.

### Commands and scope

```sh
pnpm test:ci
node node_modules/eslint/bin/eslint.js apps/web --no-cache --format json --output-file .local/eslint-warning-fixes/lint-final.json
pnpm --filter @lumoralingo/web build
LUMORALINGO_WEB_E2E_PORT=5189 pnpm --filter @lumoralingo/web test:e2e --retries=0
VITE_ENABLE_CURRENT_ACTIVITY_PROBE=1 LUMORALINGO_WEB_E2E_PORT=5190 pnpm --filter @lumoralingo/web test:e2e e2e/current-activity.spec.ts --retries=0
LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION=false pnpm test:desktop:smoke
LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION=false pnpm test:desktop:e2e
node apps/desktop/scripts/podcast-intensive-full-player.e2e.mjs
node apps/desktop/scripts/podcast-clip-v1.e2e.mjs
```

The cold run used an ignored Playwright config extending the maintained config
with Vite `--force`. The isolated runner was `uv run python
.local/upgrade-e2e/live_runtime.py`: it owned ports 8019/5191, bypassed the developer
`.env`, seeded synthetic SQLite/EPUB/Podcast fixtures, and stopped its backend in
`finally`. No production accounts or databases were used. Owned test ports were
confirmed closed and the generated synthetic runtime databases were removed.

### Limitations and non-failing diagnostics

- Passing these checks reduces regression risk; it does not prove every device,
  provider, or user workflow correct. No production deployment, PostgreSQL
  integration, paid/external-provider call, or physical mobile-device E2E was run.
- Some mock-based browser tests emit proxy connection warnings for unmocked
  background telemetry/session requests when no server is on port 8000. They are
  not live-backend coverage; the isolated integration run is reported separately.
- The isolated backend had three warning diagnostics: dictionary resources absent,
  local SQLite version/journal fallback, and runtime startup diagnostics. Its
  final health reported zero errors. This Python SQLite environment is not a
  packaged-desktop release certification.
- Existing large Web chunks and Node module-type/tooling warnings remain. No build
  warning threshold was raised.

## What remains and why

**71 warnings remain deliberately visible:**

1. **24 Hook diagnostics.** Next work should test Settings import capability/job
   polling and Feed initialization/resume ownership, including slow responses,
   runtime/account retirement and exactly-once playback. Recently Played,
   playlist pruning, and Analytics Apply-versus-draft behavior also need focused
   ownership tests before effect dependencies change. Reader page seeding and
   scroll-mode changes need continuation/navigation regressions. Dashboard refs,
   Unified Player method dependencies and four locale memos remain incremental
   cleanup; do not copy a generation counter's primitive value in cleanup.
2. **42 Fast Refresh diagnostics.** Domain-local helper/export extraction is a
   separate structural cleanup, not a production bug fix. No export/API boundary
   was moved just to reduce the count in this batch.
3. **Five API generic defaults in `api/auth.ts`.** Replacing `any` with `unknown`
   needs a typed caller audit. A global change followed by casts would only hide
   missing API contracts and could obscure real errors.

The earlier complete inventory remains useful for file routing, with its explicit
translation-identity correction. This batch intentionally favors verified fixes
and small cleanups over a warning-free but behavior-changing rewrite.
