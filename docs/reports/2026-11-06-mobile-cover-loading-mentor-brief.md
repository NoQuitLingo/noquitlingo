# Mobile cover-loading investigation: brief for an engineering mentor

**Investigation snapshot:** 6 November 2026

**Project:** LumoraLingo, an unreleased English-learning application

**Purpose:** Explain the problem, relevant architecture, evidence, and open design questions without requiring repository access or our previous conversation. This is a diagnosis and discussion document, not an approved implementation plan.

## 1. The short version

Book and podcast cover artwork sometimes appears noticeably after navigating to a library screen. We want the initially visible covers to be ready within two seconds of the tab tap.

The investigation has separated two paths:

- **Artwork already available in memory:** earlier measurements showed delays before the image source was committed to the UI and between that commit and visible presentation. A disk-cache optimization cannot eliminate that whole delay.
- **Artwork present on disk but not in the memory cache:** the latest trace exposed a concrete bottleneck. Different images are restored **serially**, and each successful restoration performs six sequential database calls, followed by a file check. Later visible images wait behind earlier cached-image reads.

For one visible podcast cover, the cache call took **1,439 ms**, including **1,218 ms waiting in this application-level file-cache queue**. Its own metadata transaction took about 95 ms and its file check took 124 ms. All five target podcast covers came from disk; none needed an image download or image-file publication.

This does **not** prove that SQLite itself is executing simple queries slowly. The recorded database awaits include native execution, result delivery back to JavaScript, and JavaScript scheduling. The six-round-trip design makes that distinction important.

**The main question for review:** how should we simplify this read-critical path while preserving cache invalidation, offline behavior, and safe file publication?

## 2. Product and technical context

LumoraLingo supports reading books and listening to podcasts, among other language-learning features. This investigation concerns small cover images in navigation/library screens, **not** downloading books, streaming audio, or rendering full book pages.

The relevant screens are:

- **Books:** a two-column shelf. The target is the first two visible covers.
- **Podcasts:** a subscription grid plus a horizontal **Continue Listening** carousel of recently played episodes. The target is the first two grid covers and all three visible carousel covers, including the partially clipped rightmost image.

A podcast **feed** is a show; an **episode** belongs to a feed. Episode artwork may equal the show's artwork or may be genuinely different. The same artwork can therefore be encountered through different resource URLs.

### Relevant stack

| Layer                 | Technology in the inspected source                                    |
| --------------------- | --------------------------------------------------------------------- |
| Mobile UI             | React Native 0.86.3, React 19.2.3, Expo SDK 57; Hermes/Fabric runtime |
| Image component       | `expo-image` (declared `~57.0.5`)                                     |
| Books list            | LegendList 3.3.3                                                      |
| Shared cache logic    | TypeScript, shared with other clients                                 |
| Native local database | `@op-engineering/op-sqlite` 18.2.5                                    |
| Image files           | Expo FileSystem, application-private document storage                 |
| Backend               | Python/FastAPI; separate from the mobile SQLite cache                 |

These are source dependency declarations, not a claim that every patch-level native version was independently queried during the capture. Measurements came from an Android development client, not a production release-build performance benchmark.

### Three distinctions that matter

1. **Library metadata is not image data.** Knowing which books/episodes to display does not mean their image files or UI components are ready.
2. **A memory miss is not a disk miss.** Restarting the app empties process memory while retaining the disk cache.
3. **A local image URI is not a displayed image.** After obtaining the URI, React must commit it, and the native image component must load/decode/present the artwork.

## 3. Relevant architecture and terminology

The application has separate local stores for user/library records, cached JSON responses, cover images, and full-size page images. The cover cache does not contain the only copy of a user's library or learning progress.

The cover cache has:

- A bounded **warm memory tier** retaining reusable image results across navigation.
- A SQLite index mapping an account/backend **scope** and resource key to a private image file, timestamps, validators, and retention information.
- Image files separate from the database.
- A coordinator handling duplicate requests, freshness, cancellation, network access, and persistence.

The inspected defaults allow 600 cover entries, 128 MiB total, and four concurrent cover fetches. Full-size page images use a separate store and quota.

This is an application-owned cache **in front of** the native image component; native image caching/decoding is another layer. The custom layer handles scoped offline reuse, retention policy, and invalidation, not just faster HTTP downloads. Whether more of that responsibility could safely be delegated to the image library is a legitimate architecture question.

Important terms:

- **Resource key:** a SHA-256 key derived from a credential-free image descriptor. It identifies a cache resource, not necessarily unique pixel content across all possible URLs.
- **Generation fence:** a monotonic invalidation number. Work started before a clear/invalidation must not publish old content afterward.
- **Lease:** application-level ownership/lifetime tracking for an image result. This should not be confused with an operating-system file lock.
- **File check/stat:** checking that a file exists and has the expected size. It is not reading or decoding all image bytes.

### End-to-end flow

```text
Library/episode metadata becomes available
  → screen and cover cards render
  → look for a reusable image in the warm memory tier
      ├─ hit
      │   → obtain local URI
      │   → React commits image source
      │   → native image loading/decoding/presentation
      │
      └─ miss
          → construct descriptor and await its hash
          → cache coordinator: join or create a resource request
          → attempt disk restoration
              ├─ fresh usable disk entry
              │   → metadata transaction + file stat
              │   → return local URI → UI/native image stages
              │
              └─ missing or requires validation
                  → network admission queue
                  → request/response headers/body
                  → validate image and retention information
                  → persist or revalidate when allowed
                  → read stored result again
                  → return local URI → UI/native image stages
```

A usable stale result can be delivered before background validation finishes. Therefore, the end of a cache request is not always the time the first usable image becomes available. The tracing distinguished those events. Denied access, non-cacheable responses, or persistence failures also have existing transient/unavailable paths; not every HTTP response becomes a durable cache entry.

### There is more than one queue

| Queue/boundary                      | What it controls                                                                              | Relevance to the latest target images                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Cache coordinator/storage admission | Admission and UI-facing storage deadlines                                                     | Negligible admission/dispatch delay for these five reads   |
| **File-media storage serial queue** | Entire read, commit, revalidation, invalidation, usage, or repair operation within that store | **The measured head-of-line wait**                         |
| SQLite owner executor               | Serial database operations/transactions for one connection                                    | Reported zero queued wait for the target read transactions |
| Network queue                       | Concurrent cover fetches                                                                      | Not entered by the five target images                      |
| JavaScript/native result delivery   | Resuming work after native calls                                                              | Included in await durations, not separately isolated       |

The important serialization is approximately this pseudocode, not a database lock held across file I/O:

```ts
let tail = Promise.resolve();

function serial(work) {
  const operation = tail.then(work);
  tail = operation.catch(() => undefined);
  return operation;
}

function readImage(scope, key) {
  return serial(async () => {
    const metadata = await index.read(scope, key);
    const file = metadata.entry
      ? await files.open(metadata.entry.fileId) // native stat, not pixel decoding
      : null;
    return validateFileSizeAndReturn(metadata, file);
  });
}
```

Consequently, the next image cannot start its metadata lookup while the previous image is still waiting for its file stat.

## 4. Why a cache “read” performs writes

For the valid disk-hit branch observed in the latest trace, one metadata lookup executes:

```text
1. BEGIN IMMEDIATE
2. SELECT the image-index row
3. UPDATE its accessedAt timestamp
4. INSERT OR IGNORE the scope's generation row
5. SELECT the effective account/resource generation
6. COMMIT
```

Invalid or missing entries take different branches. The six-call statement applies to the successful hits measured here.

The access timestamp supports least-recently-used eviction. The generation lookup supports invalidation safety. However, the current implementation puts their work on every successful read's critical path, including a write transaction.

The native driver awaits these statements separately. OP-SQLite uses a worker per connection and delivers results back through the JavaScript call invoker. Thus a six-statement hit also has six opportunities to wait for JavaScript to resume before the next statement is submitted.

The cache database setup selects WAL only for accepted SQLite versions, otherwise DELETE journaling, and configures `synchronous=FULL`. The selected runtime journal mode was not exported by this trace. We should not assume “enable WAL” or “disable fsync” is the established solution.

## 5. What we measured

### A. Earlier trace: the reason for investigating more deeply

An earlier run entered the screens after their library metadata had already been available for approximately 43–45 seconds.

- **Books:** both target covers hit the warm memory tier. Neither needed a resource factory or disk-cache read. Their local sources were committed around 1.275 seconds after the JS tab handler; the reviewed visible-artwork proxy followed roughly 0.65 seconds later.
- **Podcasts:** four of the five target images had warm files and committed sources around 0.84 seconds. The left Continue image missed the memory tier. Its factory await took about 0.67 seconds and its cache call about **2.784 seconds**. Its source was not committed until about 4.370 seconds.
- Native-video analysis placed all five podcast images near their final appearance at approximately **4.75–4.87 seconds after the physical tap**.

That older probe did not record disk/network provenance or the internal cache phases. It was therefore **not valid to label its 2.784-second interval as network time**, or its factory interval as hashing CPU time.

The video proxy compared artwork regions with a reviewed final frame on two successive encoded frames. It was not a measurement of first pixel appearance, native decode completion, or exact physical display time.

### B. Latest trace: disk restoration split into its actual stages

We added bounded, numeric timing observations in a separate frozen diagnostic source copy. They linked cover instances to cache operations, parent operations, queue predecessors, database transactions, and file operations. They also exported whether a result came from disk, network, or validation.

The app process was restarted, but account data, library data, and disk caches were retained. No cache reset or artificial image warming was performed. The capture produced 2,367 contiguous records with no reported invalid payloads, observer faults, or collector drops.

**All five target images returned from disk.** Rounded durations in milliseconds:

| Target image              | Cache call total | File-cache queue | Own metadata transaction await | Own file-stat await |
| ------------------------- | ---------------: | ---------------: | -----------------------------: | ------------------: |
| Continue 1                |              400 |                0 |                            368 |                  29 |
| Continue 2                |              809 |              396 |                            261 |                 151 |
| Continue 3, clipped right |            1,161 |              807 |                            327 |                  25 |
| Grid 1                    |            1,221 |            1,158 |                             58 |                   2 |
| Grid 2                    |            1,439 |            1,218 |                             95 |                 124 |

The totals also contain small coordinator/continuation overheads, so the rounded columns need not add exactly. These are operation durations, **not tap-to-visible-image measurements**.

The recorded predecessor chain was:

```text
Continue 1 read → Continue 2 read → Continue 3 read → Grid 1 read → Grid 2 read
```

It is a chain of **cached reads**, not image downloads or image publications. Grid 2 spent about **85%** of its cache call waiting in this queue. Its SQLite owner executor reported zero queued wait: admission had already been serialized at the higher file-storage layer.

### C. The larger restoration batch

The trace contained 14 unique successful cached-cover restores in this batch, not just the five target images. The serial batch occupied about **2,718 ms**:

- Metadata transaction awaits: **2,112 ms** in total.
- File-stat awaits: **603 ms** in total.
- SQLite owner-executor queue wait for these transactions: **0 ms** reported.

Every one of these 14 valid hits executed six database statements. Their summed statement-await breakdown was:

| Statement category                   | Await time |
| ------------------------------------ | ---------: |
| SELECT                               |     458 ms |
| INSERT, including `INSERT OR IGNORE` |     495 ms |
| UPDATE access timestamp              |     262 ms |
| BEGIN                                |     669 ms |
| COMMIT                               |     214 ms |

These are subdivisions of metadata time, not additional time to add to it. In particular, **COMMIT alone was not the dominant measured component**. An `INSERT OR IGNORE` may not actually insert a row, and its await duration is not proof of disk-write execution time.

### D. Startup was also unfinished in the latest run

The latest run is not a matched reproduction of the earlier warm-Home run:

- The JS boot marker was only about 9.6 seconds before the tab handler.
- Database-open operations completed around 4.23 seconds after that handler.
- Subscription and Continue metadata arrived around 4.79 and 4.84 seconds.
- The target cache calls began around 5.75 seconds.
- Their source commits occurred around 6.33–7.22 seconds.

There was substantial delay **before image restoration began**. It would be incorrect to attribute the entire screen delay to the file-cache queue, or to call the database-open await pure native database-opening time.

A final screenshot confirmed the five target artworks were present. It also contained an unexplained warning-count badge. No timed visual threshold was calculated for this latest run, and it is not being presented as a clean UI/performance acceptance pass.

## 6. What about writes, cleanup, and the backend?

We read these branches to avoid mistaking a broad `cache.read()` duration for one narrow operation.

### Client persistence path

A cacheable downloaded image can trigger:

1. Cleanup: collect index references, list owned files, and remove orphans.
2. A metadata lookup and generation check.
3. Comparison with existing bytes, where applicable.
4. Publication through a temporary file and move to its final owned name.
5. An index transaction with quota/eviction work.
6. Another cleanup pass.
7. A subsequent storage read before returning the persisted result.

These operations share the file-storage serial queue with reads, so a write **can** block later reads. But that was **not** the observed blocker for the five images above. Their paths had no image-file publications or revalidations. The measured startup repair over 546 referenced files took about 26 ms and finished before their restoration batch.

### Server artwork path

Source inspection of the deployed backend showed URL lookup in the database, a local artwork-file cache, optional upstream fetch, image decoding/resizing/encoding, atomic publication, and ETag handling. Even a server cache hit can involve a file read and access-time update; a 304 response is not necessarily work-free.

Server refresh concurrency is bounded and same-key work is shared. At saturation, behavior differs for stale cached content and a genuinely cold request; it is not simply an unlimited FIFO of image downloads.

**None of this server work was on the five measured target paths.** A separate, later image fetch was still in flight when the bounded trace ended. Therefore, “these five images did not fetch” must not be expanded into “the whole app did no networking.”

## 7. Changes already tried and what they establish

Two localized changes predate the deeper flow trace:

- A Books component change narrowed artwork state into a small child component to limit rendering impact.
- Continue Listening was changed to reuse the existing episode/feed artwork resolver. It prefers feed candidates **only when the canonical episode and feed artwork sources match**. Genuinely distinct episode artwork and fallback order are preserved.

The resolver change can avoid an unnecessary memory-cache miss when equivalent artwork is already available under the feed candidate. It does not redesign disk restoration.

A later candidate recording showed all five podcast images near the two-second target, but previous runs had naturally populated retained caches. Its timing interval also crossed two seconds. **That recording did not prove a causal speedup or certify the target.**

The deeper flow trace used the original episode-first selection in a baseline-derived diagnostic copy, not the resolver candidate. Its purpose was to expose the restoration path. The diagnostic work introduced no further product changes; it passed a mobile type check and added no new unit tests. The overall speed target remains open.

## 8. Design constraints a solution must preserve

The product is unreleased, so pragmatic simplification is welcome. However, the following behaviors are intentional, not incidental complexity to delete blindly:

- **Invalidation safety:** an old in-flight read/download must not restore content after an account/resource invalidation. Metadata and generation must describe a consistent state.
- **Scope isolation:** one account/backend context must not receive another context's cached result.
- **Retention and access policy:** expired, denied, or non-cacheable content cannot be kept/displayed merely to improve timing.
- **Safe publication and repair:** failed writes or crashes must not expose partial image files. Cleanup must remain bounded and account for concurrent readers/writers.
- **Resource lifetime:** define what happens if eviction or repair overlaps a selected or displayed image; a URI and an application lease are not an OS file lock.
- **Offline behavior and bounded storage:** the cache should still restore permitted content without a network request and enforce its quotas.
- **Real data preservation during diagnosis:** do not reset the existing user's library/cache to manufacture a convenient cold test.

## 9. Options to discuss, not yet approved fixes

| Direction                                                                                     | Why it may help                                                              | Main question/risk                                                                                                   |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| A genuinely read-only metadata snapshot, potentially one query returning entry and generation | Fewer native/JS round trips; no access-time write transaction on every hit   | Can we keep generation/retention checks consistent without the current transaction?                                  |
| Defer and batch access-time bookkeeping                                                       | Removes repeated LRU updates from first-image delivery                       | How approximate may eviction order be, and how are pending updates discarded safely after invalidation?              |
| Narrow the file-storage serial section or allow bounded read overlap                          | A previous file stat need not hold up the next metadata lookup               | How do reads interact safely with eviction, invalidation, and repair? The DB executor still serializes its own work. |
| Prioritize visible restoration over background work                                           | May protect first-screen latency when demand is larger                       | The five target reads also block one another; priority alone does not remove the six-call cost.                      |
| Reduce UI/rendering work separately                                                           | Needed for the warm-memory Books path and may improve native-result delivery | Which render/layout/presentation stage is actually dominant? Do not assume cache changes solve it.                   |

We have not measured the improvement from any of these cache redesigns. Simply increasing network concurrency, adding another image cache, disabling integrity checks, or removing all serialization is not supported by the evidence.

### Questions for the mentor

1. Is reducing database round trips the best first change, or should we isolate JavaScript delivery delays further before choosing an implementation?
2. What is the simplest safe way to read the image entry and generation together without writing on each hit?
3. Would batched/approximate access timestamps be an appropriate trade-off for this bounded, rebuildable cache?
4. How would you structure read concurrency while preserving publication, eviction, and invalidation correctness?
5. What minimum additional measurement would distinguish native SQLite/filesystem work from JavaScript scheduling, without building a large profiling framework?
6. How should we split the next work between disk restoration and the separate warm-memory UI path to reach the visible-cover target?
7. Is the current custom cache boundary appropriate, or can we delegate more to native image caching without losing scoped reuse, retention, and invalidation guarantees?

## 10. Evidence limits and handoff references

**Established:** serial head-of-line blocking among disk hits in this capture; the six-statement valid-hit path; no target-image fetch/publication; separate earlier warm-memory UI delay.

**Not established:** pure SQL or filesystem execution time, the exact breakdown of the older 2.784-second call, release-build latency, representative median/p95, or a proven sub-two-second fix. Instrumentation overhead was not independently quantified. Times from different cache/startup conditions must not be pooled into an A/B result.

The details above are sufficient to discuss the design without the repository. For a reviewer who does have it, the main owners are:

| Repository-relative path                                         | Responsibility                                                    |
| ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| `packages/shared/src/hooks/useMediaReadModel.ts`                 | Warm reuse, read admission, acceptance, and image-result lifetime |
| `apps/mobile/src/lib/mobileImageResource.ts`                     | Descriptor hashing and platform request adapter                   |
| `packages/shared/src/clientCache/media/mediaReadCache.ts`        | Coordinator, storage/fetch admission, validation, and persistence |
| `packages/shared/src/clientCache/media/fileMediaStorage.ts`      | Shared serial queue and file/index operations                     |
| `packages/shared/src/clientCache/media/sqliteMediaIndex.ts`      | Read bookkeeping, generations, index commits, and eviction        |
| `apps/mobile/src/lib/mobileSqliteDriver.ts`                      | Per-connection executor and separate async SQL statements         |
| `apps/mobile/src/lib/mobileMediaFiles.ts`                        | Native stat, byte comparison, publication, and deletion           |
| `apps/mobile/src/features/podcast/screens/PodcastHomeScreen.tsx` | Continue Listening artwork selection                              |
| `apps/mobile/src/features/sources/screens/SourceShelfGrid.tsx`   | Books list/layout path                                            |
| `app/services/content/podcast/podcast_artwork_cache_service.py`  | Server-side artwork cache/generation                              |

Source provenance: the diagnostic copies derive from client commit `41c23ab201910ee28e0d23570f17c15184d8de82`; the deeper probe is tagged `flow-41c23-v1`. Backend source inspection used deployed commit `577a10e99c549b210540a83046982941e632cd84` (internal release v0.6.59).

Raw evidence is local-only, not required to understand this brief. Under `.local/benchmarks/runs/mobile-cover-stages/d4b0fa07/`:

- `flow-trace/podcast-01/flow-summary.json`: latest per-image timing breakdown.
- `flow-trace/podcast-01/transport/records.jsonl`: underlying numeric events and operation relationships.
- `flow-trace/podcast-01/receipt.json`: capture conditions and cleanup results.
- `js-stage-attribution/reviewed-attribution.md`: earlier warm-Home and visible-artwork findings.
- `continue-artwork-candidate/reviewed-results.md`: candidate result and its cache-history limitations.

Those artifacts are not included when sharing this Markdown file alone. No account identifiers, credentials, content titles, or private service URLs are needed for the mentor discussion.
