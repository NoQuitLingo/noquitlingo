# Client Read Cache Cross-Client Audit

## Consolidated Post-Audit Fixes

The earlier Desktop fix and original audit were committed as `82da97cd`. F1–F5 were subsequently fixed through shared mechanisms. The original findings below remain historical evidence for that baseline; they do not mean these five defects still exist in the current worktree.

- **Media identity**: `MediaFiles.matches` is now a required contract, and shared publication creates new files only for entities that actually change. Web reuses a file's Blob URL until the final lease is released. Mobile cover/page comparisons read in chunks and yield the JS thread. No persistence layer was added, and TTLs were not extended.
- **Mutation intent**: Operations declare both their domain and their refresh/invalidate intent. AI grouping refreshes only navigation/classification; content replacement, deletion, and permission revocation still perform cleanup.
- **Runtime identity**: JSON/Media owners expose a read-only `scope + epoch` admission snapshot, and all shared read hooks use the same subscription entry point. The epoch belongs only to the live owner and never enters persistent keys. Reading/Review/PDF/Comic live state, transcript state, and related bindings use the same mechanism, avoiding restored cached content with stale companion requests.
- **Permanent regressions**: `cacheAdmission.test.tsx` runs the same recovery, denial, stale-response, and persistent-reuse contracts for plain / Query / infinite hooks. Additional regressions cover Reading core+resume, Media denial, SQLite file identity, Mobile chunked comparison, and AI classification scope.
- **Intermediate states in a real browser**: Home's complete CachedImage chain now covers stale restore → identical 200 / 304. The warm lease's validation time confirms final publication, while assertions check that src/style never changes midway. Real Blob decoding, independent lease release, and final URL revocation are also covered by real Cache Storage/IndexedDB E2E.

Final verification:

- All 10 original reproduction assertions passed (`.local/cache-fix/audit-final-*.log`).
- Shared: 125 files / 1123 tests passed.
- `pnpm test:ci`: 16/16 tasks succeeded.
- Web cache E2E: 32/32 passed with `--retries 0`.
- `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e` passed.
- Execution record: one Reading viewport assertion failed in the first full Web run. The test was not modified/skipped, nor was its assertion relaxed. It passed unchanged in isolation, passed three repeated rounds, and passed in the final full run. The cause was not established; retain the first log and do not describe it as a diagnosed environment failure.
- Verification boundaries: this machine could not connect to `https://localhost:8000/api/verify/health`, so real backend integration was not verified. Mobile files/components have automated coverage; this does not claim Android/iOS physical-device visual acceptance.

Detailed local records are in `.local/cache-fix/`. User caches were not cleared, and explicit downloads, authentication leases, resource revisions, quotas, and permission-revocation rules were not changed.

## Original Audit Scope and Conclusions

Audit baseline: the initial introduction at `d44aded0078e385de79be5cf3319600f843b7c4b`, subsequent related history through `072c01ec`, and the then-uncommitted Desktop cover fix.

Sources: the [architecture design](2026-09-07-client-read-cache-architecture.md) and [maintenance contract](../playbooks/client-read-cache.md). This was a cache-specific audit, not a comprehensive code review of every business change in that interval.

**Similar issues remained. Five defect categories were confirmed with 10 failing assertions; they were not marked as fixed in the original audit.**

- The user had confirmed the Desktop Reading Sources scrolling-cover fix.
- The Desktop fix was in the shared media hook and Desktop file adapter, not a Home-specific patch; other Desktop covers using the same cache chain also benefited.
- Web and Mobile still had independent media-address stability issues.
- The audit also found excessive cleanup after metadata updates and account-lifecycle recovery issues in read models.
- No other business implementation was changed in that round. Diagnostic cases were added only to a locally ignored directory, without introducing failing/skipped cases into the normal test suite.

## Confirmed Defects

### F1 · P2 · Web: Refresh Changes the Blob URL Even When Content Is Unchanged

Locations:

- `apps/web/src/lib/webMediaStorage.ts:47-53`
- `packages/shared/src/clientCache/media/mediaReadCache.ts:538-562`
- The `loadedUri` / opacity checks in `apps/web/src/components/CachedImage.tsx`

Trigger: a cover is still within its display lifetime but past its fresh lifetime. A local copy is shown first, followed by a `304` or byte-identical `200`.

Cause: every `files.open()` call creates a new Blob URL. The shared coordinator rereads storage after updating validation time, so **even a 304 changes the displayed address when the file ID is unchanged**. The 200 path also republishes a randomly named file; Web had not implemented the content matching newly added to Desktop.

Verification: real Chromium, IndexedDB, Cache Storage, and Web Locks, exercising 304/200 separately. Old and new bytes were identical, but `onCached.file.uri !== result.file.uri`. Both stable-URI assertions failed.

Impact: Web/PWA covers using `CachedImage`, not just Reading Sources. The new URI enters the loading/visibility path for a new image. This evidence establishes URI changes in a real browser, not frame-by-frame visual measurement.

Fix direction: define a media contract for renewing unchanged entities, addressing both file identity and Blob lease identity. Adding `matches()` to Web alone is insufficient; the same file must retain its Blob URI while a lease is active, or the shared layer must safely reuse the original lease. Permission revocation, entity changes, corruption handling, and display expiration must remain effective.

### F2 · P2 · Mobile: Identical-Content Refresh Replaces Files for Covers and Full-Page Images

Locations:

- `apps/mobile/src/lib/mobileMediaFiles.ts:32,62-70`
- Publication / repair in `packages/shared/src/clientCache/media/fileMediaStorage.ts`
- `apps/mobile/src/components/CachedCoverImage.tsx`
- `apps/mobile/src/components/CachedPageImage.tsx`

Trigger: background validation of a displayable stale image for the same scope/key returns a byte-identical 200.

Cause: Mobile still generates a random filename every time, without content matching. Both Image wrappers also include that URI in their in-memory `cacheKey`.

Verification: the real Mobile file adapter and shared storage/coordinator, with the existing in-memory Expo filesystem stub, covering `covers` / `pages` separately:

- The URI suffix changed from `...01.image` to `...02.image`.
- Repair deleted the old file before the `onCached` lease was released.

Both stable-URI assertions failed. **This is not a visual reproduction on a physical Android/iOS device**; it establishes unnecessary changes to file and decode-cache identity.

Impact: Mobile covers and full-page rasters using `CachedPageImage`, not Podcast audio downloads.

Fix direction: apply the unchanged-entity renewal contract to both Mobile file roots. Also verify file reclamation while native decoding is incomplete; changing only Image animations or keys would hide the underlying replacement.

### F3 · P2 · All Three Clients: Applying AI Grouping Is Misclassified as Content Replacement

Locations:

- `packages/shared/src/clientCache/mutationInvalidation.ts:73-81,103-117`
- `affectsImages` and hard invalidation in `packages/shared/src/clientCache/clientCacheRuntime.ts`
- Business semantics: `app/services/content/subscription/library_collection_intent_service.py:1278,1877`

Trigger: a successful call to either endpoint:

- `POST /api/content/library-collections/ai/apply`
- `POST /api/content/library-collections/ai/pending/apply`

Cause: these endpoints update user groupings, membership, and classification status without replacing book content. They nevertheless share the `library` domain set, including `reading-core`, with `index/refresh`; `domains.includes("reading-core")` then implies hard invalidation.

Verification: publish these events through the real mutation bus → runtime → cache coordinator. Both cases showed:

- One whole-scope clear of the current account's cover store.
- One clear of the page-image store.
- Existing `reading-core` entries decreasing from 1 to 0.

This is not cross-account cleanup and does not delete explicit downloads. The problem is **overly broad cleanup within the same account**.

Impact: cover reloads and lost body caches after classification, plus teardown/reconstruction of other open cached views. Desktop's identical-byte reuse cannot fix this because the old files have already been explicitly cleared.

Fix direction: map these two metadata operations separately to the domains needed for navigation/classification hints, using refresh. Pagination revision / lineage must still discard stale tails when list membership changes; actual file replacement, deletion, and permission revocation must continue hard invalidation.

### F4 · P2 · Three JSON Hooks: No New Read After a Batched Account Round Trip

Locations:

- `packages/shared/src/hooks/useClientReadModel.ts:33-38,106-133`
- `packages/shared/src/hooks/useClientReadQuery.ts:45-51,104`
- Scope snapshot / subscription in `packages/shared/src/hooks/useClientReadInfiniteQuery.ts`
- Scope query removal in `packages/shared/src/hooks/clientReadQueryLifecycle.ts`

Trigger: a component remains mounted with an in-flight read while `A → B → A` or `A → null → A` happens within a single React batch.

Cause: the core correctly cancels old runtime requests, but hooks use only the scope string as their subscription snapshot and ignore scope events. The final string is unchanged, so effect/query identity cannot express a new runtime. Removing the old query through the global Query owner is also insufficient to make an already-mounted old observer reread automatically.

Verification: real ClientReadCache, React hooks, and React Query, including the production global lifecycle binding in Query cases. All three recovery assertions—plain / Query / infinite—failed. The infinite result was:

```text
ids = undefined
error = null
isLoading = true
isFetching = true
fetch calls = 1   # Only the canceled old read; no new read
```

Impact: consumers that remain mounted may get stuck with empty content/loading state. Ordinary A→B switching and route unmount/remount are not equivalent conditions, so this does not establish failure on every account switch. The timing has not been reproduced through the complete account UI, and there is no evidence of unauthorized publication of old-account data.

Fix direction: shared runtime admission snapshots must include a monotonic epoch; the same scope does not imply the same owner. Persistent scope/keys should not change as a result, and requests must not be reused across accounts to fix the UI.

### F5 · P2 · Plain JSON Hook: Old-Account Denial State Survives Across Runtimes

Location: `packages/shared/src/hooks/useClientReadModel.ts:48-56,115`.

Trigger: A receives forbidden → switch to B and wait for loading to finish → switch back to A, without unmounting the component. This case **does not require React batching or a race**.

Cause: `denied.current` is cleared only by an explicit force action. Changing scope/identity does not reset it, so automatic reads return immediately when returning to A. The other two JSON hooks at least reset it on identity changes.

Verification: wait for React effects and requests between both account switches. B loads normally, but returning to A, whose reads are now allowed again, yields `undefined`; the recovery assertion fails.

Impact: Web/Desktop Podcast Library, Podcast Episode Review, and Unified Player paths using the plain model, provided the owner remains mounted. The new runtime inherits the old runtime's denial state and may remain loading; manual force refresh or remount recovers it.

Fix direction: denial state belongs to a specific runtime/resource owner. Focus/reconnect must still not retry automatically within the same runtime; new admission must not inherit old denial state. Do not simply remove the denial fence.

## Two Review Dimensions

| Dimension                                                            | Result                                                                                                                        |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Standards: runtime/scope contract                                    | F4/F5: the core has cancellation fences, but UI owners have incomplete runtime lifecycles.                                    |
| Standards: narrowest invalidation scope                              | F3: destructive semantics inferred from a domain list cause ordinary grouping writes to clear content/images.                 |
| Spec: caching should reduce repeated loading and placeholder flicker | F1/F2: unchanged entities are still treated as new images at the storage-to-display boundary.                                 |
| Spec: recovery and explicit failure feedback                         | F4/F5: canceled old requests are not followed by new reads; some states remain loading rather than showing actionable errors. |

These dimensions cross-reference the same defects without double-counting them. No independent review-agent tool was available; the same main agent checked both dimensions in that round.

## Why Issues Persisted After Several Fix Commits

The related history shows fixes at different layers:

- `3ae36390`: cover rendering and queued persistence.
- `40f753e9`: cache retention and Comic revision.
- `cbc020bb`: native generation and failed-cleanup recovery.
- `31073cb4`: deferred statistics reset.
- `686621db`: retain loaded data during ordinary refresh.
- `ec84f7a2`: warm cover leases.
- The original Desktop fix: lazy admission/held leases and Desktop identical-byte renewal.

The shared cause is not that caching should not exist. These contracts had not been applied together across all implementations:

1. **Conflated identities**: resource identity, runtime identity, disk-file identity, Blob URL, decode state, and viewport admission are not equivalent. Fixing one layer does not automatically fix the others.
2. **Refresh versus revocation not covering every mutation**: a refresh mode existed, but some branches still inferred hard clear from the inclusion of a domain.
3. **Multiple hooks independently maintaining similar lifecycles**: scope, denial, expiry, cancellation, and retry handling diverged. Media covered some ABA cases, while the three JSON hooks still missed recovery.
4. **Test stubs hiding platform differences**: shared media tests used a fixed `blob:${fileId}`, whereas real Web changes the URL on every open. Checking only that the final image appears also misses intermediate src/opacity changes.
5. **Missing combinations of conditions**: real users encounter old disk caches + first viewport admission + appended pagination + background validation, not just cold loads or warm revisits.

## Checked Boundaries Without Equally Certain New Defects

This is not a claim that the entire system is defect-free, nor that every item has physical-device coverage.

| Boundary                                                                                         | Review/execution evidence                                                                                                          |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Persistence of the first three pages, stale-tail eviction after head/middle changes, late writes | Shared pagination implementation/existing tests; real Web Shelf and Podcast Feed E2E.                                              |
| 403/denial teardown, explicit retry, display lifetime                                            | Shared model tests; Web Home, Reading, Review, Player, PDF, and Comic E2E. New findings are limited to runtime recovery.           |
| Cross-tab cleanup, generation, budgets, concurrent repair                                        | Real IndexedDB/Cache Storage/Web Locks E2E.                                                                                        |
| Learning state cannot be authorized by stale body/catalog caches                                 | Live-state/launch boundaries in Reading/Sentence Study, PDF, Comic, and Review Hub E2E.                                            |
| Completed OCR bound to document/page/revision                                                    | Comic OCR mismatch, restart, and denial E2E.                                                                                       |
| Media/JSON isolation from explicit downloads                                                     | Existing storage tests and Desktop SQLite/IPC/private-scheme smoke from that round; audio/document download owners were unchanged. |
| Desktop/main time, path/protocol boundaries, equal-size different bytes                          | Desktop regressions/full smoke for the original fix passed; authorization and file-root restrictions were not relaxed.             |

Further verification needed: the relationship between native warm/visible leases, quota eviction, and file reclamation. Mobile refresh was observed deleting the old file too early, but no product-level reproduction covered Android/iOS mid-decode behavior or Desktop quota boundaries. This is not counted as a sixth confirmed defect.

## Original Audit Verification Record

### Existing Regressions

Executed during the original audit:

```bash
pnpm --filter @lumoralingo/web exec playwright test 'client-cache-.*\.spec\.ts|client-media-.*\.spec\.ts' --project chromium --workers 2 --retries 0 --reporter line
```

Result: **29 passed**, across 17 cache-related spec files. Tests used real Chromium and browser storage with E2E fixtures for business endpoints, not production verification.

Before the audit, the original Desktop fix had already passed `pnpm test:ci`, the full shared package (124 files / 1091 tests), `pnpm test:desktop:smoke`, and `pnpm test:desktop:e2e`, and had received actual user confirmation.

### Minimal Reproductions of New Defects

Local diagnostic directory: `.local/cache-audit/`, ignored and not committed with this report. `run.mjs` temporarily generated test files and removed them after execution; existing tests were not skipped, deleted, modified, or quarantined.

```bash
node .local/cache-audit/run.mjs web        # F1: 2 failing assertions
node .local/cache-audit/run.mjs mobile     # F2: 2 failing assertions, mocked Expo FS
node .local/cache-audit/run.mjs mutations  # F3: 2 failing assertions
node .local/cache-audit/run.mjs model      # F4/F5: 2 failing assertions
node .local/cache-audit/run.mjs query      # F4: 1 failing assertion
node .local/cache-audit/run.mjs infinite   # F4: 1 failing assertion
```

All commands exited 1 during the original audit; these are pre-fix records. All ten assertions passed after the consolidated fixes, as described in the first section. Logs in the same directory are `web.log`, `mobile.log`, `mutations.log`, `model.log`, `query.log`, and `infinite.log`. Existing E2E logs are in `existing-web-e2e.log`.

## Originally Recommended Fix Order

1. **Unify the media-renewal contract**: shared contract tests for Web 304/200, Mobile covers/pages, and Desktop; inspect src/URI/opacity across the full `onCached → final` path, not just final values.
2. **Correct mutation semantics**: grouping uses refresh; content replacement/deletion/permission revocation use invalidate, no longer inferred solely from inclusion of `reading-core`.
3. **Unify runtime admission boundaries**: the three JSON hooks share scope+epoch and denial-lifecycle tests while retaining their plain/Query/infinite UI differences; rewriting the whole cache system is unnecessary.
4. Turn that round's defect cases into permanent regressions and add real Web storage and Mobile-device decode verification. Preserve account isolation, quotas, corruption recovery, permission revocation, and explicit-download boundaries.

Clearing caches, disabling caches, extending TTLs, forcing whole-page remounts, or merely removing opacity animations are not recommended workarounds.
