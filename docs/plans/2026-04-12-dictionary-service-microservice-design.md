# Dictionary Service Microservice Design

Date: 2026-04-12
Status: Approved for implementation
Owner: Backend

## Context

The main backend now has a clean `DictionaryQueryService` boundary with local and remote implementations. This is the correct seam for extracting dictionary lookup into a standalone service.

The remaining goal is deployment isolation: the dictionary lookup stack should run as its own process and container, with its own dictionary resources, caches, concurrency controls, and health checks.

The user selected a fully independent microservice and wants the service source to live under `apps/services/dictionary-service/`.

## Goals

- Create a standalone dictionary microservice under `apps/services/dictionary-service/`.
- Move source-aware lookup, SQLite access, caching, single-flight, and parsing ownership into that service.
- Keep public response schemas identical to current `CollinsWord` and `LDOCEWord` contracts.
- Preserve `include_raw_html` support for compatibility and debugging.
- Allow the main backend to switch to remote mode with configuration only.

## Non-Goals

- No redesign of Collins or LDOCE schema models.
- No new frontend API shape.
- No removal of local mode from the main backend in this phase.
- No cross-service persistence migration; this service is stateless except for in-memory caches.

## Service Placement

The new service will live at:

- `apps/services/dictionary-service/`

Recommended structure:

- `apps/services/dictionary-service/dictionary_service/main.py`
- `apps/services/dictionary-service/dictionary_service/app_factory.py`
- `apps/services/dictionary-service/dictionary_service/config.py`
- `apps/services/dictionary-service/dictionary_service/api/router.py`
- `apps/services/dictionary-service/dictionary_service/api/routers/dictionary.py`
- `apps/services/dictionary-service/dictionary_service/services/query_service.py`
- `apps/services/dictionary-service/dictionary_service/services/sqlite_backend.py`
- `apps/services/dictionary-service/dictionary_service/security.py`

The service should stay narrow and avoid inheriting unrelated main-backend concerns.

## Interface Contract

The microservice exposes these endpoints:

- `GET /healthz`
- `GET /api/dictionary/collins/{word}`
- `GET /api/dictionary/ldoce/{word}`

Query params:

- `include_raw_html: bool = false`

Headers:

- `X-Dictionary-Service-Key: <secret>` when configured

Responses:

- Collins route returns `CollinsWord`
- LDOCE route returns `LDOCEWord`

This preserves compatibility with the existing `RemoteDictionaryQueryService` in the main backend.

## Deployment Model

The dictionary service is a separately deployed process or container.

Responsibilities:

- Mount and read dictionary data from `resources/dictionaries/` or an equivalent runtime volume.
- Build and hold in-memory caches local to this service instance.
- Handle source-specific parsing and HTML rewriting locally.

The main backend does not share process memory, SQLite connections, or parser execution with the dictionary service.

## Main Backend Integration

The main backend uses existing environment-based switching:

- `DICTIONARY_QUERY_MODE=remote`
- `DICTIONARY_SERVICE_BASE_URL=http://...`
- `DICTIONARY_SERVICE_TIMEOUT_SECONDS=...`
- `DICTIONARY_SERVICE_API_KEY=...`

When remote mode is enabled, the main backend should not do local dictionary parsing for normal structured lookup paths.

## Ownership Split

### Dictionary Service Owns

- Source-aware lookup policy
- SQLite dictionary metadata discovery
- Per-request SQLite read connections
- HTML post-processing
- Collins/LDOCE parsing
- In-memory result cache
- In-flight deduplication
- Health endpoint and API-key guard

### Main Backend Owns

- Business workflows that consume dictionary results
- Authenticated user behavior logging
- Review queue side effects
- UI-specific orchestration around dictionary results
- Remote client configuration and fallback mode selection

## Shared Code Strategy

There are two viable code-sharing approaches:

1. Move schemas and parsers into a shared Python package consumed by both services.
2. Import the existing modules from the monorepo root in both runtimes.

Recommendation for this phase:

- Reuse existing modules from the monorepo first to minimize risk and duplication.
- Do not fork parser code into a second copy.
- If packaging pressure appears later, extract a dedicated shared Python package as a follow-up.

## Security

The service should support a simple internal-service authentication model:

- If `DICTIONARY_SERVICE_API_KEY` is configured, require `X-Dictionary-Service-Key` on dictionary routes.
- Health endpoint can stay unauthenticated for infrastructure probes.
- Production exposure should still prefer internal networking and reverse-proxy restrictions.

## Error Handling

- Dictionary route failures should return `found=False` schema payloads for normal lookup failures.
- Unexpected server faults should still log server-side details and return standard HTTP 5xx when appropriate.
- Remote client timeouts in the main backend should surface as lookup failure at the caller boundary, not crash request handling.

## Performance Model

The service keeps the concurrency model already introduced in-process:

- source-aware lookup only
- no one-shared-query-connection bottleneck
- per-request SQLite read connections
- per-key single-flight deduplication
- result cache keyed by `(source, word_lower, include_raw_html)`

This allows horizontal scaling of dictionary workload independently from the main backend.

## Migration Plan

### Phase 1: Scaffold Service

- Create `apps/services/dictionary-service/` with standalone FastAPI entrypoint and config.
- Add dictionary routes and health route.
- Reuse current query-service and backend logic in the new service runtime.

### Phase 2: Wire Remote Mode End-to-End

- Start dictionary service locally.
- Point main backend to remote mode.
- Verify existing dictionary-consuming backend routes still behave the same.

### Phase 3: Deployment Hardening

- Add container/runtime config.
- Mount dictionary resources into the service.
- Add health checks and environment documentation.

## Testing Strategy

Required verification areas:

- unit tests for standalone dictionary service routes
- security tests for API-key enforcement
- remote-client tests in main backend
- end-to-end remote-mode tests covering main-backend callers such as inspect/content/context/voice helpers

Important regression checks:

- `include_raw_html=true` still returns payloads with raw HTML
- Collins and LDOCE response schemas match current contracts
- remote mode in main backend does not change caller-visible behavior
- missing API key is rejected when enforcement is enabled
- service health endpoint remains probe-friendly

## Rollout Notes

- Keep local mode in the main backend as a development fallback initially.
- Prefer changing deployment default to remote only after remote-mode tests and local manual verification are stable.
- Do not delete current local dictionary code until remote deployment has a stable runbook.
