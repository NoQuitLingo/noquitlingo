# Database Connection Lifecycle And Concurrency Protection Implementation Plan

**Date:** 2026-08-13

**Status:** Approved — ready for implementation

**Scope:** FastAPI authentication dependencies, SQLAlchemy async session/transaction boundaries, slow AI/network/file paths, bounded admission control, client Collocation request scheduling, PostgreSQL observability, and production capacity verification

**Incident date:** 2026-08-13

## 1. Summary

A single Desktop client generated many Podcast Collocation requests. The requests did not overload PostgreSQL with expensive SQL or exhaust host CPU. Instead, slow requests retained pooled database connections while they waited for Collocation LLM work. The App's SQLAlchemy pool reached its limit of 15 checked-out connections (`pool_size=5`, `max_overflow=10`), and unrelated homepage, authentication, settings, content, and Podcast progress requests waited 30 seconds for a connection and then failed with `sqlalchemy.exc.TimeoutError`.

Two independent lifetime problems amplified each other:

1. `get_current_user` obtains its `AsyncSession` through the request-scoped `get_db` yield dependency. After its first `SELECT users`, that session can retain a checked-out connection until the complete endpoint or streaming response ends.
2. Collocation cache misses use one isolated `AsyncSession` for `SELECT cache -> await LLM -> INSERT cache`, retaining another connection for the external wait.

The immediate objective is not to introduce a distributed job platform or blindly increase the pool. It is to establish one system-wide invariant:

> A pooled database connection or open transaction must not cross an external AI/network wait, long file/CPU operation, queue wait, or streaming-response lifetime unless a reviewed transaction invariant explicitly requires it.

The implementation proceeds in small, independently verifiable slices: add a red-capable pool-starvation harness, shorten authentication lifetime without breaking routes that require mutable `User` ORM entities, split Collocation and other confirmed slow paths into short read/write sessions, add bounded admission control and client-side request scheduling, audit the remaining codebase, then measure capacity before changing worker count, pool size, or host topology.

### 1.1 Approved Simplified Execution Decisions

The initial remediation is intentionally smaller than the full future observability and multi-instance architecture:

1. Authentication receives an injected async session factory. `AuthenticatedPrincipal` exposes only `user_id`; active-user validation stays inside authentication.
2. Protected health uses an optional principal rather than a full `User`. Avatar file processing and password verification/hashing occur before the short mutation session loads a `User`.
3. Collocation overload fails the complete batch with HTTP `429` and `Retry-After`; it is never converted to a successful empty result. Admission has finite active and queued limits, a queue-wait deadline, and explicit cancellation behavior.
4. Collocation cache identity always includes schema/prompt version and model signature. Generated Images receive a unique `(word, context_hash)` constraint with a reviewed cache-deduplication migration.
5. Stage 0 adds only a concrete process-local runtime resource snapshot and structured logs. Do not build a generic metrics framework, Prometheus endpoint, or OpenTelemetry integration in the initial remediation.
6. The initial queue and single-flight are process-local. Multi-instance scheduler/background-task ownership, shared admission, and distributed single-flight are deferred until measurements justify them.

The approved implementation order is: red-capable tests and minimum observability, authentication lifetime, Collocation lifecycle/admission, explanation and image lifecycle, client scheduling, then PostgreSQL rehearsal and controlled capacity verification.

## 2. Production Evidence

The production host was inspected read-only after the incident.

### 2.1 Runtime shape

| Item               | Observed value                                       |
| ------------------ | ---------------------------------------------------- |
| Release            | `v0.5.4`                                             |
| App topology       | one App container, one Uvicorn worker                |
| Host               | 2 vCPU, 1.9 GiB RAM, 2 GiB swap                      |
| App pool           | `pool_size=5`, `max_overflow=10`, `pool_timeout=30s` |
| PostgreSQL         | 16.11, `max_connections=100`                         |
| Disk               | 93% used, approximately 3.7 GiB free                 |
| App after recovery | healthy, no restart, no OOM                          |

### 2.2 Incident behavior

The App emitted repeated errors equivalent to:

```text
QueuePool limit of size 5 overflow 10 reached,
connection timed out, timeout 30.00
```

Affected endpoints included:

- `POST /api/sentence-study/detect-collocations-batch`
- `POST /api/podcast/session/ingest-v2`
- `GET /api/auth/me`
- `GET /api/content/continue`
- `GET /api/content/source-summary`
- `GET /api/settings/wordbooks/active-entries`
- `GET /api/settings/preferences`

In the inspected 20-minute window, Collocation batches had:

- 70 completed requests;
- 11 HTTP 500 responses;
- 40 requests at or above 30 seconds;
- 16 requests at or above 120 seconds;
- maximum duration approximately 228.5 seconds.

The failure period was not a high-RPS event. The 24-hour Gateway sample peaked near 129 requests per minute, and the failure minutes handled only tens of requests. This was resource retention and missing backpressure, not raw Gateway throughput.

### 2.3 Recovery behavior

After the backlog drained:

- `Ingress healthy: true`;
- App and PostgreSQL were healthy;
- App restart count remained zero;
- App was not OOM-killed;
- recent QueuePool errors returned to zero;
- PostgreSQL showed five idle App connections and no long-running blocked query.

This confirms the immediate symptom was transient App pool starvation rather than a PostgreSQL crash.

## 3. Current Lifecycle And Root Cause

### 3.1 Request-scoped authentication session

`app/core/db.py` exposes:

```python
async def get_db():
    async with AsyncSessionLocal() as session:
        yield session
```

`app/api/security/auth_deps.py` currently resolves a token with:

```text
get_current_user_id
  -> get_current_user
       -> get_db
       -> SELECT User
```

SQLAlchemy 2.x autobegins a transaction on the first SQL statement. Closing a session returns its connection, but the current yield dependency normally closes only after the dependent operation has completed. For a long LLM call or streaming response, the authentication `SELECT` can therefore retain a connection for the whole operation.

The current source contains approximately:

- 184 `Depends(get_current_user_id)` uses across 42 router files;
- 2 optional-current-user dependency uses;
- 4 access-or-refresh dependency uses;
- 6 full-`User` dependency uses.

This count is an audit surface, not 196 proven bugs. Short DB-only endpoints are normally harmless. The risk appears when one of these dependencies fronts slow external work or a streaming response.

### 3.2 Collocation session

`app/api/routers/learning/sentence_study.py` bounds active generation with a semaphore, but `_run_collocation_detection` wraps the whole operation in one session:

```text
open isolated AsyncSession
  -> SELECT sentence_collocation_cache
  -> wait for LLM (possibly minutes)
  -> INSERT/COMMIT cache
close AsyncSession
```

Each active generation can retain one connection. Requests waiting on the Collocation semaphore have already completed authentication, so each waiter can retain an additional authentication connection. Four active generators plus eleven authenticated waiters are enough to consume the 15-connection pool before normal App and background traffic is counted.

### 3.3 Existing good pattern

`PodcastFeedRefreshRunner` already demonstrates the desired shape:

```text
short session: load feed source
close session
fetch and parse RSS
short session: reconcile and commit
close session
```

`podcast_artwork_cache_service.get_podcast_artwork_asset` also explicitly rolls back after resolving the source URL and before remote download/image generation, with a pool-size-one regression test. The plan should reuse these patterns rather than invent a generic repository framework.

## 4. Goals

1. Authentication for ID-only routes must not retain a pooled connection through endpoint execution or response streaming.
2. Slow AI/network/file work must run outside database transactions and checked-out connection lifetimes.
3. Collocation saturation must not delay `/api/auth/me`, homepage bootstrap, preferences, progress synchronization, or health checks.
4. Every accepted expensive job must have explicit active and queued limits; overflow must fail fast with a stable retry contract.
5. Duplicate Collocation work must continue to share one in-flight result, and cache writes must remain idempotent under races.
6. Desktop/Web must not create an unbounded number of stale Collocation HTTP requests while scrolling or leaving a player.
7. Pool usage, checkout wait, timeout count, and expensive-work queue depth must be observable without exposing secrets.
8. The changes must preserve Cloud JWT, refresh-token asset, Desktop Local-Only profile, media-token, streaming, and mutable account-profile behavior.
9. Capacity changes such as more Uvicorn workers, a larger pool, PgBouncer, or separate workers must be evidence-gated after the lifecycle fixes.

## 5. Non-goals

- No Redis, Celery, Kafka, or generic distributed job platform in the initial remediation.
- No immediate App-worker multiplication. FastAPI lifespan currently owns schedulers and background tasks that would be duplicated.
- No immediate pool-size increase as the primary fix.
- No replacement of SQLAlchemy or FastAPI dependency injection.
- No migration of every short CRUD endpoint to a new abstraction.
- No precomputation of every Podcast transcript's Collocations without usage and cost evidence.
- No schema migration except the Generated Image uniqueness constraint required for race-safe cache persistence. No durable job table is introduced.
- No refactor of already-safe Podcast Feed Refresh code solely for consistency.

## 6. Required Invariants

### 6.1 Connection invariant

After a DB read has been converted to immutable/plain data, the transaction must end before awaiting any of:

- an LLM or image provider;
- an upstream HTTP/RSS/media request;
- OCR, transcription, or speech synthesis;
- a long thread/process/file operation;
- an admission queue or semaphore when the DB data is not needed to reserve work;
- a streaming response body.

A long-lived `AsyncSession` that has never executed SQL does not hold a connection, but code must not depend on that subtlety as its design contract.

### 6.2 Transaction invariant

A transaction may cross awaits only when the await is part of the bounded database command itself and the atomicity requirement is documented. Row locks must never be held while waiting for an external provider.

### 6.3 Data-transfer invariant

Data crossing from a DB phase to an external-work phase must be a scalar, immutable dataclass, Pydantic model, bytes value, or other detached plain data. Do not pass mutable ORM entities across the seam and later expect dirty tracking to persist changes.

### 6.4 Session-concurrency invariant

Never share one `AsyncSession` across `asyncio.gather` tasks. Parallel workers use isolated short sessions.

### 6.5 Backpressure invariant

A concurrency semaphore alone is insufficient because it can create an unbounded waiter list. Expensive work requires both:

- maximum active work;
- maximum accepted queue depth.

When full or when the queue-wait deadline expires, reject before provider work or a cache-write session and return HTTP `429` with `Retry-After`.

## 7. Target Shape

```text
HTTP request
  -> verify token locally
  -> short auth session: read active account projection
  -> close auth session
  -> memory cache / single-flight lookup
  -> short business cache-read session
  -> close / rollback
  -> on cache miss: admit expensive work (bounded active + queue)
  -> wait/run external AI, network, file, thread, or process work with no DB connection
  -> short business write session
  -> commit and close
  -> return/stream response
```

The deep module for each slow feature owns this orchestration. Route functions should not manually juggle several sessions unless the route itself is the established orchestration seam.

## 8. Phase 0 — Build The Red-Capable Feedback Loop

The implementation must begin with a deterministic test that catches the exact failure class. A normal happy-path API test is not sufficient.

### Task 0.1 — Add a connection-retention harness

**Files:**

- Create: `tests/test_database_connection_lifecycle.py`
- Reuse pattern: `tests/test_podcast_artwork_cache_service_unit.py`
- Reference: `tests/test_sentence_study_collocation_backpressure.py`

Use an async engine with:

```python
pool_size=1
max_overflow=0
pool_timeout=<small test value>
```

The harness must:

1. execute one real `SELECT` in the slow path;
2. block the fake external provider on an `asyncio.Event`;
3. inspect `engine.pool.checkedout()` or issue a second DB operation;
4. prove the second operation completes before the provider is released.

Required red tests:

- authenticated ID-only slow work does not retain the auth connection;
- Collocation cache miss does not retain a connection while the fake LLM is blocked;
- streamed word explanation does not retain a connection while waiting/yielding provider content.

The test should fail against the current behavior and run in seconds without external services.

### Task 0.2 — Add an endpoint-level starvation test

**Files:**

- Create or extend: `tests/integration/test_connection_lifecycle_api.py`
- Reference: `tests/integration/`

Drive two in-process requests:

1. start an authenticated slow endpoint with a blocked fake provider;
2. concurrently call a small authenticated endpoint such as `/api/auth/me` or a dedicated test seam;
3. assert the second request completes under a deterministic short deadline.

Because the default integration layer is SQLite, this verifies FastAPI dependency lifetime and request behavior, not PostgreSQL-specific locking. PostgreSQL coverage is added separately in the portable verification phase.

### Task 0.3 — Add Minimum Runtime Resource Observability

**Files:**

- Create: `app/services/core/runtime_metrics.py`
- Modify: `app/core/db.py`
- Modify: `app/services/core/runtime_diagnostics.py`
- Modify: `app/api/routers/learning/sentence_study.py` only for behavior-neutral active/waiting instrumentation around the current semaphore
- Add focused pool/queue snapshot tests

Implement one concrete, thread-safe process-local `RuntimeMetrics` collector with typed recording methods and `snapshot()`. Do not introduce a generic metric sink/protocol until a second exporter exists.

Stage 0 records only what can be measured correctly without changing lifecycle behavior:

- pool checked-out, checked-in, overflow, and configured capacity when supported;
- connection hold duration from SQLAlchemy `checkout`/`checkin` events;
- current Collocation active/waiting counts around the existing semaphore;
- observed QueuePool timeouts and immediate structured warning events;
- a periodic low-cardinality snapshot merged into the existing runtime census.

Do not infer checkout wait from SQLAlchemy `checkout` events: they fire after acquisition succeeds. Exact checkout-wait timing is added at the injected session-factory acquisition seam in Phase 1. Never record sentence text, prompts, URLs, user IDs, request IDs, source IDs, exception text, or cache keys as metric labels.

**Exit criteria:** one named command is red-capable, deterministic, fast, and exercises the user-visible starvation mode; a synthetic blocked request produces enough pool/Collocation state to explain saturation without exposing user content.

## 9. Phase 1 — Short-Lived Authentication Identity

This is the highest-leverage fix because it protects all ID-only authenticated slow routes.

### 9.1 Introduce an immutable authenticated principal

**Files:**

- Modify: `app/api/security/auth_deps.py`
- Modify: `app/api/deps/auth.py`
- Modify: `app/core/db.py` to expose the injectable async session-factory dependency
- Modify: `app/services/core/auth.py` only if the projection query belongs there
- Modify: `tests/test_auth_security_deps.py`
- Modify: `tests/test_auth_deps_wrapper.py`
- Modify: `tests/integration/conftest.py` so integration tests can supply the test session factory

Introduce an immutable principal containing only fields required after authentication, initially no more than:

```python
@dataclass(frozen=True, slots=True)
class AuthenticatedPrincipal:
    user_id: int
```

Active-user state is validated while resolving the principal but is not exposed because callers only receive valid active principals. If role is demonstrably required by an authorization dependency later, add it then; do not copy the full `User` model speculatively.

Resolve Cloud users with a dedicated short session created from an injected/session-factory seam:

```text
verify JWT (no DB)
open short session
SELECT User.id, User.is_active [and role only if needed]
convert to AuthenticatedPrincipal
close session
return principal or 401/None
```

The principal dependency must not depend on request `get_db`. It receives an async session factory through a FastAPI dependency, opens and closes the session internally, and therefore has both a production adapter and a test adapter. Do not import and call `AsyncSessionLocal` directly from the authentication implementation.

### 9.2 Preserve Local-Only and asset token behavior

The following contracts must remain unchanged:

- valid Desktop Local-Only profile header/query returns `local:<profile-id>` only when bound to the configured local SQLite database;
- access header, `token`, and `access_token` query candidates remain supported where currently allowed;
- refresh-token cookie fallback remains limited to the existing asset/media paths;
- Podcast media-token authorization remains validated and checks active Cloud users where required;
- invalid/inactive/deleted users remain unauthorized according to current behavior.

### 9.3 Separate full-User routes from ID-only routes

Most routes only need a string ID and should use the principal projection. Only account profile routes require mutable or serializable account data:

- `GET /api/auth/me`;
- profile update;
- avatar update;
- password change.

Apply these fixed choices:

- ID-only route: consume `AuthenticatedPrincipal` or `get_current_user_id`;
- protected verify/health: consume an optional principal; it does not require a full `User`;
- read profile route: query the full `User` inside a short business session and return a serialized response projection;
- mutable profile route: load the `User` in the same business session used to commit the mutation;
- Study Basket: use the principal ID string instead of carrying a mutable `User` dependency.
- avatar update: authenticate, read and normalize the upload with no DB connection, then open a short session to load/update/commit the `User`; delete the previous file after the DB phase and delete the new file if persistence fails;
- password change: short-read the current password hash, close the session, verify/hash in a thread, then perform a short conditional update that fails or retries if the stored hash changed concurrently.

Do not return a detached mutable `User` from the short authentication session and then modify it in a different session.

### 9.4 Avoid using dependency scope as the sole fix

FastAPI 0.138 supports `Depends(..., scope="function")`, but changing `get_db` globally is not sufficient:

- it still permits a connection to remain checked out for the complete endpoint function;
- it does not solve a function that awaits an LLM before returning;
- it can alter streaming and background-task semantics globally;
- full-User ORM objects may become detached before serialization or mutation.

A dedicated short authentication session is the primary design. Dependency scope can be evaluated later for narrowly reviewed dependencies.

**Acceptance criteria:**

- an ID-only authenticated request has zero auth-owned checked-out connections before entering slow business work;
- full-User routes retain existing response and mutation behavior;
- avatar processing and password verification/hashing occur with no checked-out connection owned by the route;
- all existing auth and route-policy tests pass;
- Local-Only and access-or-refresh paths remain covered.

## 10. Phase 2 — Collocation Read / Generate / Write Split

### 10.1 Move orchestration out of one-session service calls

**Files:**

- Modify: `app/services/learning/sentence_study_service.py`
- Modify: `app/api/routers/learning/sentence_study.py`
- Modify: `tests/test_sentence_study_collocation_backpressure.py`
- Add focused lifecycle tests under `tests/`

Keep the public behavioral interface small, for example:

```python
await collocation_service.get_or_detect(sentence)
```

The implementation owns:

1. in-memory cache lookup;
2. short DB cache lookup session;
3. connection release;
4. bounded admission wait with no DB connection;
5. after admission, one short cache recheck to avoid cross-instance duplicate work while queued;
6. connection release;
7. bounded LLM generation with no DB connection;
8. normalization;
9. short DB upsert/winner-read session;
10. commit and close.

Do not expose three session-managing methods to the router solely to make tests easier.

### 10.2 Preserve single-flight behavior

Current duplicate sentences share one in-process task, and cancellation of one waiter does not cancel the shared generation. Preserve these contracts.

Single-flight must be keyed by the canonical cache key and must be removed in all success, failure, and cancellation outcomes.

Track waiter interest explicitly. Cancelling one waiter must not cancel work still needed by another waiter. If the last waiter cancels before provider work starts and no prefetch interest remains, remove the queued reservation immediately. If provider work already started, request upstream cancellation when the adapter supports it; otherwise allow the bounded shared task to finish and release admission on completion.

### 10.3 Define the consistency model and make persistence race-safe

Splitting read/generate/write intentionally gives up a single transaction across the provider call; that is safe for this append-only, deterministically keyed cache because the authoritative input is the canonical sentence text and cache contract, not mutable user state. Provider output itself may vary, so races still need one durable winner. The required consistency model is:

- **no dirty or partial cache reads:** the write is one atomic transaction after a complete normalized result exists;
- **at-least-once generation, exactly-one durable cache row:** two instances may generate the same miss, but `sentence_hash` has a unique constraint and persistence converges to one row;
- **first committed valid result wins:** the loser uses a dialect-safe `ON CONFLICT DO NOTHING`/equivalent or catches only the unique collision, then re-reads the winning row;
- **no lost business update:** this flow does not read a mutable version and later overwrite it;
- **version-correct cache identity:** include explicit Collocation schema version, prompt version, and model signature in the hashed cache identity in this change, so old semantics cannot masquerade as a current hit; old rows may remain inert until ordinary cache cleanup and do not require a one-time destructive invalidation;
- **read-after-write for the caller:** after winning or losing the insert race, return the normalized durable winner (or the just-generated value only when persistence is explicitly best-effort and logged).

Do not hold a transaction open to obtain strict single-generation semantics; that would recreate the incident. Process-local single-flight removes normal duplicate work, while multi-instance duplicate provider calls are an accepted cost until measurement justifies a distributed lock. A distributed lock is not required for cache correctness.

`sentence_collocation_cache.sentence_hash` is already unique. Use a dialect-safe insert/upsert or catch the exact unique collision and re-read the winning row. Never catch all persistence exceptions and silently claim durable success.

Preserve SQLite Local-Only support and PostgreSQL production behavior. PostgreSQL-specific upsert behavior requires PostgreSQL integration coverage.

### 10.4 Do not cache transient failure as a successful empty result

Distinguish:

- valid model result with no Collocations: cache `[]`;
- provider timeout/unavailable, queue full, or queue-wait expiry: return the retryable failure defined by the endpoint contract; do not convert it to or persist `[]` as if detection succeeded;
- malformed provider response after allowed retry: log categorized failure and apply the reviewed retry policy.

### 10.5 Add bounded admission, not only a semaphore

The initial queue is deliberately **process-local backend memory**, not PostgreSQL, Redis, or a durable job queue. It contains only lightweight admission waiters/futures and canonical cache keys; it must not retain DB sessions, ORM objects, full request bodies, or unbounded sentence payloads. If the App process restarts, queued requests fail/cancel and clients may retry; Collocation highlighting is best-effort, so durable delivery is not required.

Reuse or generalize the proven `BoundedJobLimiter` shape only if its interface fits request work without leaking transcription terminology. Required behavior:

- configurable small active cap;
- configurable finite queued cap;
- configurable queue-wait deadline;
- foreground and prefetch policy are explicit;
- prefetch consumes no queued foreground slot and is dropped whenever foreground work is waiting or immediate active capacity is unavailable;
- DB cache hits bypass the expensive-work queue; on a miss, the short cache-read session is closed before admission can wait;
- after a queued miss becomes active, perform one short cache recheck because another instance may have filled it during the wait, then release that connection before any provider call;
- queue full or queue-wait expiry produces a fast response before provider work or any cache-write session (authentication and the short cache lookup may already have completed);
- the batch endpoint preserves overload semantics by failing the complete batch with HTTP `429` and `Retry-After`; it must not catch queue-full/provider-unavailable exceptions and convert them to successful empty lists;
- when one sentence overloads a batch, detach/cancel that request's not-yet-active sentence waiters promptly; already-active shared tasks may finish for other waiters or cache warming;
- disconnected/cancelled waiters are removed promptly;
- queue depth and active count are observable per instance.

With multiple App replicas, each instance has its own cap and queue, so the aggregate provider concurrency is approximately `replicas × per-instance active cap`. This is acceptable for the first single-instance fix. Before multi-instance rollout, either divide/configure the per-instance cap to fit the global provider budget or introduce shared admission control if measurements require a true cluster-wide cap.

Initial single-instance test/canary values are explicit configuration, not a capacity claim:

```text
COLLOCATION_MAX_CONCURRENT_DETECTIONS=4
COLLOCATION_MAX_QUEUED_DETECTIONS=8
COLLOCATION_QUEUE_WAIT_TIMEOUT_SECONDS=5
COLLOCATION_RETRY_AFTER_SECONDS=5
```

Reconfirm these values with the controlled fake-provider run before Stage 2 production rollout. Do not derive them from the DB pool size. With multiple replicas, the active cap must later be divided/configured against the global provider budget.

**Acceptance criteria:**

- while fake LLM generation is blocked, `engine.pool.checkedout() == 0` for the Collocation operation;
- duplicate calls share one generation;
- one waiter cancellation does not cancel another;
- queue saturation rejects quickly and never waits for the 30-second DB pool timeout;
- cache hit and valid empty result behavior remain unchanged.

## 11. Phase 3 — Word Explanation And Image Generation

These are confirmed variants of the same DB/external-I/O sandwich.

### 11.1 Word explanation

**Files:**

- Modify: `app/services/learning/sentence_study_service.py`
- Modify: `app/api/routers/learning/sentence_study.py`
- Add/modify focused Sentence Study explanation tests

Both streaming and synchronous paths currently perform a DB cache read and then may await the LLM using the same request session. Refactor to:

```text
short session: read ContextExplanationCache as plain string
close
LLM stream/non-stream outside DB
short session after complete successful text: insert cache
close
```

Streaming requirements:

- do not keep a DB dependency alive through the generator;
- cancellation closes the upstream stream/task;
- only complete successful text is persisted;
- a client disconnect must not leave a checked-out connection;
- image-suitability parallel work must not acquire or retain the explanation DB session.

Make cache persistence race-safe using the unique `cache_key`.

### 11.2 Generated images

**Files:**

- Modify: `app/services/ai_tools/image_generation.py`
- Modify: `app/api/routers/ai_tools/images.py`
- Modify: `app/models/ai_tools/cache_orm.py`
- Add: Alembic migration making `(word, context_hash)` unique
- Modify: `tests/test_image_generation.py`

Refactor:

```text
short session: read cached image bytes/metadata
close
call Zhipu and download result
short session: insert generated image cache
close
```

Do not pass a `GeneratedImage` ORM entity into the provider phase. Add process-local single-flight by `(word, context_hash)` and make persistence race-safe with the unique composite constraint: first committed valid image wins, a losing writer re-reads the winner, and unrelated persistence exceptions are not swallowed. Preserve the existing disabled/missing-key error contract.

Before creating the unique index, inspect for historical duplicates. If duplicates exist, keep one deterministic valid cache row per key and remove only redundant derived-cache rows. Because this is a destructive migration even though the data is regenerable, run the repository's production migration continuity/rehearsal gate before rollout.

**Acceptance criteria:** fake LLM/image providers can remain blocked while another pool-size-one DB operation succeeds, and concurrent writers converge to one durable Generated Image row.

### 11.3 Production LLM request-body logging

**Files:**

- Modify: `.env.example`
- Modify: `deploy/self-host/.env.example`
- Modify: `docs/playbooks/environment-configuration.md`
- Modify only if the default policy changes: `app/config.py` and `tests/test_llm.py`

The incident log contained complete Collocation prompts for many sentences. Independently of the DB fix, production should disable full request-body logging unless an operator enables it for a bounded diagnostic window:

```env
LLM_REQUEST_BODY_LOGGING_ENABLED=false
```

Keep metadata logs needed for provider, latency, outcome, and token/cost diagnosis, but do not log full user text by default in production. Changing the installed Self-host environment template or Runtime behavior requires the corresponding Runtime version/release procedure; changing only the operator-owned `shared/.env` requires recreating `app`.

## 12. Phase 4 — Frontend Collocation Backpressure

Backend protection is mandatory even with a well-behaved client, but the client should not manufacture stale work.

**Files:**

- Modify: `packages/shared/src/hooks/useCollocationLoader.ts`
- Modify: `packages/shared/src/hooks/useCollocationLoader.test.tsx`
- Modify only if needed: `packages/api/src/endpoints/sentence-study.ts`
- Modify only if needed: `packages/api/src/auth.ts`
- Verify: `apps/web/src/views/player/UnifiedPlayerView.tsx`
- Verify: Reading and Mobile consumers of the shared hook

For Podcast Intensive Listening, demand is driven by the **playback target**, not by the transcript viewport. The current player merges an active-position neighborhood with `transcriptVisibleRange`; dragging/scrolling the context transcript can therefore generate unrelated batches. Change that policy to:

- debounce/stabilize seeks, then use the latest `activeSegmentIndex` as the only foreground center;
- load the current segment plus a small bounded look-behind/look-ahead window;
- when playback is moving forward, optionally prefetch only a very small forward window;
- manual transcript scrolling must not auto-detect Collocations;
- if the user explicitly selects/opens a non-current sentence for study, allow one explicit foreground load for that sentence rather than treating the whole visible range as demand;
- newer seeks supersede and abort queued/stale foreground batches.

Reading and Audiobook consumers may keep viewport-driven policy where viewport visibility is the actual reading position; the shared loader provides scheduling/cancellation primitives, while each product surface chooses its demand source.

Required loader behavior:

1. one hook instance has a finite foreground batch concurrency, initially one;
2. newer playback/viewport work supersedes queued work that is no longer relevant;
3. duplicate sentences and overlapping windows coalesce;
4. leaving/unmounting aborts requests or, where shared results are intentionally retained, prevents stale publication and releases client bookkeeping;
5. batches remain at most ten sentences;
6. prefetch remains best-effort and yields to foreground work;
7. `pendingRef` entries clear on success, failure, timeout, abort, and unmount;
8. queue-full/429 responses use `Retry-After` or bounded retry with jitter; they must not immediately retry in a tight loop.

If `sentenceStudyApi.detectCollocationsBatch` needs cancellation, extend its interface with an optional `AbortSignal` rather than adding a Collocation-only fetch implementation.

**Acceptance criteria:** rapid simulated Podcast seeks and viewport changes create at most the configured number of in-flight HTTP calls; only the latest playback neighborhood plus explicit sentence demand is submitted, and stale batches are not sent.

## 13. Deferred Follow-up — Targeted Codebase Audit And Remediation

This phase is explicitly deferred from the first implementation batch. Complete and verify authentication, Collocation, explanation/image paths, client demand control, observability foundations, and the portable test layers first. Reassess the following candidates with production measurements before scheduling code changes.

Do not mechanically replace every `AsyncSession` use. Audit by behavior and fix confirmed crossings in priority order.

### 13.1 P0 confirmed paths

| Path                                     | Current crossing                                | Required direction           |
| ---------------------------------------- | ----------------------------------------------- | ---------------------------- |
| `sentence_study_service.py` Collocation  | DB cache read -> LLM -> cache write             | Phase 2 split                |
| `sentence_study_service.py` explanations | DB cache read -> LLM/stream -> cache write      | Phase 3 split                |
| `image_generation.py`                    | DB cache read -> image API/download -> DB write | Phase 3 split                |
| Global auth dependencies                 | User SELECT -> complete slow/streaming request  | Phase 1 principal projection |

### 13.2 P1 confirmed or high-confidence paths

| Path                                                   | Risk                                                            | Remediation                                                                                                                   |
| ------------------------------------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `app/api/routers/learning/practice.py`                 | read/write Practice state, await AI, then write                 | commit/read detached plain context, close; AI; fresh write transaction with idempotency/version check                         |
| `library_collection_intent_service.py` preview methods | load source/books/collections, await several LLM calls          | create immutable inventory snapshot, close; AI; preview remains read-only; apply revalidates fingerprint in fresh transaction |
| `podcast_service.py::get_or_create_feed`               | DB lookup, then RSS parse on miss                               | close after URL identity lookup; fetch/parse; fresh transaction recheck and insert                                            |
| `podcast_service.py::update_episode_sizes`             | load ORM Episodes, await up to ten HEAD requests, mutate/commit | select scalar `(id, audio_url)` data and release; HEAD; bulk update in fresh session                                          |
| Podcast direct download/media slice paths              | resolve DB media identity, then open/stream upstream            | copy immutable `PodcastMediaIdentity`, explicitly end DB transaction before upstream open/stream                              |
| content assets and player bundle building              | DB lookup followed by thread/file work                          | convert needed data to plain values, rollback/close before thread/file stage where practical                                  |
| OCR batch job                                          | one session spans page extraction and OCR provider calls        | fresh short status/result sessions per phase/page; no job session across provider call                                        |
| content index scans                                    | one session can span file/thread/process work                   | treat as background-work remediation; commit and close before parser/converter stage, re-open to activate candidate           |

### 13.3 Paths already substantially safe

Do not regress these:

- `PodcastFeedRefreshRunner` uses short source and reconcile sessions around RSS fetch/parse;
- Podcast artwork generation releases the DB connection before download/resize;
- transcription and OCR admission already use finite job limiters, though OCR session boundaries still require review;
- CPU-heavy EPUB candidate parsing uses a fresh process boundary.

### 13.4 Deferred lightweight static guardrail

**Files:**

- Create: `scripts/check_async_session_external_awaits.py` or a focused architecture test
- Add tests for the guardrail
- Update `AGENTS.md` only with a concise invariant after implementation is stable
- Add detailed procedures to a playbook rather than expanding `AGENTS.md`

Do not implement this in the initial remediation. If repeated, confirmed lifecycle regressions justify it later, a static check may flag functions that both accept `AsyncSession` and call known external adapters after DB access. It must be treated as a review aid, not a perfect proof. Support targeted allowlist comments with a required reason for reviewed transactional awaits. Avoid a brittle grep that produces widespread false positives and gets ignored.

## 14. Minimum Runtime Resource Observability

Observability is implemented alongside Phases 0–2, not as a separate framework project.

### 14.1 Concrete Process-Local Collector

Create one concrete `RuntimeMetrics` module under `app/services/core/` with typed methods for database-pool and expensive-work transitions plus an immutable `snapshot()`. The existing runtime census logs the snapshot periodically and emits an immediate structured warning on timeout or rejection.

Required snapshot fields:

- pool checked-out, checked-in, overflow, and configured capacity when supported;
- connection hold observation count and maximum;
- observed checkout timeout count;
- Collocation active, queued, rejected, cancelled, and queue-timeout counts;
- Collocation queue-wait and provider-duration observation count and maximum.

Keep all dimensions finite. Never include sentence text, prompts, raw URLs, user IDs, request IDs, source IDs, exception text, or cache keys.

Do not add a generic `MetricSink` protocol, public metrics route, Prometheus dependency, OpenTelemetry adapter, tracing system, or dashboard in the initial remediation. Add an exporter seam only when a real second adapter is being implemented.

### 14.2 Correct Timing Points

Use SQLAlchemy pool `checkout`/`checkin` events for connection gauges and hold duration. Event handlers remain synchronous, non-blocking, exception-safe, and idempotently installed. Because `commit()`/`rollback()` can release a connection before Session close, pool events—not Session lifetime—are authoritative.

SQLAlchemy `checkout` fires after acquisition succeeds, so it cannot measure wait. Measure checkout wait around the actual connection acquisition in the injected short-session factory once that seam exists; do not estimate it from pool events.

Admission metrics are owned by the Collocation admission module. Routers do not mutate gauges directly after Phase 2.

### 14.3 Deferred Export And Multi-Instance Aggregation

Prometheus, OpenTelemetry, correlation spans, and dashboards are deferred. If multiple instances are introduced later, each instance exports or logs its own snapshot and infrastructure supplies instance identity; application labels do not generate their own instance ID.

Production verification may still use read-only `pg_stat_activity`, `pg_stat_statements`, connection-state, statement-timeout, and lock-wait checks. Do not log full SQL parameters or secrets.

## 15. Portable Integration And Capacity Verification

This is not one giant environment-bound test. Split it into three layers so contributors can run the correctness coverage without the production topology.

### 15.1 Fast portable integration test

Place deterministic API concurrency coverage in `tests/integration/test_connection_lifecycle_api.py` with `pytestmark = pytest.mark.integration`. Use the in-process ASGI client, temporary SQLite database/engine, dependency overrides or injected session factory, and fake providers blocked by `asyncio.Event`. It must require no API key, Docker, external network, fixed port, production data, or running server.

This layer proves:

- FastAPI dependency/session lifetime;
- a blocked fake Collocation request does not prevent a second authenticated DB request;
- queue-full response and cancellation semantics;
- route contracts.

### 15.2 Optional portable PostgreSQL integration test

Add a separate test module that accepts a generic, explicitly named environment variable such as `LUMORA_TEST_POSTGRES_URL`. It skips when unset and safety-checks that the target is loopback/CI and a clearly named test or rehearsal database before creating/cleaning namespaced rows. It uses migrations or the repository's test schema bootstrap, never production tables/data by assumption.

Developers may supply PostgreSQL by any means—installed service, Docker/Podman Compose, CI service container, or devcontainer. The test code must not depend on `lumora`, Self-host paths, a particular host name, or production credentials. CI can later provision an ephemeral PostgreSQL service and set the same URL.

This layer proves PostgreSQL-only behavior:

- dialect-specific upsert/unique-winner semantics;
- real transaction release and `idle in transaction` behavior;
- pool-size-one concurrent progress.

### 15.3 Controlled load/capacity harness

A mixed-load benchmark is a capacity/performance harness, not a default assertion-heavy integration test. Put the reusable driver under `scripts/` or a dedicated performance location. Default mode starts/injects fake providers and targets a caller-supplied base URL; an optional real-provider mode is explicitly external/manual and excluded from default tests.

The harness must use configuration/CLI parameters for base URL, concurrency, duration, fake-provider latency, and credentials/test account. It must not encode the Self-host IP, filesystem layout, secrets, or current production machine.

Controlled mixed workload:

- homepage/bootstrap reads;
- `/api/auth/me`;
- content continue/source summary;
- Podcast progress/session ingest;
- Collocation cache hits and misses;
- word explanations;
- one background refresh/index task where representative.

Inject external-provider latency at 5, 30, and 120 seconds. The core assertion is isolation: high-priority short requests remain responsive while expensive work is saturated.

### 15.4 Acceptance budgets

Initial local/production-like targets:

| Metric                                       |                                                                 Target |
| -------------------------------------------- | ---------------------------------------------------------------------: |
| Core short-request p95                       |                                                               < 500 ms |
| Core short-request p99                       |                                                                  < 2 s |
| Core request 5xx rate                        |                                                                 < 0.1% |
| Pool checkout timeout                        |                                                                      0 |
| `idle in transaction` over 1 s caused by App |                                         0 on reviewed steady-state run |
| Collocation queue wait                       |            bounded by explicit admission policy, never DB pool timeout |
| Queue-full response                          |                                                       < 250 ms locally |
| Event-loop lag                               | < 500 ms sustained-work maximum, excluding reviewed process suspension |
| App swap growth attributable to test         |                                                                      0 |

Run at 1, 5, 10, then 20 simulated active users. Stop at the first failed budget, diagnose, and do not claim a user-capacity number from request count alone.

### 15.5 Test and benchmark command contract

Document commands so every contributor can run the same layers:

```powershell
# Portable, no external service
uv run pytest tests/integration/test_connection_lifecycle_api.py -m integration -v

# Optional PostgreSQL; URL may point to a local service or CI service container
$env:LUMORA_TEST_POSTGRES_URL = "postgresql+asyncpg://.../lumora_test_rehearsal"
uv run pytest tests/integration/test_connection_lifecycle_postgres.py -m integration -v

# Parameterized capacity harness against an explicitly started test App
uv run python scripts/connection_lifecycle_load.py --base-url http://127.0.0.1:8000 --users 10 --provider-delay-seconds 30
```

The default SQLite gate remains useful but is not proof of PostgreSQL-specific behavior. Performance thresholds that vary with host capacity belong in the harness report/release gate, not the ordinary portable integration test.

## 16. Deferred Scaling And Multi-Instance Decisions

This section creates no work in the initial remediation. Revisit it only after the lifecycle fixes and controlled capacity report are complete.

### 16.1 Pool tuning

Set explicit App pool configuration only from measured concurrency and PostgreSQL budget:

```text
(total App processes × per-process pool maximum)
+ background/worker pools
+ administrative reserve
< PostgreSQL max_connections
```

Keep headroom for migrations, backup, and operator sessions. A larger pool is not a substitute for query or lifecycle fixes.

### 16.2 Multiple Uvicorn workers

Do not add workers until lifespan-owned schedulers and background jobs have single ownership. Before scaling App workers:

- move or gate Podcast refresh, content index, cache cleanup, and other singleton work;
- ensure process-local single-flight limitations are understood;
- verify memory fits without swap;
- budget one DB pool per worker.

The future ownership decision may use a separate scheduler/worker deployment, reviewed PostgreSQL advisory-lock leadership, or one scheduler instance plus multiple pure API instances. Do not select or implement one in this plan.

### 16.3 PgBouncer or separate workers

Consider only when measurements show:

- connection establishment/pool fragmentation is material;
- multiple App processes are required;
- durable expensive jobs must survive App restart;
- process isolation is needed for CPU/memory-heavy work.

These are follow-up architecture decisions, not part of the initial fix.

## 17. Rollout Plan

### Stage 0 — Observability, logging policy, and test harness

Deploy no connection-lifecycle behavioral changes. Add the red-capable tests, the concrete process-local `RuntimeMetrics` snapshot, pool hold/state instrumentation, and behavior-neutral Collocation active/waiting instrumentation around the current semaphore. Merge the snapshot into the existing runtime census and emit immediate structured warnings on QueuePool timeout. Disable full LLM request-body logging in the production operator environment, recreate only `app`, and verify status/log metadata. This logging/observability stage is not credited as the connection-pool fix.

Rollback: remove instrumentation if it causes measurable overhead. Temporarily re-enable request-body logging only for a bounded diagnostic window with explicit operator intent.

### Stage 1 — Authentication principal

Deploy short-lived ID-only authentication while preserving full-User route behavior. Switch protected health and Study Basket to principal identity, and keep avatar/password file/CPU work outside DB connection lifetimes. Canary with:

- login/refresh;
- `/api/auth/me`;
- profile/avatar/password mutation;
- Desktop Local-Only routes;
- content asset and Podcast media-token access;
- streaming speech/explanation endpoints.

Rollback: revert the authentication dependency change. No schema change.

### Stage 2 — Collocation lifecycle and admission

Deploy read/generate/write splitting, versioned cache identity, and bounded admission using the approved initial configuration. Verify `429 + Retry-After`, cancellation, and synthetic saturation before allowing normal Desktop use.

Rollback: revert Collocation orchestration; keep authentication fix if healthy.

### Stage 3 — Explanation, images, and client scheduling

Deploy independently so provider-specific regressions are isolated.

Rollback: revert the affected feature slice only.

### Stage 4 — Reassess deferred P1 audit candidates

Do not implement this stage in the initial remediation. Review production pool/queue metrics, runtime logs, and PostgreSQL evidence after the earlier stages; schedule only confirmed paths, one domain per change/commit. Do not combine Practice, Podcast subscription, OCR, media streaming, and content indexing into one patch.

### Stage 5 — Capacity and topology changes

After a passing mixed-load report, separately decide host disk cleanup/expansion, RAM, and pool settings. Multiple App instances, lifespan background-task ownership, shared admission, and distributed single-flight remain a separate follow-up design. Any Self-host Runtime or Compose change requires the matching runtime-version bump and Self-host verification gates.

## 18. Detailed Implementation Sequence

### Change 0 — Reproduction, Minimum Observability, And Logging Policy

**Primary files:**

- `tests/test_database_connection_lifecycle.py`
- `tests/integration/test_connection_lifecycle_api.py`
- `app/services/core/runtime_metrics.py`
- `app/core/db.py`
- `app/services/core/runtime_diagnostics.py`
- `app/api/routers/learning/sentence_study.py` for behavior-neutral current-semaphore counters only
- `.env.example`
- `deploy/self-host/.env.example`
- `deploy/self-host/runtime-version` if the installed environment template or Runtime behavior changes
- `docs/playbooks/environment-configuration.md`
- `app/config.py` and `tests/test_llm.py` only if the default logging policy changes
- focused runtime diagnostics tests

**Verification:**

```powershell
uv run pytest tests/test_database_connection_lifecycle.py tests/integration/test_connection_lifecycle_api.py -v
```

### Change 1 — Authentication Principal

**Primary files:**

- `app/api/security/auth_deps.py`
- `app/api/deps/auth.py`
- `app/core/db.py`
- `app/api/routers/core/auth.py`
- `app/api/routers/core/verify.py`
- `app/api/routers/learning/study_basket.py`
- `tests/integration/conftest.py`
- related auth tests

**Verification:**

```powershell
uv run pytest tests/test_database_connection_lifecycle.py tests/test_auth_security_deps.py tests/test_auth_deps_wrapper.py -v
uv run pytest tests/integration/test_connection_lifecycle_api.py -m integration -v
```

### Change 2 — Collocation lifecycle and finite admission

**Primary files:**

- `app/services/learning/sentence_study_service.py`
- `app/api/routers/learning/sentence_study.py`
- `app/config.py`
- `.env.example`
- `deploy/self-host/.env.example`
- `deploy/self-host/runtime-version` because the installed environment template changes
- `docs/playbooks/environment-configuration.md`
- `tests/test_sentence_study_collocation_backpressure.py`
- lifecycle tests

**Verification:**

```powershell
uv run pytest tests/test_sentence_study_collocation_backpressure.py tests/test_database_connection_lifecycle.py -v
```

### Change 3 — Explanation and image generation

**Primary files:**

- `app/services/learning/sentence_study_service.py`
- `app/api/routers/learning/sentence_study.py`
- `app/services/ai_tools/image_generation.py`
- `app/api/routers/ai_tools/images.py`
- `app/models/ai_tools/cache_orm.py`
- a Generated Image uniqueness migration
- `tests/test_image_generation.py`
- focused explanation tests

### Change 4 — Shared client Collocation scheduler

**Primary files:**

- `packages/shared/src/hooks/useCollocationLoader.ts`
- `packages/shared/src/hooks/useCollocationLoader.test.tsx`
- `packages/api/src/endpoints/sentence-study.ts`
- `packages/api/src/endpoints/sentence-study.test.ts`
- generated API types if OpenAPI response declarations change

**Verification:**

```powershell
pnpm --filter @lumoralingo/shared test
pnpm gen:types
pnpm test:ci
```

Use the exact package script available in `packages/shared/package.json`; do not invent a missing command.

### Deferred Change 5 — One confirmed P1 domain at a time

Do not start this change in the initial batch. If later evidence confirms a path, suggested review order is:

1. Practice AI transaction split;
2. Podcast subscribe/preview and episode-size HEAD split;
3. Library Collection AI preview split;
4. media/content asset connection release;
5. OCR and content-index background session remediation.

Each implemented change gets its own red-capable blocked-provider test.

### Change 6 — Portable Capacity Harness And Report

**Primary files:**

- a focused `scripts/` load harness
- `docs/playbooks/runtime-cache-diagnostics.md`
- capacity-harness tests and report template

## 19. Verification Gates

For each vertical slice, run focused tests first. Before considering the remediation complete:

```powershell
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"
pnpm test:ci
```

Also run the opt-in PostgreSQL lifecycle rehearsal with its explicitly configured loopback rehearsal URL.

For production verification:

1. confirm `lumora status` and ingress health;
2. saturate Collocation with a controlled account/client;
3. concurrently verify `/api/auth/me`, homepage bootstrap, preferences, content continue, and Podcast progress;
4. inspect App pool metrics and `pg_stat_activity`;
5. verify no QueuePool timeout, no long `idle in transaction`, no maintenance mode, no restart/OOM;
6. stop the synthetic workload and verify the queue drains/cancels as designed.

Do not run uncontrolled provider-cost or load tests against production.

## 20. Risks And Mitigations

| Risk                                                             | Mitigation                                                                                                                  |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Detached `User` breaks profile mutation/serialization            | Do not use detached mutable ORM users; explicitly reload full User in the business session                                  |
| Auth DB query doubles on profile routes that need full User      | Accept one principal projection plus one short business query for those few routes; optimize only after measurement         |
| Cache races create IntegrityError                                | unique-key upsert or exact collision recovery plus PostgreSQL test                                                          |
| Generated Image uniqueness migration finds historical duplicates | inspect production, deterministically retain one valid derived-cache row per key, and rehearse the migration before rollout |
| Provider failure becomes cached empty data                       | distinguish valid empty result from transient/malformed failure                                                             |
| Queue rejection degrades highlight UX                            | Collocation remains best-effort; return stable retry signal and prioritize foreground over prefetch                         |
| Client abort cancels shared useful generation                    | track waiter interest; preserve shared work while another waiter exists and cancel queued work when the last waiter leaves  |
| Closing a transaction expires ORM fields                         | transfer plain data before close; do not rely on lazy loading after the seam                                                |
| More sessions increase connection churn                          | SQLAlchemy pool reuses connections; short checkout is preferable to long retention; measure before tuning                   |
| Multiple App workers duplicate single-flight/background work     | keep the current single-instance baseline and complete the separate ownership design before scaling                         |
| Host disk pressure confounds load tests                          | separately clean/expand disk before claiming stable capacity; do not use global Docker prune                                |

## 21. Rejected Alternatives

### Increase `pool_size` / `max_overflow`

This postpones starvation while allowing more long-held connections. It can move the failure into PostgreSQL and reduces headroom for future App workers.

### Use `NullPool`

This avoids retention in a pool but creates a new database connection per checkout and does not fix transactions held across external waits.

### Globally change `get_db` to `scope="function"`

This may shorten post-handler cleanup but still spans the slow function body and risks streaming/detached-ORM regressions.

### Remove DB validation from authentication entirely

Trusting JWT claims alone would stop immediate DB use but changes active/disabled/deleted-user revocation semantics. Any future short TTL auth cache requires an explicit security decision and invalidation contract.

### Add four Uvicorn workers immediately

Workers duplicate process memory, connection pools, process-local single-flight state, and lifespan background tasks. On the current 2 GiB host this can worsen swap and duplicate scheduled work.

### Introduce a distributed queue immediately

A durable queue may be justified later, but it is unnecessary to prove and fix the current connection-lifetime bug. First enforce finite in-process admission and short DB phases.

## 22. Completion Criteria

The remediation is complete only when all of the following are demonstrated:

- the original blocked-LLM/pool-size-one reproduction is green;
- ID-only authentication releases its connection before endpoint work begins;
- Collocation, explanation, and image provider waits occur with no checked-out DB connection owned by that operation;
- finite active and queued limits plus the queue-wait deadline reject overload with whole-batch `429 + Retry-After`;
- duplicate/single-flight and cancellation behavior remains correct;
- concurrent Generated Image writers converge to one durable `(word, context_hash)` row;
- rapid Desktop/Web Collocation window changes do not create unbounded stale requests;
- full-User account routes, Local-Only auth, refresh-token assets, and Podcast media tokens still work;
- PostgreSQL rehearsal shows no long `idle in transaction` during blocked providers and no QueuePool timeout;
- mixed-load tests meet the core-request latency and error budgets;
- production can sustain controlled expensive-work saturation while homepage and Podcast progress remain responsive;
- no topology or pool increase is credited as the fix without a passing lifecycle test.

Multi-instance background-task ownership, shared admission, and distributed single-flight are explicitly outside these completion criteria and remain a separate follow-up design.

## 23. Immediate Operational Hygiene

These items are required production hygiene but are intentionally separate from the code-level root fix:

1. Set `LLM_REQUEST_BODY_LOGGING_ENABLED=false` in the installed operator-owned `shared/.env`, then recreate only `app`; do not use `docker restart`.
2. Use `lumora cleanup` and reviewed host cleanup tooling to reclaim only safe artifacts, or expand the filesystem. Do not run global Docker prune and do not touch protected shared data.
3. Keep sufficient free disk for logs, image updates, PostgreSQL, and verified backups before running capacity tests.
4. Confirm the latest scheduled backup remains complete after cleanup/expansion.

## 24. Documentation Follow-up

After implementation stabilizes:

- add the short connection-lifetime invariant to root `AGENTS.md`;
- add a detailed async DB session-boundary playbook under `docs/playbooks/`;
- update `docs/playbooks/runtime-cache-diagnostics.md` with pool and queue fields;
- update `docs/playbooks/backend-testing.md` with the PostgreSQL lifecycle rehearsal layer;
- update the Self-host Runtime documentation only if Compose, worker roles, or installed environment settings change.
