# Dictionary Service

Standalone dictionary microservice for source-driven structured lookups.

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
DICTIONARY_SERVICE_PROFILE=default
DICTIONARY_BASE_DIR=resources/dictionaries
DICTIONARY_ARTIFACTS_DIR=dictionary-artifacts
DICTIONARY_PUBLIC_SOURCE_IDS=free_ecdict,free_wiktextract_en
DICTIONARY_SERVICE_API_KEY=
DICTIONARY_QUERY_TIMEOUT_SECONDS=10.0
DICTIONARY_CACHE_MAX_SIZE=500
DICTIONARY_SOURCE_CONCURRENCY_LIMIT=0
DICTIONARY_SOURCE_CONCURRENCY_LIMITS=
DICTIONARY_COLLINS_SOURCE_ID=
DICTIONARY_LDOCE_SOURCE_ID=
DICTIONARY_WARMUP_WORDS=
DICTIONARY_WARMUP_SOURCE_IDS=
DICTIONARY_WARMUP_CONCURRENCY=8
DICTIONARY_RATE_LIMIT_ENABLED=false
DICTIONARY_RATE_LIMIT_REQUESTS_PER_MINUTE=0
DICTIONARY_RATE_LIMIT_WINDOW_SECONDS=60.0
DICTIONARY_RATE_LIMIT_TRUST_PROXY_HEADERS=false
DICTIONARY_RATE_LIMIT_EXCLUDED_PATHS=/livez,/readyz,/healthz
DICTIONARY_LOCAL_IMPORT_ENABLED=false
DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS=
DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT=tmp/dictionary-local-import-artifacts
DICTIONARY_LOCAL_IMPORT_WORK_DIR=tmp/dictionary-local-imports
DICTIONARY_LOCAL_IMPORT_MAX_CONCURRENT_JOBS=1
HOST=127.0.0.1
PORT=8011
```

Rate limiting is disabled by default. For public deployments, enable it as a
baseline per-instance protection and pair it with edge or gateway rate limiting
for a global multi-instance boundary. Only set
`DICTIONARY_RATE_LIMIT_TRUST_PROXY_HEADERS=true` behind a trusted proxy that
overwrites `X-Forwarded-For` / `X-Real-IP`.

Set `DICTIONARY_SERVICE_PROFILE=public-free` for the public free dictionary
service. In that profile `/readyz` validates the artifact source registry. It requires configured
`DICTIONARY_PUBLIC_SOURCE_IDS` to be present, ready, `kind=free`, `entry`
capable, not `html` capable, and redistributable. It also reports `not_ready` if
local import is enabled.

In the default profile, the primary runtime path is source-driven:
`/api/dictionary/sources/{source_id}/lookup/{word}` or
`/api/dictionary/sources/lookup/{word}` with optional repeated `source_id`
query parameters. `/api/dictionary/collins/{word}` and
`/api/dictionary/ldoce/{word}` are compatibility endpoints only; configure
`DICTIONARY_COLLINS_SOURCE_ID` and `DICTIONARY_LDOCE_SOURCE_ID` only when those
legacy endpoints must return a named source. Compile old Collins/LDOCE SQLite
dictionaries into lean runtime `entry` artifacts first; do not mount raw legacy
DBs as the request-time runtime.

## Public Free Docker Deployment

Build and audit the public artifact root before starting the service:

```bash
uv run python scripts/audit_public_dictionary_release.py --artifact-root dictionary-artifacts/public-free --output-json tmp/public-dictionary-release-audit.json
```

Then run the standalone public-free compose template:

```bash
cp deploy/.env.dictionary-public-free.example deploy/.env.dictionary-public-free
docker compose --env-file deploy/.env.dictionary-public-free -f deploy/docker-compose.dictionary-public-free.yml up -d --build
curl http://127.0.0.1:8011/readyz
```

The template mounts only the audited `PUBLIC_DICTIONARY_ARTIFACTS_HOST_DIR`
read-only at `/app/dictionary-artifacts/public-free`. It deliberately does not
mount `resources/dictionaries`, disables local import, enables the
`public-free` readiness gate, and binds to `127.0.0.1` by default so a reviewed
reverse proxy or gateway can provide public ingress and global rate limiting.

`DICTIONARY_SOURCE_CONCURRENCY_LIMIT` is also disabled by default. Set it to a
positive integer to cap concurrent uncached artifact operations independently
per source. Use `DICTIONARY_SOURCE_CONCURRENCY_LIMITS` for source-specific
overrides, for example `free_ecdict=64,free_wiktextract_en=32`.

Set `DICTIONARY_WARMUP_WORDS` to a comma-separated hot-word list to preload the
artifact response cache on startup. `DICTIONARY_WARMUP_SOURCE_IDS` can narrow the
warmup to selected sources; otherwise every ready `entry` source is warmed.
Warmup keeps source lookups separate and does not add an aggregate query path.

Local dictionary import APIs are disabled by default. For a local/self-hosted
service, set `DICTIONARY_LOCAL_IMPORT_ENABLED=true` and configure
`DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS` to the explicit dictionary roots the
service may scan. Explicit API request roots must stay inside those allowed
roots. Import jobs run in-process, write plan/compile reports under
`DICTIONARY_LOCAL_IMPORT_WORK_DIR`, persist `job.json`, and write generic import
artifacts under `DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT`. Keep that output root as a
temporary staging directory unless the import path is using a source-specific
parser plus runtime export that produces structured `entry` artifacts. The
registered `DICTIONARY_ARTIFACTS_DIR` should contain only lean runtime artifacts.
Completed job status can be listed after service restart; queued/running/
cancelling jobs recovered from disk are marked failed with an interrupted error.
Job cancellation is best effort: queued jobs are cancelled immediately, while
running jobs stop at the next compiler progress checkpoint. Retrying a terminal
job creates a new job with `retry_of_job_id` set to the original job.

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
- `GET /api/dictionary/sources`
- `GET /api/dictionary/sources/lookup/{word}`
- `GET /api/dictionary/sources/{source_id}`
- `GET /api/dictionary/sources/{source_id}/lookup/{word}`
- `GET /api/dictionary/sources/{source_id}/html/{word}` for local/custom sources only
- `GET /api/dictionary/sources/{source_id}/assets/{resource_path}` for local/custom sources only
- `GET /api/dictionary/local-imports/capabilities`
- `POST /api/dictionary/local-imports/plan` for enabled local/self-hosted services only
- `POST /api/dictionary/local-imports/jobs` for enabled local/self-hosted services only
- `GET /api/dictionary/local-imports/jobs`
- `GET /api/dictionary/local-imports/jobs/{job_id}`
- `POST /api/dictionary/local-imports/jobs/{job_id}/cancel`
- `POST /api/dictionary/local-imports/jobs/{job_id}/retry`

Probe contract:

- `livez`: process is running
- `readyz`: active runtime profile is loaded enough to serve lookups; in
  `public-free` profile this validates the public artifact registry and
  entry-only public-source contract

The source-registry endpoints return structured normalized entry payloads.
The Collins/LDOCE compatibility endpoints return structured legacy response
schemas only when compatibility source ids are configured. Local HTML is
available through source-specific `/html/{word}` endpoints for local/custom
HTML-capable sources. All dictionary API endpoints support optional
`X-Dictionary-Service-Key` when
`DICTIONARY_SERVICE_API_KEY` is configured.

Local import capability should be checked through
`GET /api/dictionary/local-imports/capabilities` before showing scan/build UI.
The response describes server-side import only. Desktop local mode can pair that
capability with its loopback runtime info to show a local directory picker. Web,
mobile, and Desktop connected to a remote backend should either show no import
controls or make clear that any entered paths must exist on the dictionary
service host.

## Backend Client Contract

- Remote calls go through `app/services/dictionary/remote_query_service.py`.
- Backend composition goes through `app/services/dictionary/query_service.py`, but the canonical query contract lives in `lumoralingo_dictionary.contracts`.
- Source-registry requests return normalized dictionary entry payloads; legacy
  Collins/LDOCE routes preserve their existing response schemas when configured.
- Upstream HTTP failures are wrapped as `DictionaryServiceClientError`, so backend callers get a dictionary-service-specific failure instead of a raw `httpx` exception.
