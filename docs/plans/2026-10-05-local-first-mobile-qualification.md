# Local-first Mobile qualification — 2026-10-05

**Historical initial-run report. Superseded by [the final cross-platform qualification](2026-10-06-local-first-final-qualification.md).** The failures and limits below are preserved as evidence, not current gate results.

**Result at this initial snapshot: FAIL / incomplete qualification. Not release-qualified.**

The connected physical Android device was used, not an emulator. Scoped native Home/Books journeys passed, but the complete package gates remain red and the authenticated non-debuggable journey did not reach Home. **Every native acceptance area is accounted for below; not every scenario was successfully executed.** Unexecuted cases are not passes.

## 1. Scope, authority and environment

- Checkout: `C:/work/lumoralingo-local-first`; branch `feat/product-local-first`; local HEAD remains `27ee6c57b281b9e79370c189aff19bb1fefdc556`.
- Device: RMX3478, Android/API 36, arm64-v8a, ADB serial `8fc6a211`; package `com.lumoralingo.practice`.
- The user authorized development-machine/device rebuilds and resets. The attempted emulator investigation was stopped; qualification subsequently used the connected phone.
- Actual FastAPI, SQL, authentication and managed uploads ran against a test-owned SQLite database/content tree. Accounts were registered/login performed through public APIs. No personal account/database or production runtime was changed. Publisher bytes were synthetic fixtures; successful API responses were not mocks.
- Backend outage control destroyed forwarding sockets. Held validation requests are not the same as an outage. Neither represents proof of airplane-mode operation or all OS reachability transitions.
- Metro served the task checkout. An initial IPv6-only localhost listener was replaced with an owned LAN-mode listener for ADB reverse. That was an environment correction, not an application fix.
- No local commit, push, PR, deployment, OTA publication or production migration was performed during this continuation. Internal local APK builds created remote build snapshots, not commits on the local feature branch.

## 2. Final matching gates

Final evidence: `.local/mobile-qualification/final-source-gates/20261005T135328Z/`.
Commands ran once, serially, using repository-pinned runners/configuration. Logs, exact durations/exits, source hashes and failure nodes are retained there.

| Command                                           | Exit | Result                                                                                                                            |
| ------------------------------------------------- | ---: | --------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @lumoralingo/mobile typecheck`     |    2 | **FAIL:** two TS2339 diagnostics in legacy tests referencing removed `prewarm`                                                    |
| `pnpm --filter @lumoralingo/mobile run test:jest` |    1 | **FAIL:** 105 suites passed / 6 failed; 796 tests passed / 95 failed                                                              |
| `pnpm --filter @lumoralingo/mobile test`          |    1 | **FAIL:** 204 files passed / 46 failed; 1,392 tests passed / 194 failed / 13 existing skips                                       |
| `pnpm --filter @lumoralingo/mobile lint`          |    0 | **PASS:** existing route-size warnings                                                                                            |
| `pnpm --filter @lumoralingo/shared typecheck`     |    0 | **PASS**                                                                                                                          |
| `pnpm --filter @lumoralingo/api test`             |    0 | **PASS:** 236 tests / 25 files                                                                                                    |
| `pnpm --filter @lumoralingo/api typecheck`        |    0 | **PASS**                                                                                                                          |
| `pnpm test:ci`                                    |    1 | **FAIL:** Shared 2,389 passed / 61 failed across 19 files, plus one unhandled rejection; downstream gates were not fully executed |

Additional focused final checks passed:

- `pnpm --filter @lumoralingo/shared test src/hooks/useLocalSnapshotModel.test.tsx`: **2 passed**.
- `pnpm --filter @lumoralingo/mobile test scripts/cache-journey-observation.test.mjs`: **5 passed**.
- `git diff --check`: **PASS**; Git emitted line-ending notices, not whitespace errors.

No new skips, quarantines, timeout increases or worker-policy changes were added. Initial and intermediate failures remain under `.local/mobile-qualification/` (`results.json`, `retest-*`, `final-gates/`). The initial result was 195 Mobile Vitest failures, 62 Jest import-failed suites and 40 type diagnostics. Better collection/type checking does not turn the remaining failures into passes.

The two type errors are:

- `apps/mobile/src/features/podcast/useMobilePodcastPlaylists.jest.test.tsx:190`
- `apps/mobile/src/features/podcast/usePodcastLibraryPrewarm.jest.test.tsx:64`

Their fixtures need migration to the real local-data/list/preparation owners, not a fake product `prewarm` action. Other failures include missing local runtime/native adapter/mock composition, playlist covers, restoration/admission assertions, media cancellation and the existing Reading-preparation deadline. Detailed nodes/stacks are in the gate artifacts. The older Desktop report's 34 broad backend integration failures were not closed by this Mobile run.

## 3. Executed native journeys

### Home/Books with the real backend and OP-SQLite

Maintained runner: `apps/mobile/scripts/cache-first-paint.e2e.mjs`, invoked with temporary scoped profiles and actual authenticated HTTP.

| Population                | Result                       | What was observed                                                                                                                                                                   |
| ------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prepared retained fixture | **PASS on diagnostic rerun** | Business-owner commits/readback; populated Home/Continue; Books metadata and Study Modes actions before held validation after process restart; background resume                    |
| Natural, no preparation   | **PASS**                     | Ordinary UI only; declared 5,000ms opportunity; observed cutoff 5,593ms including termination overhead; 61,100ms aging; retained Home/Continue/Books actions before held validation |
| Immediate exit            | **PASS with limited claim**  | Declared 0ms opportunity; observed cutoff 829ms including diagnostic/termination overhead; retained metadata/actions observed; no unobserved commit-acknowledgement claim           |

Evidence: `cache-prepared/report.json`, `cache-natural/report.json`, `cache-early/report.json` and their logs.

**Do not discard the earlier failure:** the first prepared run failed waiting for Home after restart. It is preserved in `cache-prepared-initial-failure/` and its log. The diagnostic rerun changed only content-free observation flags; it passed without an established root cause for the first miss. The readiness/deep-link ordering remains relevant to a future reproduction.

The prepared fixture had 52 EPUBs; its Library business read reported `complete: false`. These journeys do not prove a complete catalog, fourth-page offline browsing, cover-file restoration, or all denial/recovery combinations. Profiles were restored to their starting **clean test registry**, not to the phone's private accounts from before the signing reset.

These Home/Books measurements used the development shell/Metro source at execution time. The final shared refetch identity fix was added afterward. They are not authenticated qualification of the final Preview APK.

### Native PDF and statistics observations

- The PDF WebView entry failed because its development web shell at port 5173 was not running. Native Retry/visual-reader/Back recovery controls were present. No interactive PDF.js or annotation bridge qualification is claimed.
- The normal **Use visual reader** action painted page 1 of an eight-page real managed PDF. Automatic native UI evidence is retained as `pdf-native-first-page.png`.
- Native controls navigated `1 → 2 → 3 → 2`. After force-stop/restart with backend sockets disabled, the backward bookmark restored **page 2/8**, not zero. However, its image was unavailable and **Retry page** was shown (`pdf-native-offline-image-failure.png`). Page-2 paint/file commit before termination was not independently confirmed, so this is not proof of losing a committed image.
- The native runtime asserted feature composition and exposed **19 distinct registered features**. Registry composition is not equivalent to qualification of every feature's media/storage path.
- Statistics eventually displayed saved empty-history totals/calendar. Offline Week/Month screen observations were recorded, but those observations do not establish settled populated windows, timezone boundaries, ranking or exactly-once contribution reconciliation. One explicit diagnostic synchronization also occurred; do not call this a normal-preparation-only pass.
- Beta was enabled through normal Preferences while backend access was disabled; Comics remained available after a subsequent restart. This is a scoped preference observation, not full locale/settings qualification.

Fixed, content-free observations: `native-domain-observations.json`. No native UI tree is committed as evidence.

## 4. Non-debuggable APK qualification boundary

The updated candidate built/downloaded successfully through the internal local-build helper:

- Snapshot: `b534e779c52d53d3984bbf2a1b9927e8d3f7de1c`
- Tree: `dc89abaace8896838ae78bb622f0495e612b3a99`
- Parent: `27ee6c57b281b9e79370c189aff19bb1fefdc556`
- APK: `.local/mobile-qualification/candidate-preview-arm64-updated.apk`
- SHA-256: `322aeea2a8d7e1c42daeaf5ad801634d0987e6c2d844d1fccb6aacd683b3d99d`

Remote/local hashes matched. Build/source comparisons are in `remote-preview-arm64-updated-identity.txt`, `source-preview-arm64-updated-*`, `build-preview-arm64-updated.log/.status`. Prior candidate APKs/identities remain; they are not silently relabeled latest.

**Executed:** installed candidate was non-debuggable; Metro reverse was removed; with backend sockets disabled, an embedded, actionable anonymous login form cold-started. No JS debugger was used during this candidate measurement.

**Not passed:** configured the real local self-hosted origin and attempted native-form admission. After fixing the test tool's secret configuration, form entry still did not reach Home within 45 seconds and displayed incorrect-credentials feedback. A separate public API login with the fixture credentials returned 200; native front-door counts included two 401 login responses. Quoted ADB password input also did not complete admission. Exact native input equivalence was not established, so do not prematurely classify this as an application auth defect or weaken origin/TLS/auth protections.

Evidence: `updated-installed-package.txt`, `updated-offline-first-launch.txt`, `release-form-login.json`, `release-form-adb-login.json`, `release-form-input-diagnostic.json`, `session-before-cleanup.json`.

Authenticated retained-data cold start on this non-debuggable APK remains **BLOCKED**. An anonymous embedded shell alone is not local-first acceptance. This was also a clean installation, not an in-place upgrade continuity test.

## 5. Complete native acceptance-area accounting

The predeclared manifest is `.local/mobile-qualification/scenario-manifest.json`.

| Case                                              | Status                                    | Executed scope / remaining requirement                                                                                             |
| ------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| M01 Native business composition                   | **Scoped PASS**                           | 19-feature assertion plus real OP-SQLite Home/Books restart; not every private-file/capacity path                                  |
| M02 Prepared Home/Books                           | **Scoped PASS; earlier miss open**        | Rerun passes; initial restart failure retained and unexplained                                                                     |
| M03 Natural population                            | **Scoped PASS**                           | Development shell, fixed window, no hidden preparation; not final Preview                                                          |
| M04 Immediate exit                                | **Scoped PASS, limited durability claim** | Observed retention, no unobserved acknowledgement guarantee                                                                        |
| M05 Non-debuggable offline launch                 | **PARTIAL / BLOCKED**                     | Embedded anonymous shell passes; authenticated fixture admission fails; retained scope not qualified                               |
| M06 Fourth-page Library/search/recycling/covers   | **NOT RUN to acceptance**                 | 145 EPUBs are now server-ready; native fourth-page/offline/search/cover checks still needed                                        |
| M07 403/404/410 versus 500 and Retry              | **NOT RUN**                               | Held validations are not denial/recovery qualification                                                                             |
| M08 Reading entry/backward bookmark/viewport      | **PARTIAL only for PDF fallback**         | PDF backward bookmark survives; EPUB Home/Library/Continue/known-next and viewport contracts unqualified                           |
| M09 Notes/vocabulary commit/replay                | **NOT RUN natively**                      | Full regression gates executed but red; restart/replay server-effect journey needed                                                |
| M10 Podcast catalog/later pages/search            | **NOT RUN natively**                      | Requires real subscribed catalog and offline traversal                                                                             |
| M11 Podcast audio/transcript/unavailable media    | **NOT RUN natively**                      | Matching committed download/transcript and recovery required                                                                       |
| M12 Audiobook Media3/background/resume            | **NOT RUN natively**                      | Real managed audiobook upload ready; playback/download/resume not qualified                                                        |
| M13 PDF raster/progress/annotations/recovery      | **PARTIAL / BLOCKED**                     | Native first paint and backward resume observed; offline image unavailable; Web shell/annotations/capacity/conflicts not qualified |
| M14 Comic pages/bookmark/saved OCR                | **NOT RUN to acceptance**                 | Beta preference and real managed comic readiness observed; reader/OCR retention not qualified                                      |
| M15 Statistics windows/calendar/timezone/activity | **PARTIAL observations only**             | Empty-history/offline screen observations; no populated-window or exactly-once/timezone qualification                              |
| M16 Study/Review/Clip preparation and receipts    | **NOT RUN natively**                      | No fabricated rating/schedule/evidence pass; matching gates remain red                                                             |
| M17 A–B–A/logout/removal/expired credentials      | **PARTIAL infrastructure only**           | Test-profile restoration and public receipt isolation pass; native switching/late callbacks/expiry not qualified                   |
| M18 Completed AI/lookup/history                   | **NOT RUN natively**                      | No provider work started to manufacture saved-result coverage                                                                      |
| M19 Voice/scenario/video/settings                 | **PARTIAL preference observation**        | Beta persistence only; saved histories/capability and cloud-failure behavior unqualified                                           |
| M20 Lists/downloads/originals/cache repair        | **NOT RUN natively**                      | Package/list regressions red; durable mutation/repair/removal journeys needed                                                      |
| M21 Locale/RTL/reconnect storms                   | **NOT RUN to acceptance**                 | Stable refetch regression passes; no final native bounded-traffic or RTL qualification                                             |

**iOS is untested.** The Android device cannot qualify iOS/native storage or media behavior. Populated schema upgrades, multi-day expiry, disk/capacity faults and production PostgreSQL boundaries are not implied by these runs.

### Original cross-cutting contract cases

| Cases                                                                                                   | Accounting                                                                                                         |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| C01 identity/registration; C02 local hit; C04 aging; C09 process restart                                | Scoped development-shell Home/Books evidence only                                                                  |
| C19 native deadline/commit owner                                                                        | Business owner readback observed; stall/cancellation/storage failure matrix not completed                          |
| C13 pagination beyond three pages; C14 partial coverage                                                 | Server inventory now sufficient; native pagination not qualified; incomplete prepared coverage explicitly observed |
| C03 transient refresh; C05 unchanged revision; C06 replacement failure; C07 invalid bytes; C08 no-store | Not separately qualified on the physical device                                                                    |
| C10 late A–B–A; C11 logout/removal/withdrawal; C12 expired credentials                                  | Not qualified natively; account-set cleanup is narrower evidence                                                   |
| C15 lost ACK/duplicate delivery; C16 new edit/old ACK; C17 termination during publication               | No physical-device atomic publication/replay qualification                                                         |
| C18 capacity; C20 eviction/leases/pending/originals; C23 repair/business durability                     | Not qualified natively; do not infer from passing metadata restart                                                 |
| C21 locale independence; C24 reconnect storms                                                           | Final focused callback test only; native matrix open                                                               |
| C22 Desktop sidecar port                                                                                | Not applicable to Android; remains a separate Desktop requirement                                                  |

Full package regressions were executed; their mixed results are in §2. They are not a substitute for these native checks, nor were all passing test nodes independently mapped to acceptance cases.

## 6. Real catalog fixtures and account isolation

The later public-API fixture preparation completed **148 READY managed imports** for the owned primary account:

- 145 EPUBs
- 1 PDF
- 1 Comic ZIP
- 1 Audiobook ZIP

An independent fresh-login/public-upload-list check verified these exact counts and **zero ready imports** for a separate newly registered account; both source-summary requests returned 200. This establishes public receipt isolation, not native A–B–A or every library projection invariant.

Evidence: `public-fixtures-completion.log/.exit`, `public-operator-fixtures.json`, `real-catalog-isolation.json`.

Failure history is retained, not overwritten into success:

1. Original Alice preparation failed first on Windows worker re-import; the guarded server fix allowed 52 completed EPUBs before that controller's expired authorization stopped it.
2. The newer fixture controller initially had no generated PDF because optional `fitz` was absent. A synthetic PDF was generated with already-installed `pypdf`.
3. Its Comic poll incorrectly expected top-level `upload_id`; real public reads showed the nested `upload` and a READY Comic. The ignored operational helper was corrected, not the product API.
4. The controller subsequently disappeared after 108 persisted EPUB receipts. Cause was not established. The actual backend remained alive. A foreground completion command revalidated existing READY public receipts, skipped only those successful imports, and completed the remaining inventory. No receipt count was guessed from a missing response.

These are fixture/infrastructure results, not successful native Reader/Media journeys. The fixtures were completed after the three Home/Books runs, so they do not retroactively prove fourth-page coverage in those runs.

## 7. Source corrections made during qualification

- `packages/api/src/auth.ts`: preserve generic method signatures on bound facade methods for the Mobile compiler.
- `ComicReaderScreen.tsx`: import the real `ContentActivityBuffer` export rather than the non-exporting state module.
- `VoiceScreen.tsx`: use the navigation-owned Continue shape/loading state.
- Native Reading lookup: handle local saved responses without assuming a numeric HTTP `id`.
- Local-data/PDF parsers: preserve already-validated narrowing under Mobile's compiler settings; no validator limits were relaxed.
- Statistics ISO dates: deterministic non-locale comparator, resolving the older i18n hook violation.
- Mobile Jest: narrowly transform the actual Noble ESM dependency and map the exact local-data/PDF-annotation entry points. No identity mock or missing-owner success fallback.
- Native cache harness: read/synchronize the migrated business owners, not disposable HTTP-cache rows; support clean anonymous startup/restoration and content-free failure classification.
- `useLocalSnapshotModel.ts`: keep the query adapter's `refetch` callback stable so focused consumers do not receive a new action every render. Two regressions cover identity and dependent-effect stability. Native storm-rate qualification is still open.

All product source edits were parent-authored. Validation/build agents did not implement source changes. Scoped pinned formatting was applied; no unrelated source was reverted. Files remain uncommitted.

## 8. Cleanup and retained limits

- Original installed APK was backed up and reinstalled. Its SHA-256 remains `7a9f6cb11de7e41ebfac6c04813a5a4642b30c035edf0c367d9ea98b87b2ae71`.
- **Private app data was cleared for signing changes and was not backed up/restored.** Reinstalling the original APK restores the installation only. Do not claim original accounts or upgrade continuity survived.
- All test-owned backend/proxy/control/Metro listeners were stopped; ports 8000, 18000, 18001, 18002 and 8081 were confirmed closed.
- Only test-owned ADB reverses were removed; existing screen-sharing mappings were preserved. No emulator or new worktree was left running/created.
- Temporary fixture secret configuration was removed/restored; credentials were not printed or committed. Generated operational code/DB/APKs/logs remain ignored under `.local/mobile-qualification/` for diagnosis; this is not a public artifact bundle.
- Cleanup receipts: `cleanup-initial.json`, `cleanup-final.json`, `session-final.json`, `final-adb-reverse.txt`.

## 9. Next order of work

1. Migrate the red Mobile/Shared fixtures to the real local-data/native composition, resolve genuine assertion/runtime failures and the two obsolete `prewarm` test calls; rerun the complete matching gates without weakening them.
2. Make native-form fixture admission reproducible on the exact non-debuggable candidate. Verify the input/backend boundary before naming an application auth defect.
3. Resolve/reproduce the first restart miss and prove current-page image publication before termination. Supply the supported PDF Web shell when qualifying its bridge; do not invent an offline PDF.js shell guarantee.
4. Use the now-verified 145-item inventory and actual media to execute the remaining native matrix, including populated statistics, mutations/receipts, expiry/A–B–A, denial/recovery and final-artifact offline launch.
5. Separately qualify iOS, populated upgrades, retained multi-day/capacity faults and remaining Desktop/Web/Worker/backend cross-client requirements.

No original-plan acceptance boxes were marked complete. A report with an explicit unverified row is not a passing acceptance result.
