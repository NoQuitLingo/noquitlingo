# Bounded release startup follow-up

## Three qualification attempts — no reruns

| Case                                             | Recorded outcome                                                                                                                                                                                                                                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Android release, immediate exit                  | Passed. Process stopped 242 ms after the predefined usable-detail milestone, with no extra commit wait. Home count/preview, Continue and actionable Books restored before held responses. Commit acknowledgements were not observed; this is not an interrupted-write durability guarantee. |
| Android release, natural cache aged 61.1 seconds | Home/Continue and Books detail-action restoration passed before held validation. The later, additional same-process Home-return probe timed out. **Overall report remains failed.**                                                                                                         |
| Packaged Desktop, natural stale case             | **Failed before the stale restart:** host Node's post-termination read-only SQLite `SELECT` raised extended code 1546 (`SQLITE_IOERR_TRUNCATE`). No stale-restoration result is claimed.                                                                                                    |

All native runs restored the original APK and exact account set. No prepared-cache reads, repeated normal-path campaign, production credentials, screenshots or learning mutations were used. Reports remain under `.local/cache-first-paint/remaining-*`.

## Measured startup ordering

Physical ARM64 Android API 36; non-debuggable release mode with the same cache fix. The immediate-exit case used the existing APK. For attribution, one release rebuild enabled bounded local markers, without changing behavior; a second rebuild verified only the splash handoff below.

Times below are milliseconds from the **device-side shell launch timestamp**. They are observation points, not assumed serial dependencies. The host and phone clocks differ; host automation timestamps were not mixed into these intervals.

| Device observation                  | Before: empty scoped cache | Before: stale restart | After: empty scoped cache |
| ----------------------------------- | -------------------------: | --------------------: | ------------------------: |
| Application JS entry                |                        759 |                   608 |                       718 |
| Auth cache admission                |                       1034 |                   879 |                       995 |
| Home route mount                    |                       1276 |                  1103 |                      1193 |
| Ready shell layout                  |                       1322 |                  1143 |                      1231 |
| Splash hide requested               |                   **1091** |               **931** |                  **1231** |
| Splash API resolved                 |                       1302 |                  1128 |                      1232 |
| Home populated metadata commit      |                       1746 |                  1668 |                      1667 |
| First Home artwork display callback |                       2727 |                  2157 |                      2586 |

Android's separately defined initial-display durations (`am start -W`) were 1068, 903 and 1191 ms respectively. These are **not** time to usable content. Commit/layout/API completion are not pixel-paint or `reportFullyDrawn` measurements; native semantic checks independently verified a populated Home count/preview and usable Books detail actions. No latency percentile or speedup is inferred from these samples.

## One focused fix

Before the change, the bootstrap-ready effect requested splash dismissal **231 ms / 212 ms before ready-shell layout**, also preceding Home route mount. That ordering could expose an unready replacement surface. It is a measured handoff issue, not proof that every reported blank interval has this cause.

`app/_layout.tsx` now dismisses the splash once from the ready shell's native `onLayout`, via `createReadyShellSplashHandoff`. The bootstrap spinner cannot trigger it. Locale/fonts/auth initialization rules are unchanged, and dismissal does **not** await metadata, artwork, cache writes or optional services.

One focused post-fix release startup/navigation check passed (not another cache-qualification run). Layout now precedes the dismissal request. Home metadata still arrives about 436 ms later and artwork about 919 ms after metadata. Same-process Home and Books metadata commits occurred approximately 85 ms and 116 ms after the corresponding in-app press markers; native detail actions also passed. No extra presentation gate was observed after metadata admission.

## What remains unresolved

- The earlier Home-return timeout was not reproduced in the one focused verification. The failed run had no later Home-focus marker, but insufficient failure-time UI/gesture evidence to distinguish missed input, navigation or rendering. It is **not claimed fixed**. Future failures now retain content-free screen/gesture flags, press/route markers and unexpected process-replacement observations before teardown.
- The Desktop error occurred in the host inspection step, not an observed application restore. Its specific filesystem/SQLite cause is unknown. The old harness cleaned its fixture profile in `finally`; that database evidence is no longer available. Future failures retain the synthetic profile and numeric SQLite code. Do not infer application corruption or repair success, or rerun this failed case into a pass. **Desktop natural stale restoration remains unqualified.**
- Previously observed storage restoration/open failures remain separate from the accepted deadline fix. No storage deadlines, concurrency limits, authentication leases, generations, serialization or uncertain-failure repair policy changed here.
- No pixel-level claim about every blank/loading interval, iOS, first-login durability or fully packaged Web delivery is made. Native timing entry points remain available for a concrete reproduction; there is no further repetition campaign.

## Verification and evidence

- Final `pnpm test:ci`: **16/16 tasks passed**. Focused marker, privacy/bounds, immediate-exit observation, account-boundary and Books tests passed; splash handoff tests verify no early dismissal, one-shot behavior and native failure routing. Mobile typecheck passed. The console guard explicitly permits only the tested, bounded startup sink—not a general diagnostics exemption.
- A cold-import account-test timeout exposed setup continuing into the next test. Dependency transformation now happens during discovery; per-test module resets and timeouts are unchanged. The original failures and passing focused checks are retained.
- Baseline APK: `15e65347c03308b5753eea7fff4191f89feacdae22db1b8a9aecf9382f42b70c`.
- Instrumented before APK: `6fd6ca785103ee0640e8d0ca0820c0c618921700f98131671e289c714354a0ce`.
- Instrumented after APK: `1fcc969dadb7556f4cfa0496097ac641ada4fd9f495258c72f26799b18a40bcb`.
- Detailed after evidence: `.local/cache-first-paint/startup-handoff-after/`.

Local markers are disabled unless `EXPO_PUBLIC_STARTUP_TIMELINE=true` is explicitly set for the build. They record at most 64 fixed phase/timing events to local logcat—no payloads, account identifiers, URLs, raw errors, uploads or diagnostic database. See [the maintained attribution workflow](../playbooks/application-performance-benchmarking.md#local-android-startup-attribution).
