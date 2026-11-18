---
name: Context-Aware Image Generation
description: Use when modifying sentence/context image generation, WordInspector image-check streaming, or generated image storage.
---

# Context-Aware Image Generation

Use this playbook when changing visual-aid generation for word or sentence explanations.

## Ownership

- App-lived service: `app/services/ai_tools/image_generation.py`, injected by `ContentRuntime`.
- Native validation: `app/services/ai_tools/generated_image_preparation.py`.
- Request/response schemas: `app/models/ai_tools/image_schemas.py`.
- Provider: Zhipu GLM-Image, gated by `ENABLE_IMAGE_GENERATION`.
- Retained-byte conversion: `app/services/ai_tools/generated_image_migration.py` and `scripts/migrate_generated_images.py`.

## Runtime Contract

The shared LLM service evaluates image usefulness alongside text explanation.
`WordInspector` receives an `image_check` SSE event; an explicit visualization
action starts generation. Do not introduce a feature-local LLM client.

The cache remains **shared by word/context across authenticated active accounts**.
It is not a private Library Entry or a per-user image grant. Cache UUIDs retain
bytes through a typed object link and an exact `generated_image` liveness
reference. Equal bytes can share physical storage without merging cache records.
The normalized sentence hash and word identity remain unchanged.

- Cache reads select only identity/link/MIME metadata, never inline image bytes,
  sentence or prompt. Known inline, incomplete or inconsistent records fail
  closed; they never regenerate automatically or fall back to old byte columns.
- `ENABLE_IMAGE_GENERATION=false` blocks new provider generation, not reads of
  existing managed images. A disabled cache miss is a safe unavailable response.
- At most two distinct provider flights and 32 waiters are admitted; there is no
  pending generation queue. One departing waiter cannot cancel shared work; the
  last waiter drains native/provider/SQL ownership before cleanup.
- Provider metadata is bounded to 64 KiB; images stream into an admitted workspace
  in at most 64 KiB chunks, with a 16 MiB input limit. Redirects and nonidentity
  content encoding are refused. Only the fixed generation endpoint receives the
  provider bearer; the separate HTTPS result fetch does not. Its URL is supplied
  by the trusted provider, not the client; this is not a general URL-fetch API.
- A bounded fresh worker fully validates a single-frame PNG/JPEG/WebP with a
  40-megapixel ceiling. It preserves exact bytes rather than reencoding. Publish
  the immutable receipt before short SQL activation of cache/link/reference.
  Close SQL before provider, file and native waits.
- Cross-process uniqueness conflicts converge only on the named word/context
  constraint; unrelated integrity errors remain failures. Losing candidates
  release their own publication, never another record's reference.
- Generation failures record the failing phase and finite exception/code facts,
  never prompts, provider messages, paths or URLs. Abandonment failures are recorded
  separately and cannot replace a primary error/cancellation; unfinished intent
  remains available to startup recovery. A cleanup failure after otherwise
  successful work still fails the request.
- Startup retires only exact interrupted `generated-image-request:{uuidhex}`
  holds before generic journal reconciliation. Operator/migration keys are not
  request retries. Shutdown drains image work before shared storage closes.

## Authorized Presentation

POST returns only a canonical same-backend `/api/generated-images/{word}` path
with `context_hash`. It never returns provider locations or credentials.
Every GET/HEAD/conditional request rechecks the active authenticated account and
exact ready cache reference before private/no-store managed-byte transport.
Metadata-only HEAD/304 reads do not open provider bodies. Range delivery remains
server-owned.

`packages/api/src/endpoints/generatedImages.ts` admits only that canonical path.
Decoding validates the word; fetch uses the original encoded path, never its
decoded form. Literal percent characters remain valid word data. Credentials
belong in fresh bearer headers, not query parameters.

Web uses a bounded, deadline-limited authenticated read and a view-owned Blob URL,
revoked on replacement, close or admission retirement. Mobile uses `expo-image`
with fresh headers, `cachePolicy="none"`, admission/runtime/foreground fencing and
bounded renewal. Its presentation-only leaf accepts local Storybook fixtures;
the production owner never grants a data-URL bypass. Shared generation attempts
retire across lookup, account and runtime changes, including late completion.
The isolated generated-image node in `tests/e2e/test_managed_audiobook_browser.py`
uses actual Books upload/chapter selection, word lookup, SSE and visualization.
It verifies decoded Blob bytes, close/reopen retirement, shared-account reuse and
anonymous/revoked GET/HEAD/conditional denial. Only external image/LLM seams are
controlled. Mocks and browser checks do not establish native network/decoder or
Electron behavior; qualify those runtimes separately.

## Schema And Explicit Retained-Byte Conversion

`5fb8c1d3a6e7` / Desktop revision 23 adds a nullable `managed_object_id` with
`RESTRICT` and requires exactly one representation: inline bytes or a typed link.
DDL preserves every cache UUID, word/context identity, sentence/prompt, model/MIME,
timestamp and historical byte sequence, including invalid/empty values. It does
not call providers, convert bytes or infer liveness. Populated links block a
structural downgrade; use coordinated backup recovery.

`scripts/migrate_generated_images.py` is dry-run-first and offline. It neither
starts the App nor upgrades schemas. Normal settings select the source database
and target storage. Never inspect or copy secret environment files to run it.

1. Rehearse against a verified current backup and stop every App/image writer.
   `--acknowledge-offline` is an operator assertion, not a distributed lock.
2. Review `uv run scripts/migrate_generated_images.py --dry-run`. Aggregate counts
   and a fingerprint bind source database identity, target, complete bounded
   metadata, exact bytes and any explicit attempt. Invalid, empty, over-budget or
   changed history blocks application and remains intact for explicit review.
3. Apply only the reviewed inventory:
   `uv run scripts/migrate_generated_images.py --apply --expected-fingerprint <sha256> --acknowledge-offline`.
   Rows are keyset-paged (128 default, 256 maximum). The private temporary inventory
   is capped; one BLOB is staged via at most 64 KiB SQL reads, with each session
   closed before file/native work. No full BLOB hydration or provider generation.
4. Final short SQL locks recheck complete metadata and bounded chunk hashes,
   including same-length changes, then atomically attach the exact object reference
   and replace inline bytes with the link. Cache identity, historical metadata and
   original byte content are unchanged. Chunk hashes are transient conversion
   guards, not a new persistent storage format. Already-linked rows are not repaired.
5. Partial progress is not success. Review a fresh remaining inventory. Nonterminal
   verified receipt replay does not repeat PUT; a handled failed journal stays
   terminal. After diagnosis, an operator may choose a canonical lowercase UUID
   `--attempt-id` for both a new dry-run and its approved apply. No attempt is
   generated automatically and old journals are never reset or deleted.

Unit, native and SQLite/PostgreSQL × local/deterministic-S3 tests cover these
boundaries. Restored-production-backup rehearsal, live-provider qualification and
cross-client runtime acceptance remain separate cutover requirements.
