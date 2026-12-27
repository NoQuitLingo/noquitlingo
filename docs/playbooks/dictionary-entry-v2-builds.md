# Dictionary Entry v2 Builds

The dictionary pipeline converts original source data into independently usable SQLite artifacts, validates the audit representation, then exports a lean runtime representation. `entry.v2` is a direct protocol migration. Old or missing schema declarations are rejected; rebuild and activate the new artifacts together with the code that reads them.

This playbook complements [Dictionary Runtime](dictionary-runtime.md) and [Dictionary Maintenance](dictionary-maintenance.md). The editable protocol lives in [entry.py](../../packages/python/noquitlingo_dictionary/src/noquitlingo_dictionary/schemas/entry.py). Physical SQLite tables remain at artifact version 1.

## Content and Translation Contract

Every entry declares its original language. Child fields can override it. A translation belongs to the field and source that supplied it:

```json
{
  "source_id": "free_example_en_zh",
  "word": "apple",
  "headword": "apple",
  "language": "en",
  "senses": [
    {
      "index": 1,
      "definitions": [
        {
          "text": "the fruit of an apple tree",
          "translations": [{ "text": "苹果", "language": "zh" }]
        }
      ]
    }
  ]
}
```

The Chinese text above is a protocol illustration, not a claim that WordNet or OpenGloss supplies Chinese translations. Source IDs are package identities. Original sense, synset, edge and target identifiers are provenance under `metadata.upstream`; runtime lookups do not depend on those identifiers or another dictionary DB.

Definitions, examples, notes, grammar, phrases, related-term definitions, body text, asset captions and link labels have independent translation fields. `etymology` and `encyclopedia` are structured bodies with `text`, `format`, optional `language`, and `translations`. Content models reject unknown fields rather than silently discarding them. Serialization preserves opaque metadata, including meaningful empty objects and null values.

Existing clients select translations using `explanationLocale`, independently of the UI locale. Selection tries the full locale, an explicitly supported script variant, then the unqualified base language. Chinese regional requests can select `zh-Hans` for CN/SG or `zh-Hant` for TW/HK/MO; this selects existing text and never converts its script. A generic source label `zh` remains `zh`. Missing translations leave original content available. No runtime translation, cross-source substitution, or automatic script conversion is performed.

The display layout and reveal interactions remain unchanged. New body fields remain available in DB/API responses without being wired into the old etymology presentation. The persistent lookup and source cache representations are `dictionary-lookup-v2` and `dictionary-sources-v2`; cached and uncached display share the same translation selector.

## Source Packages

| Original source                    | Runtime packages                                | Compiler            | Important source rule                                                                                                                                                                                                                                     |
| ---------------------------------- | ----------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ECDICT SQLite                      | `free_ecdict`, `free_ecdict_zh`                 | `ecdict.v3`         | The English package includes only records with original English definitions. The Chinese package retains original Chinese content; neither package invents missing English definitions.                                                                   |
| Wiktextract JSONL                  | `free_wiktextract_en`, `free_wiktextract_en_zh` | `wiktextract.v4`    | Keep complete English headword groups. Match sense translation hints only when unique; preserve uncertain ownership at entry level. Explicit Chinese dialect tags remain distinct from `zh` and are excluded when outside the selected package languages. |
| Open English WordNet 2025 Plus XML | `free_wordnet_en`                               | `wordnet.v1`        | Resolve lexical/sense/synset references from the same fixed XML and embed target wording/definitions. Preserve relation level, syntactic frames, forms, pronunciation attributes and namespaced provenance.                                               |
| OpenGloss Parquet                  | `free_opengloss_en`                             | `opengloss.v1`      | The source is AI-generated and optional by default. Attach an edge to a sense only for a unique `(POS, sense_index)` match. Preserve other edges at entry level and record the reason.                                                                    |
| User-supplied Collins MDX/MDD      | `local_collins`                                 | `mdx-structured.v3` | Private artifact; retain required redirect targets and referenced resources.                                                                                                                                                                              |
| User-supplied LDOCE MDX/MDD        | `local_ldoce`                                   | `mdx-structured.v3` | Private artifact; a missing upstream audio file is recorded as unavailable and its optional playback reference is removed. Text and provenance remain.                                                                                                    |

English and translated packages each include their own original content, selected translations, manifest and DB. They have no cross-package runtime dependency. English public packages are selected by default; translated variants and OpenGloss remain explicitly selectable. Private dictionaries remain available when no public English source is ready.

WordNet may expand one concept relation into several related terms. OpenGloss may embed definitions for a uniquely resolved target word as entry-level context; that context does not identify a target sense. Supporting source lists retain values absent from the primary structured fields. The duplicate OpenGloss Markdown presentation is excluded; its etymology and encyclopedia bodies are retained separately.

## Build Identity and Isolation

Use an independent ordinary checkout when another terminal is working on `dev`. Keep source inputs, build environments and databases outside the active development runtime. Submit code through a PR targeting `dev`; do not merge or activate its dictionary registry as part of the build.

Record the SHA-256 of the exact transferred code snapshot, input inventories, selected languages, compiler/parser/schema/export versions, and processing scope. Byte hashes replace size/mtime fingerprints. Record scope hashes and the actual processed word sequence as well as requested limits. Failed attempts retain diagnostics and never publish a successful manifest. Reuse requires the same relevant identity and accepted scope; a manifest's existence alone is insufficient.

Install dictionary build dependencies from the lockfile. In a shared local Python environment, preserve installed extras with `uv sync --inexact`; dedicated remote environments can use a frozen sync. The Parquet importer is an optional `parquet-import` extra and does not add PyArrow to normal dictionary runtime dependencies.

## Progressive Builds

Use nested complete-headword scopes:

1. A: 20–50 fixed words covering ordinary words, polysemy, multiple POS, phrases, case, diacritics, aliases, ownership ambiguity and missing-word behavior.
2. B: 1,000 words.
3. C: 10,000 words.
4. D: 50,000 words for large public sources; use measurements to decide whether another source needs it.
5. Full: rebuild from the fixed original input, never by joining sample DBs.

Each source must pass the previous stage before expanding. A failed source stops independently. Include complete WordNet references and all OpenGloss senses/edges for selected words. Extract reusable Wiktextract sample JSONL by complete groups, rather than truncating a number of JSONL records.

Example preparation and build:

```bash
uv run --no-sync python scripts/prepare_dictionary_entry_v2_samples.py \
  --source wiktextract --input /data/original.jsonl --output /build/samples/wiktextract

uv run --no-sync python scripts/run_dictionary_entry_v2_stages.py \
  --source wiktextract --input /data/original.jsonl \
  --sample-input /build/samples/wiktextract/sample.jsonl \
  --samples /build/samples/wiktextract --work /build/work/wiktextract \
  --code-identity <snapshot-sha256> --through d

uv run --no-sync python scripts/run_dictionary_entry_v2_stages.py \
  --source wiktextract --input /data/original.jsonl \
  --sample-input /build/samples/wiktextract/sample.jsonl \
  --samples /build/samples/wiktextract --work /build/work/wiktextract \
  --code-identity <snapshot-sha256> --from-stage full --through full
```

WordNet and OpenGloss stage scopes can be prepared by the stage runner. For a single audit build, use `build_dictionary_entry_v2.py` with `--source`, `--input`, `--output`, `--code-identity`, and `--report`. Optional `--inventory` pins the actual input inventory. Use a fresh attempt directory rather than overwriting an existing DB.

Private HTML builds retain every supplied record, including case variants and repeated redirect keys. Lookup prefers an exact-case key and a direct entry over a redirect with the same key; redirect chains resolve within the same DB, and cycles return a miss. Lowercase deduplication would lose distinct entries such as `A/a` or `ACT/act`.

Private dictionaries use `build_private_dictionary_entry_v2.py` with `--source`, `--mdx`, `--mdd`, `--index`, `--samples`, `--output`, `--code-identity`, and `--report`. The reusable original-HTML index is bound to both MDX/MDD hashes. `--workers` optionally uses a bounded number of parser processes, queues at most two records per worker, preserves original order, and keeps SQLite/resource writes in one process. Schema changes require a fresh audit build and runtime export; parser-only incremental rebuilds are not a schema migration path.

## Acceptance and Reports

The stage runner records input hashing and source-index preparation separately from materialization, overall phase durations, host/architecture, peak process-family RSS and free disk. Keep at least 20 GiB free unless a documented measured budget justifies a different limit. Account for original inputs, indexes, audit DBs, language outputs, runtime exports and transfer staging together. Initially run one large build per remote host.

Acceptance includes:

- Explicit supported manifest and row schema, source/word identity, SQLite integrity and foreign keys, and no import errors.
- Audit coverage and original-source parity. Unsupported or skipped parity adapters fail the gate.
- Referenced resources, aliases/case behavior, and deliberate missing-word queries.
- Ordinary model and fast JSON query agreement.
- Lean runtime validation (`validate_dictionary_artifact.py --validation-profile runtime`) and comparison of every exported formal payload. Only audit supplements and equivalent packaged resource URL changes are allowed.
- Existing backend/service boundaries and client tests, including explanation-locale selection and cached/uncached sense ownership.

Reports include payload mean/P95/P99/max and counts over 64 KiB and 256 KiB. These are review thresholds, not truncation limits. Inspect large entries against their original relation fan-out and exercise their actual query paths. A successful count check or sample is not a claim of expert semantic review or universal information preservation; state which fields and scope each check covers.

Public packages include `LICENSE.md` and `NOTICE.md` from [source license bundles](../licenses/dictionaries/). Runtime export retains them. Keep Collins/LDOCE and their original resources out of public release roots. A public release registry includes all six public package IDs and its deployment manifest hashes the actual deployable files.

## Archive and Cleanup

Collect accepted runtime artifacts, license files, source/validation reports and failed-attempt diagnostics before removing remote work. Verify transfer SHA-256, validate the downloaded DBs, and query from the final local directory before cleanup. Across architectures, compare semantic content rather than requiring SQLite files to have identical bytes.

When an active dev environment still uses the previous schema, archive a candidate under an explicit nested directory such as:

```text
dictionary-artifacts/builds/entry-v2/<build-id>/
  registry.json
  public-free/
    registry.json
    deployment-manifest.json
    free_ecdict/
    free_ecdict_zh/
    free_wiktextract_en/
    free_wiktextract_en_zh/
    free_wordnet_en/
    free_opengloss_en/
  local_collins/
  local_ldoce/
```

Do not place a new registry at a directory depth that the existing runtime auto-discovers. Do not change the active dev `.env`, replace its dictionaries, or register the candidate until the protocol code and artifacts are deliberately activated together. Large local storage may use a directory junction to a separate build volume; the registry still uses relative manifest paths.

After local acceptance, remove only the exact remote temporary roots recorded for this build. Preserve existing projects, global tools, caches and unrelated files. Record that this build's processes ended and its temporary roots are absent. Raw inputs, sample DBs and audit copies do not belong in the final runtime root.
