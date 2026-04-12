# Dictionary Query Service Design

Date: 2026-04-12
Status: Approved for implementation
Owner: Backend

## Context

Current dictionary routes call `dict_manager.lookup(word)` directly and then filter results by source in the router. This creates three problems:

- `/api/dictionary/collins/{word}` and `/api/dictionary/ldoce/{word}` both perform all-dictionary lookup work.
- SQLite access is currently funneled through one long-lived `aiosqlite` connection per database, which serializes concurrent reads.
- Route handlers know too much about dictionary backend details, which makes future extraction into a standalone dictionary service harder.

The current design is acceptable for local development but is not a good concurrency model for a production-facing dictionary workload.

## Goals

- Make dictionary lookup source-aware so Collins requests only query Collins data and LDOCE requests only query LDOCE data.
- Remove the single shared-connection bottleneck for SQLite dictionary reads.
- Introduce a stable service boundary that can later switch from local in-process execution to remote service calls.
- Centralize caching and in-flight request deduplication at the dictionary service layer.
- Keep existing public API routes and response schemas unchanged in phase 1.

## Non-Goals

- No frontend API shape changes in phase 1.
- No immediate extraction to a separate deployable process in phase 1.
- No redesign of Collins or LDOCE schema models.
- No new multi-dictionary aggregation endpoint in this phase.

## Options Considered

### Option 1: Local Performance Patch Only

Keep the current structure and only optimize `DictionaryManager` internals.

Pros:

- Smallest code change.
- Fastest short-term latency improvement.

Cons:

- Route handlers remain coupled to backend storage details.
- Future service extraction still requires boundary redesign.
- Parsing, caching, and backend access remain mixed together.

### Option 2: Partial Service Boundary

Introduce a service layer but keep parsing logic outside it.

Pros:

- Better than direct router-to-manager calls.
- Medium migration cost.

Cons:

- Main app still knows dictionary HTML details.
- Future remote service still leaves parser ownership split across processes.

### Option 3: Full Dictionary Query Service Boundary (Chosen)

Introduce a dedicated `DictionaryQueryService` abstraction that owns source-aware lookup, caching, single-flight coordination, parsing, and backend access. Routes depend only on this service and receive structured schema results.

Pros:

- Best long-term seam for future standalone deployment.
- Concurrency, caching, and lookup policy live in one place.
- Main app no longer depends directly on SQLite lookup details.

Cons:

- Larger first refactor than a local patch.

## Chosen Architecture

Phase 1 will introduce an in-process service boundary with a local implementation:

- `DictionaryQueryService`: stable service interface used by routers.
- `LocalDictionaryQueryService`: concrete implementation for in-process operation.
- `DictionaryBackend`: raw source-aware dictionary data access abstraction.
- `SQLiteDictionaryBackend`: local backend implementation backed by SQLite dictionary files.

Future phase 2 will add:

- `RemoteDictionaryQueryService`: forwards lookup requests to a standalone dictionary service over HTTP.

The router contract stays the same. Only the dependency behind the router changes.

## Service Interface

The service layer will expose source-specific methods instead of one generic all-dictionary lookup:

- `lookup_collins(word: str, include_raw_html: bool = False) -> CollinsWord`
- `lookup_ldoce(word: str, include_raw_html: bool = False) -> LDOCEWord`

This keeps route code simple, removes per-route filtering logic, and makes cache and single-flight keys naturally source-aware.

## Backend Interface

The backend layer will return raw processed HTML for one source only:

- `lookup_html(source: Literal["collins", "ldoce"], word: str) -> str | None`

Responsibilities of backend layer:

- Discover source databases.
- Execute source-specific lookup against SQLite.
- Follow `@@@LINK` redirects within the same source.
- Rewrite HTML resource paths for frontend compatibility.

Responsibilities not owned by backend layer:

- Pydantic schema assembly.
- Cross-reference recursion policy for Collins structured lookups.
- API-level caching semantics.

## Concurrency Model

The current long-lived one-connection-per-database pattern will be removed from the hot lookup path.

Phase 1 target model:

- Store database metadata at startup, not shared live query connections.
- Open a short-lived read-only SQLite connection per lookup, or use a small bounded pool per source if needed after measurement.
- Keep `query_only` pragmas and read-optimized SQLite configuration.
- Allow different incoming requests to perform actual concurrent reads instead of queueing on one shared connection.

This model is a better match for read-heavy workloads and also maps more naturally to a future standalone service.

## Caching and Single-Flight

Caching moves to the service layer with keys that include source and output shape:

- `(source, word_lower, include_raw_html)`

Single-flight coordination also uses the same key. If multiple requests for the same source and word arrive concurrently, only one backend lookup and parse will execute. Other callers will await the same in-flight task.

Expected effects:

- Hot words stop stampeding the database.
- Collins requests do not pay for LDOCE work.
- LDOCE requests do not pay for Collins work.

## Router Changes

Current route handlers in `app/api/routers/learning/dictionary.py` will stop importing backend details directly for normal lookup flow.

Phase 1 route behavior:

- `/api/dictionary/collins/{word}` calls `dictionary_query_service.lookup_collins(...)`
- `/api/dictionary/ldoce/{word}` calls `dictionary_query_service.lookup_ldoce(...)`

The unified route `/api/dictionary/{source}/{word}` will remain a thin dispatcher that calls the same service methods.

## Error Handling

- Backend lookup failure returns `found=False` schema result instead of leaking storage exceptions to callers.
- Single-flight entries must always be cleared in `finally` blocks to avoid poisoned pending state.
- Source-not-configured cases should be logged once clearly and produce `found=False` rather than partial mixed-source fallback.
- Timeout hooks should be easy to add at service layer before remote service extraction.

## Testing Strategy

Phase 1 requires tests in three areas:

- Service unit tests for source-aware routing, cache behavior, and single-flight deduplication.
- Backend unit tests for source filtering, redirect following, and HTML processing.
- Router unit tests to confirm routes delegate to the service layer and preserve current response behavior.

Important regression checks:

- Collins route no longer processes LDOCE data.
- LDOCE route no longer processes Collins data.
- Concurrent identical requests reuse one in-flight lookup.
- Lookup still works for redirect entries and Collins cross-reference cases.

## Migration Plan

### Phase 1: In-Process Service Refactor

1. Add service and backend abstractions.
2. Implement `SQLiteDictionaryBackend` with source-aware lookup.
3. Implement `LocalDictionaryQueryService` with cache and single-flight.
4. Update dictionary routers to depend on the service.
5. Keep public API responses unchanged.

### Phase 2: Extract Standalone Dictionary Service

1. Move local dictionary backend and parsers into a dedicated process.
2. Add `RemoteDictionaryQueryService` in the main app.
3. Switch main app configuration from local to remote.
4. Keep route contract unchanged.

## Rollout Notes

- Phase 1 should ship behind existing route contract only; frontend should not need changes.
- Because the service boundary is new, internal naming should emphasize query-service ownership rather than manager-style storage ownership.
- This refactor intentionally favors clean ownership over backward compatibility inside the backend internals, since the project is still pre-production.
