# Dictionary Service Public Runtime Design

## Goal

Design the next dictionary architecture so the dictionary runtime can be used in three modes:

1. LumoraLingo internal dictionary service.
2. A free public dictionary service deployed by us.
3. A local/self-hosted service where users configure their own dictionaries.

The design must preserve the current split-source lookup behavior. Clients should continue querying each source independently so a slow or unavailable source does not delay other sources.

## Review Decisions

- Public source IDs use URL/path-safe underscore identifiers, for example `free_ecdict` and `free_wiktextract_en`.
- Public deployment artifacts should not store raw Wiktextract JSON records. Keep only materialized product fields, source hashes, and coverage metadata so deployed data stays small.
- The first release should not split responses into `summary` and `full`. Each lookup should return one standard structured `entry` payload containing the product-required fields.
- Local/self-hosted dictionary support is in scope, including MDX/MDD.
- The public free service should not expose dictionary HTML. It should expose only structured responses needed by LumoraLingo and public clients.

## Current Baseline

The current production dictionary path uses SQLite dictionary files under `resources/dictionaries`.

- Built-in dictionary DBs are scanned at startup.
- `collins` and `ldoce` are detected from DB filenames.
- Runtime lookup reads dictionary HTML from SQLite.
- Known sources are parsed into structured response models.
- The main backend defaults to remote dictionary mode through `dictionary-service`.

Historical benchmark notes matter for this design:

- Raw SQLite HTML lookup is not the main bottleneck.
- Complex LDOCE parser work was the main cold-path bottleneck for words like `go`, `take`, `make`, `run`, and `work`.
- High concurrency should therefore avoid request-time parsing for hot and large entries.

## Target Shape

```text
source files
  -> compiler/importer
  -> dictionary artifacts
  -> read-only dictionary-service
  -> per-source API
  -> LumoraLingo / public clients / local users
```

Dictionary source files are not the runtime contract. The runtime contract is a compiled artifact.

## Deployment Profiles

### Public Free Service

The public service should only deploy dictionaries that are safe to publish.

Initial free sources:

- `C:\workspace\lumoralingo\dictionary-sources\Free Dictionaries\ecdict-sqlite-28\stardict.db`
- `C:\workspace\lumoralingo\dictionary-sources\Free Dictionaries\raw-wiktextract-data.jsonl\raw-wiktextract-data.jsonl`

Observed local sizes:

- ECDICT Stardict SQLite: about 851 MB.
- Wiktextract JSONL: about 23.6 GB.
- Local MDX/MDD dictionaries under `C:\workspace\lumoralingo\dictionary-sources` include several private test sources. Several MDD resource files are hundreds of MB to more than 1 GB, so local imports need progress reporting and should allow `--skip-resources` smoke runs.

The public service should not read these source files directly at query time. It should deploy compiled, read-only artifacts.

### Local User Service

The local service should let users configure dictionary roots such as:

```text
C:\workspace\lumoralingo\dictionary-sources
~/Dictionaries
/data/dictionaries
```

Supported source inputs should be phased in:

1. Already-normalized dictionary DB artifacts.
2. Stardict SQLite.
3. Wiktextract JSONL.
4. MDX/MDD pairs.

MDX and MDD should be treated as a pair:

- `MDX`: entry index and HTML/text content.
- `MDD`: binary resources such as audio, images, CSS, and JS.

The service should import them into an application-managed artifact directory before serving queries.

### LumoraLingo Client

LumoraLingo should treat dictionary-service as an external dependency. It should keep existing compatibility routes for `collins` and `ldoce`, but the long-term API should be source-registry based.

## Artifact Model

Compiled dictionary artifacts should be stored outside the source tree for local/user data and may be packaged or volume-mounted for public deployment.

Recommended layout:

```text
dictionary-artifacts/
  registry.json
  free_ecdict/
    dictionary.db
    manifest.json
  free_wiktextract_en/
    dictionary.db
    manifest.json
  custom_abc123/
    dictionary.db
    manifest.json
```

### Manifest

Each dictionary source needs a manifest.

```json
{
  "source_id": "free_ecdict",
  "display_name": "ECDICT",
  "kind": "free",
  "format": "stardict-sqlite",
  "artifact_version": 1,
  "source_hash": "...",
  "compiler_version": "...",
  "parser_version": "...",
  "entry_count": 1234567,
  "capabilities": ["entry"],
  "license": {
    "name": "...",
    "url": "...",
    "redistributable": true
  }
}
```

License metadata is required for public sources. Local user sources can mark `redistributable=false`.

### SQLite Artifact Tables

Use SQLite as the read-only artifact format. SQLite remains appropriate here because runtime lookup is exact, static, and read-heavy.

Minimum tables:

```sql
CREATE TABLE entries (
  id INTEGER PRIMARY KEY,
  word TEXT NOT NULL,
  word_lower TEXT NOT NULL,
  entry_key TEXT,
  redirect_to TEXT,
  source_record_hash TEXT NOT NULL,
  source_ref TEXT
);

CREATE INDEX idx_entries_word_lower ON entries(word_lower);

CREATE TABLE lookup_keys (
  key TEXT NOT NULL,
  key_lower TEXT NOT NULL,
  entry_id INTEGER NOT NULL,
  relation TEXT NOT NULL,
  FOREIGN KEY(entry_id) REFERENCES entries(id)
);

CREATE INDEX idx_lookup_keys_key_lower ON lookup_keys(key_lower);

CREATE TABLE resources (
  path TEXT NOT NULL PRIMARY KEY,
  media_type TEXT NOT NULL,
  content BLOB NOT NULL,
  content_hash TEXT NOT NULL
);

CREATE TABLE materialized_entries (
  entry_id INTEGER NOT NULL,
  payload_json BLOB NOT NULL,
  payload_size_bytes INTEGER NOT NULL,
  schema_version TEXT NOT NULL,
  compiler_version TEXT NOT NULL,
  source_record_hash TEXT NOT NULL,
  coverage_json TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(entry_id)
);

CREATE TABLE import_errors (
  id INTEGER PRIMARY KEY,
  word TEXT,
  source_ref TEXT,
  stage TEXT NOT NULL,
  message TEXT NOT NULL,
  detail_json TEXT,
  created_at TEXT NOT NULL
);
```

Materialized payload:

- `entry`: one standard structured response containing the product-required fields for lookup rendering and learning flows, such as headword, pronunciations, forms, senses, definitions, translations, examples, audio references, phrase/idiom data, related terms, and source-specific metadata where available.
- `html`: local/custom-only processed HTML response when a dictionary has no supported structured compiler yet.

For public free sources, only `entry` should be exposed. `html` is a local/custom compatibility payload and should not be part of the public free service contract.

If benchmark data later proves that large entries cause payload or network bottlenecks, add a compact/detail split as a separate iteration. Do not introduce that complexity in the first release.

## Compiler Pipeline

The compiler is the slow path. Query service startup and request handling must not do full dictionary extraction.

Pipeline stages:

1. Discover source files.
2. Identify source format.
3. Normalize entries into `entries` and `lookup_keys`.
4. Normalize resources into `resources`.
5. Materialize supported `entry` payloads.
6. Run integrity and coverage checks.
7. Write manifest and registry entry.
8. Atomically publish the artifact.

### ECDICT

ECDICT should compile from its Stardict SQLite source into the common artifact schema.

Expected output:

- `entry` payload should be materialized with all product-required ECDICT fields.

### Wiktextract JSONL

Wiktextract JSONL should be processed as a streaming import.

Do not load the full JSONL into memory. The current file is about 23.6 GB.

Expected output:

- Filter target language and useful entries during compile.
- Do not store raw JSON in runtime deployment artifacts.
- Store source record hashes and coverage metadata so compile output can be audited without deploying the 23.6 GB raw JSONL source.
- Materialize the standard `entry` payload directly from JSON fields.

The upstream Wiktextract project documents JSON Lines output and recommends line-by-line processing for large data.

### MDX/MDD

MDX/MDD support is in scope for local/self-hosted use. It should first compile to `html` capability, then add source-specific structured compilers when feasible.

Expected output:

- Entry lookup by normalized word.
- Processed HTML.
- Resource proxy support from MDD.
- No required structured parser for arbitrary MDX dictionaries.

Known MDX layouts can later add source-specific parsers.

## Runtime Query Design

Runtime query should be small and predictable:

```text
source_id + word
  -> registry source lookup
  -> lookup_keys/entries indexed read
  -> materialized_entries read
  -> direct structured JSON response
```

Fallback behavior:

1. If a materialized `entry` exists, return it directly.
2. If structured `entry` is missing but local HTML exists, public service should return structured-entry-not-available; local/self-hosted service may return HTML only when the client explicitly requests a local HTML-capable source.
3. Runtime parsing should be allowed only as a development/backfill fallback, not the public-service hot path.

## API Design

Keep existing compatibility endpoints:

```text
GET /api/dictionary/collins/{word}
GET /api/dictionary/ldoce/{word}
```

Add source-registry endpoints:

```text
GET /api/dictionary/sources
GET /api/dictionary/sources/{source_id}
GET /api/dictionary/sources/{source_id}/lookup/{word}
GET /api/dictionary/sources/{source_id}/html/{word}
GET /api/dictionary/sources/{source_id}/assets/{resource_path}
```

Do not add a mandatory aggregate lookup endpoint as the primary path. Clients can issue parallel per-source requests.

`/html/{word}` and `/assets/{resource_path}` are not part of the public free-service contract. They are allowed only when the source manifest has `kind=local` or `kind=custom` and includes `html` in `capabilities`. A public/free source must receive 404 for these routes even if a malformed manifest advertises `html`. Asset paths are artifact keys, not filesystem paths, and must reject traversal or drive-style input before lookup.

Recommended source response:

```json
{
  "items": [
    {
      "source_id": "free_ecdict",
      "display_name": "ECDICT",
      "kind": "free",
      "capabilities": ["entry"],
      "status": "ready",
      "entry_count": 1234567
    }
  ]
}
```

Recommended lookup response:

```json
{
  "source_id": "free_ecdict",
  "word": "run",
  "found": true,
  "entry": {},
  "artifact_version": 1,
  "source_record_hash": "..."
}
```

For high-performance public responses, the service may return pre-serialized JSON bytes directly instead of rebuilding Pydantic models per request.

## Concurrency And Performance

Primary performance principle:

Query time should not parse large dictionary HTML.

Runtime controls:

- Per-source concurrency limits.
- Per-source timeouts.
- L1 in-process response cache.
- Optional shared cache for public deployment.
- Hot-word warmup for common terms.
- Read-only SQLite opened with query-only mode.
- No network filesystem for hot SQLite reads in public deployment.

Horizontal scaling:

- Public service instances should be stateless.
- Dictionary artifacts should be mounted read-only.
- Each instance should read local or container-local artifact files.
- Load balancing can distribute source lookups across identical service instances.

## Benchmark Contract

Existing local benchmark work should be extended instead of replaced.

New benchmark dimensions:

1. Compiler throughput.
2. Artifact size.
3. Query p50/p95/p99 per source.
4. Payload size per source and high-frequency word.
5. Same-word concurrency.
6. Multi-word concurrency.
7. Multi-source parallel client simulation without server-side aggregation.
8. Coverage comparison between source record and materialized payload.

Coverage should be source-specific:

- ECDICT: field presence and generated `entry` payloads.
- Wiktextract: sense/gloss/sound/form/translation counts.
- MDX/MDD: local HTML/resource availability.
- Collins/LDOCE: existing structured field counts plus raw HTML comparison.

Reports should be written under `tmp/` and not committed by default.

## Security And Licensing

Public service:

- Only deploy redistributable sources.
- Keep source license metadata in manifests.
- Enable dictionary-service rate limiting before public release. The built-in limiter is in-process and per-instance, so production multi-instance deployments still need edge or gateway rate limiting for a global abuse-control boundary.

Local service:

- Never upload local dictionaries.
- Treat imported HTML as untrusted content.
- Sanitize or sandbox rendered dictionary HTML.
- Keep resource path handling strict and source-scoped.

## Phased Implementation

### Phase 1: Architecture Foundation

- Add source registry model.
- Define artifact manifest and SQLite schema.
- Implement artifact reader for already-normalized DBs.
- Add source-registry API.
- Keep existing Collins/LDOCE routes working.

Phase 1 implementation status:

- Added standard structured `entry` payload schemas under `lumoralingo_dictionary.schemas.entry`.
- Added artifact manifest/source API schemas under `lumoralingo_dictionary.schemas.artifact`.
- Added SQLite artifact DDL, read-only artifact reader, source registry loader, and coverage helpers under `lumoralingo_dictionary.artifacts`.
- Added `GET /api/dictionary/sources`, `GET /api/dictionary/sources/{source_id}`, and `GET /api/dictionary/sources/{source_id}/lookup/{word}` to both the standalone dictionary service and main backend.
- Main backend proxies these source-registry routes to dictionary-service in remote mode and uses local artifacts in local mode.
- Added artifact benchmark and validation scripts that write JSON reports under `tmp/`.
- Added fixture-based tests for manifest validation, source ID validation, registry loading, artifact lookup hit/miss/alias, source API routes, coverage summaries, and benchmark corpus diversity.

Still out of Phase 1:

- Full ECDICT compiler.
- MDX/MDD import pipeline.
- Public deployment rate limiting and abuse controls.

### Phase 2: Free Source Compilers

- Implement ECDICT compiler.
- Implement streaming Wiktextract compiler.
- Materialize standard `entry` payloads for public free sources.
- Add compiler benchmark and validation reports.

Phase 2 implementation status:

- Added ECDICT Stardict SQLite compiler for `free_ecdict`.
- ECDICT compiler materializes standard `entry` payloads, lookup aliases from `exchange`, per-entry coverage JSON, import errors, and source manifest metadata.
- Added `scripts/compile_ecdict_artifact.py`.
- Added streaming Wiktextract JSONL compiler for `free_wiktextract_en`.
- Wiktextract compiler filters English records, groups multiple POS records by headword, materializes senses, glosses, examples, forms, pronunciations, audio refs, configured translation languages, tags/topics, related terms, per-entry coverage JSON, import errors, and source manifest metadata.
- `wiktextract.v2` adds a compact sense-first payload policy for public artifacts: definitions/examples remain nested on senses, duplicate top-level definitions/examples are omitted, sense-level related terms are not copied to top-level `related_terms`, record-level related terms that already appear on a sense are omitted from the top level, and raw Wiktextract categories are counted in coverage/metadata instead of materialized as public tags.
- Added `scripts/compile_wiktextract_artifact.py`.
- Verified a real-source representative subset from `C:\workspace\lumoralingo\dictionary-sources\Free Dictionaries\raw-wiktextract-data.jsonl\raw-wiktextract-data.jsonl` into `tmp/wiktextract-artifacts`.
- Sample Wiktextract compile report: 8 entries from 321,328 scanned records, 0 import errors, 26.9 seconds, about 11,946 records/second.
- Sample Wiktextract validation report: `tmp/wiktextract-artifact-validation.json`; all sampled coverage metrics pass after comparing normalized/deduplicated materialized values and explicitly reporting unselected translation counts. The validation command now supports `--fail-on-coverage` so failed coverage can break local/CI gates instead of only writing a report.
- Sample Wiktextract benchmark report after compact payload serialization: `tmp/wiktextract-artifact-benchmark.json`; p50 0.05 ms, p95 9.99 ms, p99/max 31.94 ms, max payload 169,108 bytes, sample artifact size about 566 KB.
- ECDICT 50,000-row compact throughput estimate: 50,000 entries, 0 import errors, 8.4 seconds, about 5,941 rows/second.
- ECDICT 50,000-row artifact size improved from 86,007,808 bytes to 68,247,552 bytes after pruning empty default containers from materialized entry JSON. Average payload size improved from about 508 bytes to about 238 bytes, and max payload improved from 5,436 bytes to 3,156 bytes.
- Verified a real-source representative subset from `C:\workspace\lumoralingo\dictionary-sources\Free Dictionaries\ecdict-sqlite-28\stardict.db` into `tmp/ecdict-artifacts`.
- Added `scripts/build_public_dictionary_artifacts.py` to orchestrate public free artifact compilation, curated `registry.json` generation, validation, benchmark, and deployment-safety checks for `free_ecdict` and `free_wiktextract_en`.
- The public build checks enforce `kind=free`, `entry` capability, no public `html` capability, redistributable license metadata, no raw-source suffixes, and no unexpected files in selected public source directories.
- The public build writes a deployment manifest with the public service contract, selected sources, report paths, per-source checks, and every deployable file's size and SHA-256 hash so release review can verify that only structured free artifacts are published.
- Added `scripts/audit_public_dictionary_release.py` as an independent post-build release gate. It reloads the deployment manifest, recomputes deployable file sizes and SHA-256 hashes, checks the artifact tree for raw/private source files, verifies the public `entry`-only contract, and fails if validation coverage/completeness or benchmark corpus diversity did not pass.
- Public build smoke mode supports artifact-sampled validation/benchmark words after limited compiles, so Wiktextract smoke runs do not need to scan the 23.6 GB JSONL looking for fixed benchmark words.
- Public build preflight mode validates source configuration, output volume free space, existing artifact manifests, source fingerprints, and release-candidate gates before starting expensive compiles.
- Public builds can reuse completed artifacts with `--reuse-existing` when the existing manifest `source_hash` matches the current input file fingerprint, allowing interrupted full builds to resume per source instead of recompiling everything.
- Release-candidate public builds reject limited compiles, explicit word filters, artifact-sampled benchmark words, skipped validation/benchmark, missing failure gates, missing source inputs, and free-disk failures before writing a public registry.
- Added `scripts/benchmark_dictionary_service_api.py` for HTTP-level source-registry benchmarks against a running standalone/public dictionary service. It reports per-source latency, payload size, status/error counts, same-word concurrency, and multi-word concurrency without adding an aggregate lookup endpoint.
- Artifact and HTTP benchmarks now emit a `corpus_diversity` section. Release-candidate runs can fail on missing categories such as simple words, high-frequency verbs, adjective/adverb cases, multi-sense nouns, misses, case variants, and phrase/hyphenated entries instead of silently benchmarking only a narrow word list.
- Artifact validation now emits `completeness_failed` and `completeness_failures` in addition to raw coverage metric failures. Release-candidate runs can fail when a public/free source lacks `entry`, a hit lacks a materialized entry payload, a hit lacks coverage metadata, or an HTML-only exclusion lacks a reason.
- Added optional standalone dictionary-service in-process rate limiting with health-check exclusions and trusted-proxy controls. This gives the free service a baseline abuse-control layer; edge or gateway rate limiting is still required for a global multi-instance public deployment.
- Added `DICTIONARY_SERVICE_PROFILE=public-free` readiness gating for public deployments. In that profile `/readyz` validates the configured public artifact sources instead of the legacy Collins/LDOCE compatibility backend, rejects enabled local import, and requires each public source to be ready, `kind=free`, `entry` capable, not `html` capable, and redistributable.
- Added `deploy/docker-compose.dictionary-public-free.yml` and
  `deploy/.env.dictionary-public-free.example` as the reviewed public-free
  service deployment template. It runs only `dictionary-service`, mounts the
  audited public artifact root read-only, avoids mounting private
  `resources/dictionaries`, disables local import, enables rate limiting and
  source pressure controls, and probes `/readyz`.

Still out of Phase 2:

- Full ECDICT artifact generation for all 3,402,564 source rows.
- Full real public artifact generation and deployment publishing.
- Edge/gateway-level public rate limiting and abuse analytics.

### Phase 3: Runtime Fast Path

- Make query runtime prefer `materialized_entries`.
- Return pre-serialized JSON for hot paths.
- Add cache and per-source concurrency controls.
- Add public-service benchmark scenario.

Phase 3 implementation status:

- Added `DictionaryArtifactReader.lookup_response_json_bytes` for entry lookups. It reads `materialized_entries.payload_json` and assembles the source lookup response without parsing the standard `DictionaryEntry` payload.
- Added `DictionarySourceRegistry.lookup_response_json_bytes` with bounded bytes cache and same-word in-flight request coalescing.
- The standalone dictionary-service `/api/dictionary/sources/{source_id}/lookup/{word}` route now returns these pre-serialized JSON bytes when available. Main backend remote/local source APIs keep their model-oriented contract.
- Added optional per-source concurrency limits in `DictionarySourceRegistry`. `DICTIONARY_SOURCE_CONCURRENCY_LIMIT` applies one limit independently to each source, while `DICTIONARY_SOURCE_CONCURRENCY_LIMITS` supports source-specific overrides. Cached hits and same-word in-flight coalescing still bypass duplicate expensive work.
- Added startup hot-word warmup for the standalone dictionary-service. `DICTIONARY_WARMUP_WORDS` preloads `entry` response bytes per source, `DICTIONARY_WARMUP_SOURCE_IDS` can restrict which sources are warmed, and `DICTIONARY_WARMUP_CONCURRENCY` controls warmup fan-out.
- Verified a running `public-free` dictionary-service against the full
  `dictionary-artifacts/public-free` v2 artifact root with HTTP benchmark report
  `tmp/dictionary-service-api-public-free-v2-full.json`. The run used both
  public sources, repeat 3, concurrency 32, enabled source concurrency limits,
  enabled warmup, and enabled in-process rate limiting. The corpus diversity
  gate passed.
- Public-free HTTP benchmark result for `free_ecdict`: 3,402,564 entries,
  sequential p50 2.52 ms / p95 6.65 ms / p99 7.16 ms / max 13.25 ms, 108 hits,
  3 misses, 0 errors.
- Public-free HTTP benchmark result for `free_wiktextract_en`: 1,371,067
  entries, sequential p50 3.69 ms / p95 7.09 ms / p99 8.62 ms / max 8.86 ms,
  108 hits, 3 misses, 0 errors. This supersedes the pre-v2 HTTP benchmark where
  `free_wiktextract_en` p95 was 9.21 ms and max was 17.57 ms.
- Added `scripts/audit_dictionary_payloads.py` and shared
  `lumoralingo_dictionary.artifacts.payload_audit` helpers to make payload-size
  review reproducible from compiled artifacts. The report lists materialized
  entry counts, average/max payload size, warning/hard-threshold counts, largest
  entries, top-level field size contribution, and likely duplicated top-level
  fields that also exist inside `senses`.
- Payload audit report `tmp/public-free-v2-payload-audit.json` against the full
  public v2 artifact root used a 64 KB warning threshold and a 256 KB reviewed
  hard threshold. `free_ecdict` max payload was 27,970 bytes with 0 entries over
  64 KB. `free_wiktextract_en` max payload was 126,744 bytes with 47 entries
  over 64 KB and 0 entries over 256 KB. This supersedes the pre-v2 Wiktextract
  payload baseline of 226,663 bytes max and 247 entries over 64 KB.
- Payload audit now shows the largest Wiktextract entry `take` is dominated by
  real nested `senses` content, not duplicated top-level `definitions` or
  `examples`. Top-level `related_terms` is still a secondary payload component,
  but duplicate hints are empty for the largest audited payloads after v2.
- Implemented the first Wiktextract payload optimization target in
  `wiktextract.v2`: duplicated top-level definitions/examples were removed from
  new compiled payloads, sense-level related terms stay on their senses,
  record-level related terms that duplicate sense terms are omitted from the
  top level, and categories no longer materialize as public tags. The full
  public artifact root has been rebuilt with v2 and passed release-candidate
  build gates, independent release audit, payload audit, and HTTP benchmark.

### Phase 4: Local User Dictionaries

- Add local dictionary roots configuration.
- Add MDX/MDD discovery.
- Add MDX/MDD to normalized HTML artifact compiler.
- Add local import status/progress APIs.

Phase 4 implementation status:

- Added a generic HTML artifact writer and MDX/MDD wrapper compiler.
- Added `scripts/compile_mdx_html_artifact.py`.
- Added `scripts/plan_dictionary_imports.py` to dry-run local dictionary roots, assign stable path-safe source IDs, pair same-stem and numbered MDD files, detect sidecar assets, and report planned import size before compiling large resources.
- Local dictionary import plans now include `root_statuses` and a structured `validation` section. Automation can fail early on missing roots, non-directory roots, no discovered sources, duplicate source IDs, or missing MDX files while keeping no-MDD and multiple-MDD cases as explicit warnings.
- Added `scripts/compile_dictionary_import_plan.py` to batch compile selected sources from an import plan, apply resource policies, and optionally write a curated `registry.json`.
- The generic compiler writes `html` capability artifacts only, stores local HTML in `materialized_html_entries`, and stores optional MDD resources in `resources`.
- Added `DictionaryArtifactReader.lookup_html` and `DictionarySourceRegistry.lookup_html` for local/custom HTML-capable artifacts.
- Added `/api/dictionary/sources/{source_id}/html/{word}` to the main backend and standalone dictionary service with a strict local/custom-only capability gate. Public/free sources return 404 for HTML lookup even if a manifest mistakenly advertises `html`.
- Added `/api/dictionary/sources/{source_id}/assets/{resource_path}` to the main backend and standalone dictionary service. It streams bytes from the artifact `resources` table for local/custom HTML-capable sources only and rejects unsafe resource paths.
- Added standalone dictionary-service local import APIs for local/self-hosted deployments:
  - `POST /api/dictionary/local-imports/plan`
  - `POST /api/dictionary/local-imports/jobs`
  - `GET /api/dictionary/local-imports/jobs`
  - `GET /api/dictionary/local-imports/jobs/{job_id}`
  - `POST /api/dictionary/local-imports/jobs/{job_id}/cancel`
  - `POST /api/dictionary/local-imports/jobs/{job_id}/retry`
- Local import APIs are disabled by default, require configured allowed roots before scanning, run compile jobs in-process, write per-job plan/compile reports, merge successful artifacts into the registry, and reload source-registry state after completion.
- Local import jobs persist `job.json` under each job work directory. Completed job status can be listed after service restart, and interrupted queued/running/cancelling jobs are recovered as failed instead of remaining stuck.
- Local import jobs support best-effort cancellation and retry. Queued jobs are cancelled immediately; running jobs stop at the next compiler progress checkpoint; retry creates a new job with `retry_of_job_id` pointing at the original terminal job.
- Validation and benchmark scripts now support HTML-only artifacts and report `lookup_capability`.
- HTML-only coverage metadata now includes source/extracted HTML length, normalized text length, text hashes, `retained_text_ratio`, threshold, and suspicious-empty detection. `--fail-on-completeness` fails local/custom HTML hits that lack this metadata or fall below the retained-text threshold.
- Verified local discovery against a private dictionary source directory plus `resources\dictionaries`: 18 MDX sources, 3 with multiple MDD files, about 14.43 GB total planned MDX/MDD/sidecar size, 0 duplicate source IDs.
- Verified a real Collins MDX sample from `resources\dictionaries\Collins V2.30\CollinsCOBUILDOverhaul V 2-30.mdx`: 2 HTML entries, 0 resources with `--skip-resources`, 0 import errors, 4.1 seconds.
- Verified plan-driven compile for source `local_collinscobuildoverhaul_v_2_30_797ca383`: 2 HTML entries, 0 resources with `--skip-resources`, 0 import errors, 4.3 seconds.
- Verified batch plan compile for the same source with `--resource-policy skip --write-registry`: 1 selected source, 2 HTML entries, 0 resources, 0 import errors, and a working registry manifest entry. The skipped planned resources included an 834,391,632-byte MDD plus 212,526 bytes of sidecars.
- Sample local HTML validation report: `tmp/mdx-html-artifact-validation.json`; coverage gate passed with explicit HTML-only structured-field exclusions.
- Sample local HTML benchmark report: `tmp/mdx-html-artifact-benchmark.json`; lookup capability `html`, p50 0.03 ms, p95/p99 4.07 ms, max payload 91,771 bytes, sample artifact size about 210 KB.
- Batch compile benchmark report: `tmp/mdx-html-batch-artifact-benchmark.json`; lookup capability `html`, p50 0.03 ms, p95/p99 4.30 ms, max payload 91,771 bytes, sample artifact size about 210 KB.

Still out of Phase 4:

- Source-specific structured parsers for known MDX dictionaries.
- Multi-process import workers.

### Phase 5: LumoraLingo Integration

- Add source list UI surfaces.
- Keep split-source lookup behavior.
- Allow users to choose local or public dictionary-service endpoints.

## Resolved Review Questions

1. Public service source IDs use URL-safe path IDs such as `free_ecdict`.
2. Runtime artifacts do not store raw Wiktextract JSON. They store materialized structured payloads, hashes, and coverage metadata.
3. The first release uses a single standard structured `entry` payload. `summary/full` profile splitting is deferred until benchmark data proves it is needed.
4. Local MDX/MDD import is in scope.
5. Public free service exposes structured JSON only, not HTML.

## Non-Goals

- Replacing SQLite with Postgres or Elasticsearch for exact lookup.
- Runtime parsing of every request.
- A primary aggregate endpoint that waits for all sources.
- Publishing non-redistributable user dictionary data.
- Rewriting Collins/LDOCE parser behavior as part of the architecture foundation.
