# Review retained EPUB repairs and benchmark evidence

`epub_review.py` builds a private, portable review bundle from explicitly named
**saved JSON**. It never opens an EPUB, imports the application, runs a parser,
contacts a benchmark host, or starts a campaign. The only optional Git operation
is read-only `git show` for the profile's exact commits.

## Open a prepared bundle

From the repository root, using the repository Python:

```sh
python -B -X utf8 scripts/benchmarks/epub_review.py serve \
  --bundle .local/benchmarks/reviews/my-private-bundle --open
```

The server binds only to `127.0.0.1`. Open the private launch URL printed by the
command, not `index.html` directly. The launch URL bootstrap sets an HttpOnly,
SameSite cookie and removes the token from the address bar. Other hosts,
unauthenticated requests, directory listings, and links escaping the bundle
are rejected. Stop the server with Ctrl+C. Do not publish the generated bundle:
it contains the private titles, local provenance and archived output supplied
by its profile. This is a local review aid, not a multi-user security boundary.

The default port is **8766**. Keep the same hostname, port and browser profile
between sessions to retain browser feedback. `--port 0` chooses a temporary port;
export feedback before closing a temporary-port session. An occupied fixed port
is an error, not permission to connect to an unknown existing service.

## Review quickly

- **Review fixes:** read the reason and implementation summary; open paired text
  with changed blocks marked and their exact stored sentences expanded. Choose
  another retained example from the selector. Open the implementation patch or
  supporting receipt when needed.
- **All benchmark books:** search by title/checksum, filter historical outcomes
  or current-candidate status, and page through the complete enrolled source
  set. A historical pass is not a latest-candidate pass. Targeted document
  examples are linked separately from whole-book results.
- **Feedback:** select a verdict and add a note for a fix, case or book. Nothing
  is preapproved. Notes stay in browser storage; **Export my feedback** downloads
  JSON bound to this exact bundle. No benchmark receipt is written or changed.

A missing before/after payload is shown as missing, not synthesized from an
expected result. Receipt-only, after-only, reconstructed recorded-field deltas,
synthetic parity fixtures and original-document outputs must be labelled in the
profile. In particular, a performance repair may correctly have identical
before/after text. Synthetic SQL counts are not a real-book speedup.

The preview is intentionally not the production reader. It displays stored text,
known inline styles, sentence slices and coordinates; it does not certify fonts,
glyphs, image presentation or native interaction. Long blocks and long documents
have explicit display limits; the complete selected saved JSON remains available
for download.

## Build from an ignored local profile

```sh
python -B -X utf8 scripts/benchmarks/epub_review.py build \
  --profile .local/benchmarks/reviews/my-private-profile.json \
  --output .local/benchmarks/reviews/my-private-bundle
```

Use a **fresh output directory**. A refusal or partial build is not silently
replaced. The bundle records raw input SHA-256/size, JSON selectors, selected
payload digests, source-set conservation, and viewer asset identities. JSON and
decompressed JSON are limited to 32 MiB per reference **for this viewer only**;
this does not alter any product or benchmark limit.

Profile schema: `epub-repair-review-profile-v1`. A small concrete example is the
`profile()` fixture in `tests/test_epub_review_harness_unit.py`. Core fields:

- `title`, `candidate`, `scope_notes`: explicit human-readable scope and candidate
  identity, not an inferred release verdict.
- `expected_sources`, `expected_source_set_sha256`: count and SHA-256 of the
  sorted lowercase source SHA-256 strings, each followed by LF.
- `expected_historical_counts`: exact per-source worst historical status counts.
  Cross-host outcomes reduce conservatively to `pass < incomplete < fail <
not_completed`. The first historical schema's `fidelity: not_run` means
  `not_completed`; unknown status values are refused.
- `cohorts`: each has `id`, optional `{parser, unit}` `versions`, a `membership`
  JSON reference (`books[].sha256`, optional `relative_path`, `aliases`, `bytes`),
  and optional `baseline` (`books[].outcomes` or `assignments`). Outcomes contain
  `fidelity_status` or `fidelity`. Duplicate sources/results are refused.
- `candidate_results`: optional `{ref}` entries for bounded import receipts with
  `input_sha256` and `candidate_accepted_within_original_limits`. Even an accepted
  receipt does not imply an available parsed preview.
- `fixes`: `id`, `title`, `why`, `how`, `review_for`, `kind`, `scope`, `commits`,
  optional `cases` and `evidence`. Kinds are `correctness`, `performance`,
  `renderer` or `persistence`. An optional `repo` enables read-only patch export.
- Cases have unique `id`, `title`, `scope`, optional original `book_sha256`,
  `before`, `after`, `metrics`, `note`, `before_missing` and `after_missing`.
  Either side can be absent. A complete document has `blocks`; observations
  without parsed blocks are displayed as JSON, not promoted into parsed text.

A JSON reference is `{path, sha256?, select?, label?, identity?}`. Paths resolve
relative to the local profile; `select` traverses object keys and array indices.
Use raw-file `sha256` pins for real saved evidence, including `.json.gz` files.
No original EPUB or directory-discovery reference is supported. Keep profiles,
private extracted examples, corpus names and generated bundles out of Git.

`full_current_parsed_pairs` is deliberately zero in this version: the all-book
index admits historical statuses and bounded candidate receipts, not a new
whole-corpus before/after publication comparison. Do not describe an enrolled
8,000-source index as an 8,000-book latest-candidate replay.

## Focused verification

```sh
python -B -X utf8 -m pytest tests/test_epub_review_harness_unit.py \
  -m 'not external and not manual' -o addopts= -q
```

For browser acceptance, use the already installed Playwright/browser environment
against the generated loopback bundle. Check saved sentence differences, exact
style changes, pagination/search, refusal/missing-output labels, rapid example
selection, feedback export/reload, and a narrow viewport. No application, book
parse, external service or benchmark rerun is required.
