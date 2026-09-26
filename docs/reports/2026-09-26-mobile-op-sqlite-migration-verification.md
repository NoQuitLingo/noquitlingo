# Mobile OP-SQLite migration verification — 2026-09-26

## Implementation

Mobile now uses pinned `@op-engineering/op-sqlite@18.2.5`; the Expo SQLite dependency and config plugin are removed. This implements the recommendation in [the release benchmark](2026-09-26-mobile-sqlite-release-benchmark.md), not another driver-performance experiment.

- `apps/mobile/src/lib/mobileSqliteDriver.ts` owns the native connection and bounded executor together, shared by database path across Fast Refresh. Leases prevent a failed initializer from closing another owner's connection. Last-owner close waits for actual completion, not a UI timeout.
- Statements and explicit transaction boundaries use asynchronous `execute`. Bound values and ordinary result rows preserve the shared `CacheSqlDatabase` contract. No synchronous query/transaction helper or HostObject rows are used.
- `mobileCacheDatabase.ts` preserves the three private directories, filenames, application IDs and schemas. It converts the trusted FileSystem URI into a native absolute directory; it does not relocate or clear caches.
- The actual-engine safe-WAL gate is retained. Initialization verifies both journal mode and synchronous setting; unsupported/unknown engines retain DELETE/FULL.
- The preview memory probe uses this same driver with an independent `location: ":memory:"` connection.
- Authentication leases, domain lifetimes, quotas, queue deadlines, generation fences, media publication and late-write recovery are unchanged. MMKV, downloads, outboxes, backend and Desktop databases are not migrated.

A rebuilt native client is required. A JS-only update cannot install OP-SQLite into an older shell.

## Automated checks

- 53 focused tests passed across native driver, cache initialization and diagnostic probe contracts.
- Coverage includes bound Unicode/numbers/null, real SQLite schemas and rollback, generation isolation, connection reuse across module reloads, independent memory stores, queued expiry/cancellation, pending rollback serialization, last-lease close, failed initialization/open/close, URI conversion, journal gating and observer privacy.
- `pnpm test:ci` passed: **16/16 tasks**.
- One existing Stats-screen timing assertion failed during an earlier full run. The unchanged file passed in isolation (24 tests), then the exact full gate passed without test changes, skips or quarantine.
- Android arm64 debug and non-debuggable release builds passed together via Gradle. No benchmark-only route or native instrumentation was added to the candidate.

## Connected-device checks

Device: realme RMX3478, Android 16/API 36, arm64. Used the existing signed-in local-backend profile, without uninstalling, clearing application data or changing learning records.

### Native adapter and retained data

The matching development client exercised the production adapter directly; these are native correctness checks, not release latency measurements.

| Store                      | SQLite | Journal / synchronous | Schema | Integrity |
| -------------------------- | ------ | --------------------- | ------ | --------- |
| JSON `client-read`         | 3.53.4 | WAL / NORMAL (1)      | 4      | ok        |
| Covers `client-media`      | 3.53.4 | WAL / NORMAL (1)      | 1      | ok        |
| Pages `client-page-images` | 3.53.4 | WAL / NORMAL (1)      | 1      | ok        |

- Stopped-process before/after upgrade snapshots retained **35 JSON entries, 543 cover entries and 2 page-image entries**. Every table's content digest matched, excluding only read-access timestamps. Generation tables also matched.
- Those installed stores had already been exercised by the earlier benchmark and were in WAL mode. This is existing-data continuity evidence, not a new first-ever Expo-to-OP conversion experiment. The earlier report separately records an explicit Expo-created-three-stores → OP reopen test.
- With Wi-Fi and mobile data off, the production file/index adapters restored eight sampled covers and both retained page images, with matching indexed/file byte counts.
- Independent native memory databases passed Unicode/value binding, ordinary-row materialization, isolation and rollback checks. Commit/read/other-account isolation/own-invalidation rejection passed for **all 10 JSON policy domains**.
- Normal subsequent online use updated existing JSON and populated six additional covers. Final integrity remained `ok` in all three stores; page entries and generation-table digests remained unchanged.

### Release UI and process restart

The non-debuggable release APK was installed using `adb install -r`. The observed journey used native UI/text trees and logcat, not a debugger or Metro connection.

1. Online Home → Podcast library → Favorites; Favorites remained selected after six seconds.
2. Selected Playlists: all three real playlists appeared in the first observed tree and remained present after another four seconds.
3. Disabled Wi-Fi with mobile data already disabled; force-stopped and cold-started the release app.
4. Home Continue and Books metadata restored, and the existing native Home artwork `onDisplay` milestone fired.
5. Podcast library, Favorites and all three Playlists restored offline. Favorites remained selected after six seconds; neither observed playlist tree showed loading, empty-playlist or retry copy.

The offline cold launch reported Android `TotalTime=1069 ms`; the first Home artwork display marker occurred about **1087 ms after JS entry**. These have different clock origins and are one correctness sample, not a comparative benchmark. Text-tree sampling does not prove the absence of every sub-frame loading transition, and the generic artwork marker does not identify each individual cover.

### Existing lifetime behavior, not a migration defect

The first unrefreshed offline launch restored Books and artwork but rejected an hour-old Continue projection. Continue uses `user-state-preview`, whose offline display lifetime is **15 minutes**, not the navigation-summary lifetime of one day. Its SQL row was present and intact. After ordinary online refresh, the subsequent cold offline journey restored Continue successfully. No fake clock or lifetime extension was used. This affects the entire Continue projection and is distinct from a visible card with missing image bytes.

## Handoff and limitations

- Authenticated local `/api/verify/health`: **200 / healthy**, database connected, zero reported errors.
- The original four saved account profiles and active profile index were retained.
- The verified release APK remains installed for manual verification. Wi-Fi was restored on; mobile data and airplane mode remain off. The owned Metro process was stopped and its ADB reverse removed; an unrelated screen-sharing reverse was left untouched.
- Release artifact: `.local/verification/op-sqlite-migration/op-release.apk`.
- Release SHA-256: `56c5a6348223c1400f0906b0da9027318510523d44e0f8ab0a6d5f03ba4e050a`.
- Original dev-client and new matching dev-client APKs are retained locally for restoration/development.
- Detailed privacy-bounded native results, test/build logs, table digests and UI evidence are under `.local/verification/op-sqlite-migration/` (untracked). Temporary host copies of cache databases were removed after computing digests.
- **iOS is not device/build-qualified here.** Its native build, path handling and offline reopen should be verified before an iOS release. Nor does this check cover every feature UI, every crash point, or change existing HTTP `no-store`/authentication/cache-lifetime rules.
- Concurrent Reading-gesture work elsewhere in the worktree was not part of this migration or its qualified APK; those files were left untouched.
