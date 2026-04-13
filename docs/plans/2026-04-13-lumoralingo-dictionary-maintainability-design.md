# lumoralingo_dictionary Maintainability Design

Date: 2026-04-13
Status: Proposed
Owner: Backend

## Context

`lumoralingo_dictionary` already exists as an installable shared package under `packages/python/lumoralingo_dictionary/`. It currently owns:

- shared Pydantic schemas for Collins and LDOCE
- shared HTML helpers
- shared Collins and LDOCE parsers

The main backend and the standalone `dictionary-service` both consume that package. This is the correct long-term direction, but the current extraction is incomplete: the two runtimes still duplicate their local query-service and SQLite backend implementations, and both reach into parser private methods.

The goal of this design is to make the shared package the canonical ownership boundary for dictionary domain logic, while keeping the current runtime topology and public API stable.

## Goals

- Preserve current Collins and LDOCE response schemas.
- Preserve current backend route behavior and current dictionary-service HTTP contract.
- Remove duplicated local runtime logic between the main backend and `dictionary-service`.
- Replace private parser coupling with explicit public APIs.
- Make future parser/backend changes land in one place.
- Improve package structure so maintenance and testing scale cleanly.

## Non-Goals

- Do not redesign the dictionary response schema shape.
- Do not remove `dictionary-service` or revert to a single-process-only model.
- Do not force production to use a different deployment topology.
- Do not introduce distributed cache, Redis, or cross-process cache sharing.

## Current Pain Points

### 1. Shared package ownership is incomplete

These files are effectively duplicated implementations:

- `app/services/dictionary/query_service.py`
- `apps/services/dictionary-service/dictionary_service/services/query_service.py`
- `app/services/dictionary/sqlite_backend.py`
- `apps/services/dictionary-service/dictionary_service/services/sqlite_backend.py`

This creates a high probability of drift when changing cache policy, SQLite lookup behavior, link following, or observability.

### 2. Query flow depends on parser private API

Both query services call `collins_parser._extract_cross_reference(...)`. That is a parser implementation detail, not a supported interface. This makes refactors risky and weakens module boundaries.

### 3. Compatibility shims obscure the canonical import path

The repository still has compatibility wrappers such as:

- `app/services/dictionary/collins_parser.py`
- `app/services/dictionary/ldoce_parser.py`
- `app/models/dictionary/collins_schemas.py`
- `app/models/dictionary/ldoce_schemas.py`

They are acceptable as transitional shims, but new code should not depend on them long term.

### 4. Shared helpers still contain runtime-specific URL policy

`lumoralingo_dictionary.html.process_dictionary_html()` currently hardcodes route shapes like `/dict-assets/...` and `/dict/resource?...`. That couples the shared package to one HTTP surface instead of exposing reusable transformation logic.

### 5. Cache policy is duplicated and informal

Parser-level caches and query-service caches are all hand-rolled dictionaries with simple bulk eviction. This is workable, but it is not explicit enough for long-term maintenance.

## Recommended Architecture

Keep the current package and current runtime split, but move the remaining duplicated local runtime logic into the shared package.

Recommended ownership after refactor:

- `lumoralingo_dictionary.schemas`: public schemas
- `lumoralingo_dictionary.parsers`: public parsers only
- `lumoralingo_dictionary.runtime.backends`: SQLite dictionary discovery and lookup
- `lumoralingo_dictionary.runtime.query`: local query service, single-flight, redirect handling
- `lumoralingo_dictionary.runtime.cache`: shared cache helpers or policy types
- `lumoralingo_dictionary.html`: reusable HTML normalization primitives only

Then leave thin adapters in the two runtimes:

- main backend adapter: mode selection, remote client wiring, app-specific config
- dictionary-service adapter: FastAPI routes, readiness checks, service auth

## Public API Rules

After the refactor, external callers should only rely on public package interfaces. The key rule is: no caller outside parser modules may access underscore-prefixed parser helpers.

Required public surfaces:

- `collins_parser.parse(...)`
- `ldoce_parser.parse(...)`
- `extract_collins_cross_reference(html: str) -> str | None` or equivalent public helper
- `SQLiteDictionaryBackend`
- `LocalDictionaryQueryService`

If redirect logic belongs to query orchestration instead of parsing, the parser should still expose an explicit public helper for that data extraction.

## HTML Processing Boundary

The shared package should stop hardcoding one service's URL scheme inside general-purpose helpers.

Recommended direction:

- Keep decoding and DOM rewriting logic shared.
- Inject asset URL builders or a small policy object.
- Let each runtime specify how resource URLs are formed.

This keeps the package reusable for the main backend, dictionary-service, offline scripts, and future tools.

## Cache Strategy

Keep caching in-process only, but make its policy explicit.

Recommended structure:

- Parser cache: avoid repeated HTML-to-model parsing for identical input
- Query-result cache: avoid repeated backend lookup + parse for repeated `(source, word, include_raw_html)` requests
- Single-flight table: deduplicate concurrent requests by lookup key

Recommended improvements:

- use one shared cache implementation instead of repeated dict logic
- keep cache bounds configurable
- document what is and is not cached
- keep `include_raw_html` as part of the cache key because it changes payload size and content

No external cache is needed for this phase.

## Import Migration Policy

Canonical imports should move toward `lumoralingo_dictionary.*` for all new code.

Compatibility shims can remain temporarily, but should be treated as deprecated adapters. The migration policy should be:

1. New code imports only from `lumoralingo_dictionary.*`.
2. Existing tests and scripts are updated gradually.
3. Shims stay until call sites are cleaned up and verified.
4. Shims are removed in a dedicated final cleanup phase.

## Packaging and Repository Hygiene

The package is already installable, but long-term maintainability should improve with standard packaging conventions.

Recommended follow-up:

- adopt `src/` layout for the shared package
- remove generated artifacts from the tracked package tree
- add package-focused test coverage for install/import/build behavior
- define versioning expectations for schema-safe vs behavior-changing changes

These are not the first refactor tasks, but they should be part of the follow-up hardening phase.

## Alternatives Considered

### Option 1: Keep current package and absorb duplicated runtime logic

Pros:

- smallest change from current architecture
- highest maintenance payoff
- preserves current deployment flexibility

Cons:

- still one package containing both domain and local runtime code

### Option 2: Split into `core` and `runtime` packages

Pros:

- cleanest package boundaries
- strongest long-term modularity

Cons:

- higher immediate complexity
- not necessary before duplicate runtime logic is removed

### Option 3: Make main backend remote-only and keep local runtime logic only in `dictionary-service`

Pros:

- one runtime implementation
- strong service boundary

Cons:

- reduces local flexibility
- raises operational dependency for development and tests

## Recommendation

Choose Option 1 now.

It keeps the current architecture, removes the highest-value duplication, and creates a cleaner base for any later `core`/`runtime` package split if that ever becomes necessary.

## Phased Rollout

### Phase 1: Boundary cleanup

- add explicit public redirect helper
- stop external access to private parser methods
- define canonical package import policy

### Phase 2: Shared runtime extraction

- move duplicated SQLite backend into the shared package
- move duplicated local query service into the shared package
- keep runtime-specific wrappers thin

### Phase 3: Cache and HTML policy hardening

- unify cache implementation
- inject URL-building policy into HTML rewriting helpers
- expand contract tests

### Phase 4: Packaging cleanup

- move to `src/` layout
- clean package artifacts
- tighten package-level build/install verification

## Verification Strategy

The refactor should be guarded by tests at four levels:

- shared package import/build tests
- parser and query-service unit tests
- dictionary-service route tests
- main-backend remote-mode contract tests

Critical regressions to prevent:

- schema changes in Collins/LDOCE responses
- redirect handling regressions for Collins entries with no senses
- broken `include_raw_html` behavior
- mismatched cache behavior between main backend and dictionary-service
- broken dictionary asset/resource URL rewriting

## Success Criteria

This design is successful when:

- one implementation owns local dictionary lookup behavior
- both runtimes consume the same shared runtime code
- no caller relies on parser private methods
- the canonical import path is clear and stable
- package-focused tests lock the boundary in place
