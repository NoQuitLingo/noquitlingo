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
pipeline, and the current Lumora parser projection. It then reports text/order,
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
```

Useful options:

- `--extra-root <PATH>` may be repeated instead of local configuration.
- `--file <SUBSTRING>` and `--sha256 <DIGEST>` may be repeated.
- `--limit <COUNT>` creates a deterministic bounded pilot after filtering.
- `--jobs <COUNT>` processes independent checksums concurrently; start with one.
- `--retain-ledgers all|failures|none` controls compressed normalized ledgers.
- `--calibre-timeout-seconds <SECONDS>` bounds each external preparation.
- `--force` intentionally bypasses exact-run reuse.

The report has independent `execution_status` and `fidelity_status` fields. A
known-bad parser result can therefore be archived successfully while retaining
a red fidelity result. Expanded Calibre working directories are removed after
each book; compressed ledgers and reports remain local.

Start with the
[content import benchmarking playbook](../../docs/playbooks/content-import-benchmarking.md).
