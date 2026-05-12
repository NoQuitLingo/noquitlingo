---
name: Dictionary Runtime
description: Use when changing dictionary loading, query routing, asset serving, parser ownership, or local/desktop/production dictionary service runtime configuration.
---

# Dictionary Runtime

Use this playbook when working on dictionary architecture, runtime wiring, or deployment behavior.

## Scope

This project supports multiple MDX dictionaries and two structured dictionary APIs:

- Collins COBUILD
- Longman LDOCE6++

## Source Of Truth

- Raw dictionary files live under `resources/dictionaries/` and are scanned recursively at startup.
- Shared dictionary contracts, schemas, and parsers live under `packages/python/lumoralingo_dictionary/`.
- The shared package is installed as `lumoralingo-dictionary` and imported in code as `lumoralingo_dictionary`.

## Ownership Boundaries

### Resource lifecycle

- `app/services/dictionary/resource_service.py` owns dictionary asset/resource discovery.
- It also owns startup/shutdown lifecycle for `/dict-assets` and `/dict/resource`.

### Structured queries

- Source-specific parsed lookups must go through `app/services/dictionary/query_service.py`.
- Use `dictionary_query_service.lookup_collins` and `dictionary_query_service.lookup_ldoce`.
- Do not reintroduce the old HTML aggregation lookup path.

### Compatibility route

- `POST /api/dictionary/lookup` is a thin compatibility adapter for existing frontend callers.
- It must compose structured lookups from `dictionary_query_service`.
- It must not regain dictionary scanning, caching, or manager-owned parsing logic.

## Asset Serving Contract

- Dictionary HTML rewriting uses absolute proxy paths like `/dict-assets/{subdir}/...` for CSS and JS.
- Binary assets such as images and audio are served via `/dict-assets/{path}`.
- If a file is missing on disk, asset resolution falls back to MDD cache.
- Do not use a frontend `<base>` tag for dictionary content.

## Runtime Modes

`DICTIONARY_QUERY_MODE` selects runtime behavior:

- `local`: query dictionaries directly in-process.
- `remote`: query the standalone dictionary service via `DICTIONARY_SERVICE_BASE_URL`.

Existing response schemas must remain stable across both modes.

## Concurrency Rule

- SQLite compatibility paths should use metadata plus per-request read connections.
- Do not use one long-lived shared query connection per dictionary DB.

## Standalone Dictionary Service

The deployable service lives under `apps/services/dictionary-service/`.

### Health endpoints

- `GET /livez`
- `GET /readyz`
- `GET /healthz` for compatibility

### Query endpoints

- `GET /api/dictionary/collins/{word}`
- `GET /api/dictionary/ldoce/{word}`

Supported options:

- optional `include_raw_html`
- optional `X-Dictionary-Service-Key`

## Environment And Runtime Profiles

### Local development

Default backend-local development contract:

- `DICTIONARY_QUERY_MODE=remote`
- `DICTIONARY_SERVICE_BASE_URL=http://127.0.0.1:8011`
- `DICTIONARY_SERVICE_MANAGED=true`

The backend auto-starts the dictionary service only for loopback targets.

### Desktop

- Packaged desktop starts dictionary sidecar before backend sidecar.
- Desktop injects remote dictionary env into the backend sidecar.
- Desktop readiness probes should target `/readyz`.
- Desktop dev can keep the dictionary sidecar off because the external backend auto-manages local dictionary startup.

### Production

- `deploy/docker-compose.yml` models `dictionary-service` as a sibling container to `app`.
- Production app containers must keep `DICTIONARY_SERVICE_MANAGED=false`.
- Production app containers talk to the dictionary service over internal networking.
- Production health checks should use `/readyz` as the primary probe.

## Parser Contracts

### Collins

- Parser: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/parsers/collins.py`
- Schemas: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/schemas/collins.py`
- API: `GET /api/dictionary/collins/{word}`

### LDOCE

- Parser: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/parsers/ldoce.py`
- Schemas: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/schemas/ldoce.py`
- API: `GET /api/dictionary/ldoce/{word}`

### Ownership rule

- Parsing contracts and payload schemas belong to the shared `lumoralingo_dictionary` package.
- App code should consume the shared package instead of reintroducing app-local parser or schema shims.

## Related Playbooks

- Runtime and architecture: `docs/playbooks/dictionary-runtime.md`
- Parser tests and benchmarks: `docs/playbooks/dictionary-maintenance.md`
