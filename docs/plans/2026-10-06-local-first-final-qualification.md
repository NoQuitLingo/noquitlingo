# Local-first cross-platform qualification — 2026-10-06

**Result: functional local-first qualification PASS across the tested platforms and journeys. Final complete gates PASS. Not installer/store/release certified.**

This report supersedes the initial [Mobile qualification](2026-10-05-local-first-mobile-qualification.md) and the earlier [handoff qualification backlog](2026-10-04-local-first-handoff.md). It covers the unreleased application's functional local-first behavior, not store publication or installer certification.

## Environment and evidence rules

- Correct checkout: `C:/work/lumoralingo-local-first`, branch `feat/product-local-first`.
- Successful integration responses came from the actual FastAPI application and PostgreSQL, or the actual packaged Local-Only backend/dictionary. Owned accounts and a copied development PostgreSQL database isolated qualification from the personal production database.
- Normal UI login, acquisition, file chooser, downloads, selections, mutations and replay were used. No native auth-storage injection, SQL business seeding, fabricated successful API responses, fabricated ACKs, or client-submitted ratings/due dates established acceptance.
- Faults were negative-only HTTP responses, deliberately held genuine responses or real socket/radio outages. Local-Only renderer non-loopback transport was blocked and sidecar external HTTP proxies were unavailable; this is not a host-wide internet-cut claim.
- Failed runs were retained. A later passing run is cited only after an identified product or harness repair; it does not erase its predecessor. Focused tests are not substituted for final complete gates.

## Delivered fixes

1. Shared normalized durable Library, Audiobook and Comic shelves; indexed local search/pagination; correct short-batch continuation; retained immutable content and honest partial coverage.
2. Foreground statistics acquisition and bounded IndexedDB reads; Day/Week/Month projections and exact aggregate-inclusion semantics; durable learning Hub and real prepared launch.
3. Canonical Study bookmark commit before advancement, evidence-preserving Retry/Undo and cold restoration. Reading removed redundant acquisition without weakening revision, denial or cancellation checks.
4. Bounded durable replay with a 15-second execution deadline and child-context storage fences. Timed-out commands preserve UUID/sequence/payload, unrelated entities progress, and late replies cannot acknowledge retired work.
5. Verified server-subject PDF annotation ownership; exact geometry/history/tombstones and pending identities survive reopen and upgrade. Native PDF selection remains in page content; failed WebView diagnostics are replaced by safe translated recovery.
6. TypedArray digest publication fixes for real native files; metadata-only Podcast recovery stays honest while matching downloads remain playable; actual audio/ASR and completed provider results are retained through their existing owners.
7. Native locale/RTL bootstrap and reload-loop repairs, stable English LTR material rails, authored duration-unit fallback and safe zero-input microphone recovery.
8. PostgreSQL prepared-review item locks scoped to their actual tables; real joined-schedule preparation/replay/idempotency regressions. OCR inert table text and parser-v2 cache signatures fixed without destroying historical evidence.
9. Test fixtures exercise actual SQLite/IndexedDB business owners and committed publication, not obsolete HTTP cache/missing-runtime mocks. Browser document-scoped request attribution and settled PDF fit sizing replace timing assumptions.
10. Maintained Desktop real-backend runner uses normal login, secure Chromium launch and normal Comics Beta opt-in. Four Home hubs remain asserted; Library categories reflect the maintained owner, with Podcasts a separate top-level destination.

## Mobile journeys

The task recorded **77 Android and 30 iOS passing native milestone receipts**. These are observations across the continuation, not a claim that 107 independent tests were rerun on the last build. Changed behavior was repeated on the final installed builds; original receipt/payload and final-delta artifacts preserve that distinction.

| Area                            | Actual native verification                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Front door / retained admission | Normal self-hosted sign-in; embedded authenticated cold launch without Metro; natural five-second and immediate-exit observations; Android radios-off restoration; account A/B/A, explicit logout/removal, 401 expiry versus authoritative 403 restriction. Android's beyond-24h check used an explicit device-clock change, not a physically elapsed two-day soak.                                                               |
| Home / Library                  | 149 ordinary-acquired records, beyond-three-page traversal, later-row details, uppercase/format search, actual cover-cell recycling and cold SQL restoration. 500/503 retains usable data; 403/404/410 withdraw applicable projections; direct Retry reacquires actual data. Final Android/iOS index polling never silently forces retries after denial/transient failure.                                                        |
| Reading / Study                 | Ordinary Library/Continue/unit entry, intentional backward bookmarks, prepared neighbor, process-cold material restoration, canonical CLEAR commit before advance and single server effect; final iOS upgrade retained sentence 6/24.                                                                                                                                                                                             |
| Reviews                         | Actual prepared Reading/Sentence/Clip work and offline pending projections, native audio/context, session cold resume and completion, real foreground replay and exact idempotent receipts. Server-owned FSRS/rating rules remain unchanged.                                                                                                                                                                                      |
| Podcast / Audiobook             | Later-page metadata/local search, actual publisher download, real completed ASR and matching transcript, offline cold native audio and background/resume clocks, honest metadata-only missing-audio Retry and online recovery. Metadata preparation never becomes an implicit full audio download.                                                                                                                                |
| PDF / Comic                     | Actual revision-bound raster files and backward page resume; online interactive PDF.js with real native selection, offline annotation create/delete, process-cold pending identity preservation, real replay, old/new tombstones and exact geometry. Two-page Comic and saved official-provider OCR-v2 restore cold. Missing full PDF binary/HTML is reported honestly; raster fallback is not a full offline PDF.js-shell claim. |
| Stats / saved results           | Populated Day/Week/Month, calendar and Podcast rankings, partial/unknown coverage, native timezone boundary and normal refresh; actual completed contextual provider result/mastery restore and replay.                                                                                                                                                                                                                           |
| Lists / settings / recovery     | Offline playlist/membership/favorite mutations, cold projections and exact server effects; normal cache clear preserves durable intents and explicit downloads; en/zh/ar native layout changes, RTL surrounding navigation and English LTR learning; real realtime-provider connection and microphone denial/zero-input recovery.                                                                                                 |
| Ordering / storms / upgrades    | A genuine successful predecessor reply held 30s after DB cleanup; unrelated Study operation ACKed after the 15s deadline before release, preserving canonical anchor. Foreground storms bounded, original pending payload/sequence checked, final in-place Android and installed iOS Release identity/retained state verified.                                                                                                    |

### Exact receipt verification

- Android Sentence: three original native commands, nine duplicates, exactly three Again/Good/Easy transitions.
- Native Clip: original UUID/payload hashes, repeated byte-identical receipts and unchanged schedules/transitions; Android-created Clip consumed on iOS is a real writer→backend→reader check.
- Reading: five of six original preserved payloads independently proved before replay, fifteen exact duplicates and one lookup→Hard transition. The missing sixth payload was not reconstructed or counted as proved.
- PDF: Android nine duplicates for three original operations; iOS six duplicates for two original operations. Actual repository hash functions and response models were used. Read-only PostgreSQL checks preserve all original receipt/effect fields, timestamps, geometry, tombstones and row identity.

## Desktop journeys

| Runtime                             | Result / real journey                                                                                                                                                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows secure development Electron | 9/9: normal login, four Home hubs, paged SQL catalog/search, Audio/Comic shelves, all Stats windows, Review Hub, transient/denial/Retry, cold offline restoration, reconnect.                                                |
| Linux secure development Electron   | Same 9/9; actual renderer Seccomp/NoNewPrivs/capability and namespace evidence.                                                                                                                                              |
| Windows packaged Remote             | Same 9/9 using packaged embedded assets and frozen shell backend. Selected remote backend disconnected across process-cold restart; retained main-owned SQLite usable without external renderer service.                     |
| Windows packaged Local-Only         | 5/5: actual local principal, both frozen owners, normal EPUB file chooser/public upload and spawned indexing, actual Reading, Study 1→2/4, normal owner shutdown and same-port cold restore, business SQLite integrity `ok`. |
| Linux packaged Remote               | Same 9/9; 275 positive responses came from actual FastAPI. Four hubs, 149-book SQL paging/search, retained domain projections, 503/403 recovery, actual offline cold process and reconnect.                                  |
| Linux packaged Local-Only           | 5/5 strict run: both actual frozen owners, normal EPUB chooser/upload and observed processing children, canonical 1→2/4, normal owner close/cold restore, read-only business SQLite integrity `ok`.                          |

All secure launches use `chromiumSandbox: true`; no `--no-sandbox`, namespace/seccomp disabling, arbitrary SQL renderer IPC, global `xhost +`, kernel weakening or AppArmor bypass qualified a result. Linux's four initial/cold packaged renderers prove actual `NoNewPrivs=1`, `Seccomp=2`, one filter, zero effective capabilities and nested numeric `NSpid` (for example host PID2816498 / inner PID4). Unreadable namespace symlinks were not treated as different namespaces.

A development AppArmor profile cannot qualify a differently located packaged executable. The legitimate existing root4755 Chrome sandbox helper was selected through `CHROME_DEVEL_SANDBOX`; the conflicting user-owned sibling helper was temporarily parked only inside the ignored unpacked test artifact. It was restored byte-for-byte with original ownership/mode. All 94 package files and 5,325 source files remained unchanged. No sudo/global policy changes or release-installer qualification are implied.

## Build correspondence

Common frozen production source tree: `67971557f988f01a8bef9a4bf496578c234c941c`. Archive/source comparisons verified all 5,325 files; later changes were qualification-only test/runner/documentation changes. The final scoped 2,872-file comparison includes a Desktop E2E runner: that runner is the sole substantive frozen-baseline difference, not compiled application code. All files were byte-stable during the first final full gate; canonical source comparison explicitly separates CRLF-only representation (2,664 files in that scope) from binary differences. Whole Git-tree identity is not falsely equated with the frozen build after test/documentation commits.

| Artifact                         | Verified identity                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Android non-debuggable ARM64 APK | SHA-256 `c58a238f2e78efe998efcb6acd5a4d051a0b48f96292144317561abe1618524a`; actual in-place install/pulled APK matches. Physical RMX3478 / API36.                                                                                                                                                                                                                                        |
| iOS Release simulator executable | SHA-256 `3d31edc95e816a8d7fe957d98956ea83865697b1227d33365f2c9aa2f5f8056c`; 235 source/installed files exact, strict signing verified. Task-owned iPhone17/iOS26.5 simulator.                                                                                                                                                                                                            |
| Windows packaged app             | EXE `d359876383db12317f89a0df037b7002dccb7f99c1d87e7410f12b1355c59055`; ASAR `23234684ac42e0207238091f52272637e60a7b16fdfdbc93430435075d24079c`. Both actual frozen backend/dictionary separately hashed.                                                                                                                                                                                |
| Linux packaged app               | EXE `2634af9941986102ad96e214a1650188099291e050d649d39ceba0905850fdd5`; ASAR `ca9c6da43ea9f0fcd00677c2aaf3e9d666d4187883b3e7970387a7d8f0bf1d40`; both actual sidecars separately hashed. Standard CPython's actual SQLite3.53.4 library is bundled, not monkeypatched; frozen runtime probe passed in network-disabled Ubuntu22.04/glibc2.35 Docker without the build toolchain mounted. |

## Final verification gates

Final repaired commands ran **once each, sequentially**, with no retries, policy changes or timeout increases:

| Command                                           | Exit | Actual result                                                                                                                                |
| ------------------------------------------------- | ---: | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `pwsh -NoProfile -File ./scripts/test.ps1 -Full`  |    0 | Frontend17/17 tasks; backend11,289 passed /2,320 skipped; full Web E2E124 passed /32 skipped, zero reported failures/flakes. Total2,300.61s. |
| `pnpm --filter @lumoralingo/mobile run test:jest` |    0 | 113 suites /911 tests passed, zero failed/skipped. 38.36s.                                                                                   |
| `pnpm local-data:check`                           |    0 | 31 passed, zero failed/skipped. 6.49s.                                                                                                       |

All2,872 scoped files were byte-stable before/after the repaired full gate. Its only canonical frozen-baseline difference remains the approved Desktop E2E runner; compiled application sources are unchanged. Maintained compact pytest output does not emit individual skip reasons:2,320 is the same total as earlier gates, not a claim that every skipped test's reason was independently re-audited. Web's32 baseline skips are not counted as passes. Backend153 warnings and nonfatal Web analytics-proxy `ECONNREFUSED` diagnostics were retained, without failed/flaky tests.

The first final maintained run remains preserved: frontend17/17 passed; backend11,279 passed /9 failed /2,320 skipped. Eight genuine OS scratch children failed with `ModuleNotFoundError: app` because standalone script execution did not inherit pytest's import-path adjustment. Test-only script bootstrap now applies to direct/spawn entry; 40 actual scratch tests, including a no-PYTHONPATH/outside-project-CWD child, pass. The ninth failure occurred before the pool proof: real native validation consumed9,858ms of its10s entry wait. The test now observes the actual committed indexing transition first, then uses the unchanged10/1/5s pool assertions; all5 module tests pass. No product change, timeout increase, worker change, skip or quarantine repaired these failures.

Already executed complete checks before final fixture-only changes:

- Web E2E: 124 passed, 32 unchanged baseline skips, zero failed/flaky. Final Web commit hook reran full Web gate, full browser E2E and strict bootstrap without bypass.
- Root frontend CI: 17 successful tasks; standalone Mobile Jest 911/113 passed; all four package typechecks and boundary/coverage 31 passed.
- Earlier backend fast: 11,288 passed /2,320 skipped; complete integration2,641 passed /2,239 skipped. The final repaired fast gate above includes the added standalone-process regression:11,289 passed.
- PostgreSQL18.1: 15 passed, zero skipped; isolated test database dropped. Joined prepared-review scheduling/receipt regressions are genuine PostgreSQL, not SQLite inference.
- Maintained Desktop smoke/shell/prepared/natural/live gates passed. Live runner's initial Beta assumption and obsolete Podcast category failure are retained and resolved against actual owners.

## Acceptance-case accounting and explicit limits

The original C01–C24 cases are accounted for by **different evidence layers**, not marked as 24 universal device passes:

| Cases                   | Evidence and boundary                                                                                                                                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C01                     | Static registry, projection/identity and AST/coverage regression gate. Registration alone is not runtime qualification.                                                                                                                       |
| C02/C03/C04/C09/C12/C13 | Native outage/cold restoration, ordinary pagination and failure recovery; Android explicit beyond-24h device-clock test. Exact revision/admission contracts also use deterministic adapter tests.                                             |
| C05/C06/C07/C08         | Conditional retention, replacement, digest/type/identity rejection and conflicting no-store contract regressions. Real downloaded bytes/files were inspected, but every corrupt-byte fault was not inflicted on every device.                 |
| C10/C11                 | Actual account switching/isolation, Android delayed old-response ABA, logout/removal and 401-versus-403 authority; adapter fencing tests cover remaining interleavings.                                                                       |
| C14                     | Real indexed/paged catalog plus short-batch/partial-enumeration and ordering contract fixtures; no deletion inferred from partial acquisition.                                                                                                |
| C15/C16                 | Original native command hashes, exact duplicate receipts, single actual server effects, preserved newer pending writes/tombstones; deterministic older-ACK ordering regressions.                                                              |
| C17/C18/C19             | Actual file-backed reopen and ownership/deadline tests, real held-response replay and safe required-save failure fixtures. These are not native disk-full, hardware power-loss or exhaustive mid-commit crash certification.                  |
| C20/C23                 | Native disposable-cache clear preserves pending business commands and downloaded playback; lease/eviction/storage-contract regression layer, not a physical full-disk stress campaign.                                                        |
| C21                     | Actual native en/zh/ar changes, RTL geometry and English LTR material; authored 15-locale catalogs/formatting checks.                                                                                                                         |
| C22                     | Actual packaged Local-Only business/indexing and cold restore on a stable owned loopback port, with non-loopback renderer blocked. Profile/port identity has dedicated owner tests; the packaged native run did not change ports mid-journey. |
| C24                     | Actual native foreground storm and final Android/iOS no-forced-index-retry observations; centralized concurrency/cancellation/replay regressions.                                                                                             |

- Physical disk-full, destructive device power-loss, every native crash interleaving, naturally elapsed multi-day soak and arbitrary device capacity/performance are **not certified** by process-cold/clock/adapter tests.
- iOS was an actual native Release **simulator**, not a physical iPhone. No human microphone speech/recognition accuracy is claimed; provider transport and denial/zero-input recovery were exercised.
- Unvisited/untransferred files, full global discovery, new cloud generation/scoring/transcription/OCR, billing/admin and unsupported third-party media acquisition remain capability-dependent/online-only. Saved completed results and downloaded media are distinct from those operations. Do not claim every product route's provider workflow was exercised offline.
- Browser supports retained data while its application can run; no new offline-shell SLA. Native raster fallback is not a full offline WebView/PDF.js binary guarantee.
- Windows/Linux tests use actual functional **unpacked packaged applications**. Signed installer/store publication, `.deb` apt upgrade/uninstall, clean supported-OS release matrix, production migration/backup rehearsal and paired Worker release deployment remain separate release gates. No production deployment was performed.
- Baseline skips are reported, not silently converted into passes or new quarantines. Existing warnings/diagnostic-suppression limits remain distinguishable from test failures.

## Commits and reproducibility

- `c14a202fc` — OCR parser-v2 inert text.
- `44459da54` — PostgreSQL prepared item locks.
- `dc510efd2` — retained backend integration contracts.
- `4694434a` — durable Shared/API owners and bounded replay.
- `37177a7fb` — qualified native Mobile recovery/playback.
- `d5707f2b4` — qualified Web consumers and browser contracts.
- `e529264c0` — real Desktop login, secure launch and current Library navigation.
- `e043e6eb9` — standalone/spawn scratch subprocess import bootstrap and actual outside-CWD regression.
- `e29778a6c` — pool fixture proof fenced at real committed indexing phase.
- Final report commit follows qualification and cleanup; `git log` records it.

All current commits use normal hooks; no push, merge, deploy or hook-policy changes in this continuation. Historical earlier bypass remains historical, not a substitute for current green gates.

Operational evidence remains Git-ignored under `.local/qualification-resume/`: `android/receipts.json`, `ios/receipts.json`, `final-native-poll-recovery/`, `final-client-completion/`, `final-committed-full-gate/` (preserved failed run), `final-repaired-full-gate/` (final PASS), `final-desktop-gates/`, `desktop-real/`, `desktop-local-only/`, `linux-final-real/`, `linux-packaged-build/`, `linux-packaged-e2e/`, `postgres-prepared-review-fix/`. Raw provider payloads, learning text, credentials, private native files and account configuration are not committed.

`final-owned-cleanup.json` verifies task-owned Android app stopped, only ADB18003 removed, only the task-owned iOS simulator shut down, copied FastAPI/proxy/SSH forwards stopped, and owned Windows/Mac/Linux listener ports closed. Original Android radio state, automatic clock and saved timezone were restored; screen-sharing mappings, original user simulator, original checkout/database, original Metro and installed user AppArmor profile were preserved. The initial immediate port-close observation is retained; cleanup waits only a bounded10s for actual asynchronous listener closure. Qualified artifacts/test data remain for reproducibility. Private data cleared in the initial historical signing-reset attempt was not recovered by reinstalling an APK; no restoration claim is made.
