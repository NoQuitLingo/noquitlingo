# S3 storage foundation

## Scope

The SDK and managed-file lifecycle are implemented infrastructure. Selected
domain intake/readers now integrate them; the implementation plan records the
remaining cutovers and release gates. Configuring S3 alone neither migrates
legacy files nor assigns library access. `CONTENT_ROOT` remains authoritative
for unmigrated paths. Dictionary sources and compiled dictionary artifacts are
outside this migration: retain their existing storage, mounts and configuration.
Learning progress and other relational state remain database-owned, not S3 blobs.
Do not delete local originals or assume complete product S3 integration from these
primitives alone. The explicit retained-book journal
has domain adapters for [EPUB](content-protocol-epub.md#offline-retained-epub-relocation),
[PDF](pdf-runtime.md#offline-retained-pdf-relocation),
[Comic](comic-content-protocol.md#offline-retained-comic-relocation), and
[Audiobook](audiobook-system.md#offline-retained-audiobook-relocation).
They require approved input maps, an offline maintenance window and exact SQL/
receipt fences; they are not startup discovery or automatic legacy repair.
[Historical Audiobook/RSS transcript conversion](audiobook-system.md#offline-historical-transcript-conversion)
is a separate reviewed SQL-text operation; it retains public identities and private
choices without publishing media or a new permanent subtitle file.

For the complete feature, read the [target design](../plans/2026-09-27-s3-product-storage-design.md),
then the [implementation/migration plan](../plans/2026-09-27-s3-product-storage-implementation.md).
They define managed local/S3 storage, private libraries, member-packed book artifacts,
forward-navigation read-ahead, and optional CF book/image/comic/PDF delivery.
Managed audio storage remains in scope but audio delivery stays on the server;
CF PDF block caching is separately gated. None of that integration is implemented
by this foundation. This playbook describes only the current module contract;
experiment reports are not implementation instructions.

## S3 module

`app/services/core/s3_storage.py` owns explicit S3-compatible configuration,
SigV4 client construction, streamed upload/download, bounded Range reads,
closeable full/Range body streams, short-lived signed GET/HEAD URLs, and
exact-version deletion. Callers and tests
use `S3ObjectStore`; the injected SDK client is an internal testing seam.

- All operations are synchronous/blocking. Use a worker thread outside database
  transactions when calling from async code. The caller owns the store lifecycle
  and must let in-flight workers finish before closing it. Retain the synchronous
  SDK behind the shared worker owner rather than introducing an async dependency
  without a demonstrated concurrency need. `async def` alone
  would not make SDK calls or file hashing non-blocking.
- Credentials are server-only. Construction is explicit and lazy with respect to
  application startup; there is no global store or automatic provider fallback.
  The SDK must not inherit endpoint overrides from its environment/profile after
  the module's configuration has been resolved.
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_BUCKET_NAME`,
  `AWS_ENDPOINT_URL`, and optional `AWS_REGION` configure the module.
  An absent endpoint uses AWS; a scheme-less explicit endpoint becomes HTTPS.
  Backblaze endpoints supply the region when `AWS_REGION` is empty; all other
  endpoints then default to `us-east-1`. For Tencent COS in Chengdu, explicit
  `AWS_REGION=ap-chengdu` and the empty-region fallback both passed live module
  checks. The module passes the region explicitly: `AWS_DEFAULT_REGION`
  is not an application setting. Endpoints must be HTTPS origins without
  userinfo, paths or query strings.
- Clients request virtual-hosted addressing, required by Tencent COS for buckets
  created since 2024-01-01 and supported by AWS/Backblaze. See
  [Tencent's S3 compatibility guide](https://cloud.tencent.com/document/product/436/41284). The SDK retains path-style fallback for non-DNS-compatible
  bucket names, such as mixed-case Backblaze names. Provider selection is by
  endpoint, not `AWS_S3_PROVIDER`; no provider label or extra SDK is needed.
- Use a private bucket. Backblaze requires an ordinary application key, not its
  master key. The bucket ID is not needed. Do not grant public ACLs or expose
  storage references in product responses.
- Allocate a key with `S3ObjectStore.new_key(namespace)` before calling
  `upload_file(path, key=key)`, so a future publication journal can persist intent
  before a possibly ambiguous PUT. Keys live under `lumoralingo/<namespace>/`;
  use each key for one immutable object, never client filenames or overwrites. Namespaces are organization, **not authorization**. The
  future product layer must authenticate, authorize and persist ownership.
- Persist the returned token-free object reference, including endpoint, bucket,
  key, version ID, ETag, size, content type and SHA-256. References are bound to
  their configured endpoint/bucket. Changing settings does not move objects.
- Uploads are single PUTs, bounded to 5 GiB. Multipart/resumable transfer and
  durable crash/orphan recovery belong to a future publication design. A network
  error after PUT is ambiguous; never claim it proves no object was written.
- Downloads stream to a sibling temporary file, verify byte count and SHA-256,
  then atomically replace the destination. A failed download retains the old
  destination. The caller supplies and owns the destination path.
- `read_range` is bounded to 8 MiB. `open_read` instead opens one GET for a
  complete object or inclusive range and returns a closeable `S3ObjectStream`.
  Reads are individually bounded; total streamed size is not the helper's 8 MiB
  limit. Both validate exact length/range; streaming checks truncation/overrun at
  EOF without claiming whole-object SHA verification. Early consumer close is
  allowed. The store refuses to close while a body/open operation is outstanding.
- `app/services/core/storage_work.py` owns a finite blocking-worker pool and
  bounded, deadline-limited admission. Cancellation drains actual blocking work
  before releasing its slot/input. Submitted calls detach their input references
  before Future completion, and detachable result holders transfer output out of
  both executor and asyncio Futures. Completion callbacks may still be executing
  when the request resumes; their frames must not retain payloads after admission
  retires. Acquisitions supply `discard` to close an otherwise unclaimed body/lease;
  shutdown drains even under repeated cancel. Domain owners still retire their
  own drained failure frames, close streams and retain file/client ownership for
  the entire operation lifetime. This primitive does not move product reads to S3.
- Signed read URLs expire within 15 minutes and are returned as `SecretStr` to
  discourage accidental logging. They are bearer credentials, not durable
  references. Persist neither signed URLs nor provider exception messages.
  `presign_exact_read` is the internal gateway seam: its redacted immutable result
  carries the HTTP method, secret URL and exact signed `If-Match`/optional `Range`
  headers. Send those headers unchanged; omitting/changing a signed header must
  not yield content. Version binding remains in the signed query. HEAD cannot
  request a range, and streaming ranges are not subject to the in-memory 8 MiB
  helper limit. Signing performs no object read or permission check. Existing
  URL-only `presign_read` behavior is unchanged. The external foundation probe
  covers both contracts on a preallocated synthetic object with exact cleanup;
  this does not qualify the Worker or replace live application admission.
- Delete the exact recorded version when present. For unversioned AWS objects,
  deletion is by the module-generated immutable key; never overwrite these keys
  externally. Deletion does not sweep other versions, prefixes or buckets.
- Stable `S3StorageError` codes hide SDK messages, keys, URLs, paths and secrets.
  SDK debug/request logging must remain disabled in deployed applications.

## Managed-file lifecycle

`managed_storage.py` supplies the two immutable byte adapters. Local publication
uses create-only atomic links under an approved managed root, not caller filenames
or in-place replacement. Recorded receipts select their original location even
when the new-publication default changes. Ordinary local ranges use that managed
boundary without a cold whole-source hash or duplicate snapshot.

`managed_files.py` owns short-session publication, verified byte deduplication,
operation/component replay, current object leases and exact-reference cleanup.
Alembic `f3c6d9e1a425` and Desktop ledger revision 11 add internal object,
publication and finite-domain liveness-reference tables. They do not migrate
existing product files, assign library access or expose a new public object API.

- Persist intent before PUT; persist exact receipts before activation. A duplicate
  operation cannot write again or change its expected bytes. Independent callers
  converge through the DB dedup claim, not just a process-local lock.
- A failed upload remains failed. Explicit reconciliation can recover a lost PUT
  receipt and retire its orphan, but cannot reactivate that failed operation.
  Interrupted non-terminal publications can be verified and completed without
  repeating PUT. Recorded receipts and intended byte identities must agree.
- Domain activation commits its typed link and managed liveness reference in the
  same transaction, then releases the preparation publication. References are
  internal retention evidence, **not** account permission. After its own workers
  drain, a failed/canceled domain owner may `abandon_publication`: missing intent
  is harmless, pending intent becomes failed and ready intent is released. This
  does not fail the shared byte object or another intake. Later reconciliation
  cannot revive the abandoned operation, even if its ambiguous PUT succeeded.
- `StorageWork.resource` reserves finite teardown ownership before opening a
  provider body. Its close waits for the shared worker pool without the ordinary
  admission cap/deadline; an overloaded pool must not release a byte lease while
  leaving that body open. The reservation is not a permanently occupied worker,
  so single-worker streaming still works. Resource admission stays bounded (16
  by default), and pool shutdown waits for these owners. Repeated cancellation
  drains acquisition/discard/close before capacity or leases are released.
- Last-reference retirement lasts 30 days. Reattachment and deletion serialize
  on the object row; process-owned reader/materialization leases also prevent
  collection. Deletion claims block new attachments. Failed deletion keeps its
  exact receipt and can be reconciled; no prefix/bucket sweeps occur.
- `StorageReadCache` coalesces exact immutable misses and leases bytes through
  decoding. One byte budget includes retained bytes, borrowed decoder workspace
  and fill/builder overhead. Retention may be disabled; that does not disable
  bounded foreground reads. Speculation has separate count/byte limits, cannot
  evict foreground entries, and reserves a foreground fill slot. `borrow_range`
  can lease an exact readonly subview from a completed or in-flight containing
  range with the same full receipt. One physical GET owns one buffer, task and
  charge, including gaps; partial overlap falls back to an exact read rather
  than stitching spans. An optional caller-proposed expansion is bounded to
  128 KiB and actual spare retention/memory/fill capacity. It cannot trigger
  eviction beyond the mandatory read's admission or make that admissible read
  fail. Widened parents retain optional eviction priority. Decoder chunks release
  their views before the shared parent charge retires, and last-consumer cancel
  drains physical IO before object-lease release. Ordinary `cached_range` still
  returns bytes. These primitives do not decide to prefetch or authorize cached
  content; foreground-navigation intent and neighbor admission belong to readers.
  `build(key, maximum, loader)` shares a generated immutable byte result under the
  same owner: reserve twice the strict output ceiling, then shrink to measured
  bytes after the loader settles. Builders separately reserve their decoding and
  projection workspace and drain it before returning. The cache retains bytes,
  never model trees or admission. Exact/build mode or ceiling collisions fail
  closed, and generated entries cannot participate in range reuse.
- `DiskBudget` is shared by `StorageMaterializations` and `StorageWorkspaces`.
  It accounts pending writes, total reserved bytes and physical free space.
  Materialization verifies downloads, shares equal misses and evicts idle files
  only. Eviction detaches a victim before asynchronous unlink, so a new reader
  cannot acquire a lease on the pending deletion. A leased local managed input
  needs no cache copy; normal streams/ranges need no disk-cache slot.
- `StorageWorkspaces.acquire(ceiling)` reserves an owned preparation directory
  across parsing/native work and publication. Only idle materializations can be
  evicted to admit it, never another job or active lease. Creation also reserves
  `StorageWork.resource` teardown ownership: foreground queue saturation/deadlines
  cannot skip removal, even under repeated cancellation. Cleanup drains before
  releasing capacity; failed removal retains its reservation. All preparation
  reservations stay conservatively unwritten while native work can grow.
  Reading one-shot intake now reserves the shared budget before reception;
  `DiskReservation.finish(size)` shrinks it once to measured immutable bytes.
  Its direct native preparation holds a separate 2 GiB workspace through managed
  publication. Resumable sessions reserve declared input bytes across transfer and
  preparation. Durable offsets reduce only pending-write free-space accounting,
  never the logical reservation; restart restores existing bytes without charging
  a second physical copy. All retained inputs are admitted before jobs/startup
  upload admission. A reduced budget fails closed without deleting valid input.
  Audiobook workspaces reserve bounded expanded/copied bytes plus metadata/cover
  overhead. Failed cleanup retains capacity; only actual deletion releases it.
- Pass the admitted `ProcessWorkspace` into `run_in_fresh_process`. It routes
  Python/native/SQLite temporary data and cwd inside that worker, without
  changing the API process environment. Managed EPUB scratch uses explicit,
  private SQLite files there; legacy callers retain anonymous OS-cleaned DBs.
  The supervisor observes byte/entry limits and free space off the event loop,
  stops the entire native tree on failure, and checks again after it stops before
  accepting a result. This is **not an OS sandbox or hard filesystem quota**:
  output can grow between observations; unlinked native temporary files may not
  appear in directory totals, so physical free-space headroom remains required.
  On Windows, stat each path rather than trusting `DirEntry.stat` enumeration
  sizes, which can miss growth while a native writer keeps its handle open.
- `create_managed_files` is an explicit runtime factory owned by
  `content/runtime.py`; the outer App lifespan awaits its cancellation-safe
  shutdown after upload workers. It validates locally and makes no remote startup
  request.
  `CONTENT_STORAGE_BACKEND=local|s3` selects new managed publication (default
  `local`), not a migration. Work/cache budgets are controlled by
  `CONTENT_STORAGE_WORK_BYTES` (4 GiB), `CONTENT_STORAGE_MIN_FREE_BYTES` (2 GiB),
  `CONTENT_STORAGE_MEMORY_BYTES` (64 MiB), and
  `CONTENT_STORAGE_READ_CACHE_BYTES` (32 MiB; zero disables retention). Retention
  cannot exceed the total memory allowance. These are finite initial limits, not
  measured user-capacity guarantees. Credentials remain the existing `AWS_*`
  settings. Optional delivery configuration is independent; its initial authority
  contract is described below. Configuration alone does not qualify a Worker.

### Optional delivery authority (images, chapter cores and PDF bytes)

`content/core/content_delivery.py` is App-owned and keeps logical access separate
from S3 signing. `/api/content/delivery/resolve` accepts strict version-1 selections
for managed prepared book covers, qualified EPUB/Comic original images or PDF
documents. It returns provider-neutral
read and independently authenticated server routes, bound to the exact current
revision and representation validator. Managed prepared book-cover metadata also
uses `/api/content/delivery/cover/{SourceItem.id}/{variant}`. Existing content/media
endpoints remain available. This API is not an arbitrary object, URL, path or
byte-offset proxy.

The stable cover GET serves ordinary image bytes in one request when edge is
disabled, ineligible or not requested. Updated clients opt in with
`X-Lumora-Accept-Delivery: v1`; only an eligible GET with a body can return
`application/vnd.lumora.delivery+json` containing the existing resolution. HEAD,
304 and invalid ranges are decided after live admission without minting a
capability or fetching provider bytes. The route varies on the negotiation header
and is private/no-store even on refusal. `v` is only an opaque cover cache buster;
renewal must supply the original `revision` and `validator` together. The asset
principal preserves the presented access token's verified epoch/expiry. Existing
refresh-cookie and Local-Only image admission stay server-only; a reread account
epoch can never upgrade an old token into a current capability.

- `CONTENT_DELIVERY_BACKEND=server|edge` defaults to `server`, independently of
  storage. Edge settings are validated locally only when enabled; startup makes
  no Cloudflare request. Configure a trusted HTTPS origin in
  `CONTENT_DELIVERY_CLOUDFLARE_URL`, a stable deployment slug in
  `CONTENT_DELIVERY_DEPLOYMENT_ID`, and a securely injected
  `CONTENT_DELIVERY_SERVICE_SECRET`. Production-strength backend `SECRET_KEY`
  must be distinct from service credentials. Disable/recreate to return new
  resolutions to server transport; no publication or upload changes are needed.
- Eligibility is deliberately narrow: whole prepared WebP book covers and
  import-qualified original JPEG/PNG/WebP images, with transferred and decoded
  sizes each at most 2 MiB, on receipts bound to the configured B2 or Tencent COS
  store. COS uses the SDK's virtual-hosted bucket addressing and the same SigV4,
  exact-object, validator and body-integrity checks; no arbitrary S3/custom host
  becomes edge-eligible. Originals
  use exact `images/{64hex}` EPUB keys or opaque Comic `pages/{index}` keys; ZIP
  members carry their import-qualified stored/deflate extent and CRC. No archive
  discovery/extraction happens at the edge. Local and other providers return
  server bytes. PDF has the separate uncached streaming contract below; enabling
  edge delivery still requires its live stream-lifecycle qualification. Bounded
  chapter cores use their own contract; account images and all audio keep their
  server owners.
- The public capability is sent only in `X-Lumora-Delivery-Capability` to the
  selected read endpoint, never as a backend access/refresh token or URL query.
  Its lifetime is at most five minutes and never exceeds the verified access
  token's expiry. Its signature uses a backend-only domain-separated key, not
  the credential given to the Worker. It binds deployment, audience, account,
  original token epoch, logical item, revision and representation validator.
  Legacy tokens without an expiry and Local-Only profiles remain server-only.
- `/api/content/delivery/authority` is excluded from public OpenAPI. Every call
  requires `X-Lumora-Delivery-Service` plus a valid capability. It freshly checks
  active account/epoch, Library Entry, publication, resource and PDF indexed-unit
  identity before honoring GET, HEAD, Range or conditional metadata. No authority
  decision is cached. The shared pure byte planner preserves server semantics;
  Image HEAD/304 require neither provider reads nor signed body URLs. Chapter
  authority instead returns the exact signed member for every method: only the
  completed chapter result can establish its actual HTTP metadata.
- An optional distinct `CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS` is accepted
  only until `CONTENT_DELIVERY_SERVICE_SECRET_PREVIOUS_EXPIRES_AT` (UTC epoch
  seconds). This is one bounded overlap, not an indefinite credential list.
  Rotating the service credential does not confer capability-minting authority.
- Receipt-checked exact signed sources are service-only, valid for at most
  60 seconds and no longer than the remaining capability. SQL closes before the
  bounded signer worker runs. Thirty-two authority/resolution operations can
  own work, with no extra queue; cancellation/shutdown drains SQL checkout,
  metadata leases and signing before releasing ownership. Authority bodies are
  bounded before parsing; validation never echoes capabilities or unknown input.
  Original whole-image authority uses `whole-original-image-v1`, with the same
  fields as the unchanged prepared-cover `whole-object-v1`. ZIP originals use
  `zip-member-image-v1` plus a strict member descriptor. Archive receipt identity
  stays separate from decoded public length; the signed provider request reads
  exactly that one physical Range. Whole images preserve single-Range semantics;
  ZIP images keep their baseline whole-image response and ignore public Range.
- All public/authority responses are private/no-store. Immutable internal cache
  keys contain deployment/representation identity, not account credentials or
  signed URLs. Denial, withdrawal, revision mismatch, invalid range and integrity
  failure must not trigger a stale fallback. `content.delivery.capability.expired`
  and `content.delivery.route.retired` allow a bounded fresh backend resolution;
  that server request still requires independent current session authorization
  and its original validator. No route is a permission bypass.

Managed EPUB/Comic projections may add sparse `metadata.image_delivery_urls`
for actual image blocks/pages that fit the bounded original profile. The URLs use
actual numeric SourceItem IDs and exact revisions; they do not infer book identity
from a filename, fabricate a chapter or grant permission. Large/other-format
images keep the old server asset path. Prepared EPUB projection resolves aliases
through its admitted disk-backed index without hydrating the complete image map.

The stable original GET `/api/content/delivery/image/{item_id}/{variant}` requires
its exact revision and negotiates using the same opt-in header as covers. It serves
original bytes, never the optional Comic pixel optimizer. HEAD/304 recheck live
access without provider reads. Web/Mobile use a distinct original descriptor,
bounded shared image-session negotiation and view-owned Blob/data-URI leases;
measurement and preview reuse those leases rather than probing the negotiated URL.
Original MIME support does not relax the WebP-only cover profile. Private no-store
responses do not become persistent or native-cache entries. Unadvertised images
are not forced through the small-image lane.

`tests/integration/test_content_delivery.py` and
`tests/integration/test_original_image_delivery.py` exercise real SQL admission
and local/deterministic-S3 metadata/signing/byte boundaries. The separately
Git-managed sibling `../lumoralingo-content-delivery/` owns pinned tooling,
runtime tests and its configuration/verification README. It is not bundled into
backend or Desktop startup. Its public gateway reauthorizes every read before the
private completed-image cache. Whole objects require SHA validation; ZIP members
require exact compressed EOF, output count and CRC, not a whole-archive hash.
Pinned pako uses bounded input/output chunks and explicit codec cleanup under the
same finite fill owner. Originals retain exact import-qualified bytes, while
prepared covers retain strict RIFF-length validation. No pixel decoder runs at
the edge. Local tests and dry builds are not cloud deployment/cache proof.
Worker deployment, native/Desktop, live revocation, PDF stream lifecycle and
real-provider end-to-end qualification remain separate gates. Do not enable edge
merely because the backend, local Worker or exact S3 signer passes tests.

#### Chapter-core contract

Chapter selections are deliberately separate from generic cover/image/PDF resolve
DTOs. The existing `/api/content/reading/core` accepts optional
`X-Lumora-Accept-Delivery: v1` on eligible unconditional managed EPUB GETs and may
return `application/vnd.lumora.chapter-delivery+json`. Ordinary core JSON, large
units, Plain Text and separate live learning state remain supported. No permanent
per-chapter objects are published.

`packed-gzip-chapter-core-v1` authority binds exact member/receipt, context key and
all output-varying controls without hydrating chapter bodies. Its strict shape has
no guessed HTTP headers/body length. The service-authenticated context POST reads
only directory/package, uses the shared immutable-byte cache and rechecks live
account/publication/control identity after work even on a cache hit. Leases remain
owned through send/disconnect. The Worker fetches context only on a chapter MISS;
Python owns projected TOC/image aliases, not the Worker.

Portable limits (1 MiB summed decoded inputs and compressed chapter, 256 KiB
context, 4 MiB output, depth 32, 32,768 JSON tokens) select optional eligibility,
not supported-book size. The Worker shares the existing four-fill owner through
context fetch, range/decode, bounded projection, digest and cancellation drain.
Private `CompletedChapter` stores only complete content cores; the uncached gateway
checks authority again after acquiring output before GET/HEAD/304. Its ETag hashes
actual output, never the archive receipt or public descriptor `binding`.

The pinned session GET `/api/content/delivery/chapter/{item_id}/{variant}` is an
independent file-backed fallback. Revision, canonical/requested IDs and binding
are mandatory and re-admitted. Opt-in on that same unconditional route renews the
capability or returns ordinary JSON when edge is off. Public binding is
intentionally deployment-neutral, whereas internal cache/context keys are not.
Profile refusal (`content.delivery.profile.unqualified` / Worker
`profile_unqualified`) is finite and fallback-eligible; integrity/permission/
revision failures remain terminal. See [EPUB delivery](content-protocol-epub.md#optional-bounded-chapter-delivery).

#### Uncached PDF contract

Managed PDF directories may advertise the token-free, revision-pinned
`/api/content/delivery/pdf/{item_id}?revision=...`. Its GET/HEAD always performs
live account/publication admission; without eligible opt-in it streams the same
ordinary server bytes. HEAD, conditional 304 and invalid ranges mint no capability
and open no provider body. Eligible B2/COS GET uses the existing resolution media type
and an independently authorized `/read/pdf-document/...` server fallback.

Internal `whole-pdf-v1` is bypass-only, with exact object/range lengths and PDF
MIME. The uncached Worker opens one exact signed provider GET, checks live authority
again before headers, and forwards demand through `FixedLengthStream`. It withholds
the final byte until upstream EOF validation, retains shared admission through
physical teardown, and never hashes, caches, buffers or splices a complete PDF.
HEAD/304 require no provider body. PDF blocks and all audio edge delivery remain
disabled. The current Worker deadline covers the entire response (10 seconds by
default, 15 maximum); this does not qualify arbitrary-duration full-file delivery.

`PdfDeliverySession` owns one PDF.js document's in-memory grant, one renewal and one
allowlisted independent fallback. Every backend call obtains fresh authentication;
edge fetch omits cookies, referrer and backend tokens. Range/revision/validators
remain exact; denial, redirects, corrupt controls, truncation and post-body errors
are terminal rather than retry/splice signals. After fallback the document stays
on the server. Account/session/route retirement aborts and drains readers. Web,
Electron's Web reader and native-hosted HTML share this owner; native HEAD-first
and credential-host behavior remain intact. Only the token-free hint may enter the
manifest cache, never a capability or PDF body.

SQLite/PostgreSQL integration, local Worker streaming tests and full client gates
cover these contracts. They are not live CF/B2 or native-runtime qualification;
keep the deployment switch on `server` until the required acceptance matrix passes.
See [PDF runtime](pdf-runtime.md#optional-uncached-pdf-delivery).

The sibling's maintained setup entrypoint is
`npm run operator -- --input <absolute-target-json>`. Default mode only validates
and prints a redacted offline plan. Explicit `--doctor`/`--apply` additionally
require protected `--cf-token-file` and `--service-secrets-file` inputs; use the
sibling README and example target for the exact format and permissions. It
supports an existing account workers.dev subdomain or one already-attached
owned custom domain, never automatic DNS/domain takeover or paid upgrades.
Apply requires reviewed version/settings/topology and previous-attempt
acknowledgement, builds first, and atomically deploys code plus the dedicated
service secret. Unknown Workers and ambiguous attempts fail closed; the operator
never silently retries or removes an apply lock. Source configuration and backend
settings are not edited.

Backend server mode returns `content.delivery.route.retired` before checking the
service credential. Doctor therefore reports reachable-but-unverified, not
successful authentication, while delivery is disabled. After a separately
approved deployment/configuration reload, repeat doctor and the live delivery
journey. A green doctor establishes configuration/authentication preflight,
not remote secret-value inspection, distributed-cache safety or complete client
acceptance. Server-mode rollback remains a normal backend switch/reload and does
not depend on Cloudflare availability.

### Managed account avatars

`core/managed_user_avatar.py` owns new avatar replacements. It stages at most
5 MiB into an admitted workspace, normalizes JPEG/PNG/WebP in a bounded fresh
worker to a 512-square WebP, and publishes only that normalized object. At most
two requests own preparation concurrently. SQL closes before staging, native
work and publication; the final account/object locks atomically replace the
`User.avatar_object_id` link and `user_avatar` liveness reference. Failed work
retains the previous picture. Equal bytes may share an object, but each account
has its own key and permission. Old unreferenced bytes follow normal retirement.

`/api/auth/avatars/{key}` requires the current authenticated account and its
current key on GET, HEAD and conditional requests. Responses are private/no-store;
random keys, other accounts, retired keys and cached validators grant no access.
Known legacy key-only or incomplete managed records fail closed rather than read
an old public file. The schema migration does not convert those files. Use the
explicit avatar relocation below and complete client/runtime qualification before
cutover. Never delete old inputs merely because the new schema exists.

Web reads canonical avatar paths through authenticated no-store fetch, then
renders bounded, view-owned Blob URLs and revokes them on replacement/retirement.
Mobile's `ProtectedAvatarImage` uses a fresh bearer header and
`cachePolicy="none"`, with account/runtime/foreground fencing and one bounded
renewal. Neither puts credentials in URLs, falls back to public paths, nor uses
the content cover cache. Picker attempts belong to the admission captured before
the dialog opens; stale results/errors cannot affect a newer account or attempt.
The real-browser avatar node in `tests/e2e/test_managed_audiobook_browser.py`
exercises actual upload, normalized image decoding, private HTTP reads and saved
account retirement. It does not substitute for native or Electron qualification.

The App releases only exact interrupted `user-avatar:{uuidhex}` request holds
before generic journal recovery. It does not resume a failed HTTP replacement or
sweep operator/migration keys. Shutdown drains native/provider/SQL ownership
before closing shared storage.

#### Explicit legacy-avatar relocation

`scripts/migrate_user_avatars.py` converts only key-only account avatars. It does
not upgrade schemas or start the App. Normal settings select the database and
new-publication storage; the legacy source defaults to `settings.home_dir/avatars`.
An explicit `--legacy-root` approves another directory. Never print or copy secret
environment files to run it.

1. Rehearse the complete release/schema interval against a current backup first.
   Preserve the legacy avatar directory as recovery material. Stop every App and
   avatar writer for the approved conversion; `--acknowledge-offline` records an
   operator assertion, not a distributed maintenance lock.
2. Review a dry-run's counts and fingerprint:
   `uv run scripts/migrate_user_avatars.py --dry-run`.
   Missing, invalid, unsafe or changed inputs block application. The fingerprint
   binds account/key identities, verified bytes, source root and target location.
3. Apply only that inventory:
   `uv run scripts/migrate_user_avatars.py --apply --expected-fingerprint <sha256> --acknowledge-offline`.
   Repeat the same explicit source-root option if used. Each account commits
   independently; a partial run is not success. Review a fresh dry-run of remaining
   accounts before another apply, since successful accounts are no longer candidates.
4. Verify unchanged keys/account fields/timestamps and authenticated avatar reads
   after the conversion. Inactive/deleted accounts retain their data without
   gaining access. This command never reencodes or deletes the originals.

SQL is paged (128 rows by default, maximum 256), the temporary inventory is bounded,
and only one verified 512-square WebP is staged at a time. Symlink/junction inputs
and changing files are refused. Publication and activation preserve the existing
private URL; equal bytes may converge without merging accounts.

An interrupted **nonterminal** operation can recover its verified receipt without
another PUT. A handled failed/ambiguous PUT remains terminal: repeating the same
operation never retries it. After diagnosing that failure, an operator may choose
a new canonical lowercase UUID and pass `--attempt-id <uuid>` to both a **new
dry-run** and its separately approved apply. The attempt is fingerprint-bound and
creates new operation keys; it never resets/deletes old journals. Reusing a failed
attempt cannot PUT again. No attempt ID is generated automatically, and ordinary
App startup does not sweep these migration operations.

Focused coverage is `tests/integration/test_user_avatar_data_migration.py` on
SQLite/PostgreSQL and local/deterministic-S3. It does not replace a restored-backup
rehearsal, live-provider conversion or native/Desktop presentation verification.

### Managed Podcast review audio

`learning/managed_podcast_review_assets.py` owns new Clip uploads through the
App-lived runtime. `podcast_review_asset_preparation.py` stages already-cut client
audio in at most 64 KiB reads, verifies finite duration and preserves fully decoded
canonical AAC-LC/mono/32 kHz M4A bytes exactly. Other standalone media is normalized
create-only; probe/decode commands exclude playlist/concat demuxers and network
protocols. This is not a native filesystem sandbox, an Episode fetcher or a
server-side cutting path.

At most two uploads own preparation. Each reserves 64 MiB for source,
normalization candidate and final output together (each at most 16 MiB); native
work runs in a fresh bounded process. SQL closes before staging/native/provider
waits, and cancellation retains input/workspace/publication ownership until drain.
The final Clip lock rechecks identity and duration, then locks involved objects in
sorted order. Link, liveness, ready state and publication release commit together;
ambiguous commits never detach a successfully committed Asset.

Owner/source-hash reuse precedes owner/canonical-hash reuse. The first accepted
Asset source mapping stays immutable; every Clip retains its actual upload hash.
Reusing an existing Asset validates that Asset's duration against the new Clip,
not a discarded encoder candidate. Ready/scheduled replays preserve review state
and attempts. Exact uniqueness races roll back the entire transaction before
reacquiring Clip/object locks; unrelated persistence failures are not retried.
Equal physical bytes can share a receipt from another domain/content type, while
the Asset owns its `audio/mp4` representation and private logical identity.

Every `/api/podcast-review/assets/{id}` GET/HEAD/304 rechecks the owner, typed link,
exact `podcast_review_audio` reference and ready immutable metadata before shared
server-only byte transport. Responses are private/no-store with single-Range and
conditional support. Existing access/refresh and exact Local-Only profile
admission remain supported. A known legacy path or incomplete managed record
fails closed; there is no mutable-file fallback.

Assets are independent logical retention owners even after their Clips/Episode
are removed. This cutover introduces no Asset pruning or review/scheduling policy.
Startup releases only exact interrupted `podcast-review-upload:{uuidhex}` request
holds before generic reconciliation, never operator/migration keys or HTTP replay.
Shutdown drains these domain owners before closing storage. A real local Chromium
journey covers browser cutting/upload from an account-scoped offline fixture,
byte-identical canonical M4A preservation, private Range playback and first-review
scheduling retained across reload. It does not qualify download UI. Native/Desktop
journeys and production/provider qualification remain separate release gates.

#### Explicit retained review-audio conversion

`scripts/migrate_podcast_review_assets.py` relocates every legacy Asset, including
Assets without Clips or a current account. It preserves owner strings, both hash
mappings, IDs, MIME/duration/size, timestamps and all learning/review state. It
verifies the recorded relative file path, stable file identity, actual SHA/size and
complete canonical audio decode without normalization; quiet normalized AAC does
not need to meet the upload-only direct-reuse bitrate band. Originals are retained.
Unsafe, missing, malformed or changed entries block application rather than being
silently skipped or regenerated from Episode audio.

1. Rehearse against a verified current backup; retain the source directory. Stop
   every App and audio writer. The offline assertion is not a distributed lock.
2. Review `uv run scripts/migrate_podcast_review_assets.py --dry-run`. The default
   root is the configured content root's `review/podcast-clips`; `--legacy-root`
   explicitly selects another root. Output contains aggregate counts and a
   fingerprint, not owners, paths, provider locators or transcript text.
3. Apply that inventory with
   `uv run scripts/migrate_podcast_review_assets.py --apply --expected-fingerprint <sha256> --acknowledge-offline`.
   Repeat the same root/attempt options used for review. Short Asset/object-locked
   transactions replace the path with a link and exact liveness reference; no SQL
   session survives staging, native validation or provider waits.
4. A partial run is not success. Review a fresh remaining inventory. Nonterminal
   verified-receipt recovery never repeats PUT; a terminal failed journal needs an
   explicitly chosen new canonical UUID `--attempt-id`, supplied to both a new
   dry-run and its approved apply. Old journals stay untouched and terminal.
5. Verify actual owner-authorized reads, unchanged original bytes/metadata and
   retained review history before releasing the maintenance window. SQLite and
   PostgreSQL × local/deterministic-S3 tests cover this conversion, but do not
   substitute for production-backup, live-provider or native-client qualification.

### Managed generated images

`ai_tools/image_generation.py` now owns generated-image publication and cache reads
through the App runtime. The existing global word/context cache is shared across
active authenticated accounts; it is not a private library grant. Each cache row
retains its exact typed object reference. Missing/legacy/incomplete links fail
closed without inline-byte fallback or automatic regeneration. Disabling generation
keeps existing managed images readable.

Provider metadata and image bodies are bounded; fresh-worker validation preserves
exact single-frame PNG/JPEG/WebP bytes before immutable publication and short SQL
activation. Request flights, waiters, workspaces and teardown remain finite. The
private GET/HEAD/304/Range route checks current auth and exact ready metadata on
every request, then uses the shared server byte transport. Web presents revocable
bounded Blob reads; Mobile uses admission-fenced bearer images without persistent
caching. Neither receives storage/provider URLs or query credentials.

`scripts/migrate_generated_images.py` supplies an explicit offline, fingerprint-
approved conversion of non-empty historical BLOBs. Keyset metadata and 64 KiB SQL
chunks stage one image at a time; final locked metadata/chunk checks prevent
same-length replacement races. Activation preserves UUIDs, cache identity, historical
metadata and exact byte content while swapping only the storage representation.
Invalid or over-budget history remains intact for review. Partial completion needs
a fresh inventory; terminal failures require an operator-chosen, newly reviewed
attempt rather than journal reset. See [the image playbook](context-aware-image-generation.md)
for bounds, recovery semantics and commands. Schema alone is not byte conversion;
production-backup, live-provider and native/Desktop qualification remain required.

### Recorded managed build eligibility

Successful EPUB/PDF/Comic/Audiobook activation records a small version-policy digest
in the existing item metadata. `index/managed_build_policy.py` owns that digest;
it is distinct from source identity and output-dependent build fingerprints.
Converted EPUBs additionally record the converter version, so a parser-only
upgrade can retain the exact converted render. Unrelated versions do not trigger
work in another domain.

`index/managed_build_candidates.py` supplies bounded SQL-only keyset discovery of
recorded stale policies on active, included managed publications. It hydrates no
unit bodies, consults no local paths and schedules each shared item only once.
Unrecorded historical rows require explicit classification/migration, not a cold
startup reparse. These candidates are not admission or activation permission.
`index/managed_rebuild.py` now owns one active rebuild with at most three scope
owners. Short item-locked SQL phases claim an exact active publication and record
one bounded last attempt (input identity, target policy and unique operation).
The same failed input/policy is suppressed across Refresh and restart. A relevant
change admits new work; an explicit operator retry requires one database item ID
and a new operation, never replay/reset of the failed journal.

`managed_rebuild_preparation.py` reads only the admitted managed receipts after
SQL closes. It preserves exact source bytes, retains converted EPUB renders for
parser-only changes, and reruns conversion only when the recorded converter
version differs. Audiobook rebuilds retain validated component/order/clipping
identity and private transcript choices rather than reprobing or natural-sorting
recordings. Shared workspaces, measured metadata memory and existing native workers
remain owned through publication and cancellation drain. Capacity refusal leaves
the old publication in place, not an unsupported-book result or a hidden retry.

Final activation rechecks claim, publication, policy, source identity and remaining
inclusion, then uses the existing domain index and typed publication transaction.
No claim is a new Library Entry. Rollback, withdrawal or a changed recipe preserves
the previous active publication. Startup abandons only exact interrupted
`{kind}-import:rebuild:{uuidhex}:{component_sha256}` preparation holds and marks its
running attempts failed before generic journal recovery. As with upload recovery,
this assumes the previous App stopped; it is not a distributed maintenance lease.

The App-owned `ContentIndexService` replaces startup/hourly filesystem inventory
and shallow Refresh scans with these SQL candidates. It drains coordinator tasks
before storage shutdown and starts only after successful content recovery. Public
status is account-filtered; Refresh returns no global diagnostics or counts.
`uv run scripts/rebuild_content_index.py --scope all` is DB-targeted; use
`--item-id <id> --retry-failed` for a separately chosen failed item. The CLI does not
invoke startup recovery alongside a live App. Read-path corruption/missing maps
report a controlled repair condition, never trigger discovery or an eager parse.
Legacy folders require explicit import/migration and remain untouched.

### App-owned startup recovery and collection

After database/schema readiness, `ContentRuntime.recover()` runs once before
publisher admission: retire interrupted rebuild preparations/attempts and
managed/RSS transcript jobs plus exact normalized-text staging parts, release
interrupted avatar/review-audio/generated-image requests
and abandoned upload component holds, keyset-page pending
and failed managed-object journals, then resume durable upload jobs. Recovery
never repeats PUT. A found exact receipt can complete an interrupted nonterminal
operation; an explicitly failed operation stays failed and its bytes are retained
only for cleanup. An absent pending object fails closed.

- `ManagedFiles.reconcile_batch` examines at most 32 objects by default (maximum 256) with one provider operation at a time. Each receipt is recovered outside
  SQL. Advance its cursor even after row-local malformed references/provider
  failures; database-wide failures propagate and keep upload admission closed.
- Recovery excludes publishers for its entire drained lifetime. Do not run it
  periodically over live upload intents. The App's separate collection task runs
  immediately after recovery and then hourly, collecting at most 32 eligible
  objects through the existing exact-receipt/reference/reader protections.
- `ManagedFiles.collect` retains a private `(retire_after, id)` cursor per App
  owner. A sweep freezes its eligibility time, advances past leased/referenced,
  malformed-receipt and provider-failed candidates, then deliberately wraps to
  retry them. Each call visits at most its candidate limit (32 by default, maximum
  256), with at most one empty-tail query before wrapping. New expirations join a
  later sweep; restart starts fresh. This cursor is not authorization or a durable
  deletion claim: every candidate is rechecked under the existing locks, exact
  receipts remain intact, and database/driver failures propagate without skipping
  the failed candidate. Provider waits remain SQL-free; canceled callers and
  shutdown drain the admitted batch before releasing maintenance ownership.
- `content/upload/file_recovery.py` recognizes only the exact received-upload
  component operation keys. It preserves the current active asset generation;
  Comic/Audiobook also require that generation's original finalizing session.
  Stale, missing, failed or completed owners release their preparation holds.
  Unknown/operator keys are not swept. Domain liveness references are unaffected.
- Shutdown lets the current startup SQL/page finish, prevents later pages and
  job resumption, then drains collection, upload/native jobs and storage. Caller
  cancellation cannot abandon provisional driver checkout or a provider worker.
- Audiobook transcript recovery is metadata-only and keyset-bounded. It retains
  complete shared documents, publications, imported defaults and private choices;
  unknown SQL staging owners are not swept. Managed/RSS ASR admission stays closed
  until content startup succeeds. See [audiobook recovery](audiobook-system.md#interrupted-transcript-recovery).
- Recovery does not migrate files or recover every domain job. Stale managed
  parser policies use the separate DB-targeted rebuild owner described above;
  RSS and Podcast refresh keep their existing feed owners. Live S3 crash/delete
  behavior and historical book conversion still require separate qualification.

#### Disposable scratch recovery

`storage_scratch.py` gives each materialization/preparation session a create-only,
versioned sibling marker and a nonblocking OS lock retained through shutdown and
physical cancellation drain. Startup examines at most 128 immediate root entries
and 50,000 descendants, completely preflighting a candidate before deletion.
Only exact known session/child shapes are eligible. Unmarked legacy directories,
malformed markers, symlinks/junctions, hard links, mount boundaries and unknown
entries remain untouched. Failed cleanup retains evidence for a later attempt;
this bounded startup pass is not a fair periodic collector or a filesystem-call
timeout guarantee.

Before a path is handed to a caller, a durable exposure guard is written. Normal
drained release removes it. A crashed API's released lock is **not** proof that
native descendants stopped: exposed sessions therefore stay for operator review,
even on Windows where Job termination is asynchronous. Idle materializations,
interrupted unexposed downloads and failed deletion after proven drain can be
reclaimed. Do not infer safety from PID reuse, age or an empty active-worker list,
or replace a live owner's root as a cache-clearing shortcut. These locks require
a private local filesystem with working OS lock semantics, not shared-network
storage or protection against a hostile local directory-replacement attacker.

A local process-crash test interrupts EPUB import after PUT but before its receipt
commit, then restarts the real runtime and proves the same accepted asset becomes
Ready without another PUT. This is not a live S3/provider crash qualification.

### Shared immutable-byte HTTP transport

`core/managed_byte_response.py` owns bounded whole-object GET/HEAD, single Range,
conditional responses and streaming teardown. Its frozen `ManagedByteRead` carries
only byte metadata and a domain-owned validator tuple. Neither is authorization:
each domain must admit the current account/resource on every request, including
HEAD/304, then close SQL before invoking `managed_object_response`.

The content-domain adapter retains its whole-object guard and exact existing
validator identity. HEAD/304 lease metadata without opening a provider body;
GET opens one lazy stream and retains byte/worker ownership through the final
send or drained cancellation. The transport does not materialize, hash, cache or
authorize content, and never exposes provider locations.

### Exact resource decoding and temporary files

`content/core/managed_resource_read.py` decodes freshly admitted whole objects,
gzip members and qualified ZIP members. Byte and file sinks share exact input /
output counts, compressed EOF, the existing gzip fragment digest and ZIP CRC.
Neither adds whole-source hashing or a new per-range checksum layer.

- `read_resource_bytes` retains its output under shared RAM admission. Its lease
  must span model projection/serialization; it is not an unlimited chapter reader.
- `write_resource(files, admitted, destination, maximum=...)` writes a new file
  through one contiguous mapped provider stream, with at most 64 KiB writes and
  a fixed 384 KiB decoder/transport reservation. It does not fill the RAM cache,
  materialize the whole source, or issue one provider GET per output chunk.
- The caller must own an admitted workspace/disk reservation and close SQL first.
  File/provider operations run in bounded workers. Failed partial files are
  removed only after writes and close drain, including repeated cancellation,
  saturated queues and shutdown. An existing destination is never overwritten or
  deleted. A fully validated closed file belongs to the caller's workspace even
  if cancellation interrupts the final return; request teardown must reclaim that
  workspace. This lifetime is tested at the final ownership-release boundary too.
- `managed_resource_response.py` owns decoded image/member HTTP delivery. Small
  images may keep the shared immutable-byte cache; refusal selects bounded
  uncached delivery, not an unsupported-content error. Larger compressed members
  use one exact stream and a request-workspace file, validated before headers,
  then unbuffered worker reads of at most 64 KiB. Whole objects remain diskless.
  The common `ManagedStreamingResponse` keeps RAM, file and workspace owners
  through the final send and drains them on disconnect/send failure/cancellation.
  Metadata-only HEAD/304 opens neither a provider body nor a workspace.
- This sink is a prerequisite, **not complete oversized EPUB chapter delivery**.
  Incremental projection of large records/context, account overlays, streamed
  responses and product qualification remain separate reader gates. Moving a
  whole `json.loads` into another process is not equivalent to that work.

### Typed content maps and membership

`content/core/library_entries.py` owns the new imported-content membership
primitive and reusable SQL predicate. `content/core/content_publications.py`
owns immutable content-to-object maps and their transaction-owned activation.
These service boundaries do not independently prove the complete product
conversion; all private-library/storage gates are required before deployment.
See the canonical implementation plan for domain integration status.

- Library Entry identity is `(account, SourceItem)`, not the upload claim or
  digest. Removal/reimport preserves the entry and learning linkage. Explicit
  preparatory owners and linked upload claims are converted by the frozen
  Alembic/Desktop migration; unassigned operator content receives no grant.
- Publication/resource/unit tables preserve stable item/source identities.
  Strict internal schemas admit only whole-object, exact gzip-member and
  qualified ZIP-member descriptors; no URLs, credentials or arbitrary filesystem
  paths belong in delivery maps. Importers must validate actual bytes before
  constructing them. Source/image aliases may share an object; chapter fragments
  stay inside one packed canonical object.
- Prepare complete bytes outside a transaction, then persist maps and their
  managed liveness references in a short phase. Flush domain index changes
  before activation; item/unit revisions and identities must agree. Activation
  and inclusion commit together, with the previous active publication retained
  on rollback. Release file-preparation operations only after typed liveness is
  acquired. Operation replay cannot change its map or revive a retired candidate.
- Mutations lock the stable item first, then old/new object IDs in sorted order.
  Entry withdrawal detaches liveness only after the last active entry; separate
  items/publications sharing those bytes continue to protect them. Recovery-
  period reimport can reuse live receipts, but cannot revive deleted bytes.
- Exact resource resolution applies membership in SQL before hydration. It
  returns internal immutable descriptors; close the session before byte work.
  It is not a public grant-by-digest or arbitrary-object read API.

## Verification

```bash
uv run scripts/verify_s3_access.py --write-probe
# Alternate configuration file, consumed internally and never printed:
uv run scripts/verify_s3_access.py --env-file .env.s3 --write-probe
uv run pytest tests/test_verify_s3_access_unit.py tests/test_s3_storage_unit.py tests/test_storage_streaming_unit.py
uv run pytest tests/test_managed_storage_unit.py tests/test_storage_caches_unit.py tests/test_configured_managed_files_unit.py tests/test_managed_storage_migration.py
uv run pytest tests/integration/test_managed_files.py tests/integration/test_managed_files_recovery.py tests/integration/test_upload_file_recovery.py -m integration
uv run pytest tests/test_content_runtime_recovery.py
uv run pytest tests/e2e/test_managed_upload_restart.py
uv run pytest tests/test_library_entry_migration.py tests/test_content_publication_migration.py tests/test_content_publication_schemas.py
uv run pytest tests/integration/test_library_entries.py tests/integration/test_content_publications.py -m integration
# With a loopback test/rehearsal LUMORA_TEST_POSTGRES_URL:
uv run pytest tests/integration/test_managed_files_postgres.py -m integration
# Explicit provider-backed test of the module (synthetic object only):
LUMORA_TEST_S3=1 uv run pytest tests/test_s3_storage_external.py -m external
```

The live diagnostic loads only the selected env file (default `.env`), with
existing process variables taking precedence. It creates only a random synthetic
probe and removes its exact versions. Deterministic tests require no credentials or network access. Opt-in
module/provider checks are separate from the backend fast gate. The ownership-to-entry
conversion is described in [Database Management](database-management.md#imported-content-library-entries).
See [Backend Testing](backend-testing.md).
