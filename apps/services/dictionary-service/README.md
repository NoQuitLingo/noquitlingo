# Dictionary Service

Standalone dictionary microservice for Collins and LDOCE structured lookups.

## Run Locally

Run from the repository root so the shared dictionary package remains importable:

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

On startup the backend probes the dictionary health endpoint first. If the target is local loopback and the service is not running yet, the backend starts it automatically and stops it on backend shutdown.

For production-style deployment, keep `DICTIONARY_SERVICE_MANAGED=false` and run this service as a separate process or container.

## Endpoints

- `GET /healthz`
- `GET /api/dictionary/collins/{word}`
- `GET /api/dictionary/ldoce/{word}`

Both dictionary endpoints support `include_raw_html=true` and optional `X-Dictionary-Service-Key`.
