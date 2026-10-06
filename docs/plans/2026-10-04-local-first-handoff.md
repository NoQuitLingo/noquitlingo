# LumoraLingo Product-Grade Local-first — Handoff

Current handoff: **the tested local-first functional journeys and final complete gates PASS**. See [the final cross-platform qualification report](2026-10-06-local-first-final-qualification.md) for exact artifacts, coverage, earlier failures and limits. This supersedes the red qualification backlog below; historical source-only/unexecuted statements are not current results.

Work stays in `C:/work/lumoralingo-local-first`, branch `feat/product-local-first`. Qualified source slices are committed through `e29778a6c` using normal hooks; the following documentation commit records this report. No push, merge, production deployment or personal-database migration was performed. Original checkout/database/user simulator and paired Worker source were not changed in this continuation.

## 0F. Final executed qualification — 2026-10-06

- **Android:** physical RMX3478/API36, non-debuggable embedded ARM64 candidate; ordinary authenticated acquisition, radios-off/process-cold restoration, 149-row paging/search/recycling, Reading/Study/review, actual audio/ASR/provider results, PDF/Comic files/annotations, account/denial/retry, locale and durable mutation/replay journeys. Final in-place install and artifact hashes verified.
- **iOS:** task-owned iPhone17/iOS26.5 native Release simulator, not a physical iPhone. Actual account login, populated cold projections and playback, Reading/Study/reviews, Comic OCR, native PDF selection/create/delete/replay, lists/mastery, cache clear, RTL, no-input recovery and final upgrade continuity verified. Original user simulator preserved.
- **Windows/Linux Desktop:** secure development Electron9/9 each; actual unpacked packaged Remote9/9 and Local-Only5/5 each. Packaged assets/frozen backend/dictionary, normal EPUB upload and spawned indexing, Study1→2/4, normal shutdown and cold restore, business SQL integrity verified. Linux actual renderer Seccomp/NoNewPrivs/zero capabilities/nested PID proof and unchanged source/package inventories recorded; no sandbox bypass.
- **Final maintained full gate:** `pwsh -NoProfile -File ./scripts/test.ps1 -Full` exited0: frontend17/17 tasks, backend11,289 passed /2,320 skipped, Web124 passed /32 baseline skips, zero reported failures/flakes. Standalone Mobile Jest911/113 and local-data31 passed. First failed full run is retained; standalone subprocess imports and real indexing-phase fixture fences repaired it without product or deadline/skip-policy changes.
- **Additional PostgreSQL/integration:**15 actual isolated PostgreSQL contracts passed /0 skipped; earlier complete integration2,641 passed /2,239 skipped. Original native UUID/hash/receipt and exact single-effect checks preserve scheduling, newer writes and tombstones.
- **Cleanup:** owned API/proxy/tunnel/app/Xvfb resources stopped; only owned Android18003 forward removed; original radios/clock/timezone and screen-sharing mappings preserved. Artifacts and test data retained, no secrets/raw learning evidence committed.

**Remaining boundaries, not hidden passing claims:** physical iPhone/human speech, native full-disk/power-loss stress, naturally elapsed multi-day soak, browser/full PDF.js offline-shell guarantees, untransferred media/new cloud work, signed installer/store/`.deb` lifecycle and production migration/paired Worker release gates. Functional unpacked-app qualification is not release certification. No unresolved failing final gate remains.

## 0M. Historical initial Mobile qualification and next actions

- **Physical Android scoped PASS:** real FastAPI/authentication, owned accounts, OP-SQLite and maintained Home/Books prepared, natural 5,000ms and immediate-exit journeys. After process restart/61,100ms aging, metadata and actions restored before held validation; background resume passed. The first prepared run's unexplained Home-readiness miss is preserved. These development-shell measurements are not authenticated qualification of the final Preview APK or fourth-page/cover-file coverage.
- **Final gates FAIL:** Mobile Vitest 1,392 passed / 194 failed / 13 existing skips; Jest 796 passed / 95 failed across 6 failed suites; Mobile typecheck has two obsolete `prewarm` test references. Mobile lint, Shared/API typechecks and API's 236 tests pass. Root `pnpm test:ci` stops at Shared: 2,389 passed / 61 failed plus one unhandled rejection. No new skips/quarantines or weakened runner limits were introduced.
- **Native PDF PARTIAL:** missing development Web shell prevented interactive WebView/annotation qualification. Normal visual fallback painted a managed PDF; intentional `1 → 2 → 3 → 2` bookmark restored page 2 offline. Its image was unavailable with Retry; pre-termination page-2 paint/file commit was not confirmed. Empty-history statistics/Beta preference observations are not complete domain acceptance.
- **Exact non-debuggable candidate built:** `.local/mobile-qualification/candidate-preview-arm64-updated.apk`, SHA-256 `322aeea2a8d7e1c42daeaf5ad801634d0987e6c2d844d1fccb6aacd683b3d99d`, snapshot `b534e779c52d53d3984bbf2a1b9927e8d3f7de1c`. Embedded anonymous login cold-started without Metro while backend sockets were disabled. Native-form fixture login did not reach Home; public API login succeeded. Verify input/admission before naming an application auth defect. Authenticated retained-data cold start remains blocked.
- **Real server fixtures ready:** public managed intake completed 145 EPUBs plus PDF, Comic and Audiobook. Fresh public reads independently verified 148 READY receipts and zero for a separate account. Earlier preparation/input/polling/authorization/controller failures remain documented. Server readiness is not native fourth-page, media or account-switch qualification.
- Corrections include typed API bound facades, the actual `ContentActivityBuffer` import, navigation/lookup/parser contracts, exact Jest entry mappings and native business-owner observations. The old locale-comparator hook violation is fixed; the full frontend gate is still red. A stable shared snapshot `refetch` callback and two passing regressions prevent action identity churn; native storm-rate acceptance is still open.
- **Cleanup:** original APK installation was restored, but signing resets cleared private app data and prior accounts were not backed up/restored. Owned backend/proxy/control/Metro ports are closed; original screen-sharing ADB mappings remain. Temporary fixture secret configuration was restored. All agent results were consumed and no agent remains running. No Mobile commit was made.

**Next:** resolve the full Mobile/Shared failures and legacy test composition, make exact-Preview native admission reproducible, verify PDF shell/image publication and the first restart miss, then execute the remaining 21-area native matrix/24 cross-cutting cases using the verified real inventory. The report lists every unverified area explicitly. iOS, populated upgrades, multi-day/capacity faults and earlier Desktop/Web/Worker/backend boundaries remain separate requirements; do not mark plan acceptance complete.

## 0Q. Historical earlier Desktop qualification and next actions

- **Desktop PASS:** smoke, shell E2E, prepared and natural production-renderer cache E2E, and strict typecheck. Real Electron/SQLite restart, cached actionable Home/Books before held validation, confirmed denial withdrawal and explicit Retry readmission passed. Cache API responses were fixtures, not the actual backend.
- **Actual-backend scoped PASS:** a separate Electron Library hub diagnostic used an owned FastAPI app, isolated SQLite and a synthetic account through public registration/login/subscription. Only upstream RSS transport was controlled. The usual backend was not listening; no personal account/database was used. The maintained Home+Library journey is **not qualified**: an RSS-only account had zero Home summary counts, and the runner assumes obsolete default navigation/Beta availability.
- **Other PASS:** API suite (236 tests), focused durable local-data suite (311), Home UI (14), retained PDF bridge/chapter delivery (191), AST/coverage guard (27), Shared/API strict typechecks, seven backend local regressions (70), two EPUB modules (82 passed/78 skipped), and two actual PostgreSQL contract modules (13 passed/no skips).
- **Shared BLOCKER:** complete suite has **61 failures across 19 files plus one unhandled rejection**, with 2,387 passes. Runtime composition, restoration, identity/activity/lookup, media repair/cancellation and IndexedDB full-suite timeout remain unresolved. Focused green does not supersede this result.
- **Backend BLOCKER:** completed four-worker integration run has **34 failures**, 2,607 passes and 2,239 skips. Thirty retained-content cache expectations and two PDF URL expectations appear stale; two 422-versus-200 validation loops require case-level diagnosis. The earlier serial timeout is not a completed gate.
- Fixes include durable Home restriction/recovery, synchronous token-storage expiry support, scoped IndexedDB point reads, strict typing and contract fixture/AST guard corrections. Failed attempts and exact failing nodes are preserved under `.local/desktop-qualification/`; see the report for commands, evidence and limitations.

- **Commit-hook BLOCKER:** after a scoped formatting correction, seven normal hook gates passed, but `pnpm test:ci` stopped at the i18n guard for `statistics.ts:146` (`localeCompare`). The user explicitly approved a **one-time local-commit hook bypass**. Hook configuration is unchanged; the full frontend/bootstrap checks remain unqualified. Evidence: `.local/desktop-qualification/commit-hook-blocked.log`.

**Next:** resolve the i18n hook violation and complete frontend gate, the complete Shared and backend failures, populate supported real-backend Home fixtures and repeat the maintained journey, then qualify remaining packaged Remote/Local-Only, populated upgrades, Web/Mobile/Worker and cross-client boundaries. Do not weaken tests or mark original plan acceptance boxes complete. All validation agents finished; no background agent remains. The follow-up local commit is explicitly user-authorized despite the recorded red gates; it does not close qualification blockers.

## 0. Historical source delivery and qualification boundary

### Resolved source breakpoints

- The three synchronous assertions against async annotation create/missing-owner errors now use awaited rejects.
- Native PDF admission is an explicit union: leased v1 with finite `displayUntil`, or auth-owned retained v2 with `admission: "retained-local", displayUntil: null`. Native host, shared cache/progress/annotation/preview hosts, and Web runtime/adapters consume the same helpers. Retained entry accepts no bearer and installs no expiry timer; all operations still have bounded deadlines and account/session/source/epoch fences. No fake future expiry, browser journal or HTTP mutation fallback was introduced.
- Missing native bearer defers bound retained-enabled account HTTP and embedded host HTTP before any request with fixed transient 503. Credential expiry keeps the admitted native renewal handler installed. Explicit renewal remains native-owned/correlated; tokenless Local-Only without that handler stays supported.
- `captureLocalAdmissionGuard()` is now distinct from the HTTP credential guard. Already-admitted annotation, Reading/Study bookmark, activity, local journal, completed-result and Clip playback owners survive ordinary token expiry. Store/cache epochs and document identities remain mandatory. Logout/removal/revocation, storage/origin changes and A→B→A retire local identity; this guard grants no admission or remote authority.
- Historical PDF reads preserve original text, long exact selectors, and all geometry within the 1 MiB record/20,000-element budget. New creates keep their stricter limits. Oversize records/bridge packets produce fixed capacity feedback without truncation or advancing a sweep; only normalized search indexing is capped. Numeric history, UUID tombstones and exact-revision matching remain intact.
- `usePdfAnnotationState` owns UI observation for both PDF renderers. Local commits trigger rereads; late action replies cannot overwrite a newer delete/read or another activation. Scope changes clear selections/create intents. Persistent conflict/restriction/read/capacity recovery is reachable without a selection, alongside per-highlight status. Normal pending saves stay quiet; explicit refresh does not reload PDF.js. Fifteen authored locales and their generated catalog/key artifacts carry fixed recovery copy.
- Regression source now includes genuine SQLite file and same-factory/database IndexedDB close/reopen, retained multi-day admission, capacity preservation, authoritative commit rereads, empty restriction state, late A→B→A reads/writes, and completed text/voice retention without provider work. All remain unexecuted.

### Phase 6 source controls and preserved ownership

`scripts/local-data-boundaries.mjs` uses the pinned TypeScript parser to inspect guarded consumers and their relative helper/re-export graph. `local-data-inventory.mjs` records all 19 feature declarations, effective resource/command/preparation/platform policies, regression-source targets, limitations, finite delegated seams and six exact legacy route exceptions/removal criteria. New feature-namespace and annotation-hook files are included automatically. There is no directory-wide exemption or regex-only import check.

Commands `local-data:boundaries`, `local-data:coverage`, `local-data:coverage:check`, and `local-data:check` are wired into root scripts; the combined check is part of `pnpm test:ci` and security-guardrails CI. Report status is always source registration / runtime `not-run`. This is not a general JavaScript dataflow/security proof. Mixed Reading/Study/PDF routes retain explicit finite exceptions; the pre-local-port Mobile Clip bearer fallback has one exact method exception. These exceptions are not fully migrated whole-route claims.

The inherited Notes edit fence, immutable statistics inclusion, Clip whole-session/audio budgets and leases, Reading material/fair rotation, transactional receipts, Unicode provenance, persistent `needsRevalidation` and Worker exact-Vary/header/signed-fixture changes remain. The obsolete Web local lookup journal stays removed; delegated bookmarks, preferences, imports and downloads do not gain duplicate journals. Maintenance docs now include local-data, API/PDF admission, additive schema 25/26 and Desktop keyset directory safety. Execution status is synchronized.

### Delivery and next action

The final report records exact local source commits for the main and paired Worker branches, preserved protocol versions, the coverage/legacy inventory and qualification backlog. All Trivial agents finished; full results were consumed and actual changed source/diffs inspected. No background agent remains. The UI recovery agent declined without changing source; the parent implemented that integration.

The only commands producing new artifacts this continuation were:

```bash
node packages/i18n/scripts/generate-message-keys.mjs
node packages/i18n/scripts/generate-catalog-registry.mjs
```

Both exited 0 (4477 keys, 15 locales, 17 namespaces); this is static generation, not validation. Earlier API/Unicode/ticket generation is historical below and was not rerun. The self-evolution audit found no new executed reusable learning to record; no local memory was written.

**Next action requires permission to execute qualification**, not another claim of completion: shared/API and all touched client/backend gates, AST/coverage checks, real PostgreSQL locking/receipts and latest-backup populated migration continuity, paired Worker v3/header/signature checks, then ordinary-population process-restart journeys on a rebuilt non-debuggable Mobile shell and packaged Desktop Remote/Local-Only. Browser interruption is not a new offline-shell guarantee. Retained PDF raster/annotations do not qualify cold WebView shell or full interactive PDF.js bytes. See the final report for commands and acceptance details.

## 0B. Historical previous stop: PDF annotation source wired; admission/integration then still open

### 0.1 Backend PDF annotation standalone protocol and atomic transactions are written

The main agent first read the old schema/service/router, `local_command_receipts.py`, the Desktop outbox owner, and the native PDF entry point in full; after settling the design it handed a clearly scoped set of backend files to Trivial, and in the end read the actual production source and diff.

- `ContentAnnotation` keeps its original integer `id` and gains nullable `client_id: String(36)` and `deleted_at: AppDateTime`, plus the account-scoped unique index `uq_content_annotations_user_client_id`. Existing rows keep their ID, geometry, timestamps, and body unchanged. Deletion becomes a tombstone, and the normal list excludes deleted rows.
- `content_annotation_schemas.py` adds `ContentAnnotationLocalCreate`, `LocalAnnotationCreate/Delete`, `LocalAnnotationReplayRequest/Response`, and `LocalAnnotationSyncResponse`. Version is explicitly 1; operation/client IDs are UUIDs; delete must and may only use either the numeric annotation_id or the client_id; revision is the exact `sha256:...`; local create allows text ≤ 4096 and rects/quads ≤ 256, reusing the original PDF geometry/selector validators. Responses add nullable client_id/deleted_at.
- New `app/services/content/core/local_annotation_service.py`: `GET /api/content/annotations/local` reads 100-row numeric-ID keyset pages for the same user/source/revision, tombstones included; once a sweep finishes, the next sweep starts from the beginning, so deletions of old IDs can never be skipped forever by the cursor. `POST /api/content/annotations/local/replay` uses exact command receipts in the `pdf-annotations` domain; the same UUID with a different payload/domain is rejected, while an original retry returns the stored result; new operations still verify access permission and pin the exact PDF revision and page count.
- The original `content_annotation_service.py` create/delete paths accept `commit=False` for replay use; effect, receipt, and `record_desktop_local_mutation_if_enabled(...commit=False)` commit in one transaction and roll back on failure. The outbox write for legacy create/delete also moved into the service transaction, so the router no longer writes a second time. A client UUID must not be reused after deletion; a delete that has not yet received the create reply can still find the same annotation by client_id.
- New frozen helper `app/db/local_annotations_v1.py`, Alembic `82ebe4f61029_local_pdf_annotations.py` (down_revision `71dad3e50918`), and Desktop Local-Only schema **revision 26**. They only add the missing columns/indexes and stay compatible with the current create_all; if client_id or tombstone values already exist, downgrade is refused. **No migration was executed and there is no SQL-compilation qualification.**

### 0.2 Shared durable owner, API, and registry are written

- New `packages/api/src/endpoints/content-annotations.ts` uses the generated schema and exposes bounded sync/replay. The main agent found that the old `authService.getWithTimeout/postWithTimeout` overwrite the parent signal, so this wrapper uses `runWithRequestDeadline` + `apiGet/apiPost` to preserve cancellation; the global auth implementation was not changed.
- New `packages/shared/src/pdfAnnotations/contracts.ts` defines `PdfAnnotationsPort`, number or `client:<UUID>` IDs, the geometry allowlist/parser, and bridge budgets; the new focused export `@lumoralingo/shared/pdf-annotations` keeps WebView from depending on the shared root barrel.
- New `localData/features/annotations.ts` and the `pdf-annotations` collection: local create/delete and the pending operation land atomically; the create client UUID doubles as the operation UUID, and delete uses `newLocalEvidenceId()`. **Do not change this back to `newReadingProgressWriteId()`: that is a process/counter string, not the UUID the protocol requires.**
- The per source/revision edit checkpoint fences local writes, remote acquisition, replay failure, and ack at once. Sync progress and admission live in `resource-snapshots`, so one transaction can write annotations/progress/admission together with the single fence; two sequential writes would leave a race, and the main agent's source now makes this atomic.
- Replay **clears only the exact operation and advances the marker**; it never upserts an old create result on top of a newer delete. Status is projected from pendingOperation. Remote ingestion protects pending entries, and a terminal tombstone is not resurrected by an older live row. Failure states keep geometry/intent; conflicts and restrictions refuse further deletion and never silently switch revision.
- The local list returns at most 16 rows per page, with roughly a 256 KiB character budget carried into later pages; native messages cap at 512 KiB of characters. Remote pages hold 100. The Web wrapper aggregates along the cursor and rejects a repeated cursor. Normal reads go local first with an independent refresh; only an explicit refresh waits on the network.
- `existingOwners.ts` drops the old annotations online-only declaration; `productRegistry.ts` points at the real shared owner, and the platform set now includes Mobile. Web/Mobile bootstrap register `registerPdfAnnotations`, and the registry regression was synced to the command/recipe. Registered for 19 features still does not mean qualified.

### 0.3 Web/Desktop and Mobile native bridge are wired in the source

- `apps/web/src/api/contentAnnotations.ts` becomes a domain port adapter: plain Web/Desktop use their selected business runtime, while a native session uses `createNativePdfAnnotationsPort`. If the required persistence is missing it fails rather than falling back to the old HTTP write or WebView IndexedDB.
- `usePdfAnnotations.ts` and `MobilePdfReaderView.tsx` are wired to subscribe/unsubscribe, a stable create intent UUID, a duplicate-create guard, and post-commit UI updates; deletion no longer optimistically removes first and then restores the whole set. On background updates they do an independent local-only re-read instead of starting a refresh loop. PdfJsPage / bridge highlight IDs became number|string, and the delete wrapper's new signature is `(id, documentRevision, sourceId)`.
- New shared `pdfAnnotations/bridge.ts` / Web `lib/nativePdfAnnotations.ts`: only list/create/delete for the current session/source, with strict UUID/revision/geometry/cursor checks, a monotonic request ID, 4 pending requests, and a 15-second deadline. The existing envelope / URL guards are kept. create first validates the same revision and page count through the existing native cache host's `restoreManifest("en-US")` and sends no provider/manifest HTTP.
- Native `WebViewPdfReaderScreen.tsx` / `pdfBridge.ts` mount the same native local-data owner, forward change notifications and fixed error codes, and retire the old session on cleanup. After the subagent returned, the main agent added two things: while the database is still in activation, a request waits for the same runtime instead of being permanently locked to an unavailable port; and the host uses `runWithRequestDeadline` to release the pending slot of a stalled read.
- This bridge **has not solved retained-access admission for native PDF**, see §0.6. A wired native outbox must not be read as “re-entering PDF after days offline is supported”. Full PDF bytes / shell launch also remain governed by their own original owners and qualification boundaries.

### 0.4 All new/adjusted regression source is unexecuted

- `tests/test_local_pdf_annotations.py`: real SQLite/indexed resource permissions with receipt/outbox; exact retry, changed payload/domain, account isolation, client_id create→delete, numeric legacy tombstone, a fresh rescan of the 100-row pagination, whole-transaction rollback when failure is injected after a real outbox flush, retry with the same UUID, and a single writer across the legacy/local routers. A local savepoint preserves the seed data. Provider bytes, HTTP authentication, and PostgreSQL concurrency are outside what it proves.
- `tests/test_local_pdf_annotations_migration.py`: real SQLite historical columns/rows, helper/Alembic additive/rerun/current-create_all paths, the account unique index, non-empty identity/tombstone values blocking downgrade, rollback/reopen on DDL/ledger failure, and LocalOnly revision 26. The minimal historical ledger does not claim to cover the earlier 1–25 upgrade chain.
- The existing `tests/test_content_annotations_router_unit.py` and `test_content_annotation_models.py` gained nullable fields, strict local envelope/geometry, route argument passing, and soft delete/savepoint coverage.
- `packages/shared/src/localData/features/annotations.test.ts`: both the SQLite and IndexedDB adapters, offline create/delete, exact-UUID retry, a lost reply, a late create ack protecting a later delete, failure/acquisition fences, pagination/character budget, invalid responses, commit failure, and A→B→A. **Its restart helper currently rebuilds the runtime but reuses the already-open storage; this is not a qualification for a real database close/reopen or process termination.**
- `pdfAnnotations/bridge.test.ts` and Web `nativePdfAnnotations.test.ts`: foreign envelope/source/geometry/cursor/expiry/pending, a lost IPC reply, notifications/pagination, and no browser-DB fallback. The main agent read both files in full and later added the stalled-read deadline/slot regression and a host-forwarded AbortSignal assertion.
- Web `contentAnnotations.behavior.test.ts` was rewritten around port boundaries; `usePdfAnnotations.test.tsx`, `PdfReaderView.selectionAnnotations.behavior.test.tsx`, and `MobilePdfReaderView.behavior.test.tsx` were synced to the new UUID/subscribe/delete arguments and commit-before-UI behavior. The main agent read the new adapter test and the UI diff. **The definite breakpoints below are still unfixed.**

### 0.5 Reading/Study outer-layer re-review and the concrete epoch fix

This round read `useReadingContentReadModel.ts`, `useSentenceStudyReadModel.ts`, `loadReadingContent.ts`, and `loadSentenceStudyContent.ts` in full, and inspected learning preparation plus the real call sites; not all UI/account callers or the Phase 6 audit were completed.

The old assertCurrent/catch in `loadReadingContent.ts` only compared scope strings, so a late state failure could wrongly invalidate the new A after an A→B→A switch. It now captures the `cache.getAdmission()` object, cancels its subscription when the scope changes, compares the same activation in publication/failure/catch, and releases the subscription in finally. `loadSentenceStudyContent.ts` got the same admission comparison and bookmark binding, rejecting an old activation before handling a denial. New late-200/403 A→B→A regression source was added to `loadReadingContent.test.ts`; it was not executed. The existing Study A→B→A cases are kept.

Phase 6 only did a limited source-path search and read Web eslint output; **no AST import-boundary guard, complete legacy exemption inventory, or full cleanup was added**. Do not count that search as Phase 6 completion.

### 0.6 Definite open breakpoints: the next round starts here

1. **First fix the two inconsistencies between test assertions and the async interface that were just discovered.** The main agent ultimately made `createLocalPdfAnnotation`, `removeLocalPdfAnnotation`, the port create/remove, and Web `createContentAnnotation` async so that geometry/missing-owner errors are not thrown synchronously. Reading the subagent's tests at the very end revealed:
   - The last native geometry case in `packages/shared/src/localData/features/annotations.test.ts` still has two `expect(() => createLocalPdfAnnotation(...)).toThrow(...)` assertions; they must become `await expect(...).rejects...`.
   - In the “fails when durable ownership is missing” case of `apps/web/src/api/contentAnnotations.behavior.test.ts`, create still uses a synchronous `.toThrow` and must likewise become async rejects.
     After the user stopped, **these three assertions were not fixed**; do not hand this off directly or claim the regressions are consistent.
2. **The Mobile retained-local admission gap is confirmed and not yet changed.** `packages/store/src/modules/auth/store.ts` restores a retained binding with `displayUntil=null, retainedLocalAccess=true`; `WebViewPdfReaderScreen.tsx` still requires displayUntil/token, times by deadline, and renders on `accessToken && session`; and the `apps/web/src/lib/nativePdfSession.ts` bootstrap still forces a non-empty token and a 24h deadline. So without a valid token, or after the lease expires, the annotation native bridge cannot open through that entry at all. The next step needs an **explicit retained-session admission contract** built on the real auth owner plus scope retirement/revocation; it must not stuff in an infinite future time or remove all authorization. The connected owners are already located:
   `utils/pdfReaderSession.ts`, `pdfPageProgressBridge.ts`, `pdfResumePreview.ts`, `clientCache/pdfReaderCacheBridge.ts`, Web `nativePdfSession/Runtime/CacheStorage/ProgressStore/Annotations.ts`, and the Mobile host. Only these relevant passages were read so far, and no version change was implemented.
3. **PDF sync/status/UI still needs a final integration review.** Geometry/journal for conflict/restricted is preserved, but the direct recovery actions for read failures/admission state, the status display, and create/subscribe/delete interleavings still need a full product check; the current generic error copy is not a complete conflict-recovery experience. The strict local parser also runs on remote historical rows, so it must be checked whether legacy allows larger bodies/rect lists that need a separate compatibility projection — historical annotations must not be silently dropped. The main agent wrote no coverage exemptions.
4. **Identity/fence and long-term pending semantics still need later qualification.** The shared regressions use real adapters but were not run; nativeStorage/IPC was not run; the backend unique-key mapping/concurrency locks and the migration need real PostgreSQL. The user's execution ban remains in force.
5. **Execution and maintenance docs are still behind.** This round only updated the annotations source contract in `docs/playbooks/local-data.md`; execution, PDF runtime, and the database/desktop-directory maintenance docs were not synced. Execution does not yet include the recent Notes/registry/cache/Worker/Unicode rounds or this round's annotations. After the user stopped, only this document was updated.
6. The persistent needsRevalidation, Worker exact-Vary/ASGI response headers, and Unicode generation metadata from the original §0A, along with the earlier Reading/Clip/Notes/catalog work, are all preserved — do not redo them. The Worker was not touched this round.

### 0.7 Subagents, static generation, and stop state

| Subagent / ID                                     | Actual scope and status                                                                                                                                                    |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `annotation-backend` / `13ab8bfe-88c7-42d`        | Finished; the 8 designated backend schema/ORM/service/router/migration files; the main agent read the actual production source/diff                                        |
| `annotation-native-bridge` / `4c08ff2d-38f8-4d9`  | Finished; shared host, Web client, native wiring, and 2 test files; the main agent read the real implementation and the full tests and added the deadline/activation fixes |
| `annotation-protocol-tests` / `675721c9-1685-433` | Finished (turn-limit report PARTIAL); 2 new backend tests and adaptations to 2 existing tests; the main agent read the actual source/diff, not executed                    |
| `annotation-client-tests` / `90516db3-7031-4bc`   | Finished; the dual-adapter test, the Web port test, and adaptations to 3 UI tests; the main agent read all new tests and the UI diff and found the §0.6 async breakpoints  |

All four full returns were read and no agent is running; a PARTIAL/written report from an agent must not be treated as passing. This round the main agent itself wrote the shared owner/contracts/API/types exports, registry/bootstrap, Web port/UI, Reading/Study epoch, and the Local data playbook; nothing whose design was not understood was delegated wholesale.

This round ran exactly one permitted static generation (the generator imports the app to export the schema and starts no server); it exited 0 and both files were updated:

```bash
cd /e/github/lumoralingo-local-first
UV_PROJECT_ENVIRONMENT=C:/work/lumoralingo/.venv UV_NO_SYNC=1 node scripts/generate-api-types.mjs
```

The output is `packages/api/src/schema.d.ts` and `apps/web/src/types/schema.d.ts`, including the new LocalAnnotation contract. `pnpm check:api-types` and other checks were not run, and the Unicode/Worker ticket artifacts were not regenerated this round.

At the stop point, read-only confirmation showed main HEAD `007d054edcbe130960565345bab1abce3024a81f` (ahead 6) and Worker HEAD `452bd922ba7f3a9f805a96979b1f51ca145fd8be`. The Worker still has six dirty files: `src/retention.ts`, `test/cache-observation.test.ts`, `test/fixtures.ts`, `test/offline-ticket-v3.json`, `test/retention.test.ts`, `test/ticket.test.ts`; the Worker was not written this round. The main directory keeps all original dirty/deleted/untracked source.

This round applied the `native-data-fetching` skill; the user's deferred-verification instruction takes precedence. The self-evolution audit was done: this round produced no new long-term conclusions backed by executed verification, the local self-evolution index is still unavailable, and no long-term memory was written. No install/sync, no worktree creation/reset, no commit/push/PR/merge/deploy. After the user's stop instruction, only read-only status and this handoff update.

## 0A. Previous-round history: cache, Worker, and Unicode (preserved — do not redo)

### 0A.1 Persistent cache revalidation has replaced the previous round's intermediate state

The previous round's breakpoint — “refresh keeps the revision row but never marks it as needing revalidation” — now has complete source:

- `packages/shared/src/clientCache/types.ts` adds the optional boolean `CacheEntry.needsRevalidation`. A per-domain refresh with no denial advances the generation, deletes temporary rows, and marks valid revision-retained rows as true in the same transaction, preserving payload, ETag, retention, validatedAt, and retainUntil. Domainless clearing, explicit clear/repair, and denial still delete.
- `memoryStorage.ts`, Web `indexedDbClientCache.ts`, and `sqliteStorage.ts` all implement that semantics. IndexedDB updates the actual entry and re-checks its scope/key/domain/ETag instead of trusting a metadata marker. SQLite adds the column **in place** as `INTEGER NOT NULL DEFAULT 0` and does not bump the storage version that would otherwise force a destructive rebuild; reads convert to boolean and commits write 0/1. Refresh reads only key/retention/ETag, then preserves or deletes each row after parsing the marker, no longer judging by `retention IS NULL` alone. Commit in all three adapters rejects non-boolean fields.
- `clientReadCache.ts` counts the marker as stale. cacheOnly may display without requesting; a normal read still sends the original validators inside the old fresh window; unavailable keeps the body and the marker. A new successful 200/304 commit carries no old marker, so it clears it; a late commit from an old generation cannot clear a new refresh marker.
- `hooks/useClientReadQuery.ts` returns zero staleTime for a stale result; `useClientReadInfiniteQuery.ts` computes freshness from per-page staleness and the earliest actual validation time, so appending/restoring one page does not renew the whole data set. A Query remount after an offline failure must retry validation and must not become fresh just because it was displayed.
- Desktop `clientCacheIpc.ts` and shared `pdfReaderCacheBridge.ts` validate/forward the boolean field, and the read snapshot keeps the marker as-is. The Desktop reason/mode forwarding added earlier is still in place. The Web native PDF adapter and the Desktop preload already pass the complete entry through, so no separate field protocol is needed.
- `docs/playbooks/client-read-cache.md` now documents the persistent marker, the original validation time, in-place upgrade, and the bridge contract.

**New/extended regression source, none of it executed**:

- shared `localRetention.test.ts`, `sqliteStorage.test.ts`, Web `indexedDbClientCache.retention.test.ts`: fresh → refresh → SQLite/IDB close/reopen → cacheOnly stale → retained on a failed conditional request → marker cleared on a successful 304/200, plus old generation, denial, in-place upgrade of an old SQLite schema, invalid retention, and transaction rollback.
- `useClientReadQuery.test.tsx`, `useClientReadInfiniteQuery.test.tsx`: refresh fails inside the fresh window, then unmount and remount keeps displaying and requests again. The main agent manually supplied the AbortSignal required by the new prefetch call.
- `apps/desktop/scripts/client-cache.test.mjs`: real preload/main/SQLite marker forwarding, clearing on a successful commit, and rejection of a non-boolean over IPC.
- `pdfReaderCacheBridge.test.ts`: marker forwarding through retained preview/read/commit. The old fixtures still used a locale argument, but the current PDF manifest is locale-independent; this round removed the old key argument and changed the cross-locale restore expectation to the same manifest.

The previous round's `{ localRecords: true }` in `mutationInvalidation.ts`, the bootstrap on both endpoints, and the removal of the redundant progress→cache refresh subscription are all kept; this round did not rewrite those earlier migrations.

### 0A.2 The two Worker/backend audit findings were re-checked by the main agent and fixed in source

1. **Vary mismatch**: the real backend `local_retention_headers()` already includes Local Profile, and the Worker's exact-check constant indeed omitted it. This round `src/retention.ts` standardizes on:
   `Authorization, X-Lumora-Local-Profile-ID, X-Lumora-Delivery-Capability, Accept-Encoding, X-Lumora-Accept-Delivery`.
   Strict equality checking is kept. Worker `test/fixtures.ts`, `cache-observation.test.ts`, `retention.test.ts`, and `ticket.test.ts` were synced; source was added for image/PDF authority missing the Profile being rejected before fetch/cache, plus a full-Vary assertion. In the targeted source search the old Vary survives only in that negative fixture.
2. **A route overriding the success policy**: `app/api/routers/content_interfaces/content_delivery.py` adds `_finalize_delivery_headers`, used on handler return and at every ASGI response-start for that router. Only the 200/206/304 policy for which the owner granted the marker is kept; control/error is forced to private/no-store and the three retention fields are removed. Accept-Delivery is not added twice when it is already present in Vary. The chapter `_CoreBody` only updates headers/status on the first body read; the final ASGI wrapper can see that result and does not prematurely treat a lazy success or failure as final.
3. **A shared real-signature sample on both sides**: the claims in Python `tests/test_content_delivery_tickets.py` now call the real `local_retention_headers` and keep fields such as ETag. Using the production `DeliveryTicketClaims`, `DeliveryTicketSigner`, and header owner, one synthetic wire form was statically generated and written to:
   - main repo `tests/fixtures/content_delivery/offline_ticket_v3.json`
   - Worker `test/offline-ticket-v3.json`
     No test module was imported/executed and no signer verify was run; the main agent confirmed by read-only comparison that both files hold identical content. The ticket is still v3, authority/public descriptor are still v1, and the signature derivation context is still `lumoralingo:content-delivery:ed25519:v2`.
4. **Real-router regression source**: new `tests/integration/test_content_delivery_retention_headers.py` uses the real router/APIRoute/httpx ASGITransport, a controlled admission owner, and the real `ManagedStreamingResponse`. It covers GET/HEAD 200/206/304 for cover/image/PDF/independent read, exact headers/unique Vary, descriptor/resolve, auth/argument/return errors, and the chapter 200/304/502/open-error that is only finalized after the first iteration. No provider/DB/external network. The main agent read it in full and checked it against the real streaming owner; **it was not executed**.
5. `docs/playbooks/s3-storage-foundation.md` gained the exact Vary, the real fixture, and the final ASGI header contract, and one stale chapter V2 opt-in sentence was corrected to V3.

These six Worker files are the dirty set for that round: `src/retention.ts`, `test/cache-observation.test.ts`, `test/fixtures.ts`, `test/offline-ticket-v3.json`, `test/retention.test.ts`, `test/ticket.test.ts`. There was no Wrangler run, type generation, gate, deployment, or new commit.

### 0A.3 The Unicode artifact now carries versions; runtime qualification is still not done

- `scripts/generate-lexical-casefold.py` now first compares the running Python minor with the task root `.python-version` and exits before writing any file if they differ.
- `lexicalCasefold.json` became `{ format: 1, pythonVersion, unicodeVersion, mappings }`; `lexicalIdentity.ts` reads mappings and exports `lexicalIdentityUnicodeVersion` as engineering provenance metadata.
- The permitted static generation command run that round:
  `/e/github/lumoralingo/.venv/Scripts/python.exe /e/github/lumoralingo-local-first/scripts/generate-lexical-casefold.py`
- The actual output is **Python 3.13 / Unicode 15.1.0 / 297 casefold exceptions**. Do not guess Unicode 16 from the Python minor. The generator did not perform a cross-runtime comparison.
- `docs/playbooks/unified-unfamiliar-highlights.md` documents the generation provenance and qualification boundary. NFKC and fallback lowercasing in JS/Hermes still depend on its runtime; the metadata does not remove that verification need.
- Neither API schema declaration was changed or regenerated that round; there is no new backend schema contract.

### 0A.4 Remaining API/feature boundaries and work not done that round

- **PDF annotations still had a real offline capability gap, and the new protocol implementation had not started.** The main agent had read the existing schema/service/router, the Web API wrapper, the body of `usePdfAnnotations.ts`, and the registry declaration. The existing create/delete is a standalone integer-ID plus PDF revision/geometry protocol that commits inside the service; it must not be treated as closing the eligible gap by applying the Notes UUID command or by declaring it online-only.
- **That round also located the Mobile entry point**: `apps/web/src/views/pdf/MobilePdfReaderView.tsx` also uses `contentAnnotations`, and the native host lives in `apps/mobile/src/features/pdf-webview/WebViewPdfReaderScreen.tsx` with an existing session/cache bridge. The `existingOwners.ts` annotations declaration then listed only desktop/browser, so its scope still needs checking and completing. Only locating was done here; the Mobile reader/host were not read in full and not modified. A later round must consider a native business-store/session bridge so the embedded WebView cannot silently add a second IndexedDB outbox.
- The continued API outer-layer review had read `loadReadingContent.ts`, `loadSentenceStudyContent.ts`, `useSentenceStudyReadModel.ts`, the Web Sentence Study `api.ts`, the API `local-learning.ts`, plus roughly the first 410 lines of `useReadingContentReadModel.ts` and the learning owner's preparation/projection sections. A line-by-line audit of every outer layer and UI/account-switch caller was not completed, and that round neither changed the learning protocol nor claimed whole-product completeness on that basis.
- The previous round's two API default-field fixes, the Notes fence, the Desktop Clip full-catalog API, and the product registry/bootstrap are all kept; see §0.5. The previous round's i18n diff audit found no definite missing keys; that round did not change or regenerate locale/catalog.
- **Execution had not been synced with the last two rounds**: `2026-10-04-local-first-execution.md` still held the earlier Reading-material continuation content and did not include the previous round's Notes/registry/catalog/default fields or that round's refresh/Worker/Unicode work; this handoff is authoritative. The Local-data playbook already carried the previous round's registry; the client-read-cache/S3/Unicode playbooks were changed that round, while the remaining maintenance contracts such as the Desktop catalog still awaited integration.
- After the user stopped, only this handoff was updated. No further PDF implementation, additional audits, or commit preparation happened.

### 0A.5 Summary of preserved previous-round results (do not re-implement)

- `features/notes.ts` captures the `notes:edits` checkpoint before reading existing/latest, uses ifCheckpoint for local edits and replay failure, and advances the single marker on failure. The 32 SQLite/IndexedDB interleaving expansions are written but not run.
- `DesktopDirectoryPage/listDirectoryPage` runs through main/preload/shared/Web with a 2000-item keyset and complete/partial/unavailable states; the Clip owner only cleans up after a complete enumeration. Errors do not masquerade as an empty directory, and an old shell or an abnormal cursor is rejected. The VM `process.platform` fixture was added, not run.
- `productRegistry.ts` composes 19 features; declaration preparation, the actual command/replay owner, the recipe, and bootstrap composition are all wired, and coverage status is only registered.
- `preferenceJournal.ts` supplies defaults for optional schema fields; `vocabulary.ts` returns items explicitly for local wordbooks, refuses to sync a remote payload that is not an array or lacks items, and does not delete an existing wordbook.
- The existing Reading-material dual representation/image reopen, fair preparation, Reading/Clip PostgreSQL regressions, savepoints, failure fences, and Clip lease/budget/offline-playback source are all preserved. None of the qualification runs were executed.

### 0A.6 That round's subagents, execution, and stop state

| Subagent / ID                                      | Actual scope / completion                                                                                                                                                                 |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cache-refresh-storage` / `284326a8-76f3-4e2`      | Finished; only the memory/SQLite/IndexedDB storage and the three retention test files; the main agent read the actual adapter diff and the new tests                                      |
| `worker-retention-vary` / `09e04999-56f9-48e`      | Finished; Worker constants/fixtures/tests, the Python ticket test, and the statically generated synthetic signature samples on both sides; the main agent checked the actual diff/samples |
| `delivery-route-regressions` / `6a330115-2297-490` | Finished; only the new 421-line delivery-headers integration regression source; the main agent read it in full and checked the router/streaming contract                                  |

The main agent additionally changed the types/read owner, the single-page/paginated hooks and their tests, the Desktop/PDF bridge and its tests, the backend route wrapper, the Unicode generator/consumer/artifact, and the matching playbook. No subagent is running.

At the stop point read-only confirmation showed main HEAD `007d054edcbe130960565345bab1abce3024a81f` (ahead 6) and Worker HEAD `452bd922ba7f3a9f805a96979b1f51ca145fd8be` (the six dirty files above). The main repo kept every existing dirty file, tracked deletion, and untracked source, with no worktree created/reset. The two permitted static generations were the paired ticket fixture and the lexical casefold artifact; no tests, collection, typecheck, lint, formatter, build, services, devices, migrations, gate, or `git diff --check` were run, and there was no install/sync, commit/push/PR/merge/deploy.

That round applied the diagnosing-bugs, native-data-fetching, and workers-best-practices skills; the user's deferred-verification instruction took precedence over the skills' run steps. The self-evolution audit was done and the task directory's `docs/local/self-evolution/README.md` still does not exist; no new long-term conclusions backed by executed verification were added, so no long-term memory was written. After the user's stop instruction only read-only status/files and this handoff were touched.

## 1. Constraints that must carry forward

- Continue this task only in `C:/work/lumoralingo-local-first`. The tool's default cwd may still be `C:/work/lumoralingo`; use correct absolute paths or change cwd explicitly for every write.
- Write task documents in English and push forward autonomously, preserving the entire dirty worktree. Do not reset, clean, or create a worktree, and do not modify other sessions' work in the original checkout.
- **Subagent authorization has been updated**: the user's words were “you can use Trivial to help you implement, because it is faster than you, but you should make clear what the subagent should do”. An understood local implementation with a clearly bounded file scope may be handed to Trivial, with the main agent checking the actual changes. Do not infer from this that Explore, Validator, workflows, or worktree creation are authorized too. Never outsource an investigation and implementation that is not yet understood.
- **Verification execution stays deferred**: the user previously stated that other sessions occupy the environment, so do not run tests, typecheck, lint, build, app/backend startup, emulators, or device verification. Writing regression test source and generating the static artifacts needed for implementation is allowed; run gates only after the user explicitly lifts the restriction or hands the work to a verification session. A plain “continue” and this round's Trivial authorization do not lift it.
- API schema generation counts as permitted static-artifact work; the generator imports the app to export the schema and starts no server. It must not be used as an excuse to run `pnpm check:api-types` or a full gate. This round successfully generated both declarations, including the LocalAnnotation contract; see §0.7 for the command.
- The current delivery choice is **local commits only**, completing the source portion of the [Phase 0–6 plan](2026-10-04-lumoralingo-local-first-implementation-plan.md). Earlier push/linked-PR goals are historical and do not authorize publishing now. No merge or deployment; all runtime qualification remains deferred. Do not describe local commits as passed phases or release readiness.
- Earlier commits used `-c core.hooksPath=.local/deferred-hooks` to defer hooks. Only reuse that once the source is converged and a commit is actually being prepared; a draft with definite integration gaps must not be committed as a completed phase.
- The other 27 local commits in the original checkout are not part of this task. Keep both existing task worktrees; do not check out HEAD in a way that loses the new domain files.
- The primary acceptance platforms are native Mobile and packaged Desktop (Remote / Local-Only); Web shares the local-data semantics but gains no browser offline-startup guarantee. Report source completion and platform qualification separately.

## 2. Branches and workspaces

| Item                        | Directory                                            | Branch / recorded HEAD                                                  | State this round                                                                                                         |
| --------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Main task directory         | `C:/work/lumoralingo-local-first`                  | `feat/product-local-first` / `007d054edcbe130960565345bab1abce3024a81f` | ahead 6; keeps every Phase 5 dirty/deleted/untracked file, and this round added PDF annotations and updated both schemas |
| Worker task directory       | `C:/work/lumoralingo-content-delivery-local-first` | `feat/product-local-first` / `452bd922ba7f3a9f805a96979b1f51ca145fd8be` | not changed this round; keeps the previous round's six dirty files, see §0.7 / §0A.2                                     |
| Original main-repo checkout | `C:/work/lumoralingo`                              | used by other sessions                                                  | this round only read skills; no source or dependency writes                                                              |
| Original Worker checkout    | `C:/work/lumoralingo-content-delivery`             | original working directory                                              | unrelated files preserved                                                                                                |

The full HEAD values were confirmed read-only with `git rev-parse HEAD` at the stop point; no commit was created this round. Main repo baseline `1fe497ba85ef90d6c3323719314886b1f36a03e6`, remote `https://github.com/lumoralingo/lumoralingo`. Worker baseline `84406b7`, remote `https://github.com/AHGGG/lumoralingo-content-delivery.git`; the Worker's actual remote base branch still needs to be queried before opening a Worker PR.

Existing main-repo commits:

1. `7435e6749` — `docs(local-data): track product-wide implementation contract`
2. `2e40131af` — `feat(local-data): add durable scoped repositories and native adapters`
3. `1e50eb153` — `feat(auth): separate native retained access from expiring sessions`
4. `e52698029` — `feat(content): retain approved representations by identity and revision`
5. `09fd8df40` — `feat(local-data): persist catalogs and prepare native reading journeys`
6. `007d054ed` — `feat(local-data): journal activity and reconcile immutable statistics snapshots`

Worker has committed `452bd92` — `feat(delivery): bind retained content to v3 ticket selections`.

**Do not redo Phase 4.** Use `git status --short` and `git ls-files --others --exclude-standard` to get the complete source inventory; do not rely on a fixed file count. `git diff --stat` does not include untracked files. The worktree also contains increments from earlier sessions such as the i18n locale/catalog work and old-adapter cleanup, which must not be missed just because this round focused on audio and learning transactions.

## 3. Reading order and environment

1. The root `AGENTS.md`; before touching the backend also read `app/AGENTS.md`.
2. The [implementation plan](2026-10-04-lumoralingo-local-first-implementation-plan.md) §12–14, Phase 5/6, and the acceptance matrix.
3. The [execution inventory](2026-10-04-local-first-execution.md), [Local data](../playbooks/local-data.md), [Content Review](../playbooks/content-review-queues.md), [Podcast runtime](../playbooks/podcast-system-runtime.md). Execution has been synced with the earlier Reading-material increment but not with this round's §0; this document is authoritative for the exact breakpoints and constraints.
4. [Backend testing](../playbooks/backend-testing.md), [API client](../playbooks/api-client.md), [shared hooks](../playbooks/shared-hooks-view-model.md), [async database boundaries](../playbooks/async-database-session-boundaries.md), [Managed Podcast audio](../playbooks/s3-storage-foundation.md#managed-podcast-review-audio).
5. For delivery, consult [Post-change verification](../playbooks/post-change-verification.md); the user's deferred-verification constraint takes precedence.

Earlier notes recorded that the task worktree has no `.agents/`; this round read `docs/local/self-evolution/README.md` again and it still does not exist. The previous round read and applied `.agents/skills/native-data-fetching/SKILL.md` from the original checkout; this round read `diagnosing-bugs/SKILL.md`, with the user's deferred-execution constraint taking precedence, so its reproduction steps were not run. Nothing was written to the original checkout. The self-evolution audit was completed before handoff with no new long-term memory: this round's source reasoning and fixes were never executed for verification, so they are not promoted to long-term verified conclusions.

Earlier dependency notes: the task directory does not have a complete dependency install and has no `.venv` of its own. The ignored `node_modules/openapi-typescript` junction points at a package that already exists in the original directory, which does not mean the whole workspace dependency set is usable. That round ran no install, sync, formatter, or API generation command.

## 4. Committed foundation

**§0A and §4–9 preserve historical handoff detail. Terms such as “this round / latest continuation / not generated this round / annotations not yet implemented” refer to their own historical sessions; the current PDF implementation, generation records, stop state, and to-dos follow the new §0 and §10–12.**

These phases still await deferred run verification:

- Standalone business store: Mobile/Desktop SQLite, Browser IndexedDB; atomic records/checkpoint/intent commits, scope epoch, and exact operation/sequence receipts.
- Native retained-local auth binding kept separate from the token/display lease; logout/removal/known revocation retires account admission.
- Content retention bound to key/revision/ETag; backend and Worker ticket/negotiation are paired at **v3**. descriptor/authority remain v1 and the signature derivation context remains `lumoralingo:content-delivery:ed25519:v2`; do not mechanically replace every “v2” occurrence.
- Podcast catalog, library, trusted open targets, Reading catalog/neighboring-chapter preparation, Home Continue, the image owner, and Web/Desktop bookmark wiring.
- Phase 4 activity journal, immutable statistics snapshots, exact inclusion, Review millisecond precision, cross-date reprojection, Podcast context, and the Android native timing handoff.

Android Media3 timing must be accepted after rebuilding the native shell; the existing installed builds must not be claimed to support the new path.

## 5. Inherited Phase 5 worktree

| Area                     | Main files / state                                                                                                                                                                        |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Generic command receipts | `local_command_orm.py`, `local_command_receipts.py`, `app/db/local_commands_v1.py`, Alembic `71dad3e50918_local_command_receipts.py`; wired into ORM/local schema, migration not executed |
| Podcast lists            | `features/podcastLists.ts`, `podcastEpisodes.ts`, `podcast_local_list_service.py`, Web/Mobile favorites/playlists wiring                                                                  |
| Notes                    | `features/notes.ts`, API `contentNotes.ts`, backend note sync/replay; UUID, expected-version, conflict body, and tombstone                                                                |
| Vocabulary/wordbooks     | `features/vocabulary.ts`, `lexicalIdentity.ts`, `lexicalCasefold.json` and the generator script; full wordbook revision, mastery/highlight owner                                          |
| Preferences              | `preferences/preferenceJournal.ts`, the shared hook, and backend receipts; field identity and the frozen sending batch                                                                    |
| Audio/visual             | `features/audio.ts`, `visual.ts`, retained JSON/projections, Web PDF raster, Mobile/Web player                                                                                            |
| Dictionary/AI/voice      | `features/savedResults.ts`, `voice.ts`, dictionary retention, and the finished explanation/simplification/speech text                                                                     |
| Learning evidence        | `local_learning_schemas.py`, `local_learning_service.py`, `local_learning.py`, API `local-learning.ts`, `features/learning.ts`                                                            |
| Podcast Clip             | standalone local schemas/service/API, `features/podcastClips.ts`, `podcastClipAudio.ts`, and platform adapters                                                                            |

Earlier rounds already have regression source for Notes/Vocabulary/Lists/Audio/Preferences and local commands/learning/retention. This round did not audit every domain draft; a file's existence does not mean its tests pass.

## 6. Learning/Study and this round's transaction fixes

### 6.1 Existing source state

- `features/learning.ts` already has target-scoped persistent preparation backoff, per-candidate preparation, and partial queue projection; `learning.test.ts` already has source for “skip an unavailable item after an answered one”, “backoff survives restart”, and “a partial window does not wait for a missing subject”. The implementation can no longer be described as always taking `raw.items[0]`.
- `sentence_study_projection.py` computes studied/clear/unclear from the latest observation per sentence index, and historical lookups are kept. Regression source for repeated sentences, historical lookups, and the latest clause already exists; raw observations and diagnostic/profile effects remain append-only.
- The start effect in Web `PodcastEpisodeReviewView.tsx` includes `item?.learning_version` in its dependencies; the dirty mocks in the Web sentence-study API, the Shared Study hook, and the backend Study tests have already been adjusted, so a handoff must not claim they are still unadjusted.
- The `podcast` domain of `/api/learning/local/*` **means only whole-episode legacy content-review**. Sentence/Reading and Podcast Clip FSRS are not the whole-episode Podcast legacy scheduler.
- The bookmark paths in `useReadingContentReadModel.ts` and the imperative `loadReadingContent.ts` record active/recent and prepare Study evidence. See §6.5 for the latest candidates and the two chapter representations; the old description of active-only neighboring chapters and two 20-item lists is out of date.
- The Reading Review queue window is still 100; the latest material recipe reuses the Reading image owner and no longer always writes `assetsReady: false`, but there is still no audio-availability promise, and every run qualification is pending.

### 6.2 Changed this round: failure state and the local-write fence

`packages/shared/src/localData/features/learning.ts`:

- When preparation gets 403/404/410 for an old subject, it writes `failure: restricted` and the single checkpoint marker together in the same `ifCheckpoint` transaction.
- When replay saves a failure state it also advances the `${operation.id}:${failure}` marker, preventing a local write that read the Subject earlier from overwriting that failure state.
- 403/404/410 are all classified as `restricted`; 400/409/413/422 as `conflict`. The original evidence/journal/quarantine is preserved and not automatically rebased.

`learning.test.ts` gained two sets of real-adapter interleaving source: pause the correction's `storage.apply` so the replay failure lands first; or pause the preparation HTTP and the local answer so the restriction lands first, then release the old write. They cover SQLite/IndexedDB and 409/403/404/410, asserting that the old write is refused by the fence and the failure state survives. They use explicit Promise barriers and finally cleanup, and were not run.

### 6.3 Changed this round: generic backend test savepoint

`tests/test_local_learning_evidence.py` and `tests/test_local_record_commands.py` each gained a local `db(db_session)` fixture using `AsyncSession(join_transaction_mode="create_savepoint")`, modeled on the Clip tests. The root `db_session` is bound to an outer transaction, so a service rollback (including an exact receipt retry) could otherwise remove the seed data and earlier successful commits; the root fixture was not changed this round.

Both rollback cases now use `monkeypatch.context()` to inject the failure locally, asserting that the original Note/SourceItem/SourceItemUnit survive with no effect/receipt; after restoring the real callback the same UUID can retry successfully, and an exact retry keeps exactly one effect/receipt. The source helper copies the item ID before commit. None of it was executed.

### 6.4 Reading Item lock and the new PostgreSQL regression source

In `app/services/learning/local_learning_service.py`, `prepare_learning()` now passes `key_share=True` (with `read=False`, the default) to `with_for_update_if_supported(...)` when it reloads the Item in the Sentence/Reading branch, intending `FOR NO KEY UPDATE` on PostgreSQL.

The concrete wait chain reasoned out by hand: local preparation first holds `ReadingReviewItem FOR UPDATE` and then waits for the Session; online `record_reading_session_signal()` already holds the Session and needs the Item foreign key's `KEY SHARE` when creating a new `ReadingReviewEvidence`, which can form a cycle. NO KEY UPDATE still serializes ordinary Item writes while remaining compatible with that FK check.

**The lock change is still not reproduced by running, SQL-compiled, or verified; the latest addition is `tests/integration/test_local_learning_postgres.py`.** The main agent read the whole file and checked the prerequisite ORM/FK. The module is marked `integration + external` and uses a restricted loopback test/rehearsal PostgreSQL URL, an exclusive temporary schema, independent connections, database/task timeouts, and `pg_blocking_pids` wait observation; it shares no AsyncSession. The source covers:

- the online Session lock held first → local prepare waits for the Session → online inserts brand-new Evidence/Signal and commits → the local snapshot includes the new target/signal.
- an old-basis progress replay returns 409 with no receipt; a new-basis write and exact retry produce exactly one effect/receipt.
- two FK-compatible scenarios while the online path holds the Schedule: an ordinary-query Evidence insert and a session-start Session insert.
- both write orders for online/local Complete, with old-basis rejection, a single Transition, the original mapper/scheduler version, idempotent online completion, and a local exact receipt.

The staging tables include `LibraryEntry` because the permission predicate references it even on the plain-text branch. The source isolates cache invalidation and disables the Desktop outbox, so this regression does not cover Desktop outbox atomicity; that boundary is still carried by the existing Clip/generic-command regressions.

### 6.5 Latest continuation: shared material preparation for Reading/Study/Review

- New `packages/shared/src/localData/features/readingMaterial.ts`. `prepareReadingMaterial` does one chapter representation per round with at most two image fetches; retained text must be reopened cache-only and match the revision before textReady is recorded. Each source + includeSentences has its own checkpoint, image progress, and persistent backoff.
- Plain Reading on Web and Mobile both read `includeSentences: false`, while Study reads `true`. The old Mobile background default that only prepared true, and the old Review material that also prepared true, must not override the real Reading entry. `registerReadingPreparation` now defaults to false and rotates preparation across the false/true identities; it does not pass one representation off as the other.
- `readingPreparationCandidates` uses active plus at most the 20 most recent reading entries as roots and prepares the previous chapter and the next two by known catalog position; an already-saved chapter without a catalog can also be prepared. The catalog is searched across all `open-targets` pages, a sparse offset does not make a far-away unit a neighbor, and `reading:prepared` never becomes a recursive root.
- `reading:neighbors` stores the candidate rotation position. Failures and partial preparation also advance the rotation, and a new active identity goes back to the priority position. Study evidence reuses the full bounded neighborhood and additionally keeps the 20 most recent prepared entries as a supplement for entries such as Review, persisting the rotation. Study can no longer be described as scanning only two 20-item lists.
- `learning:reading-material` reuses the shared owner, prepares the false representation and required images, and keeps its own queue cursor; the Web/Mobile bootstrap hands the same images owner to registerLearning. The Review window is still 100.
- `LocalImageOwner.prepare` gained a fifth optional `{ localOnly }` parameter. Before completion it reopens every image without network access; a missing hint/bytes/path or an I/O error makes the result partial. If the final check throws, the repair cursor stays on the failing image so retries do not keep skipping a missing image.
- A checkpoint commit failure is not swallowed, and retirement is not turned into an ordinary retry. A preparation result is only observed availability, not a permanent lease; on open, the actual content/media owner still checks the bytes after eviction. No audio/TTS preparation promise was added.
- New `readingMaterial.test.ts` and `readingPreparation.test.ts`: real SQLite/IndexedDB business adapters and the real ClientReadCache + memory content storage; images are a controlled owner stub, not a physical-file qualification. The source covers dual representations/cooldown/restart, temporary/revision/no-store/write failures, 2/2/1 image preparation, missing hint/path/bytes and exceptions, repair after a final read-only recheck returns false or throws, checkpoint failure/cancel/A→B→A, and active/recent/catalog beyond item 200/sparse offset/no recursion/rotation/Review false/Study neighbors not being truncated by the 20 prepared entries. The main agent read and checked the complete files and added two cases where the real `localImageOwner` with localOnly neither calls acquisition on success nor on missing bytes.
- All of the above is source only; no tests/collection/typecheck/lint/formatter/build were executed and no passing conclusion is claimed.

## 7. Podcast Clip source and this round's increments

### 7.1 Protocol and scheduling owner

Clip was already scheduled at baseline by the clip/item/session/answer paths in `podcast_review_service.py` plus the shared FSRS. The local protocol stands apart:

- `app/models/learning/podcast_clip_local_schemas.py`
- `app/services/learning/podcast_clip_local_service.py`, `podcast_review_projection.py`
- the `/local/prepare/{new|due}`, `/local/evidence`, and asset retention paths in `app/api/routers/learning/podcast_review.py`
- `packages/api/src/endpoints/podcast-clip-local.ts`, `podcast-review.ts`
- `packages/shared/src/localData/features/podcastClips.ts`, `podcastClipAudio.ts`
- `apps/web/src/lib/webPodcastClipAudio.ts`, `apps/mobile/src/lib/mobilePodcastClipAudio.ts`
- Web/Mobile bootstrap, the shared hook, and the clip pages on both endpoints

Explicit protocol version 1: preparation creates no session; `clip.start` freezes the ordered selection and `expected_session_id`; `clip.answer` references the start UUID and the Clip content/schedule basis and records comprehension/assistance. Receipt, domain effect, and Desktop mutation share one transaction; replay delegates to the original FSRS owner, and clients never generate Ratings, Transitions, or due dates.

The online and local paths share `lock_session_owner`. For a real numeric account it locks the `User` row; `key_share=True`, `read=False` intends PostgreSQL `FOR NO KEY UPDATE`. A non-numeric string test account does not take this lock path; SQLite or string-account tests must not be used to claim the lock order is verified.

### 7.2 Existing recovery, observation, and media wiring

- When restoring a server session it first collects the ready audio set, then rebuilds the complete pending selection in the preparation's original order; a new local session may choose a ready subset.
- The foreground tries at most 3 missing assets, gated by `runtime.canSynchronize()`; the background keeps failure backoff per Clip/hash checkpoint.
- The active-pointer/session checkpoint fence protects start, answer, and failed replay. Preparation holds an audio lease pin until the session/operation commits, then releases it.
- `resume(queue)` restores the active or unacknowledged session before inventory; even when the inventory window is empty or missing, it overlays its pending Clips.
- A 403/404/410 from preparation stores `clip:admission:{queue}`. `retry(queue)` can force preparation again; only a successful sync clears the restriction, and it must not clear replay conflict/quarantine.
- `usePodcastReview.ts` subscribes to scope/commit and re-reads after an action settles; request/observation fences, a busy ref handling duplicate clicks, late observations, and account switches. Session and inventory are read separately, a transient read failure does not revoke an admitted session, and saving an answer does not wait for an inventory refresh.
- Both endpoint pages manage leases by session/item/asset identity; an equivalent projection notification does not restart the player. A local-audio failure does not fall back to the raw URL, and explicit audio/load Retry is wired. On Mobile a late lease does not remove the new player, a construction failure releases the lease, and a pause failure still attempts remove.
- An earlier round already added number checks for `asset_id` / non-empty `session_id` in `podcastClips.ts` and normalized a missing `session_id` to `null`; no typecheck was run.

### 7.3 Audio boundary and this round's fixes

The standalone audio owner retains by account scope + Asset ID + canonical SHA-256, validates the retention key/revision, MIME, the full Content-Length, and SHA-256, and only publishes metadata after reopening the file. **16 MiB** per asset, **128 MiB / 256 files** per scope. Active sessions, unacknowledged sessions, and preparation/playback leases protect assets.

Background `{ evict: false }` keeps windows from evicting each other; the foreground may reclaim unprotected assets. If a server session's complete pending audio does not fit, the current behavior is unavailable/missing — it must not degrade into a partial restore.

**The actual fix this round** is the `audio()` entry of `registerPodcastClips`: it now captures the context first, then calls `audio.open(..., { localOnly: !runtime.canSynchronize() })`. start already had the synchronize gate but the player audio entry did not; now, when the selected source cannot synchronize, missing bytes report missing directly and already-saved bytes still open. Whether Desktop Local-Only can synchronize is still decided by the existing runtime's source reachability, with no new internet gate.

Mobile uses Documents `client-content/podcast-clips`; Desktop uses the existing restricted file bridge; Browser uses a standalone IndexedDB Blob store. This round manually read the Mobile File/FileMode chunked API and the Desktop return contracts for `saveFileToPath`, `readBinaryFile`, `statPath`, and `listDirectory`, without changing those adapters or running any platform verification. The Desktop listing has an existing item cap and returns an empty array on failure; a read-only check must not be treated as orphan-cleanup completeness or an IPC qualification.

When local access is not registered, the old online API/audio compatibility path still exists. Clip Plan, cutting, and the upload queue keep their own online/capability owner; uploaded temporary files are not the retained review audio store.

### 7.4 Previous-round backend regression source, manually checked this round

`tests/helpers/podcast_clip_local.py` provides SQL-only fixtures, specifying `user_id`, copying IDs before commit, and offering `command` / `start_request` / `answer_request`. It reads no audio files and calls no provider.

`tests/test_podcast_clip_local_evidence.py` uses a local savepoint fixture, and its source covers:

- preparation creates no session/schedule/receipt; exact selection and exact retry.
- server session restore rejects reversed/missing entries and, when online answers already exist, projects only the remaining selection.
- the same UUID with a different selection/outcome/assistance is rejected; a content change keeps the previous evidence.
- new/due answers keep the FSRS owner, the Good/Hard/Again mapping, the same Item/Schedule, and the original mapper/scheduler version; an exact retry adds no Transition.
- isolation cases such as a changed due schedule, cross-account selection/start receipt, same-account/different-account UUID, and an unselected Clip.
- it enables the real Desktop outbox writer and injects the failure **after the outbox flush**, rolling back session/items/answer/schedule/transition/receipt/outbox as a whole; after recovery the same UUID retries successfully with exactly one outbox record.

`tests/integration/test_podcast_clip_local_postgres.py` is marked `integration + external` and uses a restricted `LUMORA_TEST_POSTGRES_URL` (loopback + test/rehearsal database), an exclusive temporary schema, prerequisite domain FK tables, numeric accounts `101` / `102`, independent connections, and bounded statement/lock/task timeouts. The source covers exact-UUID concurrency, selection races, `pg_blocking_pids` observation of same-account waiting, another account and KEY SHARE being able to proceed, the two write orders for new/due × online/local, and a single Transition.

This round manually checked the fixtures above, the prerequisite tables, the outbox conditions, and the task cleanup, without changing those three Clip backend sources and without executing them. They do not prove PostgreSQL operation, migration, or Desktop qualification.

### 7.5 Client regression source and this round's additions

Existing:

- `podcastClips.test.ts` covers offline restart, empty-window recovery, restriction Retry, order restore, late receipts, A→B→A, answer/conflict fences, preparation lease and 256-file eviction interleavings, local commit failure, and no-store/hash/short body on SQLite/IndexedDB fixtures.
- `usePodcastReview.test.tsx` already covers recovery despite inventory failure, Retry, duplicate clicks, observation ordering, transient read failure, account switching, StrictMode, and unmount.
- Web `PodcastClipReviewView.behavior.test.tsx` and Mobile `PodcastClipReviewScreen.test.tsx` already cover player lease/Retry/assistance/load and late account results.

Changes to `podcastClips.test.ts` this round:

- saved audio opens offline without a request; missing bytes are refused offline; repair happens once the source is reachable again.
- an existing server session refuses to create a partial session when any pending Clip lacks bytes, even if the requested limit is smaller.
- it captures the registered recipe and simulates first-Clip failure → restart → skip its persistent backoff and prepare the second Clip → retry the first Clip once due.
- the existing 256-file interleaving case now explicitly enables source reachability and releases the lease/commit barrier in finally.

New this round, `packages/shared/src/localData/features/podcastClipAudio.test.ts`: every case runs on SQLite/IndexedDB and covers explicit repair of corrupt bytes, rejection of an oversized Content-Length and of bad MIME/retention, no eviction in the 128 MiB background / foreground reclaiming only unprotected entries, protection by active and pending-completed session/playback leases, orphans in the same scope and cross-account files, retry after a metadata commit failure, and retention on a read I/O error.

The budget fixture has eight legitimate 16 MiB records; assets that are actually opened/ready have bytes with a real matching hash/length, while the remaining old assets use clearly labeled budget-only file placeholders and cannot be called a real 128 MiB disk qualification. All client test source is still unexecuted.

## 8. Old paths, artifacts, and domain docs

Manually confirmed earlier; must not be redone or restored:

- Web `localLearningEvents.ts` and its test are deleted; `logVocabularyLookup`, `VocabularyLogRequest`, and `shouldUseDesktopLocalLearning` in `learningStateAdapter.ts` are deleted, and the related mocks were adjusted.
- An earlier targeted search left only the normal observer interface of the shared `LookupLoggedPayload`; that is not a whole-product old-owner cleanup audit.
- `tests/test_content_delivery_security.py` already uses v3 success fixtures and also has 1/2/4 rejection cases; the v2 in `chapterDelivery.test.ts` is a negative case, and the signature derivation context v2 must be kept as well.

An earlier round updated the root `AGENTS.md` and the Local data, Content Review, Podcast runtime, and S3 playbooks, pinning down whole-episode legacy vs. Clip FSRS, Study latest/distinct, durable lists, and the Clip retention/recovery/lease contract. The latest continuation additionally changed the Local data playbook and execution — see below.

**The latest continuation has synced `2026-10-04-local-first-execution.md`**: it updates the continuation instruction, the earlier savepoint/Clip/audio/failure-fence state, the new Reading PostgreSQL and shared material preparation, and the remaining run qualifications. `docs/playbooks/local-data.md` gained the two chapter representations, the nearest neighboring chapters, the image reopen, and the NO KEY UPDATE source contract.

An earlier round read the localData exports, lexicalIdentity, the casefold generator script, and part of the JSON; the latest round read the JS canonicalizer, the Python owner, the generator, and the existing regression source again. The generator was not run, and neither a full Unicode comparison, runtime Unicode-version consistency, nor a whole-scope i18n/paired-Worker audit was completed.

## 9. Historical API static artifacts, subagents, and execution records (this round follows §0)

Both API declarations were generated in an earlier round and contain `LocalLearning*`, `PodcastClipPreparation` / `PodcastClipLocal*`:

- `packages/api/src/schema.d.ts`
- `apps/web/src/types/schema.d.ts`

That round changed no schema contract, hand-edited no declaration, and regenerated nothing. Earlier, `pnpm gen:types` had failed because dependencies were incomplete; after fixing the direct ORM import of `PodcastEpisode` it succeeded with the following static generation command:

```bash
cd /e/github/lumoralingo-local-first
UV_PROJECT_ENVIRONMENT=C:/work/lumoralingo/.venv UV_NO_SYNC=1 node scripts/generate-api-types.mjs
```

The three Trivial subagents from that earlier round all finished, and the main agent read the full results and checked the actual source:

| Subagent                                     | Scoped output                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `command-fixtures` / `cd7183fe-4618-4c4`     | local savepoints for the two learning/record command backend tests and retry after rollback |
| `clip-audio-contracts` / `2e2f0b1e-aade-4b7` | added `podcastClipAudio.test.ts`, no production owner changed                               |
| `learning-fences` / `5a9ed911-121b-49c`      | the two failure markers in `learning.ts` and the interleaving cases in `learning.test.ts`   |

That round's main agent also changed `podcastClips.ts`, `podcastClips.test.ts`, `local_learning_service.py`, and the handoff. All writes went to the task directory, and no subagent was left running.

The latest continuation used two Trivial subagents:

| Subagent                                                | Status and scoped range                                                                                                                                                                                                       |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reading-lock-regression` / `edf0b31c-1575-471`         | Finished; the main agent read the full return and the 533 lines of actual source and checked the prerequisite tables and lock order. Only added `tests/integration/test_local_learning_postgres.py`, no verification executed |
| `reading-preparation-regressions` / `75ddb53c-1884-4cf` | Finished; the main agent read the full return and the two actual files and checked the cache retention/image URL/fixture contracts; no verification executed                                                                  |

The latest main agent changed `reading.ts`, `learning.ts`, `images.ts`, and the Web/Mobile `*ClientCache.ts`, added `readingMaterial.ts`, checked the tests and added the two image-owner cases to `readingMaterial.test.ts`, and synced the Local data playbook, execution, and the handoff. No API schema contract or artifact was changed. Both subagents finished and none is running.

That round consisted only of file reading/search, Git status/diff/untracked-inventory reads, source editing, and document updates. No tests, type checks, lint, formatter, builds, services, devices, migrations, gate, or `git diff --check` were executed. No new commit/push/PR/merge/deploy. Git LF/CRLF notices are not verification results; problems found in the source were neither reproduced by execution nor fixed with verification.

## 10. Explicit to-dos for the next round

Execute only after the user explicitly continues again. The latest “Now update the handoff document and stop” takes precedence; source, test, commit, or PR work must not resume right now.

1. **First read the new §0 and fix the three known async test assertions in §0.6.** The two assertions in the shared native-geometry case and the one in the Web missing-owner case are still synchronous toThrow, while the production entry points are already async. Change source only, do not run verification.
2. **Close the Mobile PDF retained-access admission.** The annotation backend/shared/native bridge is written and must not be redone; the real gap is that the native reader still requires a 24h displayUntil and a token while the retained binding has no such deadline. Design the explicit admission across the session/bootstrap/cache/progress/preview/runtime chain located in §0.6, keeping account retirement, explicit revocation, and the separation of network permissions, and never fabricate a future time. Native shell / PDF byte availability must still be reported truthfully.
3. **Finish the annotation integration and compatibility review.** Check the strict parser against historical legacy rows, the visible status and recovery actions for conflict/restriction, subscribe/read interleavings with create/delete, real close/reopen, and the native effect test mocks; the transaction/receipt/geometry source already exists, so do not switch to the Notes protocol or an online-only exemption. Keep the exact source/revision and the single native outbox.
4. **Continue with the Reading/Study callers and the Phase 6 boundary.** The four shared outer layers were read this round and the two imperative loaders gained the admission-epoch fence; the remaining UI/account call chains have not been fully audited. The AST import-boundary guard and the bounded legacy inventory are not implemented yet. The registry is only registered; old learning writers must not be restored, and unmigrated owner contracts stay.
5. **Preserve the earlier results and their qualification boundaries.** The §0A cache/Worker/Unicode work, the Notes fence, the Desktop paginated catalog, the Reading dual representation/image reopen, and the Clip audio/transactions/PG regressions are all written. Unicode is still Python 3.13/Unicode 15.1 metadata and the full JS/Hermes qualification was not run; do not redo generation, and do not treat placeholder budgets or a runtime restart over the same storage as platform durability.
6. **Sync execution and the maintenance docs before even considering delivery.** Execution is behind the last several rounds, and the PDF/database/desktop-catalog playbooks need integration. The source still has definite gaps, so do not start grouped commits/push/PR. No merge, no deploy. All tests/collection/typecheck/lint/formatter/build/services/devices/migrations/gate stay deferred and run only after an explicit lift or handoff to a verification session.

## 11. List reserved for the verification session

Execute only after the user lifts the restriction or hands the work to a verification session, and record the first results with exact commit/build identity. First finish the §0.6 / §10 source integration, especially the known async test breakpoints; the list below does not mean execution is currently allowed.

- **This round's PDF annotation focus**: `tests/test_local_pdf_annotations.py`, `tests/test_local_pdf_annotations_migration.py`, the existing `test_content_annotations_router_unit.py` / `test_content_annotation_models.py`; shared `localData/features/annotations.test.ts`, `pdfAnnotations/bridge.test.ts`, `registry.test.ts`; Web `api/contentAnnotations.behavior.test.ts`, `lib/nativePdfAnnotations.test.ts`, `views/pdf/usePdfAnnotations.test.tsx`, `PdfReaderView.selectionAnnotations.behavior.test.tsx`, `MobilePdfReaderView.behavior.test.tsx`; and the native host/session/bridge regressions. Verify exact-UUID retry, lost reply, tombstone, old numeric ID, late ack, old vs. new revision, full account isolation, atomic effect/receipt/outbox, preservation of migration historical rows, stalled IPC release, and no WebView DB. Record real SQL/IPC/process-restart and PG qualification separately.
- **This round's Reading epoch focus**: `utils/loadReadingContent.test.ts` (new late-200/403 A→B→A) and the existing `loadSentenceStudyContent.test.ts`, ensuring an old denial cannot clear a new activation.
- `pnpm check:api-types`, the Shared/API tests and typecheck, `pnpm test:ci`; for bootstrap-sensitive scope, choose the full Web gate per the playbook.
- **Previous round's cache focus**: shared `clientCache/localRetention.test.ts`, `sqliteStorage.test.ts`, `pdfReaderCacheBridge.test.ts`, `hooks/useClientReadQuery.test.tsx`, `useClientReadInfiniteQuery.test.tsx`; Web `indexedDbClientCache.retention.test.ts`; Desktop `scripts/client-cache.test.mjs`. Check refresh inside the fresh window, the persistent marker, reopen, onCached/conditional requests, retention on failure, clearing on success, old generations, explicit clearing, and the bridge — do not merely assert the file was not deleted.
- **Previous round's delivery focus**: `tests/integration/test_content_delivery_retention_headers.py`, `tests/test_content_delivery_tickets.py`, plus the existing content/negotiated-cover/original-image/PDF/chapter integrations. Cover the real owner's 200/206/304, HEAD, renewal/fallback, and lazy success and error — not just fake-owner route cases.
- **Paired Worker**: `test/retention.test.ts`, `ticket.test.ts`, `cache-observation.test.ts`, and each image/PDF/chapter gate. Verify the new signature vector against the backend's actual headers; the missing-profile Vary negative must be rejected before byte/cache access. Keep the boundary between the v3 ticket/opt-in and the v2 derivation context.
- Existing client focus: `readingMaterial.test.ts`, `readingPreparation.test.ts`, `podcastClipAudio.test.ts`, `podcastClips.test.ts`, `learning.test.ts`, `notes.test.ts`, `registry.test.ts`, `vocabulary.test.ts`, `preferenceJournal.test.ts`, `mutationInvalidation.test.ts`, the shared hook/Web/Mobile Clip regressions, Web `webPodcastClipAudio.test.ts`, and Desktop `file-system-ipc-bounds.test.mjs`.
- Backend fast gate, local learning/command/activity/Clip focused tests, and SQLite plus real PostgreSQL transaction/migration checks. Focused: `uv run pytest tests/test_podcast_clip_local_evidence.py tests/test_local_learning_evidence.py tests/test_local_record_commands.py -v`.
- Clip PostgreSQL: after configuring a restricted `LUMORA_TEST_POSTGRES_URL`, `uv run pytest tests/integration/test_podcast_clip_local_postgres.py -m "integration and external" -v`; Reading: `uv run pytest tests/integration/test_local_learning_postgres.py -m "integration and external" -v`. A skip for missing configuration does not count as a pass; a temporary new schema does not replace a populated-DB migration rehearsal.
- Desktop smoke/E2E, and natural accumulation → disconnect → terminate → restart on native Mobile and packaged Desktop Remote/Local-Only; Mobile Android timing needs the new native shell.
- Clip new/due full selection, restoring an existing session, answer/restriction/conflict, missing/corrupt bytes/capacity/lease, token expiry, and account A→B→A.
- exact UUID/payload retry, rejection of a different payload, late receipts vs. new writes, atomic rollback, failure committed first / old local write committed late; Study distinct/latest projection, partial queues, fair preparation, deadline, and save failure.
- Unicode: use the Python owner recorded as Unicode 15.1.0 as the baseline, record the actual JS/Hermes build/version, then run the full and string-normalization comparison; not executed this round.
- statistics DST/midnight/partial coverage/Review milliseconds and Android timing are not double-counted; populated-DB upgrade, native durability, and real conflict-recovery UX. An empty-database success does not replace migration qualification.

## 12. Prompt that can be handed to the next agent

> The user's latest request was “Now update the handoff document and stop”, so source work stopped and only the handoff was updated. Work resumes in `C:/work/lumoralingo-local-first` only after a new continuation next round; main HEAD `007d054ed` (ahead 6) and Worker HEAD `452bd92` are unchanged, both task directories are dirty, and the Worker was not touched (still the same 6 modified files). Read the new §0 first: the PDF annotations backend standalone version-1 UUID/exact-revision/geometry replay, numeric ID + client UUID + tombstone, atomic effect/receipt/Desktop outbox, Alembic 82ebe4f61029/LocalOnly 26, the shared annotation owner, the Web/Desktop port, and the Mobile native bridge and test source are all written. Both API schemas were statically generated successfully this round. The four Trivial subagents finished and their full results/actual changes were read, with no agent running. Definite open items: the three async test assertions in §0.6 are unfixed; Mobile PDF still requires displayUntil/token and the retained binding has no deadline, so the offline-entry gap is not implemented; conflict recovery/historical geometry compatibility, all callers, and the AST boundary still await review. The two Reading/Study imperative loaders gained the admission epoch fence. Execution is still behind, and only the local-data playbook has the annotations contract update. All tests/collection/typecheck/lint/formatter/build/services/devices/migrations/gate and `git diff --check` stay forbidden, and a plain continue does not lift that; there was no commit/push/PR/merge/deploy. Keep §0A cache/Worker/Unicode and all earlier dirty/deleted/new files, continue per §10, do not redo existing owners, and do not claim Phase 5/6 or platform qualification is complete.
