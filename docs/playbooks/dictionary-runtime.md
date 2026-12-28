---
name: Dictionary Runtime
description: Use when changing dictionary loading, query routing, asset serving, parser ownership, or local/desktop/production dictionary service runtime configuration.
---

# Dictionary Runtime

Use this playbook when working on dictionary architecture, runtime wiring, or deployment behavior.

## Scope

This project supports multiple structured dictionary sources compiled into
runtime artifacts. Collins COBUILD and Longman LDOCE6++ are parser/source
families used at compile time, not hard-coded runtime owners.

For the strict `entry.v2` protocol, independently usable language packages,
WordNet/OpenGloss conversion, and isolated progressive rebuilds, use
[Dictionary Entry v2 Builds](dictionary-entry-v2-builds.md).

## Source Of Truth

- Runtime dictionary lookup is artifact-first. Compiled dictionary artifacts live under `DICTIONARY_ARTIFACTS_DIR` and are loaded through source manifests plus read-only SQLite artifacts.
- Raw MDX/MDD files and legacy SQLite HTML DBs under `resources/dictionaries/` are compile-time inputs only. Install `dictionary-build` only in a dedicated build environment; runtime startup ignores raw MDX/MDD files and never scans or parses them for requests, and local-import jobs return `503` when that build extra is absent.
- Legacy Collins/LDOCE SQLite HTML DBs should be compiled into structured artifact DBs with `scripts/compile_legacy_sqlite_structured_artifact.py`; use `scripts/compile_legacy_sqlite_html_artifact.py` only for generic local HTML preservation when no source-specific parser exists.
- Shared dictionary contracts, schemas, and parsers live under `packages/python/noquitlingo_dictionary/`.
- The shared package is installed as `noquitlingo-dictionary` and imported in code as `noquitlingo_dictionary`.

## Linked device originals (client-only path)

Linked local dictionaries are enabled by default on Android, iOS 18.4+ with the
native adapter, and non-MAS Desktop;
they do not change the server artifact-first contracts above. Availability is a
product default, not release qualification: catalogs remain `qualified: false`. See the
[active plan](../plans/linked-local-dictionaries.md) and
[continuation evidence](../plans/2026-10-09-linked-local-dictionaries-continuation.md).

- Native hosts under `apps/desktop/src/main/localDictionaries/` and
  `apps/mobile/modules/local-dictionaries/` own read-only folder grants, private
  catalogs, bounded upstream indexes and original-file resource access.
- `@noquitlingo/shared/local-dictionaries/*` owns client contracts and independent
  progressive lookup composition. Android's native viewer reads original HTML
  directly; it does not use the prepared/sanitized-document bridge.
- Mobile folder linking configures ordinary dictionary resources automatically.
  A completely scanned subtree containing one MDX supplies that dictionary's
  companion folder; mixed folders use unambiguous same-stem files and numbered
  MDD parts. Ambiguous/shared resources remain adjustable through Review resources.
  Refresh recomputes automatic choices but preserves explicit saved assignments,
  including an empty selection. Partial scans must not broaden resource access.
  This is normal scan behavior, not an upgrade migration or an account-synced grant.
  After a complete scan, Desktop preselects only unambiguous same-stem CSS and
  complete MDD sets in Review resources. Save is still required to grant
  access. Partial scans offer no defaults, and explicit assignments, including
  an empty choice, always take precedence.
- Device settings use only the native capability, not server import capability,
  backend locality, tokens or synced preferences. Never upload device IDs,
  locators, definitions or resource bytes. Unlink retains all original files.
- Desktop rebuild retries a changed MDX once under its original folder grant.
  Verify the folder identity again before accepting the new file. A missing or
  replaced folder requires an explicit reconnect; refresh cannot renew a grant.
- Local dictionaries are additive: enabled device sources and selected online
  sources are queried independently, with no dictionary-mode switch or online
  consent dialog or catalog-wide lookup policy. Upgrades and catalog refreshes
  preserve each source's enabled/disabled choice and ordering. Device capability,
  missing files, and temporary source availability must not rewrite saved account
  selections or enable a disabled local source. Unset online selection uses normal
  defaults; explicit `[]` disables online dictionaries.
  A pending/failed device catalog must not block selected online sources.
  Mobile Settings counts enabled, ready device installations and selected,
  ready online entry sources separately. It omits the combined summary until
  both catalogs have settled and a supported device catalog has been read.
- Only one source-scoped viewer may be mounted. Close/source/account/background
  retirement cancels owned work and disposes the viewer/audio; reservations remain
  owned until running reads finish. Theme changes do not reread records.
  Publisher content remains isolated from app APIs and account credentials;
  adding a device source does not disable the app's history, AI or pronunciation.
- In the in-app Mobile viewer, a native-admitted cross-reference tap opens the
  destination in the same linked source without confirmation. It changes the
  displayed dictionary entry, not the outer lookup or reading context. It never
  requests online definitions, AI, or a learning write. A missing destination
  keeps the current entry visible and uses a notice. In-document anchors and
  source-local audio keep their separate native paths.
- Android lookups use two workers with JNI outside the catalog lock. Visible page
  reads have a separate bounded queue. Verify the MDX and consumed resources before
  and after I/O; full companion validation belongs to scan/enable/rebuild, not every
  tap. Reconcile source identity/revision/enabled state before publishing a result.
- Node/JVM/fast gates are not packaged Electron or physical WebView acceptance.
  Default availability does not close the outstanding qualification gates.
- Android prebuild defaults `extra.linkedDictionariesEnabled` to true; set
  `NOQUITLINGO_LINKED_DICTIONARIES_ENABLED=0` to opt out, or explicitly pass
  `-PnoQuitLingoLinkedDictionaries=false` to Gradle. Acceptance identity selectors
  remain independent of capability availability.
- Treat host-discovered MDX/MDD filenames as relative filesystem paths inside the linked folder. Do not parse them as URLs; keep the stricter logical-resource checks for keys inside archives.
- Desktop defaults both existing `NOQUITLINGO_LINKED_DICTIONARIES_EXPERIMENTAL`
  and `NOQUITLINGO_DICTIONARY_RUNTIME_EXPERIMENTAL` gates on when unset. Set
  either to `0` to disable its capability. MAS remains unsupported; presentation
  still requires the exact pinned Electron/Chromium engine. Main-process admission
  supplies trusted preload arguments; preload itself remains fail-closed.
- The current [viewer plan](../plans/linked-dictionary-compatibility-runtime.md)
  replaces dictionary-specific static repairs with original publisher content in
  a normal Android WebView and the existing Desktop host. Keep resource admission,
  app isolation and bounded page disposal; publisher code has no app bridge.
  Android explicitly does not promise all-channel network denial. Dictionary
  source selection is not a socket firewall. Its content surface stays light
  in dark app chrome to preserve contrast with publisher light panels; full publisher
  dark conversion is not implemented.
- iOS integration requires iOS 18.4+ (the public API to deny publisher file-upload
  panels) and uses its own native adapter: open-in-place Files folders,
  security-scoped bookmarks, coordinated read-only descriptors into the shared Rust
  reader, and a nonpersistent WKWebView with page-scoped custom-scheme resources.
  Never expose a selected directory through `loadFileURL` or add a publisher-to-app
  message handler. Retirement cancels delivery immediately but retains read/access
  leases until physical completion. Device/provider qualification remains separate
  from simulator/build evidence; a bookmark is not proof of offline residency.
- In Android Share Lookup, a failed dictionary read offers retry through the
  icon-free notice, not a second button in the results. The notice is retired
  when the query changes or retry starts. Search can still resubmit the term.
- The iOS Share Lookup dictionary view leaves source errors readable without a
  separate retry button. The existing Search button resubmits the term.

## Ownership Boundaries

Keep the dictionary API route thin: delegate resource discovery and parsed
lookups to the owning services below rather than reproducing their logic.

### Resource lifecycle

- `app/services/dictionary/resource_service.py` owns dictionary asset/resource discovery.
- It also owns startup/shutdown lifecycle for `/dict-assets` and `/dict/resource`.

### Structured queries

- Source-driven parsed lookups must go through `app/services/dictionary/query_service.py`.
- The primary runtime path is `dictionary_query_service.lookup_source(source_id, word)` or `lookup_sources(word, source_ids)`.
- Do not reintroduce the old HTML parsing hot path or HTML aggregation lookup path.

### Compiled source registry

- Source-registry lookups must go through `app/services/dictionary/source_registry_service.py`.
- Artifact manifest, entry payload schemas, registry loading, and read-only artifact lookup belong in `packages/python/noquitlingo_dictionary/src/noquitlingo_dictionary/artifacts/`.
- Runtime artifact lookup reads precomputed `materialized_entries.payload_json`; it must not parse raw HTML or raw JSON on the request hot path.
- Old Collins/LDOCE `.db` files are not part of the request path. Compile them into standard source artifacts first.
- Compilers should write `payload_json` through `noquitlingo_dictionary.artifacts.dump_entry_payload_json` so empty default content lists/dicts/null fields are pruned before storage. Opaque `metadata` values, including empty objects and nulls, are preserved. Model-oriented readers validate the compact JSON back into the standard `DictionaryEntry` schema and restore default empty fields.
- Wiktextract public artifacts use a sense-first compact payload policy. Since `compiler_version=wiktextract.v3`, sense definitions/examples remain nested on `senses`, duplicate top-level definitions/examples are omitted, sense-level related terms are not copied to top level, record-level related terms that already appear on a sense are omitted from top level, raw Wiktextract categories are counted in coverage/metadata instead of materialized as public tags, and Wiktextract relation/link metadata such as meronyms, `form_of`, `alt_of`, and example offsets is preserved in structured fields.
- The standalone dictionary-service source lookup endpoint uses `DictionarySourceRegistry.lookup_response_json_bytes` for artifact-backed entry lookups, so public-service hot-path responses reuse precomputed `payload_json` bytes instead of parsing and rebuilding the `entry` model per request.
- Local/custom HTML-capable artifacts store raw local HTML in `materialized_html_entries` and are read through `DictionaryArtifactReader.lookup_html`; this is a local capability, not the public free-service API contract.
- Public/free sources expose structured `entry` capability only. HTML capability is local/custom-only and must not become the public service contract.
- Parser validation may write temporary full/audit artifacts under `tmp/` or a
  clearly named build-audit directory. The registered `DICTIONARY_ARTIFACTS_DIR`
  should contain lean runtime artifacts only: keep `entry`, lookup indexes, and
  needed `assets`; remove raw HTML, coverage metadata, and semantic supplements
  after validation has passed.
- Artifact validation must close the resource loop before promotion: every local
  `payload_json` resource reference exposed through `api_url`, `original_path`,
  or resource-like `href` must exist in the artifact `resources.path` table.
  Public audio may instead pair an external HTTP(S) `api_url` with an upstream
  filename in `original_path`; that filename is provenance, not a bundled asset.
  Absolute dictionary asset API URLs remain local references. Local integrity
  validation does not prove external audio availability or offline playback.
  Validation must resolve source files through the runtime registry, including
  nested public bundles; a missing registered database fails the integrity gate
  rather than silently passing as a skipped source.
  Use `scripts/validate_dictionary_artifact.py --resource-integrity-scope all
--fail-on-resource-integrity` after runtime export and before uploading
  artifacts to production.

### Removed aggregate route

- `POST /api/dictionary/lookup` is not exposed in the current runtime.
- Do not reintroduce the old HTML aggregation lookup path without an explicit migration plan and tests that preserve split per-source lookup behavior.

## Asset Serving Contract

- Dictionary HTML rewriting uses absolute proxy paths like `/dict-assets/{subdir}/...` for CSS and JS.
- Binary assets such as images and audio are served via `/dict-assets/{path}`.
- Asset resolution reads compiled SQLite artifact resources only; it never falls back to a raw MDD cache.
- Do not use a frontend `<base>` tag for dictionary content.

## Runtime Modes

`DICTIONARY_QUERY_MODE` selects runtime behavior:

- `local`: query dictionaries directly in-process.
- `remote`: query the standalone dictionary service via `DICTIONARY_SERVICE_BASE_URL`.

The normalized source-registry response schemas must remain stable across both modes.

## Concurrency Rule

- Artifact SQLite readers use short-lived SQLite URI `mode=ro` connections and
  per-source cache/inflight control. Resolve and URI-escape the database path
  before appending options. `PRAGMA query_only` alone is insufficient: the
  default connection can create an empty file before that pragma runs.
- Do not use one long-lived shared query connection per dictionary DB.
- Keep source lookups separate; do not merge source requests into one aggregate query path.

## Standalone Dictionary Service

The deployable service lives under `apps/services/dictionary-service/`.

### Health endpoints

- `GET /livez`
- `GET /readyz`
- `GET /healthz` for compatibility

### Query endpoints

- `GET /api/dictionary/sources`
- `GET /api/dictionary/sources/lookup/{word}` with optional repeated `source_id` query parameters
- `GET /api/dictionary/sources/{source_id}`
- `GET /api/dictionary/sources/{source_id}/lookup/{word}`
- `GET /api/dictionary/sources/{source_id}/html/{word}` for local/custom sources with `html` capability only
- `GET /api/dictionary/sources/{source_id}/assets/{resource_path}` for local/custom sources with `html` capability only
- `GET /api/dictionary/local-imports/capabilities`
- `POST /api/dictionary/local-imports/plan` for enabled local/self-hosted services only
- `POST /api/dictionary/local-imports/jobs` for enabled local/self-hosted services only
- `GET /api/dictionary/local-imports/jobs`
- `GET /api/dictionary/local-imports/jobs/{job_id}`
- `POST /api/dictionary/local-imports/jobs/{job_id}/cancel`
- `POST /api/dictionary/local-imports/jobs/{job_id}/retry`

Supported options:

- optional `X-Dictionary-Service-Key`
- optional runtime profile via `DICTIONARY_SERVICE_PROFILE=default|public-free`
- optional in-process rate limiting via `DICTIONARY_RATE_LIMIT_ENABLED=true`
- optional per-source artifact concurrency limits via `DICTIONARY_SOURCE_CONCURRENCY_LIMIT` and `DICTIONARY_SOURCE_CONCURRENCY_LIMITS`
- optional startup hot-word cache warmup via `DICTIONARY_WARMUP_WORDS`
- optional local import API via `DICTIONARY_LOCAL_IMPORT_ENABLED=true`

HTML lookup is deliberately local/custom only. A source must have `kind=local`
or `kind=custom` and include `html` in its manifest capabilities before
`/html/{word}` can return content. Artifact-backed asset lookup is also
local/custom only, but it may be enabled by either `html` or `assets`
capability so lean runtime artifacts can serve referenced audio/image resources
without retaining raw HTML. Public/free sources must return 404 for HTML routes
even if a malformed manifest advertises `html`.

Artifact-backed asset paths are relative POSIX-style paths stored in the artifact `resources` table. Runtime rejects empty paths, traversal segments, Windows drive-style paths, and NUL bytes before querying the read-only artifact.

## Dictionary Artifact Development Loop

Use these paths consistently during local dictionary work:

- Source dictionaries: a local/private dictionary source root, referenced in
  examples as `<DICTIONARY_SOURCE_ROOT>`
- Temporary build/audit output: `tmp/`
- Registered runtime artifacts: `dictionary-artifacts/`

The safe loop is source input -> full/audit artifact under `tmp/` -> validation
and benchmark gates -> lean runtime export under `tmp/` -> promote into
`dictionary-artifacts/` -> upload/restart production. Do not skip the final
artifact validation because it catches export and resource-copy failures that
source-level parser tests cannot see.

Minimum full/audit artifact gate before runtime export:

```powershell
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/dictionary-build-audit --source all --word-profile smoke --resource-integrity-scope all --fail-on-coverage --fail-on-completeness --fail-on-resource-integrity --output-json tmp/dictionary-build-audit-validation.json
uv run python scripts/benchmark_dictionary_artifacts.py --artifact-dir tmp/dictionary-build-audit --source all --word-profile smoke --output-json tmp/dictionary-build-audit-benchmark.json --fail-on-corpus-diversity
```

Minimum upload gate for the lean runtime root. Do not require coverage or
completeness here because runtime export intentionally removes coverage metadata
and raw HTML:

```powershell
uv run python scripts/validate_dictionary_artifact.py --artifact-dir dictionary-artifacts --source all --word-profile smoke --resource-integrity-scope all --fail-on-resource-integrity --output-json tmp/dictionary-runtime-validation.json
```

For a single source before promotion, point validation at the staging root:

```powershell
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/dictionary-runtime-export --source local_collins --word sodium --word compilation --resource-integrity-scope all --fail-on-resource-integrity --output-json tmp/local-collins-runtime-validation.json
```

Local import endpoints are disabled by default and should stay disabled in public
free-service deployments. When enabled for local/self-hosted use,
`DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS` is the scan allowlist; explicit request
roots must stay under one of those configured roots. Import jobs run in-process,
write per-job `plan.json` and `compile-report.json` under
`DICTIONARY_LOCAL_IMPORT_WORK_DIR`, write import artifacts under
`DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT`, and persist `job.json`. The default output
root is temporary staging. Do not point local import output at the registered
`DICTIONARY_ARTIFACTS_DIR` unless the import path uses a source-specific parser
and runtime export that produces lean structured `entry` artifacts. Generic
MDX/HTML imports are parser-development inputs, not production query artifacts.
Completed job status can be listed after a service restart. Jobs that were still
`queued`, `running`, or `cancelling` when the process stopped are recovered as
`failed` with an interrupted error. Job cancellation is best effort: queued jobs
are cancelled immediately, while running jobs stop at the next compiler progress
checkpoint. Retrying a terminal job creates a new job with `retry_of_job_id`
pointing at the original request. Multi-process import workers are still a
later-phase production feature.

`GET /api/dictionary/local-imports/capabilities` is the authoritative UI gate
for import/build controls. It reports server-side capability only: enabled
state, runtime profile, reason code, allowed roots, root availability, output
and work directory writability, and job concurrency. Web and mobile clients
must not infer local import support from platform alone. Desktop local mode may
show a local folder picker only when both the backend and dictionary service are
loopback/local and the capability response is available. Desktop connected to a
remote backend should behave like Web unless that backend reports a self-hosted
server-side import setup; in that case paths entered by the user are server
paths, not local computer paths. Mobile exposes registered runtime-source
enablement only and should direct custom dictionary builds to Desktop local mode
or a self-hosted server.

## Environment And Runtime Profiles

### Local development

Default backend-local development contract:

- `DICTIONARY_QUERY_MODE=remote`
- `DICTIONARY_SERVICE_BASE_URL=http://127.0.0.1:8011`
- `DICTIONARY_SERVICE_MANAGED=true`
- `DICTIONARY_ARTIFACTS_DIR=dictionary-artifacts` for lean runtime source-registry artifacts

The backend auto-starts the dictionary service only for loopback targets.

### Desktop

- Packaged desktop starts dictionary sidecar before backend sidecar.
- Desktop injects remote dictionary env into the backend sidecar.
- Desktop readiness probes should target `/readyz`.
- The Desktop dictionary launcher disables HTTP access logs because lookup URLs
  contain selected text and Electron retains child output. Startup and error
  diagnostics remain enabled.
- Desktop dev can keep the dictionary sidecar off because the external backend auto-manages local dictionary startup.

### Production

- The source-free Self-host runtime is `deploy/self-host/compose.yml`. It sets
  `DICTIONARY_SERVICE_PROFILE=self-host`, disables raw local import, requires a
  complete root `registry.json` for any non-empty artifact directory, and mounts
  `${DICTIONARY_ARTIFACTS_PATH:-./data/dictionary-artifacts}` read-only.
- Self-host dictionary readiness is intentionally non-blocking: empty artifacts
  report `dictionary_state=unconfigured`, invalid artifacts report
  `dictionary_state=invalid`, and both keep `/readyz` at HTTP 200. The main App
  must remain usable if dictionary-service is unavailable. UI surfaces all
  non-ready states with the shared unavailable copy while logs/API metadata keep
  the diagnostic distinction.
- Production app containers must keep `DICTIONARY_SERVICE_MANAGED=false`.
- Production app containers talk to the dictionary service over internal networking.
- Production health checks should use `/readyz` as the primary probe.
- Public free deployments should set `DICTIONARY_SERVICE_PROFILE=public-free`,
  `DICTIONARY_ARTIFACTS_DIR` to the audited public artifact root, and
  `DICTIONARY_PUBLIC_SOURCE_IDS` to the expected comma-separated free sources.
  In this profile `/readyz` validates source-registry readiness. It requires every configured
  public source to be `ready`, `kind=free`, `entry` capable, not `html` capable,
  and redistributable; it also reports `not_ready` if local import is enabled.
- `deploy/docker-compose.dictionary-public-free.yml` is the standalone
  public-free dictionary-service template. Use it only with an artifact root
  that has passed `scripts/audit_public_dictionary_release.py`. The template
  mounts that root read-only, sets `DICTIONARY_BASE_DIR=/app/empty-dictionaries`,
  disables local import, does not mount `resources/dictionaries`, probes
  `/readyz`, and binds to `127.0.0.1` by default so public ingress can sit in
  front of the service.
- Public dictionary-service deployments should enable `DICTIONARY_RATE_LIMIT_ENABLED=true` with reviewed `DICTIONARY_RATE_LIMIT_REQUESTS_PER_MINUTE` and `DICTIONARY_RATE_LIMIT_WINDOW_SECONDS` values. `/livez`, `/readyz`, and `/healthz` are excluded by default through `DICTIONARY_RATE_LIMIT_EXCLUDED_PATHS`.
- `DICTIONARY_RATE_LIMIT_TRUST_PROXY_HEADERS=true` should be used only behind a trusted proxy that overwrites `X-Forwarded-For`/`X-Real-IP`; otherwise clients can spoof their rate-limit identity.
- The built-in limiter is in-process and per-instance. Multi-instance public deployments still need edge or gateway rate limiting for a global abuse-control boundary.
- `DICTIONARY_SOURCE_CONCURRENCY_LIMIT` caps concurrent uncached artifact operations independently per source. `DICTIONARY_SOURCE_CONCURRENCY_LIMITS` accepts comma-separated `source_id=limit` overrides, such as `free_ecdict=64,free_wiktextract_en=32`. This is a runtime pressure-control mechanism, not an abuse-control boundary.
- `DICTIONARY_WARMUP_WORDS` preloads artifact response bytes into the in-process cache at startup. `DICTIONARY_WARMUP_SOURCE_IDS` can narrow warmup to reviewed public sources, and `DICTIONARY_WARMUP_CONCURRENCY` limits warmup fan-out. Warmup runs per source and keeps the split-source lookup model.

## Parser Contracts

### Collins

- Parser: `packages/python/noquitlingo_dictionary/src/noquitlingo_dictionary/parsers/collins.py`
- Schemas: `packages/python/noquitlingo_dictionary/src/noquitlingo_dictionary/schemas/collins.py`
- Runtime API: use source-registry endpoints with the compiled Collins source id.

### LDOCE

- Parser: `packages/python/noquitlingo_dictionary/src/noquitlingo_dictionary/parsers/ldoce.py`
- Schemas: `packages/python/noquitlingo_dictionary/src/noquitlingo_dictionary/schemas/ldoce.py`
- Runtime API: use source-registry endpoints with the compiled LDOCE source id.

### Ownership rule

- Parsing contracts and payload schemas belong to the shared `noquitlingo_dictionary` package.
- App code should consume the shared package instead of reintroducing app-local parser or schema shims.

## Related Playbooks

- Runtime and architecture: `docs/playbooks/dictionary-runtime.md`
- Parser tests and benchmarks: `docs/playbooks/dictionary-maintenance.md`
