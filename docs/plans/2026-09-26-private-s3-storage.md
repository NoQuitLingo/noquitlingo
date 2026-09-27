# Private uploads and optional S3 storage

## Agreed scope

- Backend deployment setting; local disk remains the default. No client-managed bucket credentials.
- S3-compatible storage uses SigV4, HTTPS and a private bucket. Backblaze's non-master application key passed live write/read/Range/privacy/exact-version cleanup checks.
- All durable user uploads are in scope: Reading, audiobook packages, avatars and Podcast review audio. Parsed wordbook/OPML records remain in the database; temporary transcription inputs remain temporary.
- Uploaded content is private to its owner. Catalogs, counts, collections, units, bundles, covers, media and derived resources must agree. Prefixes are organization, not authorization.
- Legacy operator-imported books, audiobooks and comics are assigned explicitly to account ID 1 by a dry-run-first migration. Files, item/unit identities and learning progress remain unchanged. No production deployment or migration is authorized by this work.

## Status and repeatable provider check

Provider verification, a standalone S3 foundation, and the legacy ownership adoption tool are implemented in this preparatory phase. The adoption tool has been tested on synthetic SQLite and PostgreSQL data; it has **not** been run on production. See [S3 Storage Foundation](../playbooks/s3-storage-foundation.md) for the storage interface and [Database Management](../playbooks/database-management.md#legacy-content-ownership-preparation) for the independent ownership migration.

Per the follow-up scope decision, product S3 integration, ownership enforcement, deduplication changes, and upload/parsing/indexing orchestration are **deferred for design discussion**. Current product access and filesystem behavior remain unchanged. Setting AWS credentials does not enable a storage backend.

```bash
# Read-only credential/bucket check
uv run scripts/verify_s3_access.py
# Explicit synthetic write/read/Range/privacy/delete check
uv run scripts/verify_s3_access.py --write-probe
# Deterministic diagnostic regression tests; no provider access
uv run pytest tests/test_verify_s3_access_unit.py -q
```

The script consumes `.env` internally (or the file selected by `--env-file`), prints only sanitized verdicts, and never changes the file. A cleanup failure includes only its random probe ID for operator follow-up. The S3 bucket ID is not required. Backblaze master keys can pass Native API authorization but cannot authenticate to S3; use an ordinary application key.

## Observed production baseline (read-only)

Release v0.6.29; Alembic d1a4b7c9e203; PostgreSQL 17.11. Healthy services, but root filesystem 97% full with about 1.6 GiB available. Two active accounts exist, including administrator ID 1. No managed-upload assets/claims/sessions exist. The index contains 299 active Reading books, two local audiobooks and four comics, plus an RSS audiobook. Library files use about 3.6 GiB and content caches about 1.75 GiB. Do not automatically delete files or lower disk reserves.

## Preparatory-phase verification

- Full backend fast gate: 3,948 passed, 44 skipped (opt-in suites remain excluded).
- Real PostgreSQL synthetic rehearsal: additive migration, idempotent adoption, and competing-owner serialization passed. The disposable database was removed.
- Live Backblaze module check: upload, receipt verification, checked download, Range, signed GET/HEAD, anonymous denial, and exact-version deletion passed. The synthetic object was removed.
- Isolated local backend startup and `/api/verify/health`: healthy, database connected. The temporary backend/database were removed.
- No production migration, deployment, legacy-file upload/deletion, product admission change, or parser/indexer rewrite was performed.

### Tencent COS compatibility follow-up

- Tencent's [S3 compatibility guide](https://cloud.tencent.com/document/product/436/41284) requires virtual-hosted addressing for buckets created since 2024-01-01. Live path-style probes returned 403; virtual-hosted addressing passed with the same credentials. Both the module and diagnostic now request virtual-hosted addressing, retaining the SDK's fallback for non-DNS-compatible Backblaze bucket names.
- The application keeps `AWS_REGION` as its explicit region setting, not `AWS_DEFAULT_REGION`. An empty region infers Backblaze's region or falls back to `us-east-1`. Tencent passed the complete module check with both explicit `ap-chengdu` and the empty-region fallback.
- Live Tencent checks passed: upload, receipt verification, checked download, Range, signed GET/HEAD, anonymous denial, private bucket ACL, deletion and absence verification. Only synthetic probes were used and cleanup was verified. The alternate env file was consumed as runtime configuration without displaying or modifying it.
- Explicit module configuration ignores SDK environment/profile endpoint overrides. The final backend fast gate passed: 3,960 passed, 44 skipped. Isolated HTTP startup health was healthy with the database connected and zero errors; the temporary runtime was removed.

## Deferred product integration and acceptance boundaries

The original full-product checklist below remains for the next design phase; the preparatory work does not claim end-to-end product S3 support.

1. Persist owner identity and storage location independently of the current default; switching the default must not relocate or lose existing files. Deduplication and tombstones are owner-scoped.
2. Keep authenticated routes provider-neutral. Network/storage waits run outside database transactions and off the event loop. Stable product errors must omit keys, paths, provider messages and credentials.
3. S3 is durable storage, not an additional mirror. Validation/indexing may stage locally, but published source bytes must be evictable and recoverable. Preserve exact revision checks, Range responses, restart recovery and deletion semantics.
4. Migration preflights the explicit account, rejects ownership conflicts, preserves identities, defaults to dry-run, and is idempotent. It does not upload or delete legacy bytes.
5. Verify two-user allow/deny behavior on local and S3, same-byte uploads by different owners, settings changes, incomplete publication/recovery, cold reads, Range playback, avatar privacy, review audio, and migration invariants. Live provider tests are opt-in and clean up only their own synthetic objects.
6. Run the matching full backend gate and real HTTP journeys before declaring the feature complete. Production-data rehearsal is required separately before deploying a schema/ownership change.

## Integration risks to address explicitly

- The filesystem upload store, Reading scanner and Audiobook provider currently assume source bytes exist permanently. Uploading a second copy to S3 does not implement offloading. Remote inventory and indexed identity must survive an empty local cache and scanner stale-item cleanup.
- Materialization needs bounded capacity, single-flight publication and leases through streaming/cancellation, including non-request indexing and transcription tasks. Shared parsed-artifact paths must not be evicted while another reader uses them. Canonical parser artifacts cannot simply be treated as disposable unless their exact active revision is recoverable.
- Remote publication needs durable recovery/cleanup receipts for partial uploads and crashes. Persist object version IDs; Backblaze deletion without a version may leave billable historical bytes. Do not drop a database reference before remote deletion is recoverable.
- Ownership must filter narrow inventory/count projections and direct identity shortcuts, not only catalogs. Audit `instance_library_access`, `source_summary_service`, `content_index_query_service`, `content_progress_service`, Comic OCR/revision access, Audiobook media/transcription, and collection AI inputs.
- Bind private media capabilities to owner plus resource and recheck current ownership. Existing operator-audiobook URLs and public avatar URLs need an authenticated cross-client replacement when their content becomes private.
- Global Reading deduplication includes the SHA uniqueness constraint, directory identity, generated OPF identity, recovery lookup, removal and tombstone behavior. SQLite's immutable local migration ledger and PostgreSQL Alembic both need an explicit, data-preserving conversion; `create_all` is not a migration.
