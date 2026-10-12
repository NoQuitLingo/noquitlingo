---
name: Dictionary Maintenance
description: Guide for maintaining dictionary parsers, including Golden Standard testing.
---

# Dictionary Maintenance

This skill covers maintenance procedures for the dictionary parsers (Collins, LDOCE).

## Tracked Parser Regression Fixtures

Ordinary parser tests use tracked HTML under `tests/fixtures/`; missing known
fixtures fail rather than silently skipping assertions. Run:

```bash
uv run pytest tests/test_ldoce_parser.py tests/test_collins_parser.py -v
```

For a new regression, add a small representative HTML fixture and assert the
expected feature is present before checking its details. Tests must not rewrite
source resources or depend on a private golden corpus. The optional
`scripts/generate_ldoce_golden.py <word>` remains a local investigation tool,
not the owner of normal regression coverage.

## Dictionary Benchmark Workflow

Use the dictionary benchmark when query latency or parser regressions need investigation.

### Integrity Benchmark

```bash
uv run pytest tests/test_dictionary_benchmark_integrity.py -v
```

This checks representative Collins and LDOCE words against minimum structure thresholds so parser or query optimizations do not silently drop useful data.

### Performance Benchmark

```bash
uv run python scripts/benchmark_dictionary.py
uv run python scripts/benchmark_dictionary.py --source collins
uv run python scripts/benchmark_dictionary.py --source ldoce --top 20 --output-json tmp/dictionary-parser-benchmark.json
```

The benchmark reports:

- parser fixture parse timings
- slow-word rankings
- p50/p95/p99/max latency summaries

### Compiled Artifact Benchmark

Use this after creating normalized dictionary artifacts under `DICTIONARY_ARTIFACTS_DIR`.

```bash
uv run python scripts/benchmark_dictionary_artifacts.py --artifact-dir dictionary-artifacts --output-json tmp/dictionary-artifact-benchmark.json
uv run python scripts/benchmark_dictionary_artifacts.py --artifact-dir dictionary-artifacts --output-json tmp/dictionary-artifact-benchmark.json --fail-on-corpus-diversity
```

The artifact benchmark reports:

- per-source p50/p95/p99/max lookup latency
- payload size and largest payload words
- artifact size
- found/miss counts
- slowest words
- same-word concurrency
- multi-word concurrency
- corpus diversity coverage and missing benchmark categories

### Dictionary-Service HTTP Benchmark

Use this against a running standalone dictionary service or public-service candidate:

```bash
uv run python scripts/benchmark_dictionary_service_api.py --base-url http://127.0.0.1:8011 --source all --repeat 3 --concurrency 32 --output-json tmp/dictionary-service-api-benchmark.json
uv run python scripts/benchmark_dictionary_service_api.py --base-url http://127.0.0.1:8011 --source all --repeat 3 --concurrency 32 --output-json tmp/dictionary-service-api-benchmark.json --fail-on-corpus-diversity
```

The HTTP benchmark calls the source-registry API directly:

- `GET /api/dictionary/sources`
- `GET /api/dictionary/sources/{source_id}/lookup/{word}`

It keeps source lookups separate and reports p50/p95/p99/max latency, payload size, found/miss counts, HTTP status counts, error count/rate, slowest words, largest payload words, same-word concurrency, multi-word concurrency per source, and corpus diversity coverage. This is the public-service-facing benchmark; the compiled artifact benchmark is the in-process runtime baseline.

### Compiled Payload Size Audit

Use this when benchmark reports show large payload words or before reviewing a
public release candidate:

```bash
uv run python scripts/audit_dictionary_payloads.py --artifact-dir dictionary-artifacts/public-free --source all --word take --word run --word set --word work --top 10 --warn-payload-bytes 65536 --max-payload-bytes 262144 --fail-on-max-payload-size --output-json tmp/public-free-payload-audit.json
```

The audit reads `materialized_entries.payload_json` directly from the read-only
artifact and reports:

- materialized entry count, average payload size, max payload size, largest word
- count of entries over the warning threshold
- count of entries over the optional hard threshold
- top largest payloads per source
- top-level field size contribution per audited word
- likely duplicated top-level fields such as `definitions`, `examples`, and `related_terms` when the same values also exist inside `senses`

Treat this as a payload-policy review tool, not a runtime hot-path dependency.
For the current full public artifact baseline generated with
`compiler_version=wiktextract.v3`, `free_ecdict` has max payload 27,970 bytes
and no entries over 64 KB. `free_wiktextract_en` has max payload 137,415 bytes,
52 entries over 64 KB, and no entries over the reviewed 256 KB hard threshold
used in the audit command above. The previous pre-v2 Wiktextract baseline had
max payload 226,663 bytes and 247 entries over 64 KB, so rebuilds must keep the
v3 compact payload policy active.

### Compiled Artifact Validation

Use this to inspect coverage metadata stored in materialized artifact entries.

```bash
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/dictionary-build-audit --output-json tmp/dictionary-artifact-validation.json --fail-on-coverage
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/dictionary-build-audit --output-json tmp/dictionary-artifact-validation.json --fail-on-coverage --fail-on-completeness
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/dictionary-build-audit --source all --word-profile smoke --resource-integrity-scope all --fail-on-coverage --fail-on-completeness --fail-on-resource-integrity --output-json tmp/dictionary-artifact-validation.json
```

Compiler implementations must also use shared coverage helpers from `lumoralingo_dictionary.artifacts.validation` so HTML/JSON source counts can be compared against structured `entry` output.

Compiler implementations should write materialized entries through `lumoralingo_dictionary.artifacts.dump_entry_payload_json` so deployment artifacts do not store empty default containers for every entry.

`--fail-on-coverage` fails when a stored coverage metric is below its threshold. `--fail-on-completeness` fails release-policy checks such as a public/free source missing `entry` capability, a hit without a materialized `entry`, a hit without coverage metadata, or an HTML-only coverage exclusion without an explicit reason.

`--resource-integrity-scope sample` checks resource references for the requested
or benchmark-profile words. `--resource-integrity-scope all` scans every
materialized entry and verifies that local `/assets/...`, `/dict/resource?...`,
`sound://...`, `file://...`, and `original_path` references exist in
`resources.path`. Use `--fail-on-resource-integrity` for upload/release gates.
This catches payload/resource mismatches such as a Collins image payload pointing
at `sodium_173884070.jpg` when the artifact resource is actually
`COLImg/sodium_173884070.jpg`.

Run coverage and completeness gates on full/audit artifacts before lean runtime
export. The registered `dictionary-artifacts/` runtime root is usually lean and
does not retain coverage metadata, so its upload gate should require resource
integrity but not coverage/completeness.

For local/custom HTML-capable artifacts, coverage metadata also includes
`metadata.html_text_completeness`. It records source/extracted HTML lengths,
normalized text lengths, text hashes, `retained_text_ratio`, the threshold, and
whether the entry is suspiciously empty. `--fail-on-completeness` fails when an
HTML hit lacks this metadata or when the retained text ratio falls below the
configured threshold. This is the first automated guard for comparing extracted
artifact HTML against the compiler's source HTML.

### ECDICT Compiler

Compile the free ECDICT Stardict SQLite source into the normalized artifact schema:

```bash
uv run python scripts/compile_ecdict_artifact.py --source-db "<ECDICT_DB>" --output-root dictionary-artifacts --source-id free_ecdict
```

For smoke validation without generating the full artifact, compile a representative subset under ignored `tmp/`:

```bash
uv run python scripts/compile_ecdict_artifact.py --source-db "<ECDICT_DB>" --output-root tmp/ecdict-artifacts --source-id free_ecdict --word hello --word run --word go --word get --word make --word take --word set --word work --word beautiful --word quickly --word light --word point --word spring --word mother-in-law --word "give up"
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/ecdict-artifacts --source free_ecdict --output-json tmp/ecdict-artifact-validation.json --fail-on-coverage
uv run python scripts/benchmark_dictionary_artifacts.py --artifact-dir tmp/ecdict-artifacts --source free_ecdict --output-json tmp/ecdict-artifact-benchmark.json
```

### Wiktextract Compiler

Compile the free Wiktextract JSONL source into the normalized artifact schema:

```bash
uv run python scripts/compile_wiktextract_artifact.py --jsonl "<WIKTEXTRACT_JSONL>" --output-root dictionary-artifacts --source-id free_wiktextract_en
```

For smoke validation without generating the full artifact, compile a representative subset under ignored `tmp/`:

```bash
uv run python scripts/compile_wiktextract_artifact.py --jsonl "<WIKTEXTRACT_JSONL>" --output-root tmp/wiktextract-artifacts --source-id free_wiktextract_en --word dictionary --word run --word go --word beautiful --word quickly --word spring --word mother-in-law --word "give up" --progress-every 50000 --report-json tmp/wiktextract-compile-sample.json
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/wiktextract-artifacts --source free_wiktextract_en --word dictionary --word run --word go --word beautiful --word quickly --word spring --word mother-in-law --word "give up" --word nonexistentwordzz --output-json tmp/wiktextract-artifact-validation.json --fail-on-coverage
uv run python scripts/benchmark_dictionary_artifacts.py --artifact-dir tmp/wiktextract-artifacts --source free_wiktextract_en --word dictionary --word run --word go --word beautiful --word quickly --word spring --word mother-in-law --word "give up" --word nonexistentwordzz --output-json tmp/wiktextract-artifact-benchmark.json --repeat 3 --concurrency 8
```

Wiktextract coverage compares normalized, deduplicated values that the compiler
is expected to materialize. The report still records total raw translations,
selected raw translations, selected deduplicated translations, and unselected
raw translations so language filtering is explicit instead of silently hiding
source data.

### Runtime Lean Artifact Export

After a full/audit artifact passes coverage, completeness, and benchmark gates,
export a production/runtime artifact that removes raw HTML, coverage metadata,
and `metadata.html_semantic_supplement` while keeping structured entries,
lookup indexes, and referenced resources. Write exports to a temporary staging
root, then promote the lean runtime sources into `dictionary-artifacts`; the
registered artifact root should not permanently keep a separate full/audit copy.

```bash
uv run python scripts/export_dictionary_runtime_artifact.py --artifact-dir tmp/dictionary-build-audit --source local_collins --output-root tmp/dictionary-runtime-export --resource-policy referenced --report-json tmp/local-collins-runtime-export.json
uv run python scripts/export_dictionary_runtime_artifact.py --artifact-dir tmp/dictionary-build-audit --source all --output-root tmp/dictionary-runtime-export --resource-policy referenced --report-json tmp/dictionary-runtime-export-report.json
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/dictionary-runtime-export --source all --word-profile smoke --resource-integrity-scope all --fail-on-resource-integrity --output-json tmp/dictionary-runtime-export-validation.json
```

Resource policies:

- `referenced`: copy only resources referenced by structured entry payloads;
  this is the production default.
- `all`: copy every artifact resource, useful for local debugging.
- `skip`: copy no resources, useful only when entries do not expose audio/image
  URLs that depend on artifact assets.

Lean artifacts remove the `html` capability. If referenced resources are copied,
the export adds `assets` capability so local/custom runtime asset routes can
serve them without exposing HTML lookup.

`wiktextract.v3` uses a compact sense-first public payload policy:

- sense `definitions`, `examples`, and sense-level `related_terms` remain on
  each sense and are counted by coverage;
- top-level `definitions` and `examples` are not duplicated when the same
  values are already carried by senses;
- sense-level related terms are not copied to top-level `related_terms`;
- record-level related terms are omitted from the top level when the same term
  and relation already appear on a sense;
- Wiktextract relation fields including meronyms, holonyms, and troponyms are
  materialized as structured related terms;
- Wiktextract `form_of` and `alt_of` records are materialized as structured
  entry links;
- Wiktextract example `bold_text_offsets` metadata is retained on examples;
- Wiktextract `categories` are counted in coverage/metadata but are not
  materialized as public `tags`, because category strings can dominate payload
  size on large common words;
- Wiktextract `tags`, `topics`, and qualifiers remain public labels/tags.

Use `scripts/audit_dictionary_payloads.py` after every full Wiktextract rebuild
to confirm duplicate top-level fields are gone and to identify any remaining
large-payload words.

### Source Parity Benchmark

Use this after compiling structured runtime artifacts when you need randomized
evidence that runtime lookup output still carries the semantic content present
in the original source records.

```bash
uv run python scripts/benchmark_dictionary_source_parity.py --artifact-dir dictionary-artifacts/public-free --source all --sample-size 100 --seed 20260625 --ecdict-source-db "<path-to-ecdict-stardict.db>" --wiktextract-jsonl "<path-to-wiktextract.jsonl>" --output-json tmp/dictionary-source-parity-benchmark.json
uv run python scripts/benchmark_dictionary_source_parity.py --artifact-dir dictionary-artifacts/public-free --source free_wiktextract_en --word humanities --wiktextract-jsonl "<path-to-wiktextract.jsonl>" --fail-on-parity
```

The parity benchmark is different from the latency benchmark:

- it randomly samples words from compiled artifact entries unless `--word` is
  provided;
- it queries the runtime artifact for each sampled word;
- it reads the original ECDICT SQLite or Wiktextract JSONL source for the same
  words;
- it compares required semantic counts such as definitions, examples, forms,
  pronunciations, audio, translations, tags/topics, raw gloss metadata, sense
  IDs, form/alt links, and Wiktextract relation fields including meronyms and
  holonyms;
- it reports policy exclusions separately, for example unselected translation
  languages and raw Wiktextract categories;
- `--fail-on-parity` exits non-zero when required source/runtime parity metrics
  fail.

For local/custom HTML audit artifacts that retain `materialized_html_entries`,
pass `--html-from-artifact` to compare runtime structured entries against the
stored source HTML semantic counts. Production lean runtime artifacts normally
strip HTML, so HTML parity belongs in the build/audit stage before runtime
export.

### Public Free Artifact Build

Use this to build the redistributable public-service artifact root after source-specific compiler smoke tests pass:

```bash
uv run python scripts/build_public_dictionary_artifacts.py --output-root dictionary-artifacts/public-free --ecdict-source-db "<ECDICT_DB>" --wiktextract-jsonl "<WIKTEXTRACT_JSONL>" --fail-on-coverage
uv run python scripts/build_public_dictionary_artifacts.py --output-root dictionary-artifacts/public-free --ecdict-source-db "<ECDICT_DB>" --wiktextract-jsonl "<WIKTEXTRACT_JSONL>" --fail-on-coverage --fail-on-validation-completeness --fail-on-benchmark-corpus-diversity
```

For a fast smoke run:

```bash
uv run python scripts/build_public_dictionary_artifacts.py --output-root tmp/public-free-artifacts --ecdict-source-db "<ECDICT_DB>" --wiktextract-jsonl "<WIKTEXTRACT_JSONL>" --ecdict-limit 100 --wiktextract-limit-entries 8 --use-artifact-sample-words --benchmark-repeat 1 --benchmark-concurrency 2 --report-json tmp/public-dictionary-artifacts-report.json --validation-json tmp/public-dictionary-artifact-validation.json --benchmark-json tmp/public-dictionary-artifact-benchmark.json --fail-on-coverage
```

The public build script writes a curated `registry.json`, validation report, benchmark report, build report, and deployment manifest. By default the deployment manifest is written to `<output-root>/deployment-manifest.json`; pass `--deployment-manifest-json <path>` to write it elsewhere for release packaging.

The deployment manifest records the public service contract, selected sources, validation/benchmark report paths, per-source public checks, and every deployable file with `size_bytes` and `sha256`. Treat it as the release-review checklist before publishing a public free artifact root.

The public build fails checks if a selected artifact is not `kind=free`, lacks `entry`, advertises `html`, has a non-redistributable license, includes unexpected files, or contains raw-source suffixes such as `.jsonl`, `.mdx`, `.mdd`, `.html`, or `.htm`.

Run the independent release audit after a candidate build and before publishing
or uploading the artifact root:

```bash
uv run python scripts/audit_public_dictionary_release.py --artifact-root dictionary-artifacts/public-free --output-json tmp/public-dictionary-release-audit.json
```

The audit reloads `deployment-manifest.json`, recomputes deployable file
`size_bytes` and `sha256`, checks the artifact tree for raw source files,
revalidates the public contract, reloads validation and benchmark reports, and
fails if coverage/completeness or benchmark corpus diversity did not pass. It is
intended to catch manual file changes or packaging mistakes after the build
script has already completed.

Current full v3 release-candidate evidence:

- build report: `tmp/public-free-v3-release-report.json`
- validation report: `tmp/public-free-v3-release-validation.json`
- artifact benchmark report: `tmp/public-free-v3-release-benchmark.json`
- release audit report: `tmp/public-free-v3-release-audit.json`
- payload audit report: `tmp/public-free-v3-payload-audit.json`
- source parity reports: `tmp/source-parity-wiktextract-v3-targeted.json` and
  `tmp/source-parity-wiktextract-v3-random200.json`

The v3 release-candidate build reused `free_ecdict` and rebuilt
`free_wiktextract_en` to `compiler_version=wiktextract.v3`. It produced
3,402,564 ECDICT entries and 1,373,057 Wiktextract entries; validation coverage,
validation completeness, benchmark corpus diversity, independent release audit,
targeted source parity, and random 200-word Wiktextract source parity all
passed.

Run a preflight before a long full build when validating source paths, free disk, and existing reusable artifacts:

```bash
uv run python scripts/build_public_dictionary_artifacts.py --output-root dictionary-artifacts/public-free --ecdict-source-db "<ECDICT_DB>" --wiktextract-jsonl "<WIKTEXTRACT_JSONL>" --preflight-only --min-free-disk-bytes 10737418240 --report-json tmp/public-dictionary-artifacts-preflight.json
```

Use `--reuse-existing` when restarting an interrupted build. A source is reused
only when the existing manifest's `source_hash` matches the current input file
fingerprint, both `manifest.json` and `dictionary.db` exist, and the manifest's
compiler/parser versions match the public build's expected versions. The build
report marks reused sources with `reused_existing=true`; stale compiler versions
appear under `existing_artifact_reuse_blockers` and are rebuilt instead of
published.

Release-candidate builds should enable the strict gates:

```bash
uv run python scripts/build_public_dictionary_artifacts.py --output-root dictionary-artifacts/public-free --ecdict-source-db "<ECDICT_DB>" --wiktextract-jsonl "<WIKTEXTRACT_JSONL>" --reuse-existing --release-candidate --min-free-disk-bytes 10737418240 --fail-on-coverage --fail-on-validation-completeness --fail-on-benchmark-corpus-diversity --report-json tmp/public-dictionary-artifacts-release-report.json --validation-json tmp/public-dictionary-artifact-release-validation.json --benchmark-json tmp/public-dictionary-artifact-release-benchmark.json
```

Then run the release audit against the built artifact root:

```bash
uv run python scripts/audit_public_dictionary_release.py --artifact-root dictionary-artifacts/public-free --output-json tmp/public-dictionary-release-audit.json
```

`--release-candidate` rejects limited compiles, explicit `--word` filters, artifact-sampled benchmark words, skipped validation/benchmark, missing failure gates, missing source inputs, and free-disk failures before starting expensive compilation. If it fails, the build report still contains the full `preflight` section and no public registry is written.

`--use-artifact-sample-words` is for limited smoke builds. It samples validation/benchmark words from the compiled artifacts after the limited compile finishes, which avoids scanning the 23.6 GB Wiktextract JSONL just to find a fixed smoke word. Full public benchmarks should use the default diverse corpus or an explicit reviewed `--word` list.

Use `--fail-on-benchmark-corpus-diversity` for release-candidate public builds. Keep it off for very small `--use-artifact-sample-words` smoke runs, where the benchmark report should still show `corpus_diversity_failed=true`.

### Legacy SQLite Structured Compiler

Legacy dictionary SQLite files under `resources/dictionaries/` use the old
runtime schema:

- `entries(word, word_lower, definition)`
- `resources(path, content)`

For Collins/LDOCE dictionaries, compile these legacy HTML DBs into temporary
structured audit artifacts, validate coverage/completeness, then export lean
runtime artifacts into `dictionary-artifacts`. Do not register the full audit
artifacts directly as the runtime root:

```bash
uv run python scripts/compile_legacy_sqlite_structured_artifact.py --source-db "resources\dictionaries\Collins V2.30\CollinsCOBUILDOverhaul V 2-30.db" --output-root tmp/legacy-sqlite-build-audit --source-id local_collins --parser collins --display-name "Local Collins" --report-json tmp/local-collins-structured-compile.json
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/legacy-sqlite-build-audit --source local_collins --fail-on-coverage --fail-on-completeness --output-json tmp/local-collins-structured-validation.json
uv run python scripts/export_dictionary_runtime_artifact.py --artifact-dir tmp/legacy-sqlite-build-audit --source local_collins --output-root dictionary-artifacts --resource-policy referenced --report-json tmp/local-collins-runtime-export.json

uv run python scripts/compile_legacy_sqlite_structured_artifact.py --source-db "resources\dictionaries\LDOCE6++ En-Cn V2-19 V2.db" --output-root tmp/legacy-sqlite-build-audit --source-id local_ldoce --parser ldoce --display-name "Local LDOCE" --report-json tmp/local-ldoce-structured-compile.json
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/legacy-sqlite-build-audit --source local_ldoce --fail-on-coverage --fail-on-completeness --output-json tmp/local-ldoce-structured-validation.json
uv run python scripts/export_dictionary_runtime_artifact.py --artifact-dir tmp/legacy-sqlite-build-audit --source local_ldoce --output-root dictionary-artifacts --resource-policy referenced --report-json tmp/local-ldoce-runtime-export.json
```

For a smoke run without copying large resources:

```bash
uv run python scripts/compile_legacy_sqlite_structured_artifact.py --source-db "resources\dictionaries\Collins V2.30\CollinsCOBUILDOverhaul V 2-30.db" --output-root tmp/legacy-sqlite-artifacts --source-id local_collins --parser collins --display-name "Local Collins" --word run --word work --skip-resources --report-json tmp/legacy-sqlite-structured-compile-sample.json
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/legacy-sqlite-artifacts --source local_collins --word run --word work --word nonexistentwordzz --output-json tmp/legacy-sqlite-structured-validation.json --fail-on-coverage --fail-on-completeness
uv run python scripts/benchmark_dictionary_artifacts.py --artifact-dir tmp/legacy-sqlite-artifacts --source local_collins --word run --word work --word nonexistentwordzz --output-json tmp/legacy-sqlite-structured-benchmark.json --repeat 3 --concurrency 8
```

The structured compiler parses each legacy HTML row offline with the
source-specific parser, stores compact `materialized_entries.payload_json`, and
optionally keeps `html/resources` for local completeness validation. Runtime
export strips raw HTML, coverage rows, and semantic supplements while retaining
the structured `entry` payloads, lookup indexes, and referenced assets needed by
the product runtime. It creates unlimited parser instances so common words are
not truncated during compilation. Runtime source-registry endpoints return those
standard artifact entries directly.

### Incremental LDOCE Runtime Rematerialization

For a parser-only LDOCE change, do not spend hours rebuilding unchanged audit
HTML, redirects, and resources. Use the full-differential runtime rebuilder. It
recomputes every structured LDOCE runtime payload with the current parser and
asset/link extraction, compares it with the registered lean runtime artifact,
and writes only changed payloads into a complete staged copy. Redirects,
lookup indexes, and resources are retained unless a changed payload requires
updated lookup keys. The source fingerprint and every entry source-record hash
must still match, so this path cannot hide a changed source database.

```powershell
uv run python scripts/rebuild_ldoce_runtime_artifact.py `
  --source-db "resources\dictionaries\LDOCE6++ En-Cn V2-19 V2\LDOCE6++ En-Cn V2-19.db" `
  --base-artifact-dir "dictionary-artifacts\local_ldoce" `
  --output-root "tmp\local-ldoce-incremental-release" `
  --workers 6 `
  --report-json "tmp\local-ldoce-incremental-build.json"

uv run python scripts/validate_dictionary_artifact.py `
  --artifact-dir "tmp\local-ldoce-incremental-release" `
  --source local_ldoce `
  --word-profile parser-coverage `
  --resource-integrity-scope all `
  --fail-on-resource-integrity `
  --output-json "tmp\local-ldoce-incremental-validation.json"
```

The output root is a complete deployable artifact root containing
`registry.json` plus `local_ldoce/{manifest.json,dictionary.db}`. Never point
`--output-root` at the base artifact root: validation must finish before an
atomic promotion. The output manifest keeps the source and compiler versions,
bumps the LDOCE parser version, and records incremental build provenance,
including source/base SHA-256 values and scanned/changed entry counts. A build
report records SHA-256 values for every deployable file.

If only the source file mtime changed while its size stayed identical, the
default remains to stop. `--allow-source-timestamp-drift` may be used only when
the source file is known to have been copied or touched without semantic
changes. That mode still verifies every structured entry during the
differential scan, verifies every redirect source-record hash, verifies every
existing runtime resource content hash, and records both fingerprints plus the
attestation counts in the output manifest. Size drift or any content mismatch
still requires a full rebuild.

This optimization is valid only for a lean runtime artifact generated from the
same unchanged legacy source DB. Schema, source, compiler, or resource changes
still require the normal full audit compile, validation, and runtime export.

Use the generic HTML compiler only when a source has no structured parser yet:

```bash
uv run python scripts/compile_legacy_sqlite_html_artifact.py --source-db "resources\dictionaries\Some Local Dictionary.db" --output-root tmp/local-html-artifacts --source-id local_some_dictionary_html --display-name "Some Local Dictionary HTML"
```

The generic legacy SQLite HTML compiler emits `html` capability only and
preserves decoded HTML in `materialized_html_entries`. It is a local/custom
bridge for parser development and local experiments, not the default
Collins/LDOCE runtime path and not a production runtime artifact.

### Local MDX/MDD HTML Compiler

Raw MDict parsing is an offline build concern. The `dictionary-build` extra
installs the MIT-licensed `mdict-py` reader plus the MIT-licensed `lzokay`
decompressor; do not install this extra in backend or dictionary-service
runtime images. Runtime processes consume only the compiled artifact output.

Discover local MDX/MDD sources and generate a dry-run import plan before compiling large dictionaries:

```bash
uv run python scripts/plan_dictionary_imports.py --root "<DICTIONARY_SOURCE_ROOT>" --root resources\dictionaries --output-json tmp/dictionary-import-plan.json
uv run python scripts/plan_dictionary_imports.py --root "<DICTIONARY_SOURCE_ROOT>" --root resources\dictionaries --output-json tmp/dictionary-import-plan.json --fail-on-issues
```

The import plan report includes:

- `root_statuses`: resolved root path, existence, directory status, and discovered source count.
- `summary`: source count, MDX/MDD/sidecar byte totals, multiple-MDD count, and no-MDD count.
- `validation`: blocking `issues`, non-blocking `warnings`, and warning counts.

Use `--fail-on-issues` in automation before starting a large import. Missing
roots, non-directory roots, no discovered sources, duplicate source IDs, or
missing MDX files are blocking issues. `no_mdd_resources` and
`multiple_mdd_resources` are warnings because some dictionaries are valid
without MDD resources and some intentionally split resources across multiple
MDD files.

Compile a local MDX/MDD dictionary into an HTML-capable local artifact:

```bash
uv run --extra dictionary-build python scripts/compile_mdx_html_artifact.py --mdx "resources\dictionaries\Collins V2.30\CollinsCOBUILDOverhaul V 2-30.mdx" --output-root tmp/mdx-html-artifacts --source-id local_collins_html --display-name "Local Collins HTML"
```

Compile one source from a generated import plan:

```bash
uv run --extra dictionary-build python scripts/compile_mdx_html_artifact.py --plan-json tmp/dictionary-import-plan.json --plan-source-id local_collinscobuildoverhaul_v_2_30_797ca383 --output-root tmp/mdx-html-plan-artifacts --word run --word work --skip-resources --report-json tmp/mdx-html-plan-compile-sample.json
```

Batch compile selected sources from a generated import plan and write a curated `registry.json`:

```bash
uv run --extra dictionary-build python scripts/compile_dictionary_import_plan.py --plan-json tmp/dictionary-import-plan.json --source-id local_collinscobuildoverhaul_v_2_30_797ca383 --output-root tmp/mdx-html-batch-artifacts --word run --word work --resource-policy skip --write-registry --report-json tmp/mdx-html-batch-compile-report.json
```

Resource policies:

- `skip`: import no MDD or sidecar resources; safest default for smoke runs.
- `sidecar`: import CSS/JS/images/fonts in the dictionary folder, but skip MDD.
- `mdd-under-limit`: import sidecars plus MDD only when planned MDD bytes are under `--max-mdd-bytes`.
- `all`: import every planned sidecar and MDD resource.

Use `--merge-registry` with `--write-registry` when adding local sources to an
artifact root that already has a `registry.json`; otherwise the script writes a
registry containing only the sources compiled by the current run.

For local/self-hosted dictionary-service imports, enable the API explicitly:

```env
DICTIONARY_LOCAL_IMPORT_ENABLED=true
DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS=<DICTIONARY_SOURCE_ROOT>,resources\dictionaries
```

Then call:

```bash
curl -X POST http://127.0.0.1:8011/api/dictionary/local-imports/plan -H "content-type: application/json" -d "{}"
curl -X POST http://127.0.0.1:8011/api/dictionary/local-imports/jobs -H "content-type: application/json" -d "{\"source_ids\":[\"local_collinscobuildoverhaul_v_2_30_797ca383\"],\"words\":[\"run\",\"work\"],\"resource_policy\":\"skip\"}"
curl -X POST http://127.0.0.1:8011/api/dictionary/local-imports/jobs/<job_id>/cancel
curl -X POST http://127.0.0.1:8011/api/dictionary/local-imports/jobs/<job_id>/retry
```

The API writes per-job `plan.json` and `compile-report.json` under
`DICTIONARY_LOCAL_IMPORT_WORK_DIR`, merges completed sources into the artifact
registry, writes a persisted `job.json`, and reloads the service source
registry. Completed job status can be recovered after a service restart. If the
service restarts while a job is `queued`, `running`, or `cancelling`, the
recovered job is marked `failed` with an interrupted error. Cancellation is best
effort: queued jobs are cancelled immediately, while running jobs stop at the
next compiler progress checkpoint. Retrying a terminal job creates a new job and
records the original job in `retry_of_job_id`. The API is intentionally disabled
for public/free deployments.

For smoke validation without importing a full dictionary or large MDD resources:

```bash
uv run --extra dictionary-build python scripts/compile_mdx_html_artifact.py --mdx "resources\dictionaries\Collins V2.30\CollinsCOBUILDOverhaul V 2-30.mdx" --output-root tmp/mdx-html-artifacts --source-id local_collins_html --display-name "Local Collins HTML" --word run --word work --skip-resources --report-json tmp/mdx-html-compile-sample.json
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/mdx-html-artifacts --source local_collins_html --word run --word work --word nonexistentwordzz --output-json tmp/mdx-html-artifact-validation.json --fail-on-coverage
uv run python scripts/benchmark_dictionary_artifacts.py --artifact-dir tmp/mdx-html-artifacts --source local_collins_html --word run --word work --word nonexistentwordzz --output-json tmp/mdx-html-artifact-benchmark.json --repeat 3 --concurrency 3
```

The generic MDX compiler emits `html` capability only. It stores local HTML in `materialized_html_entries` and optional MDD resources in the artifact `resources` table. It does not claim a structured `entry` payload until a source-specific parser exists, so HTML coverage reports use explicit exclusions for structured fields while still making the HTML-only limitation visible.

The generic MDX compiler also records HTML text completeness metadata for every
materialized HTML entry. For the generic path the stored HTML should match the
decoded source HTML, so `retained_text_ratio` should normally be `1.0`; a lower
ratio or `suspicious_empty_entry=true` means the import pipeline probably lost
content before runtime lookup.

### Local MDX Structured Compiler

Use the structured MDX compiler when a source can be parsed offline into the
normalized `DictionaryEntry` schema. It supports `--parser collins`,
`--parser ldoce`, and `--parser generic`; `--parser auto` currently routes
CollinsCOBUILDOverhaul to the Collins parser, LDOCE6 to the LDOCE parser, and
other MDX sources to the selector-based generic parser.

```bash
uv run --extra dictionary-build python scripts/compile_mdx_structured_artifact.py --plan-json tmp/dictionary-import-plan.json --plan-source-id local_collinscobuildoverhaul_v_2_30_797ca383 --output-root tmp/mdx-structured-artifacts --word run --word work --skip-resources --report-json tmp/mdx-structured-compile-sample.json
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/mdx-structured-artifacts --source local_collinscobuildoverhaul_v_2_30_797ca383 --word run --word work --word nonexistentwordzz --output-json tmp/mdx-structured-validation.json --fail-on-coverage
uv run python scripts/benchmark_dictionary_source_parity.py --artifact-dir tmp/mdx-structured-artifacts --source local_collinscobuildoverhaul_v_2_30_797ca383 --html-from-artifact --sample-size 5 --seed 20260626 --fail-on-parity --output-json tmp/mdx-structured-html-parity.json
```

For parser coverage reviews, prefer the maintained parser coverage profile
instead of narrow hand-written word lists:

```bash
uv run --extra dictionary-build python scripts/compile_mdx_structured_artifact.py --plan-json tmp/dictionary-import-plan.json --plan-source-id local_collinscobuildoverhaul_v_2_30_797ca383 --output-root tmp/mdx-structured-parser-coverage-artifacts --word-profile parser-coverage --skip-resources --report-json tmp/mdx-structured-parser-coverage-compile.json
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/mdx-structured-parser-coverage-artifacts --source local_collinscobuildoverhaul_v_2_30_797ca383 --word-profile parser-coverage --output-json tmp/mdx-structured-parser-coverage-validation.json --fail-on-coverage --fail-on-completeness
uv run python scripts/benchmark_dictionary_source_parity.py --artifact-dir tmp/mdx-structured-parser-coverage-artifacts --source local_collinscobuildoverhaul_v_2_30_797ca383 --word-profile parser-coverage --html-from-artifact --fail-on-parity --output-json tmp/mdx-structured-parser-coverage-html-parity.json
uv run python scripts/benchmark_dictionary_artifacts.py --artifact-dir tmp/mdx-structured-parser-coverage-artifacts --source local_collinscobuildoverhaul_v_2_30_797ca383 --word-profile parser-coverage --output-json tmp/mdx-structured-parser-coverage-benchmark.json --fail-on-corpus-diversity
```

The `parser-coverage` profile includes simple words, high-frequency verbs,
adjective/adverb pairs, homographs, inflected/comparative forms, collocation
dense nouns, phrase verbs, hyphenated/apostrophe terms, case variants, and a
known miss. Artifact benchmark reports include `semantic_summary` with
per-source structured field totals (`definitions`, `examples`,
`audio_links`, `image_assets`, `forms_inflections`, `collocations`,
`phrase_idiom_blocks`, and `related_cross_reference_links`) so parser
coverage can be reviewed without manually opening every payload.

Use the larger `parser-stress-500` profile when reviewing a parser change
against a broader local MDX set. It keeps the same required diversity categories
as `parser-coverage`, expands to 500 unique words, and adds more common words,
phrase verbs, hyphenated/apostrophe terms, inflected forms, homographs,
case-sensitive terms, and intentional misses:

```bash
uv run --extra dictionary-build python scripts/compile_mdx_structured_artifact.py --plan-json tmp/dictionary-import-plan.json --plan-source-id local_collinscobuildoverhaul_v_2_30_797ca383 --output-root tmp/mdx-structured-parser-stress-500-artifacts --word-profile parser-stress-500 --skip-resources --report-json tmp/mdx-structured-parser-stress-500-compile.json
uv run python scripts/validate_dictionary_artifact.py --artifact-dir tmp/mdx-structured-parser-stress-500-artifacts --source local_collinscobuildoverhaul_v_2_30_797ca383 --word-profile parser-stress-500 --output-json tmp/mdx-structured-parser-stress-500-validation.json --fail-on-coverage --fail-on-completeness
uv run python scripts/benchmark_dictionary_source_parity.py --artifact-dir tmp/mdx-structured-parser-stress-500-artifacts --source local_collinscobuildoverhaul_v_2_30_797ca383 --word-profile parser-stress-500 --html-from-artifact --fail-on-parity --output-json tmp/mdx-structured-parser-stress-500-html-parity.json
uv run python scripts/benchmark_dictionary_artifacts.py --artifact-dir tmp/mdx-structured-parser-stress-500-artifacts --source local_collinscobuildoverhaul_v_2_30_797ca383 --word-profile parser-stress-500 --output-json tmp/mdx-structured-parser-stress-500-benchmark.json --fail-on-corpus-diversity
```

Structured MDX audit artifacts may keep both `entry` and `html` capabilities.
The retained HTML is for validation/parity while parser coverage is being
reviewed. Export production/runtime artifacts with
`scripts/export_dictionary_runtime_artifact.py` after coverage and parity pass;
the lean runtime export strips raw HTML and semantic supplement metadata.

The selector-based generic parser is a coverage bridge, not a claim that every
MDX source has first-class semantics. It extracts stable class-based structures
such as definitions, examples, pronunciations, forms, collocations, phrases,
assets, and links where the source HTML exposes them, and stores remaining
HTML-detected semantic elements under `metadata.html_semantic_supplement` so
HTML parity can prove they were not silently dropped. Sources with weak or
aggregated markup, such as multi-dictionary mashups, should still get a
source-specific parser before being treated as high-quality structured runtime
sources.

Runtime HTML lookup and artifact-backed assets are local/custom only. Tests must cover both sides of the boundary: `kind=local|custom` plus `html` capability can use `/api/dictionary/sources/{source_id}/html/{word}` and `/api/dictionary/sources/{source_id}/assets/{resource_path}`, while `kind=free` must return 404 for those routes even if the manifest mistakenly advertises `html`. Resource path tests should include hit, miss, and rejected traversal/drive-style paths.

### Benchmark Corpus Rules

- parser benchmark uses fixture-backed words only
- artifact and HTTP service benchmarks use the broader batch word corpus
- runtime benchmarks require compiled source artifacts under `DICTIONARY_ARTIFACTS_DIR`
- benchmark corpus must include simple words, high-frequency complex verbs, adjective/adverb cases, multi-sense nouns, homographs, inflection/comparison cases, collocation-dense nouns, misses, case variants, and phrase/hyphenated words where supported
- use `--word-profile parser-coverage` for the maintained 83-word parser review corpus and `--word-profile parser-stress-500` for broader local MDX parser stress checks
- artifact and HTTP benchmark reports include `corpus_diversity`; use the `--fail-on-corpus-diversity` flag for release-candidate runs so narrow word lists cannot silently become the benchmark baseline

### Interpreting Results

- parser benchmark timings measure parser fixture parsing only
- artifact benchmark timings measure read-only source artifact lookup
- HTTP benchmark timings measure dictionary-service source-registry endpoints
