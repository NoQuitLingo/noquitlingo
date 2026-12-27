# Local Corpus A/B Benchmarks

`run_ab.py` is the supported interface for reusable EPUB and MDict corpus A/B
benchmarks. The implementation keeps orchestration concerns such as input
hashing, revision identity, timeouts, alternating execution order, statistics,
run indexing, and result reuse separate from the EPUB and MDict comparison
logic.

Real inputs, machine-specific configuration, logs, and reports belong under
the ignored `.local/benchmarks/` directory. Do not add them to this directory.

## Calibre EPUB reference mode

`epub-reference` builds three deterministic ledgers for each checksum-unique
EPUB: the original linear-spine source, the DOM prepared by Calibre's viewer
pipeline, and the current NoQuitLingo parser projection. It then reports text/order,
structural-semantic, resource, logical-unit coverage, and sentence-projection
gaps separately. Screenshots are not used as an acceptance oracle.

Configure machine-local paths only in `.local/benchmarks/config.toml`:

```toml
[inputs]
content_root = "<PRIMARY_EPUB_CORPUS_ROOT>"
epub_reference_extra_roots = ["<OPTIONAL_EXTRA_CORPUS_ROOT>"]

[tools]
calibre_debug = "<PATH_TO_CALIBRE_DEBUG_EXECUTABLE>"
```

Run one book, a bounded pilot, or the checksum-deduplicated corpus:

```powershell
uv run python scripts/benchmarks/run_ab.py epub-reference --file <NAME_SUBSTRING>
uv run python scripts/benchmarks/run_ab.py epub-reference --sample-manifest .local/benchmarks/epub-reference-smoke.json
uv run python scripts/benchmarks/run_ab.py epub-reference --jobs 2
uv run python scripts/benchmarks/run_ab.py epub-reference --jobs 2 --assert-gates
```

Useful options:

- `--extra-root <PATH>` may be repeated instead of local configuration.
- `--file <SUBSTRING>` and `--sha256 <DIGEST>` may be repeated.
- `--limit <COUNT>` creates a deterministic bounded pilot after filtering.
- `--jobs <COUNT>` keeps `1` inline and uses bounded spawned Python
  processes above `1`; start with `2`, then calibrate because each worker holds
  one book's parser/ledger state in memory.
- `--retain-ledgers all|failures|none` controls compressed normalized ledgers.
- `--calibre-timeout-seconds <SECONDS>` bounds each external preparation.
- `--assert-gates` makes every selected execution/fidelity/production-projection failure return non-zero.
- `--baseline-run <RUN_DIRECTORY>` compares the selected checksums with an
  archived reference run. Matching baseline exceptions remain expected; any
  new source, Calibre, NoQuitLingo projection, index, category, or resource
  regression returns non-zero.
- `--measure-candidate-resources` requires exactly one selected checksum and
  measures a production `EpubIndexCandidate` in a dedicated fresh process.
- `--force` intentionally bypasses exact-run reuse.

The report has independent `execution_status`, `fidelity_status`, and production
projection evidence. In addition to Calibre/source structure, the NoQuitLingo ledger
records retained/projected image provenance, identity-neutral block/article/index
hashes, ordered indexed-text and image hashes, legacy migration evidence,
category labels, the canonical production index-candidate count, and source
identity consistency.
An exploratory known-bad result is archived as `completed_with_failures`; a
strict red run is `failed`. An archived comparison writes
`baseline-comparison.{json,md}` and bases its exit status on regressions relative
to that run, so a matching corrupt input or Calibre failure does not become a
new failure. Expanded Calibre working directories are removed after each book;
compressed ledgers and reports remain local.

To calibrate concurrency, run the same reviewed sample with `--jobs 1`, `2`,
`4`, and `8` plus `--force`. Compare only runs whose input, candidate, harness,
and environment identities match; require the same gate outcomes, and select
the lowest wall time rather than the largest worker count. Store the
machine-specific recommendation and accepted local corpus exceptions in
`.local/benchmarks/README.md`, not in tracked documentation.

For Git baseline/candidate EPUB runs, use `--assert-no-regressions` to fail on
index-entry collapse/removal, new parser errors, quality downgrade, or durable
unit identity changes without a model-version bump. Reports always include old
and new index totals, unmatched entries, and migration coverage.

Start with the
[content import benchmarking playbook](../../docs/playbooks/content-import-benchmarking.md).
