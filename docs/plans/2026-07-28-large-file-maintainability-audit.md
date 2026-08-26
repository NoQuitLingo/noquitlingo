# Large File Maintainability Audit

> Date: 2026-07-28
>
> Audited revision: `05228cb6`
>
> Status: Review complete; implementation pending
>
> Scope: Every Git-tracked file with a physical line count strictly greater than 2,000

## Goal

Review every file in the repository above 2,000 physical lines and identify justified opportunities for decoupling, encapsulation, concern separation, and maintainability improvements.

The goal is not to reduce line counts mechanically. Recommendations must preserve public interfaces, ordering and lifecycle semantics, source identity rules, and existing deep-module boundaries. Generated files, lockfiles, and finite implementation plans are classified separately from hand-written runtime code.

## Executive Summary

The audit found 26 files above the threshold:

- 13 hand-written source files
- 4 test files
- 5 generated artifacts
- 2 lockfiles
- 2 implementation/reference documents

There are no P0 findings. The highest-priority work is:

1. Correct Android Media3 concurrency, lifecycle, and TypeScript bridge-contract drift.
2. Prevent partial Desktop settings writes from replacing unrelated persisted settings.
3. Remove `EpubProvider`'s shared mutable “current book” state and synchronize its module-level caches.
4. Restore a single OpenAPI type-generation chain; the two committed schemas currently differ.
5. Correct visual-page precedence and explicitly reconcile the Comic activity contract before consolidating the duplicated domain.
6. Extract EPUB logical-unit planning without changing unit identity.

The large AudioService and player/reading route files should not be fragmented merely to cross a line-count threshold. Several are composition roots or deep façades whose timing-sensitive state should remain together.

## Method

- Counted physical lines for every Git-tracked file.
- Read all 13 hand-written source files and all 4 large tests to EOF.
- Reviewed direct callers, existing hooks/helpers/components, related playbooks, and existing behavior tests.
- Compared duplicated Web/Mobile implementations and current generated artifacts.
- Filtered out suggestions that would only move lines, introduce shallow wrappers, duplicate existing abstractions, or split timing-sensitive state machines.
- Kept the runtime audit read-only; no runtime source was changed.
- During follow-up validation, regenerated OpenAPI into a temporary directory and ran `uv run pytest tests/test_generated_api_schema_contract.py -q`; no full test suite was run.

## Priority Definitions

- **P0:** Immediate security, corruption, or broad production-failure risk requiring urgent intervention.
- **P1:** Correctness/contract risk or a high-value boundary that should be addressed in the next focused refactor.
- **P2:** Useful incremental maintainability work, to be done after P1 behavior is characterized and protected.

## P0

No P0 findings.

## P1 Findings

### 1. Stabilize the Android Media3 module before physically splitting it

Path:

`apps/mobile/modules/lumora-media3-audio/android/src/main/java/expo/modules/lumoramedia3audio/LumoraMedia3AudioModule.kt`

Evidence:

- A single PCM worker aggregates pending chunk state, but `configure` and `setPcmEnabled` can reset that same state from other threads: lines 2422-2470 and 2566-2680.
- `getStats` calls the bridge directly at lines 148-150, dereferences `currentService` at line 1012, and reads the service's tap at line 1410 without the main-thread enclosure used by other bridge controls. Bridge lifecycle fields are defined at lines 946-952.
- Expo `OnDestroy` unconditionally stops the background Service at lines 189-192 instead of only detaching JS callbacks. Native queue playback is required to continue while React Native JS is suspended and should not be coupled to Expo module teardown.
- Kotlin exports ledger functions at lines 152-162, but the module declaration omits them: `apps/mobile/modules/lumora-media3-audio/src/LumoraMedia3AudioModule.ts:14-47`.
- `startPositionSeconds` exists in the application-side queue type at `apps/mobile/src/features/podcast/media3Audio.ts:69-76`, but is missing from `LumoraMedia3Audio.types.ts:38-45`.

Recommended boundary:

1. Serialize PCM reset/discontinuity control messages through the same worker that owns pending chunk state.
2. Route `getStats` through `runOnMainForResult`.
3. Distinguish callback detachment from explicit `stop/remove`.
4. Make the module `src/` TypeScript declarations the bridge-contract source of truth. Keep optional application calls only where old-APK/new-JS compatibility requires them.
5. After behavior is fixed and tested, move existing top-level units into files without changing their interfaces:
   - Cache: lines 453-550
   - Ledger: lines 552-638
   - SnapshotStore: lines 640-944
   - Bridge: lines 946-1031
   - Service: lines 1033-2287
   - PCM: lines 2290-2758

Required tests:

- Concurrent attach/detach/getStats.
- PCM generation changes cannot combine chunks across generations.
- JS callback detachment allows background queue continuation.
- Explicit remove persists required native progress/terminal facts before stopping playback while preserving the existing JS stop-before-session-end ordering.
- Native export surface and TypeScript declaration consistency.

Do not split apart `startPlayback` and rollback, SnapshotStore seq/ack behavior, terminal-state persistence, or the PCM tap itself.

### 2. Replace full Desktop settings writes with one serialized atomic patch path

Evidence:

- `GlobalContext` constructs only a partial runtime snapshot: `apps/web/src/context/GlobalContext.tsx:136-147`.
- It writes that partial snapshot whenever global settings change: `apps/web/src/context/GlobalContext.tsx:378-390`.
- Desktop normalization and persistence replace the complete stored snapshot: `apps/desktop/src/main/desktopSettings.ts:97-125,153-160`.
- `SettingsPage` separately persists provider and dictionary-artifact settings: `apps/web/src/views/SettingsPage.tsx:1856-1905`.
- An existing central seam can be extended rather than replaced: `apps/web/src/context/DesktopRuntimeContext.tsx:184-200`.

Risk:

A provider or dictionary-artifact setting can be saved successfully, then be erased by a later partial write from `GlobalContext`.

Recommendation:

Add a main-process serialized `patchSettingsSnapshot` operation as the single persistence authority. `DesktopRuntimeContext` may expose that operation to renderer callers, but the read-modify-write queue must remain in the main process so every window and writer observes the latest persisted snapshot.

For each patch:

1. Read or retain the latest committed snapshot inside the serialized main-process queue.
2. Apply a typed merge that preserves unknown top-level keys and merges `providerSettings` by provider domain rather than replacing the entire nested object.
3. Normalize the merged snapshot.
4. Write a temporary file and atomically rename it over the settings file.
5. Apply managed-backend lifecycle changes only after persistence succeeds, preserving current restart ordering.
6. Return the merged snapshot so renderer state can converge on the committed value.

Reserve full replacement for an explicit import/restore operation.

Required tests:

- Runtime-only patches preserve provider and artifact settings.
- One provider-domain patch preserves runtime fields and all other provider domains.
- Concurrent patches serialize without lost updates.
- A failed write leaves the previous settings file readable and unchanged.
- Backend restart ordering remains unchanged.
- Desktop smoke coverage for persisted settings.

### 3. Remove shared mutable “current book” state and synchronize `EpubProvider` caches

Evidence:

- Shared mutable fields are defined at `app/services/content_providers/epub_provider.py:178-183`.
- `_load_epub` replaces them for each book at lines 489-526.
- On a cache miss, `_load_epub` publishes `_current_package` and `_current_filename` at lines 515-517 before article extraction completes at line 520. A parse failure can therefore leave partially committed instance state.
- Module-level caches are defined at lines 53-60. The `TTLCache` has no synchronization, and the catalog caches publish `signature` separately from `entries`/`books` at lines 233-281.
- `EpubProvider` is registered in the global content-service registry: `app/services/content/core/content_service.py:25-30,69`.
- `fetch` executes in a thread pool: `epub_provider.py:2711-2714`. Other request paths also construct providers whose module-level caches remain shared.

Risk:

Concurrent requests for different EPUBs can observe package/articles/report state from the wrong book. Concurrent cache refreshes can also duplicate parsing or publish a catalog signature paired with another refresh's entries.

Recommendation:

Introduce an immutable-by-convention cached load result, for example `{filename, package, articles, parse_report}`, build it entirely in local variables, and publish it only after parsing succeeds. Pass that result locally through each operation so a failed parse cannot alter the last successful state.

Put all module-level EPUB caches behind one synchronization boundary. Publish catalog signature and payload as one snapshot, and use a per-key single-flight or equivalent lock around cache misses to avoid duplicate parses. Cache identity must include the resolved file and mtime. Preserve all current `EpubProvider` public method signatures and compatibility behavior.

Required tests:

- Interleaved parallel reads of two different EPUBs.
- Concurrent cache misses and catalog refreshes cannot cross-pair signatures or payloads.
- Cache TTL/mtime behavior.
- `local-cache/` resolution.
- A failed parse followed by a same-file retry does not take a stale fast path.
- Parse failure and cache fallback semantics.

### 4. Restore one OpenAPI generation chain

Current state:

`packages/api/src/schema.d.ts` and `apps/web/src/types/schema.d.ts` are not byte-identical.

The Web copy includes updated vocabulary lookup fields and `VocabularyLogWriteResponse`; the package copy is stale.

Evidence:

- Web generation command: `apps/web/package.json:23`.
- `packages/api/package.json:6-15` has no corresponding generation command.
- The committed-contract requirement is documented at `docs/playbooks/contextual-lookup.md:109-112`.
- `tests/test_generated_api_schema_contract.py:4-13` checks one selected field in each file but does not verify equality or freshness; it currently passes despite the drift.
- Follow-up generation from the current backend matched the Web copy byte-for-byte, confirming that the package copy is stale.

Recommendation:

Generate once from one exported OpenAPI document, then either copy to both destinations or configure one script to emit both. CI must regenerate from the current backend into a temporary output and compare that canonical result with both committed destinations, or run the generator and require a clean `git diff`. Comparing only the two committed files is insufficient because both could be stale together. Never hand-edit either generated declaration file.

### 5. Correct visual-page precedence, reconcile Comic activity policy, and consolidate the domain

Identical page normalization exists in:

- `apps/web/src/views/comic/ComicReaderView.tsx:141-173`
- `apps/web/src/views/pdf/PdfReaderView.tsx:84-116`
- `apps/web/src/views/pdf/MobilePdfReaderView.tsx:46-76`
- `apps/mobile/src/features/visual-reading/ComicReaderScreen.tsx:275-307`

All four currently prefer compatibility image blocks over `metadata.page_refs`. For the two Comic readers, this conflicts with the protocol's definition of `metadata.page_refs` as primary and blocks as fallback: `docs/playbooks/comic-content-protocol.md:12-13,168-173`.

Additional duplication:

- Web and Mobile `comicReaderState.ts` contain roughly 795 combined lines with duplicated page bounds, modes, load windows, delay, progress, aspect-ratio, and OCR geometry policy.
- OCR result mapping is duplicated between `ComicReaderView.tsx:261-325` and `apps/mobile/src/features/visual-reading/comicReaderState.ts:50-100`.

Activity contract/documentation mismatch:

- Web activity submission: `ComicReaderView.tsx:900-930`.
- Mobile activity submission: `ComicReaderScreen.tsx:973-979`.
- Backend coverage explicitly accepts Comic activity: `tests/test_content_progress_service_unit.py:1053-1082`.
- Comic protocol says this phase does not write `/api/content/activity`: `comic-content-protocol.md:241-245`.
- Commit `1343fddd` subsequently introduced Comic progress and stats flow, including Web activity submission and backend support. The mismatch therefore does not by itself prove that the clients are wrong; the playbook may be stale.

Recommendation:

1. Correct page-list precedence in all four normalizers so valid `metadata.page_refs` win and blocks remain fallback-only; add source-specific Comic and PDF characterization tests.
2. Make the activity policy an explicit product/protocol decision before changing behavior. If the current stats flow is intended, update the playbook and add contract tests. If activity is intentionally out of scope, remove both client writes; decide separately whether the generic backend endpoint should continue accepting Comic activity, and align its tests and documentation with that server contract.
3. Add a pure shared visual-page domain for:
   - Page normalization
   - Bounds and labels
   - Initial mode policy
   - Loaded-page windows
   - OCR result mapping and trusted geometry
4. Keep current exported helper names as compatibility re-exports during migration.
5. In a second step, consider a shared progress hook for dirty/in-flight/debounce/retry behavior. Inject load/save/notify; do not include platform lifecycle, analytics, or activity writes.

Keep gestures, DOM/RN layouts, image authentication, platform styles, and toolbars local to each platform.

### 6. Extract EPUB logical-unit planning as a pure deep module

`app/services/content_providers/epub_provider.py:1199-2160` owns candidate scoring, TOC/heading strategies, segment construction, logical-unit splitting/merging, and parse-quality reporting.

Recommendation:

Move the complete unit-planning concern into `app/services/content_providers/epub/logical_units.py`, with one entry returning `(units, parse_report)`. Share a concrete segment builder between the heading and TOC-fragment paths.

This must initially be a behavior-preserving move. Do not change source IDs, fragments, physical ranges, official TOC precedence, or migration identity rules in the same change.

## P2 Findings

### 1. Keep `AudioService` as a deep singleton façade

Path: `apps/mobile/src/services/AudioService.ts`

The file exposes only 11 public methods and exports one singleton at line 4157. Its size reflects hidden coordination rather than a broad public interface.

Safe extraction candidates:

- Single/batch source resolution duplicated at lines 697-769 and 1071-1149 → `podcastPlaybackSourceResolver.ts`.
- Media3 autoplay queue completion at lines 888-1069 → extend existing `podcastPlaybackPlan.ts`; do not create a second planner.
- Expo lock-screen operations can move behind a platform adapter, while AudioService continues to own invocation timing and player identity.
- Local progress projection may move only if completion, deduplication, and notification order remain owned by AudioService.

Keep together:

- PCM backend switching
- Generation/command/probe guards
- Session token/seq/coalescing
- Media3 status → queue transition → ledger → native fact
- Pause UI-before-native ordering
- Unload stop-before-session-end ordering

Do not generalize podcast and audiobook progress into one engine; their authority models differ.

### 2. Split `SettingsPage` by real domains, not through a form framework

Path: `apps/web/src/views/SettingsPage.tsx`

- Local UI primitives: lines 109-1035.
- Main function: lines 1069-3853.
- Wordbook management presentation: lines 2556-2743.
- Dictionary import/jobs presentation: lines 2801-3240.

Recommended extractions:

- Settings-only primitives and select controls.
- `WordbookManagerPanel`.
- `DictionaryImportPanel`.
- A narrow shared dictionary-selection hook built on the existing `packages/shared/src/utils/dictionarySourceSelection.ts` pure functions. Platform DnD/UI stays local.

Do not introduce a schema-driven general form engine. Keep dictionary import plan/start/poll/cancel/retry as one controller.

### 3. Create three local PDF deep modules incrementally

Path: `apps/web/src/views/pdf/PdfReaderView.tsx`

Clear boundaries:

- Document load/cancel/destroy: lines 319-457
- Selection and annotation CRUD: lines 489-876
- Continuous navigation, Observer/RAF, and thumbnail windowing: lines 883-1190

Candidate hooks:

- `usePdfDocumentResource`
- `usePdfAnnotations`
- `usePdfContinuousNavigation`

Reuse the adjacent `pdfDocumentLoader.ts`, `PdfJsPage.tsx`, and `pdfTextLayer.ts` modules plus `apps/web/src/api/contentAnnotations.ts`. There is no `pdfAnnotations.ts` module in the audited tree. Preserve source-generation guards, PDF.js destroy, IntersectionObserver fallback, and `page_normalized_top_left_v1` coordinates.

Do not create a cross-platform Web/RN PDF UI abstraction; Mobile currently uses the WebView reader path.

### 4. Extract cohesive Nav presentation and OCR jobs

Path: `apps/mobile/src/features/nav/screens/NavScreen.tsx`

- `HomeCollectionRail` is already a cohesive component with a defined interface: lines 354-632. Move it without redesigning its props or gesture semantics.
- OCR request deduplication/loading/polling at lines 1021-1069, together with the item-job start command/state at lines 1296-1329, can become `useComicOcrItemJobs`.

Keep account-scope reset, protected-cover cache, route mapping, and podcast source special cases in `NavScreen`.

Do not build a generic navigation framework. Only move cross-platform builders after proving identical source identity and mode semantics.

### 5. Extract Podcast Live CC, not the playback authority

Path: `apps/web/src/context/PodcastContext.tsx`

- Progress store and side-effect bridge: lines 168-347.
- Completion, audio events, progress/session authority: lines 627-1477.
- Live CC orchestration: lines 1665-1932.

A narrow `usePodcastLiveCaptions` can compose the existing realtime caption controller and prepared-caption synchronization. It must preserve request-id guards, cancellation, episode switching, desktop-file clock selection, and realtime fallback.

The playback/session authority at lines 627-1477 should remain one timing unit. Do not create three public Playback/Download/Caption contexts solely to shorten the file; high-frequency progress already has a separate external store.

### 6. Be conservative with player and reading composition roots

#### Mobile unified player

Path: `apps/mobile/app/player/[sourceType]/[contentId].tsx`

Transcript browsing, auto-follow, retry, and collocation-window state is concentrated at lines 294-322, 825-1039, and 1807-1851. After adding fake-timer behavior coverage, it may move to one platform-local transcript viewport hook.

Keep replay loops, inspector pause/resume, interactive transcript rendering, and global `audioService.unload()` ownership visible in the route.

#### Web unified player

Path: `apps/web/src/views/player/UnifiedPlayerView.tsx`

Focus replay at lines 461-589 and 1805-2010 is timing-sensitive. Existing pure replay helpers and tests are useful seams, but moving refs/effects only to reduce lines would provide little benefit. Keep inspector pause/resume, hotkeys, and visible-range collocation loading in the route unless the entire tested state machine can move as one unit.

#### Mobile reading

Path: `apps/mobile/app/reading/[id].tsx`

Restore, virtualized renderer, and collocation scheduling at lines 1082-1809 are deliberately coupled to native list-performance policy. Keep them together.

Low-risk shared work:

- The TOC progress builder duplicates Web behavior: Mobile lines 200-226; Web `ReadingMode.tsx:225-264`.
- Payload construction, signal-text normalization, and add behavior are duplicated between the two `readingReviewSignals.ts` modules. Web also exports key/remove helpers, while Mobile currently removes signals inline in the route. Move the platform-neutral payload/key/add/remove core to shared; keep lookup-item adapters and route state ownership local.

#### Web ReadingMode

Path: `apps/web/src/components/reading/ReadingMode.tsx`

`loadArticle` at lines 987-1238 is one atomic sequence covering obsolete-request protection, tracker replacement, bundle transformation, and deferred lookup hydration. Do not split it into independent effects.

The catalog/list/pagination concern at lines 714-892 could become one `useReadingCatalog` hook if it maintains a narrow `{data, actions}` interface.

## Large Test Files

### `apps/mobile/src/services/AudioService.test.ts` — 6,858 lines, 136 tests

Current responsibility groups:

- Global mocks/reset: lines 1-374
- Live CC: lines 405-587
- Commands/session: lines 588-806
- Startup/backend/queue/concurrency: lines 807-3144
- Recovery/completion: lines 3145-4040
- Media3 ledger/native facts: lines 4041-6052
- Probe/rate/lock screen: lines 6053-6858

Recommended split:

- Live captions
- Startup and commands
- Queue plan
- Session progress
- Media3 reconciliation
- Lock screen

Share only small builders, an event-emitting Expo player fake, a Media3 session fake, and deferred-promise helpers. Each test file should declare its API defaults and reset behavior explicitly.

### `apps/web/e2e/critical-flows.spec.ts` — 3,167 lines, 21 tests

The tests are page-scoped and have no cross-test state dependency. Split into approximately five to seven product-domain specs, keeping each stateful journey intact. Co-locate feature-specific builders and route handlers; continue using the narrow helpers in `e2e/helpers/apiMock.ts`.

Do not create one spec per individual scenario or a generic route-mocking DSL.

Additional test gaps:

- `trace: "on-first-retry"` is configured without retries at `apps/web/playwright.config.ts:3-9`, so first-failure traces are unavailable.
- `installAuthenticatedSession` stores a non-decodable `e2e-token` at `e2e/helpers/apiMock.ts:41-48`, causing account-scoped download behavior to fall back to an anonymous scope. Keep at least one real account-bound JWT fixture.

### `apps/web/src/views/pdf/PdfReaderView.behavior.test.tsx` — 2,379 lines, 55 tests

Recommended split:

- Selection and annotations
- Document lifecycle and progress
- Continuous navigation and thumbnails
- Chrome and saved highlights
- Learning highlights and OCR

Use a narrow harness for `renderReader`, bundle/document builders, selection geometry, and Observer control. Each spec must register and reset hoisted mocks. Reduce broad Tailwind-class assertions to a few true layout contracts.

### `tests/test_reading_content_indexer_unit.py` — 2,030 lines, 34 tests

Recommended split:

- EPUB reindex/migration orchestration
- Local materialization and conversion
- Versioning/fingerprint/word-count lifecycle
- Main indexer flow, observability, cleanup, and limits

Move repeated completed-download and entry builders into `tests/helpers/reading_indexer_fixtures.py`. Keep migration scenarios explicit where physical ranges and legacy IDs are part of the assertion.

Ordinary v5 fixtures should use the current source-ID helper rather than repeating unversioned IDs; only legacy tests should spell old IDs manually.

## Complete Inventory

### Hand-Written Source

| File                                                                                                                      | Lines | Disposition                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------ |
| `apps/mobile/src/services/AudioService.ts`                                                                                | 4,157 | Preserve singleton façade; extract only stable resolver/planner/adapters                                     |
| `apps/web/src/views/SettingsPage.tsx`                                                                                     | 3,853 | P1 settings-write correction; P2 domain presentation                                                         |
| `apps/mobile/modules/lumora-media3-audio/android/src/main/java/expo/modules/lumoramedia3audio/LumoraMedia3AudioModule.kt` | 2,769 | P1 concurrency/lifecycle/bridge contract; then physical split                                                |
| `apps/mobile/app/player/[sourceType]/[contentId].tsx`                                                                     | 2,735 | Composition root; at most one transcript viewport hook                                                       |
| `app/services/content_providers/epub_provider.py`                                                                         | 2,714 | P1 local book state/cache synchronization; then logical-unit module                                          |
| `apps/mobile/app/reading/[id].tsx`                                                                                        | 2,659 | Keep restore/virtualization orchestration; share pure helpers only                                           |
| `apps/web/src/views/player/UnifiedPlayerView.tsx`                                                                         | 2,508 | Existing seams are adequate; do not move timing state for line count                                         |
| `apps/web/src/components/reading/ReadingMode.tsx`                                                                         | 2,429 | Keep article-session transaction; optionally extract catalog/shared pure helpers                             |
| `apps/mobile/src/features/visual-reading/ComicReaderScreen.tsx`                                                           | 2,217 | P1 page precedence/activity-contract alignment; then shared page/OCR/progress domain; keep platform UI local |
| `apps/web/src/views/comic/ComicReaderView.tsx`                                                                            | 2,202 | Same protocol decision and shared domain; Shell may move later with existing interface                       |
| `apps/mobile/src/features/nav/screens/NavScreen.tsx`                                                                      | 2,096 | Move existing rail and OCR hook; keep route/account/cache ownership                                          |
| `apps/web/src/views/pdf/PdfReaderView.tsx`                                                                                | 2,082 | Three incremental local deep modules                                                                         |
| `apps/web/src/context/PodcastContext.tsx`                                                                                 | 2,038 | Extract Live CC; keep playback/session authority                                                             |

### Tests

| File                                                     | Lines | Disposition                                                      |
| -------------------------------------------------------- | ----: | ---------------------------------------------------------------- |
| `apps/mobile/src/services/AudioService.test.ts`          | 6,858 | Split into six behavior domains with minimal shared fakes        |
| `apps/web/e2e/critical-flows.spec.ts`                    | 3,167 | Split into five to seven product domains; preserve full journeys |
| `apps/web/src/views/pdf/PdfReaderView.behavior.test.tsx` | 2,379 | Split into five behavior domains with a narrow harness           |
| `tests/test_reading_content_indexer_unit.py`             | 2,030 | Split by indexer behavior and use narrow fixture builders        |

### Generated Artifacts

| File                                                  |  Lines | Disposition                                               |
| ----------------------------------------------------- | -----: | --------------------------------------------------------- |
| `apps/web/src/types/schema.d.ts`                      | 17,398 | Generated; fix generation chain, never hand-edit          |
| `packages/api/src/schema.d.ts`                        | 17,363 | Generated and currently stale relative to Web copy        |
| `packages/ui-tokens/generated/docs/tokens.table.json` | 14,880 | Generated; no direct refactor                             |
| `packages/ui-tokens/generated/ts/tokens.js`           |  8,538 | Generated; no direct refactor                             |
| `packages/ui-tokens/generated/js/index.js`            |  8,538 | Generated; byte-identical alternate export is intentional |

### Lockfiles

| File             |  Lines | Disposition                            |
| ---------------- | -----: | -------------------------------------- |
| `pnpm-lock.yaml` | 18,582 | Package-manager artifact; do not split |
| `uv.lock`        |  6,230 | Package-manager artifact; do not split |

### Implementation and Reference Documents

| File                                                                         | Lines | Disposition                                                        |
| ---------------------------------------------------------------------------- | ----: | ------------------------------------------------------------------ |
| `docs/plans/2026-05-11-web-practice-flow-implementation.md`                  | 2,357 | Finite implementation plan; do not split for line count            |
| `docs/plans/2026-06-28-learning-context-automation-implementation-plan-2.md` | 2,300 | Engineering reference/acceptance plan; do not split for line count |

## Recommended Execution Order

### Phase 1: Characterization and correctness guards

1. Add Media3 concurrency/lifecycle/bridge-contract tests.
2. Add Desktop settings unknown-key, nested-provider, atomic-write, and concurrent-patch tests.
3. Add parallel two-book, failed-parse, and cache-publication `EpubProvider` tests.
4. Add generated-schema freshness and equality checks.
5. Decide the Comic activity policy, then add visual-page precedence and chosen activity-contract tests.

### Phase 2: Correct P1 runtime risks

1. Media3 worker/main-thread/lifecycle fixes.
2. Main-process atomic Desktop settings patch path.
3. Stateless per-book EPUB load results with synchronized cache publication.
4. Regenerate and synchronize both OpenAPI declarations.
5. Correct visual-page precedence and align the Comic implementation/playbook with the activity decision.

### Phase 3: Extract high-value deep modules

1. Shared visual-page pure domain.
2. EPUB logical-unit planner.
3. PDF document/annotation/navigation hooks, one at a time.

### Phase 4: Split test ownership

1. AudioService tests.
2. PDF behavior tests.
3. Reading indexer tests.
4. Critical Web E2E tests.

### Phase 5: Low-risk presentation and adapter work

1. Settings panels and dictionary-selection hook.
2. Nav HomeCollectionRail and OCR jobs hook.
3. Podcast Live CC hook.
4. Audio source resolver and existing playback-plan extension.
5. Shared reading TOC progress and review-signal core.

## Verification Expectations

For each refactor:

- Preserve public interfaces and externally observable ordering.
- Move tests with the extracted behavior rather than duplicating them.
- Run focused package tests first, then the matching project gate from `docs/playbooks/post-change-verification.md`.
- Do not combine extraction with unrelated behavior redesign.
- Inspect the final diff for line movement without a real ownership improvement.
- Recheck all protocol and source-ID invariants before marking a phase complete.
