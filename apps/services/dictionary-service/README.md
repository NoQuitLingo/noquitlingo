# Dictionary Service

Standalone dictionary microservice for Collins and LDOCE structured lookups.

## Ownership Boundary

- The shared publishable unit is `lumoralingo-dictionary` under `packages/python/lumoralingo_dictionary/`.
- The package now uses a standard `src/lumoralingo_dictionary/` layout.
- The package owns the canonical dictionary contracts, schemas, parsers, and default local runtime implementation.
- `apps/services/dictionary-service/` remains an in-repo runtime application that depends on that package; it is not the publishable unit.

## Run Locally

Run from the repository root. The root `pyproject.toml` now installs the shared package dependency `lumoralingo-dictionary` from `packages/python/lumoralingo_dictionary`.

```bash
uv run uvicorn dictionary_service.main:app --app-dir apps/services/dictionary-service --host 127.0.0.1 --port 8011
```

## Environment Variables

```env
DICTIONARY_BASE_DIR=resources/dictionaries
DICTIONARY_SERVICE_API_KEY=
HOST=127.0.0.1
PORT=8011
```

## Main Backend Remote Mode

```env
DICTIONARY_QUERY_MODE=remote
DICTIONARY_SERVICE_BASE_URL=http://127.0.0.1:8011
DICTIONARY_SERVICE_API_KEY=
```

## Managed Dev Startup

The main backend now defaults to managed remote dictionary mode in local development:

```env
DICTIONARY_QUERY_MODE=remote
DICTIONARY_SERVICE_BASE_URL=http://127.0.0.1:8011
DICTIONARY_SERVICE_MANAGED=true
```

On startup the backend probes the dictionary readiness endpoint first. If the target is local loopback and the service is not running yet, the backend starts it automatically and stops it on backend shutdown.

For production-style deployment, keep `DICTIONARY_SERVICE_MANAGED=false` and run this service as a separate process or container.

## Endpoints

- `GET /livez`
- `GET /readyz`
- `GET /healthz` (compatibility alias for `readyz`)
- `GET /api/dictionary/collins/{word}`
- `GET /api/dictionary/ldoce/{word}`

Probe contract:

- `livez`: process is running
- `readyz`: dictionary backend is loaded enough to serve lookups

Both dictionary endpoints support `include_raw_html=true` and optional `X-Dictionary-Service-Key`.

## Backend Client Contract

- Remote calls go through `app/services/dictionary/remote_query_service.py`.
- Backend composition goes through `app/services/dictionary/query_service.py`, but the canonical query contract lives in `lumoralingo_dictionary.contracts`.
- Successful requests preserve the existing structured Collins/LDOCE response schemas.
- Upstream HTTP failures are wrapped as `DictionaryServiceClientError`, so backend callers get a dictionary-service-specific failure instead of a raw `httpx` exception.
