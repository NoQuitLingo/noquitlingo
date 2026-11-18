# Mobile SQLite release-device benchmark — 2026-09-26

## Decision

**An adapter-level migration to OP-SQLite is technically viable on the tested Android device and worth considering before release. It is not a dependency-name substitution, and it does not make every storage workload faster.** The best results use the newer engine's supported WAL/NORMAL mode. Keep the existing queue ownership, deadlines, generations, file publication, and late-write recovery.

No production driver change is retained by this investigation. Temporary code, dependencies and device caches were removed, and the original development APK was restored. An iOS native build/device check is still required before adopting OP-SQLite across Mobile.

The original offline Podcast artwork problem also has a separate backend/cacheability cause. Changing SQLite cannot persist an HTTP `no-store` response or deliver an undeployed backend fix.

## Test identity and method

- Physical realme RMX3478, Android 16/API 36, arm64; USB powered. Recorded final-run thermal status was 0.
- Android `assembleRelease`, Hermes, `__DEV__ === false`, Android `DEBUGGABLE` absent; development signing retained solely to install without deleting app data. Not a store-signing or R8 qualification.
- Source base: `d2875050f`, with temporary instrumentation and an authenticated diagnostic route. Concurrent unrelated repository work was preserved; this was not a clean release candidate.
- All nine final controlled runs used **one APK**, SHA-256:
  `118b6483fd3ea48a493895bfe8bb3b7f279cdcde133947682e5e6bb64385227d`.
- Existing signed-in local test account and real local backend `http://192.168.0.101:8000`; no production requests or learning/content mutations.
- Private experiment-only cache directories. Existing authentication, business data, downloads and ordinary cache roots were not cleared.
- Read-only authenticated backend requests obtained the fixture; subsequent measured workloads used its frozen, account-bound bytes. Network fetches were outside adapter timing.
- Native Home → Podcasts → Favorites → Playlists journeys were collected separately. Those are natural-population diagnostics, **not matched-fixture first-paint measurements**.

### Compared configurations

| Configuration                | Package                            | Actual SQLite | Journal / sync |
| ---------------------------- | ---------------------------------- | ------------- | -------------- |
| Existing                     | `expo-sqlite@57.0.2`               | 3.50.3        | DELETE / FULL  |
| OP, matched settings         | `@op-engineering/op-sqlite@18.2.5` | 3.53.4        | DELETE / FULL  |
| OP, existing safe-WAL policy | Same OP package                    | 3.53.4        | WAL / NORMAL   |

The same-settings comparison still changes both the binding and SQLite engine; it is **not** an engine-version-controlled binding microbenchmark. WAL/NORMAL is a separate comparison, not a hidden durability change. Expo's observed 3.50.3 does not qualify for this repository's safe-WAL gate; it was never forced into WAL.

Final run order: Expo1 → OP1 → OP2 → Expo2 → Expo3 → OP3, followed by three explicit OP-WAL runs. There are three independent process runs per configuration: report raw values, median and maximum, not a statistically stable p95.

### Fixture sizes

- Podcast thumbnail: 15,104 bytes.
- Comic page: 286,782 bytes.
- PDF page: 483,873 bytes.
- All ten JSON domains: the same frozen real navigation projection plus synthetic padding, producing approximately 38–284 KB payloads. This exercises domain policies and storage costs, **not every feature's semantic API payload or UI**.
- SHA-256 identity of the frozen JSON projection:
  `55868513c752802bcfaeec2d921ecb2a425d122707795e29e74201fd95184ba2`.
- Image hashes and document revisions match across all nine runs and are retained in the raw reports.

## What was timed separately

1. Waiting in `createFileMediaStorage`'s serial queue.
2. Waiting in the per-database native executor.
3. Each SQL API await, including binding/result conversion and JS continuation delay.
4. File listing, stat/open, publication, byte comparison and removal.
5. Native Expo prepare/run/getAll/finalize/exec body time, measured inside the dispatched native functions.

Native body time excludes dispatch and return-to-JS latency; it is not a SQLite VM instruction profiler. File-work timing similarly includes its JS comparison/chunk-yield logic, not only disk hardware time. OP native-body counters were not added: its SQL **API await** is measured, not inferred native engine time.

Events were buffered in memory, with no SQL, keys, paths, credentials or content logged. Final adapter runs flush only between cases; automatic journey-window flushing was disabled for the matrix. SQL/file service intervals overlap during cross-store contention, and different callers can wait simultaneously: do not add all queue/await totals and call that wall time.

## Attribution: why the cover queue was slow

Across three natural Expo release journeys, per-image commit medians were:

| Run | Serial queue wait | Active commit service | SQL API awaits inside service | File work inside service |
| --- | ----------------: | --------------------: | ----------------------------: | -----------------------: |
| 1   |         225.91 ms |              37.99 ms |                      32.39 ms |                  4.80 ms |
| 2   |         269.08 ms |              39.40 ms |                      32.36 ms |                  5.73 ms |
| 3   |         225.57 ms |              37.71 ms |                      31.80 ms |                  4.89 ms |

Thus SQL awaits occupy most active cover-commit service, and the serial queue multiplies that cost for later callers. The inner database-executor queue was negligible in these sequential media cases. None of these 85 release cover commits exceeded two seconds; the earlier development-client timeout is not reproduced as an ordinary release latency here.

For the controlled Expo cover lifecycle case, median wall time was 1,532 ms: about 1,337 ms in SQL awaits, 151 ms in file work, and 555 ms inside the measured native SQL bodies. The native-body result demonstrates why “all of the await was SQLite execution” would be wrong.

Large JSON is different: the reading-core case spent about 922 of 3,137 ms awaiting SQL. Remaining shared/JS payload validation, byte counting and harness work limits the benefit of a driver swap. A separate exploratory 3.4 MB PDF fixture spent about 10.6 of 12.9 seconds in file work; that fixture is **not** mixed into the final A/B table.

## Final performance results

Milliseconds, median of three runs. These are complete **case** durations, not per-statement or app-startup times.

| Case                                    | Expo DELETE/FULL | OP DELETE/FULL | OP WAL/NORMAL |
| --------------------------------------- | ---------------: | -------------: | ------------: |
| 12-cover concurrent write burst         |              404 |            208 |           147 |
| Cover lifecycle, 12 iterations          |            1,532 |          1,451 |           387 |
| Cover capacity/repair/eviction workload |           28,333 |         13,107 |        10,660 |
| 16 queued JSON reads                    |              243 |            122 |            65 |
| JSON pagination/head replacement        |              189 |             96 |            63 |
| JSON quota/expiry/usage                 |            2,430 |          1,230 |           852 |
| Comic-page lifecycle, 12 iterations     |            2,185 |          1,758 |         1,147 |
| PDF-page lifecycle, 12 iterations       |            2,404 |          1,713 |         1,563 |
| Comic-page 12-write burst               |              586 |            412 |           669 |
| PDF-page 12-write burst                 |              751 |      **1,110** |           407 |
| Simultaneous JSON/cover/page work       |              795 |            679 |           622 |

A lifecycle iteration includes a miss, first write, retained read, identical-byte refresh, another read, and 304-style metadata revalidation. Capacity cases include filling the actual quota, eviction, orphan repair and expiry; their totals are not one cleanup call's latency.

**Do not omit the regressions/variance.** The OP DELETE/FULL PDF burst was slower in two runs. OP WAL's comic burst also had a higher median than Expo. File time and SQL-await scheduling both varied; this experiment does not establish a single cause for those spikes. The driver should not be sold as a universal page-image speedup.

Early exploratory results were more optimistic for the mixed cover lifecycle (approximately 0.67 s for OP); the final matched-build series above supersedes that preliminary observation. The cover burst and quota gains remained clear.

### All JSON policy domains

Each row is eight repetitions of miss → write → retained read → refresh. Same fixture bytes and policy within each comparison.

| Domain             | Payload bytes |  Expo | OP, same settings | OP, WAL |
| ------------------ | ------------: | ----: | ----------------: | ------: |
| navigation         |        54,400 | 1,040 |               694 |     536 |
| podcast-catalog    |        87,168 | 1,335 |               984 |     836 |
| player-core        |       283,776 | 3,065 |             2,750 |   2,568 |
| reading-core       |       283,776 | 3,137 |             2,817 |   2,663 |
| dictionary         |        38,016 |   872 |               628 |     503 |
| statistics         |        54,400 | 1,093 |               818 |     697 |
| visual-content     |        87,168 | 1,424 |             1,166 |     990 |
| ocr-result         |        87,168 | 1,464 |             1,148 |   1,038 |
| review-preview     |        38,016 |   910 |               665 |     516 |
| user-state-preview |        38,016 |   930 |               646 |     526 |

### Selected raw samples and maxima

| Case / configuration     | Three raw values, ms      | Maximum, ms |
| ------------------------ | ------------------------- | ----------: |
| Cover burst / Expo       | 416.05, 403.48, 403.64    |      416.05 |
| Cover burst / OP         | 226.17, 196.80, 208.49    |      226.17 |
| Cover burst / OP WAL     | 147.46, 147.30, 153.31    |      153.31 |
| Cover lifecycle / Expo   | 1601.78, 1474.36, 1532.11 |     1601.78 |
| Cover lifecycle / OP     | 1454.38, 1450.57, 1407.64 |     1454.38 |
| Cover lifecycle / OP WAL | 444.02, 361.55, 386.98    |      444.02 |
| PDF burst / Expo         | 751.45, 791.36, 680.85    |      791.36 |
| PDF burst / OP           | 1167.75, 1109.92, 443.40  |     1167.75 |
| PDF burst / OP WAL       | 406.01, 471.43, 406.78    |      471.43 |

Complete raw values, medians, maxima, per-phase breakdowns and all remaining cases are in `comparison.json` in the artifact directory below.

## Coverage and correctness

All application-owned mobile SQLite entry points were inventoried:

| Owner                                         | Exercised                                                                                                                                                                                                                                                             |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mobileClientCache.ts` → `client-read.sqlite` | All ten policies; fresh initialization; misses/hits; writes/refresh; usage; finite pagination and head replacement; actual domain quota; expiry; domain/account isolation; obsolete-write rejection; rollback; 16-reader queue; simultaneous stores; reopen/integrity |
| `mobileMediaStorage.ts`, covers               | Publication; retained opens; identical-byte stable URI; changed bytes; missing file repair; 304-style revalidation; burst; actual 600-entry cap; orphan cleanup; expiry; invalidation; generation fence; integrity                                                    |
| Same adapter, page images                     | Same operations for real comic and PDF rasters, independent page-image limits; actual 128-entry cap in the final fixture                                                                                                                                              |
| `clientReadStorageProbe.ts`, `:memory:`       | Native binding diagnostic plus domain/account isolation and obsolete-writer contract, through both drivers                                                                                                                                                            |
| Cold native process restart                   | Expo and OP-WAL each restored JSON, cover, comic and PDF bytes with Wi-Fi off and mobile data already off; byte hashes verified                                                                                                                                       |
| Cross-driver existing-file compatibility      | Expo seeded all three stores; after force-stop, OP-WAL opened them and verified Unicode JSON, exact raster bytes and integrity                                                                                                                                        |

All final matrix/proof assertions passed, with zero dropped trace events. Process-restart proofs are separate from same-process connection reopen checks.

The PDF native host shares the JSON cache owner; it does not introduce another mobile SQLite adapter. MMKV settings/authentication/bookmarks/outboxes and explicit download files are not migrated by this change. Electron `node:sqlite`, Python business/dictionary/EPUB scratch/backup SQLite and third-party native modules' private databases are outside the agreed mobile-driver scope.

This is broad **storage-operation coverage**, not every UI screen, every real feature payload, OS kill point, corruption-recovery path, cancellation race, or iOS qualification. Existing shared deadline/invalidation regression tests must remain part of a real migration.

## What a real migration should change

1. Replace the native binding inside `mobileCacheDatabase.ts`; retain `CacheSqlDatabase`, existing schemas, short transactions, limits, file roots and generation semantics.
2. Maintain one owned connection/executor per database path. Map parameterized `run`/`all` to asynchronous OP calls; do not introduce synchronous SQL on UI paths or weaken transaction lifetime ownership.
3. Convert Expo `file://` directories to OP's native absolute paths, preserve the three independent stores, and handle the probe's `location: ':memory:'` explicitly.
4. Retain the actual-engine safe-WAL gate. OP's observed 3.53.4 qualifies; do not assume all future/older shells do.
5. Migrate the preview probe too, remove the Expo SQLite plugin/dependency if otherwise unused, and rebuild native clients. This is not a JS-only OTA change.
6. Run the adapter/shared contract gates plus release Android and iOS checks, including account transitions, cancellation, clear-versus-late-write races, real restart and existing-file compatibility.

Because the product has not shipped, compatibility policy for disposable caches can be simpler. That is **not** permission to clear accounts, downloads, outboxes or business records. The tested cache files were compatible, so a blanket application-data wipe is unnecessary.

Consider a modern Expo native SQLite engine as a separate future control if available: part of OP's practical advantage here comes from safely enabling WAL, not only from the binding. Keep optimizing JSON byte-validation and large-file comparison/publication independently.

## Artifacts and verification

Local evidence: `.local/benchmarks/sqlite-release/`.

- `plan.md`, `preflight.json`, APK hashes and build logs.
- Final `expo-final-{1,2,3}.json`, `op-final-{1,2,3}.json`, `op-wal-final-{1,2,3}.json` and content-free `.jsonl` streams.
- `comparison.json`, `comparison-summary.txt`, `analyze.cjs`.
- Natural `*-journey-*.json`; separate `*-persistence-*-{seed,check}.json` and `*-migration-*.json`.
- Archived temporary harness sources, scoped `instrumentation.patch`, native instrumentation, and original APK.
- Exploratory runs retained separately. The first pilot stopped on an incorrect benchmark assertion that considered only entry count, not the media byte cap; it was corrected before final runs. Unfrozen pilot fixtures and the intermediate auto-flush build are excluded from final A/B statistics.

Release compilation, temporary-harness TypeScript checks, nine final native matrices, offline restart proofs and cross-driver compatibility passed. After cleanup, `pnpm test:ci` passed **16/16 tasks** (14 cached, 2m04.79s). The first attempt hit five 5-second timeouts in two unchanged mobile test files while the restored Metro session was active. After stopping the owned Metro process, both files passed unchanged in isolation (7/7), then the default full gate passed. Failure logs are retained; no tests were skipped, edited or quarantined and no timeout was increased.

Authenticated local `/api/verify/health` returned HTTP 200 / `healthy`. The restored app retained four account profiles and the same active profile/backend, with zero benchmark modules loaded. Only the experiment-owned cache directory was removed; Wi-Fi/mobile-data settings and the originally empty ADB reverse list were restored. Agent-owned Metro was stopped. The experimental APK was removed from the ordinary Gradle output location while its archived copy was retained. Concurrent unrelated work advanced HEAD to `59a777975` during this investigation and was left intact; the only retained change from this task is this report.

### Primary references

- Repository implementation: `apps/mobile/src/lib/mobileCacheDatabase.ts`, `mobileMediaFiles.ts`, `mobileMediaStorage.ts`; shared `clientCache/sqliteStorage.ts`, `media/sqliteMediaIndex.ts`, `media/fileMediaStorage.ts`.
- Installed Expo 57.0.2 native source and OP 18.2.5 source; observed on-device SQLite versions are recorded, not inferred from package versions.
- [OP-SQLite API](https://op-engineering.github.io/op-sqlite/docs/api)
- [OP-SQLite installation](https://op-engineering.github.io/op-sqlite/docs/installation)
- [SQLite WAL](https://www.sqlite.org/wal.html)
