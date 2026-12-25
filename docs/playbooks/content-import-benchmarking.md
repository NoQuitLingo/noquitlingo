---
name: Content Import Benchmarking
description: Reusable local real-corpus A/B workflow for EPUB and MDict import changes.
---

# Content Import Benchmarking

Use this playbook when an EPUB parser, EPUB unit model, MDict reader, or related
dependency change needs validation against real local content. The supported
interface is `scripts/benchmarks/run_ab.py`. Its EPUB and MDict adapters retain
their own domain comparisons while sharing input hashing, revision identity,
timeouts, alternating execution order, statistics, run indexing, and reuse
rules.

## Public And Local Boundary

The repository contains only reusable scripts, synthetic tests, and this
procedure. Real inputs and all machine-specific state belong under the ignored
`.local/benchmarks/` directory:

```text
.local/benchmarks/
  config.toml
  index.json
  runs/
    epub/<run-id>/
    mdict/<run-id>/
```

Never commit real EPUB, MDX, or MDD files; extracted text; absolute paths;
usernames; account data; tokens; private hosts; local-only commit ids; or raw
run reports. Public scripts must use `pathlib`, command-line arguments, and
local configuration rather than assuming an operating system, drive letter,
directory layout, fixed Git revision, or particular book/dictionary filename.

## Find Existing Results Before Running

Start by listing the local archive:

```powershell
uv run python scripts/benchmarks/run_ab.py list
```

The exact archive location is known from this playbook, so do not rely on
ordinary repository search to discover ignored files. If manual inspection is
needed, address `.local/benchmarks/` directly or use a search command that
includes ignored files.

For historical review, use the completed run referenced by `index.json`. For a
claim about the current code, reuse a result only when the suite, input SHA-256
manifest, baseline and candidate code state, harness version, dependency lock,
environment fingerprint, timeout, sample selection, and repetition settings
match. Otherwise create a new run. A dirty candidate is identified by both its
HEAD commit and working-tree patch hash; recording only HEAD is insufficient.

The runner applies these matching rules automatically. Without `--force`, an
exact completed match is returned instead of executing the parsers again.

## Required Local Information

An EPUB run requires the real application `content_root`. An MDict run requires
the real dictionary root containing MDX and/or MDD files. Both runs require a
baseline Git ref; the candidate defaults to the current working tree.

The runner first checks explicit command-line values and then the ignored local
configuration:

```toml
[inputs]
content_root = "<CONTENT_ROOT>"
dictionary_root = "<DICTIONARY_ROOT>"

[baselines]
epub = "<EPUB_BASELINE_REF>"
mdict = "<MDICT_BASELINE_REF>"

[candidates]
epub = "current"
mdict = "current"
```

Place real values only in `.local/benchmarks/config.toml`; the placeholders
above are documentation, not defaults.

If required information is absent, inaccessible, or does not contain the
expected files, stop and ask the user. Use a direct request such as:

- “To run the real MDict A/B, I need the local absolute path of the dictionary
  root containing MDX/MDD files.”
- “To run the real EPUB A/B, I need the local absolute path of the application's
  `content_root`.”
- “I still need the baseline commit/ref. Please provide it, or confirm which
  locally archived baseline should be used.”
- “Does this verification also require a real-account/database/API E2E run? If
  so, please confirm the environment and test account.”

Do not guess paths, scan a user's home directory, or silently substitute
synthetic fixtures while describing the result as real-corpus validation. Real
account E2E validation is a separate layer and is not implied by a corpus A/B.

## Running The Suites

Use placeholders in shared documentation and replace them only at execution
time or through the ignored local configuration.

```powershell
uv run python scripts/benchmarks/run_ab.py epub --baseline-ref <BASELINE_REF> --content-root <CONTENT_ROOT> --assert-no-regressions
uv run python scripts/benchmarks/run_ab.py mdict --baseline-ref <BASELINE_REF> --dictionary-root <DICTIONARY_ROOT>
```

Useful EPUB options:

- `--performance-rounds 0` skips the focused performance phase.
- `--performance-samples <COUNT>` selects deterministic unchanged books across
  the observed latency range.
- `--performance-file <LOGICAL_EPUB_NAME>` may be repeated when a reviewed case
  must be measured. Never encode that local filename in the script.
- `--suite-timeout-seconds <SECONDS>` bounds each full revision run and the
  performance subprocess.

### Oversized single-XHTML memory regression

The production-candidate probe can generate a deterministic single-document EPUB,
run it under the normal worker RSS supervisor (no time deadline), and verify every
indexed sentence against an independently generated ordered-text digest:

```bash
uv run python scripts/benchmarks/_epub_candidate_probe.py --synthetic-paragraphs 80000 --max-rss-mib 768 --output .local/benchmarks/oversized-epub.json
```

Start smaller to check the environment, then increase paragraph count. This uses
temporary disk storage and may take minutes; it never imports content into the
application database. For a real book, replace `--synthetic-paragraphs` with
`--input <EPUB_PATH>`. Record peak RSS, wall time, artifact key and index counts.
Run the real-corpus A/B as well: successful completion under a cap is not proof
that CSS, source ranges, images, locators, migration maps or article text survived.
Keep the original failed bounded run and any uncapped baseline measurements as
separate evidence; never raise the production cap to make a benchmark green.

### Calibre EPUB structural reference

Use `epub-reference` when correctness must be checked against the DOM prepared
by a pinned Calibre viewer pipeline rather than only against another Git
revision. Configure `tools.calibre_debug` and optional
`inputs.epub_reference_extra_roots` in the ignored local configuration, then
start with one checksum and grow the sample only after it completes:

```powershell
uv run python scripts/benchmarks/run_ab.py epub-reference --file <NAME_SUBSTRING>
uv run python scripts/benchmarks/run_ab.py epub-reference --sample-manifest .local/benchmarks/epub-reference-smoke.json
uv run python scripts/benchmarks/run_ab.py epub-reference --jobs 2
uv run python scripts/benchmarks/run_ab.py epub-reference --jobs 2 --assert-gates
```

The mode inventories every path, deduplicates execution by SHA-256 while
preserving aliases, reports corrupt inputs separately, and archives compressed
source, Calibre, and NoQuitLingo ledgers as `source.json.gz`, `calibre.json.gz`,
and `noquitlingo.json.gz`, respectively. Ledger schema 4 uses `noquitlingo` for
the application result. Compare runs from the same schema; keep older archives
unchanged. The benchmark compares Calibre structural evidence and
runs the canonical production `EpubIndexCandidate`. `--jobs 1` runs inline;
higher values use bounded spawned Python processes so CPU-heavy DOM and parser
work does not contend on one interpreter GIL. Start with `2` and calibrate before
a full run because every worker holds one book's source, Calibre, and NoQuitLingo
ledger state in memory. Calibrate with one unchanged reviewed sample at
`--jobs 1`, `2`, `4`, and `8` plus `--force`; compare only identical run
identities and choose the lowest wall time that preserves the same gate results.
Keep the machine-specific winner in `.local/benchmarks/README.md`. Reference
normalization excludes image `alt` and non-rendered comments/processing
instructions from body text. Calibre prepared-DOM special nodes (`s=c`/`s=o`)
discard their metadata
payload while preserving visible tail text. Hard gates include retained
image-event/block conservation, image-profile projection, non-empty index output
for parsed articles, and source-item identity consistency. Each completed book
also records identity-neutral block/article/index hashes, ordered indexed-text
and image hashes, legacy migration evidence, and structural category labels.

Use `--baseline-run <RUN_DIRECTORY>` after freezing a before-change run. The
comparator requires the same checksum set, ledger/normalization schema, and
Calibre version. It writes `baseline-comparison.{json,md}`, accepts only exact
matches for baseline exception outcomes, and returns non-zero for any new
source, Calibre, NoQuitLingo projection, production-index, category, or measured
resource regression. This compares archived output; it does not execute a Git
revision.

For a reviewed single checksum, `--measure-candidate-resources` runs the real
production `EpubIndexCandidate` in a dedicated fresh process and records wall
time, peak RSS, and canonical/gzip artifact bytes. Do not use it with a
multi-book selection.

`execution_status=completed` does not imply `fidelity_status=pass`. An
exploratory red run archives its report as `completed_with_failures` and exits
zero; `--assert-gates` marks the run failed and exits non-zero on any selected
execution, fidelity, or production-projection failure. Do not weaken a gate to
make a baseline green. Use `--retain-ledgers failures` after the immutable
pre-change run if disk usage matters. The Calibre executable is a local
development oracle and must never become a production runtime dependency.

Useful MDict options:

- `--file-timeout-seconds <SECONDS>` bounds each MDX/MDD worker.
- `--reference-readmdict` adds an independently licensed local reference run
  when that optional tool is available. Without it, candidate content is
  compared directly with the project baseline.

Use `--candidate-ref <REF>` to compare two committed revisions. Use `--force`
only when a matching result exists but a fresh measurement is intentionally
required.

## What A Run Records

Each run stores a sanitized input manifest, code identities, environment and
dependency fingerprints, options, raw domain results, comparison reports, and
logs. Input manifests contain logical relative names, sizes, timestamps, and
SHA-256 values; they do not contain the input root. Reports may contain logical
filenames and therefore remain local even though they exclude absolute paths.

Correctness comes before speed:

- **Lower-level EPUB revision isolation:** `_epub_runner._load_provider_type` currently loads only the historical provider file and imports its helpers from the current checkout. That is not a valid before/after oracle for changes in the canonical parser, codec, planner, or shared services. For those changes, use immutable pre-change reference ledgers, or run the current measurement harness separately against complete `git archive` source snapshots, then use the existing comparator/migration analyzer on the two outputs. Record the full baseline revision, frozen candidate patch hash and identical input manifest. Do not claim lower-level parity or historical performance from the provider-only loader; its in-process alternating performance mode has the same isolation limitation. Archive copies are not Git worktrees and must stay under ignored local storage.

- MDict compares completion/error status, record counts, ordered content
  hashes, and optional reference parity before reporting speedups.
- EPUB compares input hashes, parse errors, body and article hashes, TOC and
  locator structure, production index-entry counts/unmatched entries, assets,
  source-id collisions, unit-model evidence, and migration coverage before
  running interleaved performance samples. `--assert-no-regressions` fails on
  index collapse/removal, new runner errors, quality downgrade, or durable
  identity changes without a model-version bump.
- Heading-split chapters without fragment IDs are matched by their explicit physical sentence range inside the document, not document path alone. An identical chapter list must compare equal, while changed ranges or source IDs must still fail the identity gate. If a comparator defect is proven against archived identical output, retain the original failed report and produce a separately named corrected comparison; do not overwrite evidence or rerun parsing solely to recompute comparison.
- Performance samples warm both implementations, clear parser caches, alternate
  execution order, repeat runs, and report medians. Treat results from another
  machine or dependency environment as historical evidence, not a current
  performance gate.

## Preserving A Local-Only Baseline

If a baseline commit is no longer reachable from a branch or tag, protect it
from Git garbage collection with a local custom ref before relying on it:

```powershell
git update-ref refs/local/benchmarks/<BASELINE_NAME> <COMMIT>
```

Record the custom ref in `.local/benchmarks/config.toml`. A normal branch push
does not publish this namespace, but an explicit refspec or `git push --mirror`
can; never mirror local benchmark refs to a public remote.

## Before Committing Benchmark Tool Changes

Run focused tests and lint, then inspect the tracked diff for local data. At a
minimum, reject drive-letter paths, user-home paths, real corpus names, private
addresses, credentials, and fixed local-only revisions. It is acceptable for
the ignored local configuration and run archive to contain the information
needed to reproduce a run; it is not acceptable for tracked files to contain
it.
