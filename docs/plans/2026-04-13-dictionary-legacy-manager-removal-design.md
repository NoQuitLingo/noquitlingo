# Dictionary Legacy Manager Removal Design

Date: 2026-04-13
Status: Approved
Owner: Backend

## Context

The repository now has a canonical shared dictionary package under `packages/python/lumoralingo_dictionary/` that owns dictionary contracts, schemas, parsers, and default local runtime code. However, the main backend still contains `app/services/dictionary/dictionary.py`, which mixes several unrelated responsibilities:

- startup and shutdown lifecycle for dictionary availability
- SQLite source discovery
- asset/resource retrieval for `/dict-assets` and `/dict/resource`
- legacy HTML lookup aggregation for `/api/dictionary/lookup`
- its own caching and HTML processing path

That file predates the new package boundary and now overlaps with shared runtime ownership. The next maintainability step is to remove it as an implementation center.

The user explicitly does not want backward-compatibility preservation for old internal shapes. The target is a once-and-done cleanup.

## Goals

- Remove `DictionaryManager` as the main dictionary implementation object.
- Keep only app-level responsibilities inside the backend.
- Preserve resource-serving HTTP endpoints that still matter.
- Delete the legacy HTML aggregation lookup route and its app-local implementation.
- Move app startup/shutdown to a narrower dictionary resource lifecycle service.
- Ensure scripts and tests stop depending on `dict_manager.lookup(...)`.

## Non-Goals

- Do not redesign structured Collins or LDOCE query payloads.
- Do not change the canonical shared dictionary package boundary.
- Do not replace the current `/dict-assets` and `/dict/resource` HTTP shapes.
- Do not introduce a new compatibility facade that recreates `DictionaryManager` under another name.

## Current Problem

`app/services/dictionary/dictionary.py` is currently both too broad and no longer canonical.

Its ongoing problems are:

- query logic is duplicated outside the shared package boundary
- asset-serving concerns and query concerns are coupled together
- app startup references the legacy manager rather than a narrow service
- tests and scripts still normalize around `dict_manager`, which hides the intended architecture

If left in place, future contributors will keep asking whether dictionary ownership lives in the shared package or in this backend-local service.

## Options Considered

### Option 1: Keep `DictionaryManager` but shrink its internals

Pros:

- smallest code churn
- easiest for old tests and scripts

Cons:

- still leaves a misleading center of ownership
- continues encouraging app-local dictionary logic growth

### Option 2: Remove legacy query responsibilities, keep a narrow app resource service

Pros:

- clean separation of concerns
- app keeps only what it truly owns: asset serving and lifecycle wiring
- shared package remains the canonical query/runtime owner
- easiest future maintenance story

Cons:

- requires coordinated router, lifecycle, test, and script changes now

### Option 3: Inline resource logic directly into the router and app factory

Pros:

- fewest service files

Cons:

- poor separation of concerns
- pushes resource and lifecycle logic into HTTP and app assembly code

## Recommendation

Choose Option 2.

Delete the legacy manager and replace it with a narrower resource service dedicated to dictionary asset discovery, resource lookup, and lifecycle management. Remove the legacy HTML aggregation lookup route entirely.

## Proposed Ownership Model

After the change, ownership should be:

- shared package: dictionary contracts, schemas, parsers, local runtime, factory helpers
- app query composition: local vs remote selection for structured dictionary lookups
- app resource service: asset discovery, binary resource lookup, startup/shutdown orchestration for dictionary assets
- router layer: HTTP mapping only

This removes the ambiguous middle layer.

## Proposed App Structure

Create a dedicated app-level service, for example:

- `app/services/dictionary/resource_service.py`

Its responsibilities should be limited to:

- discover dictionary data sources needed for resource serving
- load resource-serving metadata during app startup
- serve binary dictionary resources by path
- clear internal state on shutdown

It should not:

- perform structured Collins/LDOCE lookups
- aggregate HTML definitions across dictionaries
- own the canonical dictionary query contract

## HTTP Boundary Changes

Keep these endpoints:

- `GET /dict-assets/{file_path:path}`
- `GET /dict/resource`
- structured dictionary endpoints already backed by `dictionary_query_service`

Remove this endpoint entirely:

- `POST /api/dictionary/lookup`

Rationale:

- it returns legacy HTML aggregation output that no longer matches the new canonical query architecture
- it exists only because `DictionaryManager.lookup()` exists
- it creates confusion between structured query APIs and old HTML blob responses

## Lifecycle Changes

`app/app_factory.py` should stop depending on `dict_manager`.

Instead:

- startup calls the resource service load method
- shutdown calls the resource service shutdown method

This keeps app lifecycle logic aligned with the remaining app-owned dictionary concern.

## Script and Test Migration

All scripts and tests that currently call `dict_manager.lookup(...)` should move to one of these patterns:

- use canonical structured query service APIs
- use parser/runtime tests directly against the shared package
- keep `dict_manager`-style mocking only where resource serving is still under test, but against the new resource service object

Expected updates include:

- router tests for `/api/dictionary/lookup` removal
- app factory tests for startup/shutdown lifecycle wiring
- unit tests for the new resource service
- verification and helper scripts that previously used HTML aggregation lookups

## Success Criteria

This cleanup is successful when:

- `app/services/dictionary/dictionary.py` is removed
- no router or script still depends on `dict_manager.lookup(...)`
- `/api/dictionary/lookup` is removed
- `/dict-assets` and `/dict/resource` still work
- app startup/shutdown uses the new narrower resource service
- all dictionary tests and relevant scripts align with the new ownership model
