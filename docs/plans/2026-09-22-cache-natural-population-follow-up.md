# Natural cache population: follow-up to the mentor review

## Decision

Keep the existing cache owner, Query ownership, platform adapters and artwork separation. Add bounded outcome attribution and fix the distinction between **a caller finishing its wait** and **native work actually finishing**.

This follows the standalone [mentor brief](2026-09-22-client-cache-mentor-brief.md), whose description of commit `6d3b25ad` remains a historical snapshot.

## Findings and changes

A physical Android development-client natural journey reproduced missing retained data without preparation reads. Opt-in traces distinguished two relevant orderings:

1. A valid response produced a persistence candidate. Its original generation read exceeded the caller's wait budget, then completed successfully. Previously, the persistence path had already abandoned that generation.
2. An outer commit wait expired before the serialized native executor reported **not started**. Previously, the outer timeout could trigger whole-scope repair even though the native write never executed.

A separate run had actual restoration/open failures, followed by immediate restoration failures. These are not all one cause. Observed elapsed JavaScript times do not establish native SQL execution time or a release-device performance regression.

The deadline executor now exposes its bounded wait and its actual `completion` separately:

- Queued work rejected before admission rejects both; it cannot execute later.
- Already-started work retains its existing bounded executor slot until actual settlement.
- Persistence consumes completion of the **original** generation read. It does not obtain a fresh generation after the response.
- Optional commit ownership remains bounded until actual settlement. A wait timeout alone does not justify repair; an eventual never-started result cannot corrupt the database.
- Actual uncertain failures still use the existing conservative repair policy. Explicit clears and denials retain their stricter blocking semantics.

Network display still does not await persistence. No timeout, concurrency cap, cache lifetime, authentication lease, schema, journal policy, or capacity was increased. No retry scheduler, second Query client, screen snapshot store, or new cache manager was added.

## Diagnostics

`createClientCacheDiagnostics()` adds `enablePersistenceTrace()` and `persistenceSnapshot()`:

- Disabled by default; memory-only fixed-family counters and a 256-event ring.
- Candidates are counted before generation/capacity rejection, not only once a commit reaches storage.
- Runtime-local operation numbers correlate restore, candidate and commit phases. Native JSON executor operations use a separate sequence and fixed `json-storage` family.
- Wait deadlines, actual late completion/failure, never-started work, generation unavailability, stored/rejected/obsolete results, and clear/repair boundaries are distinct.
- No keys, account identifiers, URLs, tokens, paths, payloads or raw errors are recorded. Snapshots are detached and extra untyped fields are discarded.
- These are event observations, not an assertion that a previously stored row remains present. Eviction remains available through the existing aggregate counters; there is no per-victim history.

## Qualification method

Natural mode exercises Home → Books → Details with normal online responses. It uses a predeclared foreground opportunity, terminates the real process, and checks restoration before successful responses for the cache-backed projections. It never uses preparation reads, polls rows until present, or manually repairs storage to pass.

The native release path provisions only authentication through the dev client, retires mounted owners and clears the test-owned disposable scope, then installs a non-debuggable release APK without uninstalling or wiping data. The measured journey uses native UI only—no JavaScript debugger. Teardown restores the exact original APK and saved account set.

The final Home assertion requires a populated Books count and an actual preview, not merely a static collection header. Books requires visible metadata and a usable detail action. Restart uses a new process and new Query runtime.

Desktop uses a freshly packaged Windows shell, current externally served production Web output, controlled API fixtures and real main-process SQLite. Its post-termination checkpoint is a single read-only SQLite inspection, not a cache-owner read or population loop.

### Automation findings kept separate from cache failures

- An early Desktop exit preserved all expected SQLite entities but lost the newly migrated browser account identity. The test now establishes and gracefully closes an authentication-only wait document before the measured SPA visit, then asserts the same account on restart without reseeding credentials. This tests the intended pre-existing-account contract, not first-login Chromium storage durability. The corrected early-exit case passed; the original failed reports were retained.
- One Android batch stopped during teardown after successful release cache assertions. The restored dev APK hit Expo's native `App react context shouldn't be created before` failure. Manual recovery verified the exact original account set. The launcher now starts its native shell before receiving the Metro URL, and any single teardown-only relaunch recovery is recorded. The measured journey is never retried into a pass.
- An initial Android batch could not establish a debugger connection during setup. This was a preflight failure, not a natural-population observation.

## Evidence retained

The user requested fewer repetitions after the long-running sampling began. Repetition was stopped; incomplete schedules are not labelled completed.

| Evidence                                             | Result and boundary                                                                                                                                                                                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Targeted original-generation regression              | Failed before the completion change; passed afterward.                                                                                                                                                                                                  |
| Shared owner/deadline/hook tests                     | Cover generation completion after the display deadline, clear before delayed generation acquisition, A→B→A, newer responses, real Query unmount, initially offline fresh/stale restoration, and fast transport failure within the existing wait budget. |
| Complete `pnpm test:ci` gate                         | All 16 tasks passed. One earlier preference-sync timeout passed in isolation and on the complete rerun; no test was skipped or quarantined.                                                                                                             |
| Desktop smoke and standard E2E                       | Passed.                                                                                                                                                                                                                                                 |
| Packaged Desktop natural normal journeys             | 30 passed with a five-second foreground opportunity.                                                                                                                                                                                                    |
| Packaged Desktop immediate exit                      | Original auth-fixture failure diagnosed; corrected stable-auth case passed.                                                                                                                                                                             |
| Android release, initial sampling                    | 25 full runs passed; the next run passed the cache assertions but failed dev-client teardown. It remains a failed run with separate successful manual recovery evidence.                                                                                |
| Android release, strengthened Home-summary assertion | 11 full runs passed. Run 12 was interrupted on the user's request; the original dev client and exact account state were subsequently verified/restored.                                                                                                 |

Release Android used a physical ARM64 Android API 36 device and a real local test backend, not substituted success payloads. The APK was a non-debuggable, release-mode, debug-signed qualification build—not a store upload.

Artifact identities:

- Android APK SHA-256: `15e65347c03308b5753eea7fff4191f89feacdae22db1b8a9aecf9382f42b70c`
- Windows executable SHA-256: `46b36812d363f696688620bb592697757d6ba08638dc7d830e73c4e1e04be308`
- Desktop ASAR SHA-256: `f094e725af2be986423b4c1971b84336b3ad153a89d5cd6a99fe8572f683abe3`
- Served Web index SHA-256: `e8c512867b2bf9f8bdd096f6b9eadfa09f55d7be7fd6d40018f9171ba78d6974`

Detailed reports, failed batches, native traces and recovery evidence stay untracked under `.local/cache-first-paint/`. No screenshots or learning-state mutations were used for these journeys.

## Remaining limits

Subsequent bounded scenario attempts and the measured splash-handoff fix are recorded in [the startup timeline](2026-09-23-startup-timeline.md). The bullets below retain this earlier checkpoint's qualification boundaries.

- Development-client diagnostics still show queued-admission expiry. The fixes recover eligible already-started work and avoid false timeout repair; they do not make rejected queued operations execute. Further changes need measured native/JS contention evidence, not larger deadlines or blind retries.
- Bounded storage unavailability can still prevent persistence. This is not a universal next-launch/offline guarantee, particularly with Continue's 15-minute display eligibility.
- The newly scheduled stale-age and Android immediate-exit variants were not reached before sampling stopped. Existing prepared-cache tests and deterministic age/fence tests remain separate evidence, not substitutes for those unrun natural variants.
- Fast-outage fallback was verified within the existing storage wait budget. This change does not extend a failed query observer indefinitely to accept arbitrary later disk results.
- No p95 startup, TTID/TTFD, battery, production reliability percentage, iOS qualification, packaged-Web delivery, sidecar, OS-crash or power-loss guarantee is claimed.
- First-login browser account-storage crash durability is outside this pre-existing-account cache experiment.

For efficient future work, `scripts/testing/cache-natural-population.mjs` defaults to only one normal, one early-exit and one stale journey. Larger repetition requires explicit `LL_CACHE_E2E_RUNS`. Existing output reports cannot be overwritten. See the [maintained cache playbook](../playbooks/client-read-cache.md) for commands and recovery boundaries.
