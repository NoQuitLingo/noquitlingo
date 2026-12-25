---
name: Audiobook System
summary: Runtime ownership for local, uploaded, and subscribed RSS audiobooks across backend, Web/Desktop, Mobile, offline storage, progress, transcripts, learning state, and Current Activity.
---

# Audiobook System

## Purpose

This playbook is the source of truth for the implemented audiobook runtime. It
covers operator-managed books, authenticated managed uploads, and public RSS
subscriptions without treating audiobook chapters as Podcast episodes.

Related contracts:

- [Podcast Runtime](podcast-system-runtime.md)
- [Content Source Library](content-source-subscriptions-v1.md)
- [API Client](api-client.md)
- [Client Read Cache](client-read-cache.md)
- [Desktop Runtime](desktop-runtime-release.md)
- [Mobile Architecture](mobile-architecture.md)
- [Async Database Sessions](async-database-session-boundaries.md)

## Domain Ownership

- `content_progress_cursors` remains the single audiobook resume authority.
  Listen and Intensive Listening share one cursor and retain the internal
  `casual|timeline` compatibility values.
- Podcast keeps `podcast_episode_progress`, session-v2 ingest, downloads, cache
  identity, clip review, and Live CC. Do not write audiobook facts into Podcast
  rows or construct fake `PodcastEpisode` objects.
- `builtin:audiobook:local` contains legacy operator folders and directly
  published managed uploads. Scanners cannot overwrite/deactivate managed items
  or units. Both require a current private Library Entry. Catalog/detail/tracks read the SQL index without file
  discovery; uploaded items also require a linked ready upload asset. Unified
  player, media and transcription requests check admission before file work.
  RSS editions live under `builtin:audiobook:rss`; local scans must never
  deactivate RSS books or chapters.
- In Connected Desktop, use the authenticated backend library. A managed
  loopback sidecar does not imply a local SQL profile. Only Local-Only and
  external backend modes can run the additional credentialless audiobook
  probe. Separate sidecar startup diagnostics from actual catalog requests.
- Local audio/cover capabilities bind account, book, purpose and track; managed
  capabilities additionally bind the exact accepted-package revision. Every
  GET/HEAD/Range/conditional request checks live membership; a token cannot
  survive removal or be combined with a different authenticated account. Media and personal
  responses are private/no-store. Local ASR rechecks admission after its queue
  wait and again under the shared item-first lock before final publication;
  removal during ASR discards the staged result without changing another
  account's entry. No DB connection spans ASR or staging. Managed ASR instead
  leases exact immutable recording bytes and publishes normalized database text;
  historical/operator conversion remains a separate migration gate.
- RSS feed identity and membership are distinct. `audiobook_feeds` and aliases
  are shared source facts; `audiobook_subscriptions` is private per-user
  membership. Unsubscribe removes membership, not shared source data, retained
  downloads, progress, or learning history.
- An audiobook chapter is identified by opaque, stable `track_id`. Display
  order and legacy `track_index` are presentation/compatibility fields and must
  not become durable scope identity.
- RSS chapters are assumed to be stable recordings. A source revision records
  publisher metadata, not proof of identical audio bytes. Stable chapter identity
  survives source changes. Client-computed SHA-256 identifies only the downloaded
  local file; do not present it as verification of a transcription provider's input.

## Managed import and server media delivery

`audiobook_import.py` and `delivery_manifest.py` prepare immutable accepted-package
publications. The existing bounded upload validator remains the codec, protection,
subtitle matching, natural-order and M4B chapter authority; it now fingerprints
accepted inputs before inspection and verifies each copied component against
those bytes. Its small result binds the completed manifest by digest/size. A
metadata-only step attaches the resolved stable book ID without re-probing media.

The managed publication retains accepted audio, original supplied subtitles,
selected cover, supplied metadata and one bounded directory. The ZIP is an intake
wrapper, not another permanent audio archive. Original audio and playback share
the same object; M4B logical chapters retain clipping times and refer to one
physical recording, never separate chapter files. Extracted embedded covers are
explicitly distinguished from supplied bytes in package-size evidence. Worker
metadata is bounded to 8 MiB for the existing 2,048-media/4,096-track limits;
private component paths/hashes are not public API fields.

Managed import build 2 also normalizes each supplied subtitle in a separately
admitted native workspace, one sidecar at a time, and publishes its canonical text
through bounded SQL transport. Contextual chapter publications and fixed imported
defaults commit with item activation; M4B chapters share one document, not one
normalized copy each. This does not initialize or reset account selections.
Explicit reimport can rebuild an older import contract without changing accepted
package or unit identities. Failed activation may leave an unreferenced immutable
document, but cannot expose a partial chapter default or Library Entry.

Retained zero-byte SRT/VTT/LRC originals are representable as present subtitles:
their exact empty-object receipt normalizes to a versioned empty document, not a
missing transcript. Ordinary bundle reads and receipt-only rebuilds preserve that
distinction. Only subtitle components may be empty; fresh upload validation still
rejects empty or invalid supplied subtitles. This compatibility substrate is not
the historical-file converter by itself. Candidate, reader and rebuild directory
loads validate the existing byte ceiling, then read the measured receipt length
plus one byte; tiny directories do not allocate the full 8 MiB format ceiling.

The shared component owner verifies receipts before the complete publication can
activate. Item-locked SQL activation preserves local track/source IDs, rejects
unreviewed ordinal/recording/clipping changes, and commits with typed maps and
private inclusion. Typed audio reads bind both the item's accepted-package
fingerprint and its indexed unit revision. Historical/operator migration must
use frozen identity evidence, not reinterpret old ordering with a new upload.

SQLite/PostgreSQL and local/deterministic-S3 tests cover exact bytes after deleting
preparation inputs, replay, private withdrawal, rollback, stale revisions and
last-reference retirement. Generated MP3/AAC/M4B fixtures also exercise real
validation; multi-chapter publication keeps one recording. Received sessions now
use shared intake/workspace capacity and generation-fenced direct publication,
without a scanned output folder. See [uploads](content-upload.md).

`managed_audiobook_read.py` resolves current SQL admission and typed whole-object
receipts for ordinary audio/cover/media-access routes. SQL closes before byte
work. Audio/cover GET and Range use the shared managed streaming response; HEAD
and 304 open no provider body or directory. There is no full-file materialization,
cold hash/probe, or per-chunk provider GET. Capability creation reads only bounded
package metadata and never probes audio/cover paths. Missing managed publications
cannot fall back to legacy discovery; old unversioned grants are legacy-only.
HTTP tests cover input removal, exact ranges/validators, warm revocation, stale
capabilities, pool-size-one separation and disconnected stream cleanup on both SQL
engines and byte adapters.

`managed_audiobook_bundle.py` now serves both the unified player and compatibility
bundle route from normalized SQL documents. It initializes only the explicit
imported default under the item-first lock, never resets a retained account choice,
and snapshots personal progress separately from shared content. Directory/text
transport and file-backed projection run without a checked-out SQL connection;
exact publication, unit and selected transcript are re-admitted before headers.
Output ownership survives final send, disconnect and repeated cancellation. No
source audio, original/generated subtitle path or whole transcript is hydrated.
Maximum-directory Python allocations have a separately admitted lane, also reused
by capability creation; small books use a smaller charge. This is not whole-process
RSS/load qualification. Private bundles ignore conditional validators.

Managed transcript status is SQL-only and reflects the account choice or fixed
imported default plus only that account/chapter/source revision's job. Catalog,
book and track readiness use the same account/source policy through a batched,
text-free SQL projection; they never overwrite shared import metadata with personal
ASR state. A retained selection or fixed imported default must match the active
publication and unit map. Another account's result, a newer unselected result, or
retired/source-mismatched text cannot make a chapter ready. Empty present documents
remain ready. These metadata responses are private/no-store; catalog reads do not
initialize selections or touch storage/providers.

For an active managed publication with a cover, catalog and book detail project
`/api/content/audiobook/{book_id}/cover?v={publication_revision}`. This stable
locator is not an access grant. The cover handler re-admits the book and refuses
a different revision before any bytes or conditional response. It keeps
`private, no-store`; Web/Desktop display the authenticated bytes through a
view-owned lease and do not persist an expiring playback URL as artwork.

`managed_transcription.py` is App-owned and shares the existing global ASR limiter,
durable jobs and heartbeats. It re-admits after queue/input waits, materializes one
verified recording into an exact disk reservation, and retains it through engine
completion and repeated cancellation. Normalization keeps the engine result in its
worker and returns only a canonical file receipt; bounded SQL transport publishes
text without a generated SRT authority. Native model/temp memory is still the
engine's responsibility, not a reader-budget claim.

Final publication locks the item before the job and rechecks membership, source,
lease and prior selection. Chapter publication, generated evidence, requesting
account choice and job completion commit atomically. Another account's or chapter's
physical job yields retryable busy, never a false accepted response or foreign job.
Shutdown drains starts, engines and terminal cleanup before storage closes, including
cancellation before a job coroutine starts. Provider failures emit only safe event
fields, not implicit exception text. Startup reconciliation and explicit historical
conversion are described below. Live-provider/native-client qualification and
current-backup migration rehearsal remain separate gates. Audio delivery stays
server-owned in V1, including when its durable bytes use S3.

## Offline retained Audiobook relocation

`scripts/migrate_retained_books.py` shares the reviewed journal, explicit numeric
owner and offline approval used by [retained EPUB relocation](content-protocol-epub.md#offline-retained-epub-relocation).
An Audiobook inventory entry contains only `kind`, SQL `item_id`, and `audio_map`:

```json
{
  "version": 1,
  "owner_id": 1,
  "items": [
    { "kind": "audiobook", "item_id": 42, "audio_map": "reviewed-audio.json" }
  ]
}
```

The private version-1 audio map is explicit evidence, not directory discovery.
`audiobook_relocation.py` defines its strict schema. It contains the stable book
ID, existing package revision (or explicit null for an operator edition), indexed
book metadata, exact root-relative component paths/digests/lengths/types and
ordered track controls. Nullable/defaulted component and track fields must also
be supplied. Each track retains its indexed ordinal/title/clipping, original
subtitle binding, effective default binding, original basenames, language, public
subtitle revision and finite readiness status. Paths cannot escape the approved
root or follow links; map growth cannot exceed its admitted measured byte charge.

The metadata-only builder emits internal directory V2, then existing publishers
verify and store the exact approved originals. It never invokes fresh intake
validation, natural sorting, media probing, chapter extraction or ASR. Chapters
sharing a recording share one immutable audio object. Retained OGG and legacy
zero/out-of-recording clips are representable without relaxing fresh V1 intake.
Original supplied subtitles remain distinct from a generated effective default;
an empty present override remains empty, not missing. Existing uploaded package
revisions remain unchanged; an operator edition receives a deterministic identity
from original component evidence and ordered recording/clipping bindings, excluding
mutable titles and generated defaults. Public subtitle revisions are reviewed
controls, not recomputed from a moved file's stat or normalized-document digest.

Active cutover adds only required managed byte/default controls and the explicitly
approved missing owner entry. Source/item/unit IDs, old business metadata, index
versions, timestamps, learning and private choices are not reprojected. An exact
legacy default publication may gain a normalized document while preserving its
ID/revision/path/count/timestamps; an absent default gets a journal-owned binding.
No import initializes a private selection. Current-source selected path-only text
outside the approved defaults refuses cutover and requires explicit historical
conversion first; unselected history is never silently promoted. Inactive items
retain a complete prepared publication without changing units or granting access.

Apply/resume rechecks input receipts and all source/item/unit/entry/transcript/
selection controls. A committed candidate resumes without re-preparation. Rollback
restores only this run's additions under an exact unchanged-state fence and removes
its new publication maps so genuine legacy routing works again. Originals and
shared immutable transcript documents remain. A reader-created selection, later
rebuild or account/row change stops rollback rather than deleting that new state.
This is physical cutover rollback during the maintenance window, not a schema
or runtime downgrade. Receipt-only V2 rebuilds preserve the fixed default's public
revision and account choices, without the historical folder or fresh ordering.

Real-provider, native-client and latest-production-backup rehearsal are separate
release gates; local/fake-S3 tests and synthetic codec receipts do not replace them.

## RSS Feed Lifecycle

`app/services/content/audiobook/feed_module.py` owns preview, subscribe,
unsubscribe, refresh, reconciliation, and composed read projections. Parsing,
identity, media acquisition, and transcript publication remain internal
collaborators under `app/services/content/audiobook/`.

### Interface

Fixed routes are registered before legacy `/{book_id}` routes:

- `POST /api/content/audiobook/feeds/preview`
- `POST /api/content/audiobook/subscriptions`
- `DELETE /api/content/audiobook/subscriptions/{feed_id}`
- `POST /api/content/audiobook/feeds/{feed_id}/refresh`
- `GET /api/content/audiobook/library`
- `GET /api/content/audiobook/books/{book_id}`
- chapter transcript, media-access, download-source, refresh-media, and audio routes under
  `/api/content/audiobook/books/{book_id}/chapters/{track_id}/...`

Preview is not acceptance. Subscribe sends the signed preview token; acceptance
refetches and verifies the material revision and redirect-final identity before
publishing membership. Duplicate subscription returns the existing edition.
Only public HTTP(S) feeds are supported. Embedded credentials, unsafe literal
hosts, unsafe redirects, malformed/oversized documents, conflicting duplicate
identities, and feeds without supported audio fail closed.

The parser prefers a complete, unique explicit episode-number ordering;
otherwise it preserves document order. It never sorts audiobook chapters by
publication date. GUID is matched only inside its feed. Without GUID, persisted
enclosure identity is used. Title, duration, publication date, and array
position are not sufficient identity. Removed chapters are tombstoned and a
new chapter never reuses a retired ordinal.

Automatic refresh polls on the configured scheduler but each shared feed is
due at most once per seven days by default, including after a failed attempt. Conditional ETag /
Last-Modified requests and durable leases prevent workers from reconciling one
feed concurrently. Network and parsing occur outside database transactions;
the short write phase rechecks the lease/generation.

Configuration:

- `AUDIOBOOK_RSS_AUTO_REFRESH_ENABLED`
- `AUDIOBOOK_RSS_AUTO_REFRESH_INTERVAL_SECONDS`
- `AUDIOBOOK_RSS_AUTO_REFRESH_STARTUP_DELAY_SECONDS`
- `AUDIOBOOK_RSS_FEED_REFRESH_SECONDS` (default `604800`, seven days)
- `AUDIOBOOK_RSS_RELAY_ENABLED` (default `false`)
- `AUDIOBOOK_RSS_AUDIO_MAX_BYTES` (default `2 GiB`, temporary transcription input)

Initial subscription and explicit refresh do not wait for the weekly interval.
Feed refresh does not download audio or regenerate transcripts. A client may
request one `refresh-media` attempt after a broken chapter link; this refreshes
the shared feed and returns the current authorized chapter URL.

The composed library response is paginated as
`{ items, total, limit, offset }`. Merge client cards by `catalog_key`, not bare
book ID: local and remote content planes may legitimately expose the same ID.
Retained download manifests enrich only the matching nonlocal card and can
reconstruct an unsubscribed/offline card.

## Direct Transfer and Optional Relay

Subscription fetches feed metadata, not chapter audio. Media access resolves an
authorized chapter to its publisher URL without downloading or probing the audio
first. Desktop and Mobile download directly; ordinary browser Web supports
streaming and study, not managed audiobook downloads. Browser audio playback
must not require publisher CORS unnecessarily.

`AUDIOBOOK_RSS_RELAY_ENABLED=false` omits relay URLs and rejects relay requests,
including previously issued URLs. When enabled, a client may try the relay once
after a direct transport failure, including iOS ATS rejecting an HTTP publisher
before transfer. Keep device ATS enabled; the opt-in relay is an admitted
same-backend recovery path, not permission to relax publisher/TLS validation. Relay forwards bytes as they arrive, never
waits for a full server copy, follows existing outbound proxy/bypass rules, and
closes upstream work on cancellation. Forward each upstream chunk without a
fixed coalescing threshold. Relay responses declare identity encoding so app
compression middleware cannot transform ranges/lengths or delay the first byte;
managed download clients also request identity encoding. Preserve `HEAD`, `206`,
and `416`. Relay-disabled and changed-source failures use `ApplicationError`
(`audiobook.relay.disabled` / `audiobook.chapter.changed`); plain HTTP exception
details do not survive the application's public error serializer. Storage exhaustion, cancellation, account retirement, and invalid files do not
trigger relay fallback. A removed publisher file cannot be repaired by relaying.

Only source-owned, authorized chapter URLs may cross the download/relay boundary.
Keep credential-free public HTTP(S) validation and redirect checks. Desktop main
obtains publisher URLs from an approved same-backend download-source capability;
the renderer cannot turn file IPC into an arbitrary external downloader. App
credentials and cookies must never be forwarded to the publisher. Desktop uses
an isolated Electron Chromium session with system proxy/PAC support. DIRECT routes
screen public or reserved fake-IP DNS answers; proxy routes delegate DNS to the
trusted system proxy. Screening does not pin the final connection IP; see
[Desktop system audio networking](desktop-runtime-release.md#system-audio-networking-and-host-local-backend-trust).
Mobile uses installed Expo fetch/file APIs with
omitted credentials and manually validated redirects; its device OS resolves
hostnames, not the backend DNS-pinning mechanism. IPv6 literals fail closed on
Mobile; hostname-based IPv6 remains supported. Cover requests stay on the backend
and cannot redirect app credentials elsewhere. Playback and download capabilities
are expiring access grants, never persistence identity.

Automatic relay fallback belongs to managed downloads. A browser media-element
error does not reliably distinguish a missing file from CORS/codec/network
failure, so it is not sufficient evidence to relay an arbitrary failed stream.

## Shared Prepared Transcripts

### Normalized database publications

Alembic `0ac3d6e8b192` and Desktop revision 18 add canonical-JSON transcript
`documents`, extend existing chapter/source publications with a nullable document
reference, and add private account `selections`. A document may back several
chapter publications without copying its timed text (for example M4B chapters
sharing one recording). A selection's composite foreign key binds the exact book,
track, source revision and language; another account's regeneration must not
silently replace it. These references are not membership grants.

The schema conversion preserves legacy publication IDs, revisions, paths and
timestamps. It reads no subtitle files and invents no selected transcript from
history. Downgrade refuses normalized documents, selections and identities not
representable in the old schema. Managed and RSS runtime writers/readers now use
normalized publications. Explicit authorized selection uses the existing-publication
API below; legacy file conversion uses the separate offline command below. The
schema alone does not convert historical paths or infer an account's choice.

Alembic `2ce5f8a0d3b4` / Desktop 20 adds explicit generated-transcript evidence
bound to server-verified audio digest/size, whole-recording coverage, language and
generation-profile fingerprint. It references normalized documents without storing
account/job/provider details. Migration infers nothing from existing publications,
retains selections and pending preparation, and refuses a populated downgrade.
`generated_transcripts.py` supplies narrow SQL-only append/reuse primitives: exact
replays converge, incompatible inputs never match, and newer evidence only affects
future explicit requests, not retained choices. Managed ASR now fences that evidence
with successful publication. An explicit non-forced request can bind compatible
text to its own chapter without audio/provider/workspace I/O; forced regeneration
runs the engine and changes only the requester's choice. Equal recordings in distinct
verified editions can share text without sharing publication identity or admission.

Local engines opt in with opaque, versioned `reuse_fingerprint` policies covering
model/segmentation settings and pinned aligned-model revisions. Bump the policy
when generation semantics change. Unknown engines and user-supplied provider/key
overrides opt out; a display name or URL is not compatibility proof. The existing
request API uses automatic/unspecified language (`und`), independent of UI locale;
this does not add a requested-language selector or claim deterministic ASR output.
Whole-recording evidence retains absolute times for M4B chapter bindings.

`subtitle_codec.py` now owns the pure imported/provider SRT/VTT/LRC parser.
Provider path wrappers retain UTF-8 and universal-newline behavior, format-specific
BOM handling, exact text/timings, empty cues and legacy malformed-input semantics.
A managed importer can reuse that parser without discovering a local book folder.
Do not substitute it for the separately forgiving historical RSS
`parse_srt_segments` policy during data conversion. New ASR normalizes the engine's
exact cues directly instead of round-tripping through generated SRT.

`transcript_document.py` freezes the parser result as versioned canonical JSON,
with exact UTF-8 digest, byte size and cue count. Decode verifies those facts and
the strict document shape before returning timed text. It does not trim, reorder,
clip, or repair cues. The caller owns off-loop execution and memory admission;
the pure codec is not a new transcript size policy or a membership grant.

`transcript_preparation.py` provides a native-worker temporary-file lane for one
verified original sidecar at a time. The parser and canonical encoder iterate
cues without retaining a whole recording's model list; LRC keeps one valid cue
of lookahead, including empty-cue timing. UTF-8 output writes are at most 64 KiB,
with exclusive creation, a caller-owned disk reservation and failure cleanup.
These files are temporary SQL-publication inputs, not another text authority.
`transcript_publication.py` can validate and transport one such file through
bounded, operation-owned SQL parts (Alembic `1bd4e7f9c2a3` / Desktop 19). Short
sessions never span file work; exact replays converge, conflicting parts fail,
and final database-side document assembly and part removal commit together.
Cancellation drains file/SQL cleanup; an ambiguous commit never deletes a shared
immutable document. Existing domain operation owners must serialize the key and
use targeted cleanup/replay on recovery. Managed imports now call this transport;
App startup retires attributable interrupted transport parts as described below.
Staging rows grant no read access and add no upload retry queue.
This bounds application hydration, not native database TEXT aggregation or total
import concurrency; those still require deployment qualification. Loading the
complete temporary JSON in the parent would defeat this boundary.

`transcript_read.py` transports an already-admitted document from SQL to a
request-owned file in bounded UTF-8 slices. Every short read rechecks immutable
metadata; each session closes before file work. Complete length/digest validation
precedes handoff, and cancellation drains writers before retiring RAM or partial
files. A validated, closed file remains the request workspace's cleanup
responsibility even after late cancellation. This bounds application hydration,
not the SQL engine's native TEXT processing; it is neither schema validation nor
an authorized bundle route by itself.

`normalized_transcripts.py` supplies SQL-only immutable binding and private-choice
primitives. Exact document/publication duplicates converge without replacement;
M4B chapters or distinct editions may share text without sharing a publication
scope. Initialization uses an explicit fixed imported default, never the newest
result, and does not reset a retained choice. Explicit replacement uses the
account's previous publication as a compare-and-set basis, so a late completion
cannot overwrite a newer choice. Converted history may retain its original public
revision independently of the normalized-document digest. Domain callers still
own current access/source/job fencing and the transaction; the primitives do not
hydrate transcript text, open files, or grant access.

`transcript_relocation.py` provides SQL-only primitives for a reviewed offline
conversion. An exact legacy snapshot may gain its verified normalized document
reference without changing publication ID, public revision, language, path evidence,
cue count or timestamps. Exact replay converges; changed controls or another
already-bound document are conflicts. A separate explicit default uses the journal's
ID, public revision and instant, and never adopts an unreviewed same-scope row.
Both preserve private selections and leave commit/rollback, item-first locking,
source verification and membership to the caller. Bounded private binding reads
never hydrate transcript text. These primitives are not an operator command by
themselves; the reviewed book adapter and historical converter below own those
boundaries. No runtime reader invokes them as automatic repair.

### Offline historical transcript conversion

First verify the [historical RSS schema shape](database-management.md#historical-rss-audiobook-schema).
The old asset-backed `d1a4b7c9e203` variant is not the source-only publication
contract below. Its audio-byte revision and stat-derived subtitle revision cannot
be treated as source identity and subtitle-file SHA-256. Empty tables have a
schema-only admission path; populated asset-backed history requires a separately
reviewed conversion and is deliberately refused rather than guessed.

`scripts/migrate_retained_transcripts.py` converts only explicitly reviewed
path-only `AudiobookPreparedTranscript` rows. Stop the App and other migration
commands first. It neither discovers files nor chooses the newest/default text,
creates a Library Entry/subscription, or replaces an account choice. Run it before
retained-book cutover when a selected current-source publication still has only a
legacy path. Retired source revisions can be converted as history without making
them eligible for the current chapter.

Use a private version-1 JSON inventory with an explicit active `owner_id` and
`items`. Each item supplies SQL `item_id`, exact `publication_id`, root-relative
`path`, `policy`, file `sha256` and `size_bytes`. The approved path may refer to an
isolated backup copy; the publication's original path evidence remains unchanged.
Policies are explicit, not guessed from a suffix or latest provider:

- `rss-srt-v1` preserves the old forgiving RSS SRT grammar, UTF-8 replacement,
  BOM/newline/whitespace and empty-cue policy. Its file digest must equal the old
  public transcript revision.
- `local-subtitle-v1` preserves the existing strict-UTF-8 SRT/VTT/LRC codec,
  including format-specific malformed/empty behavior. Its historical stat-derived
  public revision is retained, not recomputed from the moved file or document.

```bash
uv run python scripts/migrate_retained_transcripts.py --manifest reviewed.json --source-root ./retained-copy --journal ./private-transcript-run
uv run python scripts/migrate_retained_transcripts.py --apply --journal ./private-transcript-run --expected-fingerprint REVIEWED_SHA256 --acknowledge-offline
# Only while exact rows/choices/originals still match:
uv run python scripts/migrate_retained_transcripts.py --rollback --journal ./private-transcript-run --expected-fingerprint REVIEWED_SHA256 --acknowledge-offline
```

Dry-run records exact bounded SQL/input/target controls in the private journal,
without changing a document or selection. Apply verifies one original in a bounded
native worker, preserves exact cue count and timings, and uses the existing
canonical-file SQL transport. It imposes no fresh-upload 8 MiB limit on historical
files; workspace/worker/memory capacity still governs admission. No SQL session
spans hashing, native work or file transport. Original files stay untouched; no
permanent generated SRT or new media/provider work is introduced.

Only `document_id` changes under the shared item-first writer fence; publication
ID, source/public revision, language, count, path and timestamps remain intact.
Committed replay checks exact rows/document without reopening the original.
Prepared-but-uncommitted replay re-derives the candidate rather than trusting an
editable progress reference. An observed failed attempt requires rollback/review,
not an automatic retry. Interrupted scratch cleanup is exact-operation-only.
Rollback requires unchanged controls/choices and a verified original before
removing this run's link; it retains shared immutable documents and all historical
rows. Changed ownership, source, choice or publication stops the operation rather
than overwriting new state. Cancellation drains an issued item before closing the
journal/workspace and never advances to another item.

This is an offline data operation, not a schema downgrade or substitute for the
latest-backup/full-interval and cross-client rehearsal gates.

### Normalized bundle projection

`bundle_projection.py` projects a validated directory and selected normalized
cues without filesystem access. It preserves legacy block defaults, full text,
track identities and title/metadata behavior. M4B cues keep recording-absolute
times; chapter clipping remains in the audio URL. Empty present documents are
not missing transcripts. The caller owns admission through serialization; this
whole-document helper is not an arbitrary-size reader or route cutover.

`transcript_spans.py` and `bundle_streaming.py` supply the corresponding file lane:
strict v1 shape, canonical scalars, exact digest/size/count and EOF are checked
without assembling giant strings, cue lists or a token index. Two bounded passes
copy blocks and joined nonempty full text into an exclusive, byte-limited output;
both retain schema defaults and recording-absolute timings. Shared low-level JSON
scanning/emission lives in `content/core/canonical_json_stream.py`, also used by
EPUB without changing its codec or errors. The caller must admit directory
metadata and output disk, run this work off-loop, recheck access and own the final
response teardown. The managed bundle owner now supplies these boundaries for
both existing bundle routes. Managed and RSS ASR reuse the same canonical file
transport with separate domain admission; historical conversion is an explicit
offline operation, never a read-time fallback.

Audiobook transcription uses the backend's local engine, never a Podcast ASR
profile. Web and Mobile send no worker URL or key. An explicit API delegation
on a self-hosted backend requires both the caller's HTTPS `remote_url` and its
own `api_key`; the App never substitutes an operator's Podcast credential.

### Private normalized RSS transcripts

`rss_transcription.py` owns new RSS generation under the App lifetime, sharing the
existing ASR limiter, durable jobs and heartbeat policy with managed recordings.
`rss_transcripts.py` owns exact source/subscription admission and streamed reads.
`transcription_tasks.py` only shares task/start/drain ownership, not domain policy.
The old `prepared_transcript_service.py` remains historical conversion support,
not an ordinary RSS read/write authority.

- URL-capable engines receive the validated publisher URL. File-only engines
  receive a bounded admitted download, removed only after transfer/engine drain.
  No prior user download, permanent server audio or generated SRT is required.
- SQL closes before URL resolution, audio transfer, ASR and normalized-file work.
  Re-admit after queue/provider/file waits. Final publication locks item, unit,
  subscription incarnation and job, then compares the prior private choice;
  unsubscribe/resubscribe, changed chapter or a later choice cannot be overwritten.
  Document binding, requesting account choice and job completion commit together.
- Ordinary reads use only this account's exact retained choice. An explicit
  non-forced request may bind an existing normalized publication from the same
  chapter/source revision/language without initializing ASR. This is contextual
  reuse, not evidence of identical RSS audio bytes; it does not join the managed
  recording reuse table. Force runs ASR and changes only the requesting account.
- Empty present documents and exact empty, negative or reversed finite cues stay
  intact. Public schemas document those canonical semantics. A queued/failed
  replacement leaves the old choice visible; foreign jobs are never returned as
  this account's accepted work. Physical-slot contention offers retryable busy.
- Shelf readiness selects only distinct item IDs using live private selections;
  it does not hydrate all chapters or transcript text. Chapter statuses are
  metadata-only. Shared capability/path flags never determine personal readiness.
  Refresh retains historical path/revision evidence for explicit conversion but
  cannot read, reuse or promote it to a new account selection.
- Transcript GET validates a request-owned normalized spool and schema/EOF before
  headers, re-admits exact source/choice, then streams original cue bytes. It is
  private/no-store and retains byte/file ownership through send/disconnect. No
  full transcript model list is built by the route.
- Shutdown drains starts, native work, SQL completion and cleanup before storage
  closes, including cancellation before an accepted coroutine starts. Startup
  recovery runs before admitting new jobs; historical publication conversion
  remains separate work.
- Client-supplied hashes or timed segments cannot create shared publications.
  Explicit-download snapshots remain independently usable offline; local/operator
  subtitle conversion preserves its own identities rather than becoming RSS.

### Explicit transcript choices

`transcript_selection.py` lists only existing normalized publications for the
current admitted book/chapter/source/language. `GET
/api/content/audiobook/books/{book_id}/chapters/{track_id}/transcripts` is
metadata-only and private/no-store. Newest-first keyset pages contain at most 50
rows, with an existing publication ID as the cursor. No text, legacy path,
requester/job identity or provider details are returned. A list never initializes
an account's choice or chooses the latest result; the fixed imported default is
reported separately from the actual private selection.

`PUT .../transcript-selection` requires the exact source revision, an existing
publication ID and the previous private publication ID (explicit null for a first
choice). It locks/re-admits the current imported item or RSS subscription and uses
the existing compare-and-set primitive. Source/choice conflicts return 409 for an
explicit refresh and reselect, not a silent retry. Same-choice replay is harmless.
Another account and in-progress ASR cannot overwrite this choice; queued/failed
ASR retains the chosen text. Incompatible chapters/revisions/languages and legacy
path-only publications are not selectable. This neither invokes ASR nor opens
provider/file bytes. Whole SQL phases drain through cancellation; content startup
must have succeeded before these endpoints are admitted.

`useAudiobookTranscriptChoices` owns ephemeral, explicitly opened pages and the
current compare-and-set basis. Web/Mobile Intensive Listening expose the same
picker; an account/runtime/chapter change or close retires pending results,
including A-to-B-to-A transitions. Errors use finite localized messages and an
explicit list refresh, never an automatic selection replay. No transcript-choice
list is persisted or fetched on player startup. Offline downloads and distinct
Desktop local content planes do not select a same-ID server publication.

A successful choice refreshes only the admitted text/navigation projection. The
healthy media URL, audio element, playing state and cursor are retained; recording
identity changes still renew playback. Player-core metadata retains stable track,
source and media identities. Study-basket identity depends on those primitive
fields and the transcript revision, not on newly allocated metadata containers.

### Interrupted transcript recovery

`transcript_recovery.py` runs once under `ContentRuntime.recover()`, after the
previous App **and domain publishers have stopped**, before uploads resume or
managed/RSS transcription admission opens. It is not a periodic timeout sweep
or a distributed lease. Queued/running managed and RSS jobs become failed with
`interrupted`; no ASR or failed upload is automatically retried. Legacy local and
already-terminal jobs are retained unchanged.

Short keyset-paged SQL phases inspect only staging identities, never timed text.
Only exact ASR/upload/rebuild operation namespaces are eligible for part deletion;
unknown/operator/migration keys and retained foreign/active ASR owners remain
untouched. Complete documents (including currently unselected ones), publications,
imported defaults, historical paths and account selections are never collected by
this recovery. Uploads can reconstruct disposable SQL parts from their retained
receipts. Cancellation drains the current whole SQL transaction/session; shutdown
prevents later pages and database failures keep publisher admission closed.

Clients project accepted transcription and download work through the shared
Audiobook Current Activity task store. Tasks are filtered by admitted
account/platform, and private `ownerScope` is stripped before publication.
Temporary polling/authority failure retains an accepted task; terminal or
cancelled work removes it. Normal playback's app-lived observer checks live
chapter status rather than the retained chapter list, then refreshes the
initiating navigation scope only when a tracked chapter is confirmed ready.
Web/Desktop also refresh the initiating connected account's durable Audiobook
shelf after any older acquisition settles. Do not refresh separate device or
download catalogs. Matching playback metadata is replaced without restarting
audio or resetting the cursor; another Desktop local content plane must not be
replaced. Poll cycles remain non-overlapping across task-set restarts, and
runtime/admission epochs fence late results, including A-to-B-to-A. Mobile Intensive's core, live subtitle status,
playback and transcription requests must all retain the selected track index.

Upload queues suppress per-file mutation refreshes while reporting one settled
batch. Mounted Web/Desktop and shared Mobile audiobook shelves therefore subscribe
through `useContentUploadShelfRefresh`: refresh only the initiating account's
backend catalog, fence retired admission/runtime epochs, and preserve the admitted
shelf on an optional refresh failure. Do not refresh unrelated Desktop device or
download catalogs, or mistake accepted transfer/ASR commands for readiness.

## Playback Ownership and UI

### Web/Desktop

`AudiobookPlaybackProvider` owns one app-lived `HTMLAudioElement`; Home and
Library start normal listening directly, and the player bar selects chapters. Playback survives route
unmount, auto-advances by stable `track_id`, checkpoints local-first progress,
renews expiring live media access, resolves retained media first, and stops with
an explicit unavailable-next state when the next chapter is not offline. A
reconnect retries the active book's durable pending progress even while paused,
without staging another event. All progress sends serialize per account, origin,
and book and reread the current event and server basis after the preceding ACK.

`WebAudioOwnership` arbitrates Podcast normal playback, audiobook normal
playback, and Intensive Listening with monotonic generations. Replacement is
published before the displaced owner is stopped. A late release from an old
lease cannot clear or revive the new owner. Intensive takeover pauses normal
playback; leaving Intensive may restore owner visibility but never implicitly
restarts audio. Only the current ownership generation installs Media Session
handlers and metadata; inactive providers cannot erase successor controls.

When Desktop's local content plane shares the active backend, the authenticated
composed `/audiobook/library` response is authoritative for shelf membership.
There is no anonymous operator-folder access plane in the converted backend.
The cross-client conversion must supply the admitted local profile/account to
local requests, not restore anonymous fallback or substitute a same-ID remote
book. Keep distinct local/remote catalog identities without duplicating the
same backend; client adaptation remains a deployment gate in the storage plan.

Metadata and media resolution honor explicit Desktop `origin=local`. The local
adapter must not fall back to a same-ID remote book. API shapes come from the
shared API package; Web/Desktop retain their transport adapters.

The persistent audiobook player bar is the normal listening surface and owns
the Chapters panel. Home Continue and audiobook preview cards start listening
without opening a book detail page. Legacy book links resolve to listening.

In the Web/Desktop Chapters panel, choosing the chapter title starts normal
playback. The icon-only transcript action uses a localized hover label and
accessible name for each state: generate, transcribing, retry, or study with
the transcript. Keep the transcript action at the right edge in one aligned
column, without duplicate actions or empty control slots. A chapter offers
**Study with transcript** only once its transcript is ready. Generate or retry
in the background without pausing normal playback, closing Chapters, or
opening study. Direct and restored Intensive links must wait for the selected chapter's timed
transcript, not a book-level flag or job status. Revalidate a missing or failed
RSS result so a cached miss cannot block a newly published transcript. If no
transcript is available, offer a return to Audiobooks without mounting the
player or pausing normal audio. The Local-Only Intensive route remains gated.
In Intensive, audio can load and play independently of bookmark reconciliation.
Apply the initial seek once the admitted bookmark is known; a durable pending
cursor does not need a server receipt. An explicit play or seek takes precedence
over a later initial cursor.
Checkpoint the owned element's live cursor before media teardown on route exit,
using the same local outbox as pause and periodic saves.

Durable Web/Desktop cover
selection uses the shared `coverResource` resolvers and renders through
`CachedImage`, matching Reading Sources. The media descriptor recognizes fixed
backend audiobook cover routes, strips bearer-token query fallbacks from cache
identity, and fetches with fresh authenticated headers; direct query-token loading
is only a compatibility fallback. RSS cover variants reuse the bounded Podcast
artwork disk cache, while temporary feed-preview capabilities remain uncached.
Web/Desktop Library cards must show their generated audiobook cover for both absent
artwork URLs and failed artwork loads (including cache-level denial without a DOM
image error). Keep the image owner mounted so a later successful load can recover;
a failed nonempty URL must not leave only the card's background gradient.
Library owns subscription controls; the player bar owns chapter playback,
transcription and managed downloads on Desktop. Browser Web keeps subscription
and playback but has no audiobook download controls or retained-media worker.
General PWA and Podcast offline support remain intact. There is no separate
Downloads page. Web dialogs use `useModalFocus`; visuals use
semantic design tokens.

Audiobook speed is stored under `audiobook_playback_rate_v1`. It is seeded once
from the Podcast setting only when no audiobook value exists; later changes do
not mutate Podcast speed.

### Mobile

`AudiobookPlaybackService` is the app-lived normal-listening owner.
`MobileAudioOwnership` fences normal Podcast, normal audiobook, and Intensive
owners with generations. Account/runtime retirement synchronously withdraws
UI, native cache, playback, and Current Activity admission before asynchronous
old-scope cleanup completes.

- Android uses the existing Media3 foreground service with
  `mediaKind="audiobook_chapter"`, opaque `mediaId`, stable chapter/book
  identity, source/local-file `mediaRevision` evidence, clipping offsets, metadata, and an
  account-scoped cache key. The app-lived service replenishes bounded ordered
  lookahead on chapter transitions, rather than limiting a book to its initial
  window. Native playback consumes admitted queue entries while JS is suspended.
  Missing next chapters stop advancement; they are not filtered into silent skips.
- Native audiobook progress facts are durable per account/book. JS stages each
  fact into the ordinary audiobook progress outbox before acknowledging the
  native ledger. While playing and delivering JS status, Media3 drains at a
  bounded 30-second cadence. Reconnect retries the active book's durable pending
  event even if its native fact was already acknowledged. Per-book sends use the
  latest local event and server basis; HTTP acknowledgements do not supersede
  native pause or rewind observations. A fact for another account remains pending.
  This does not keep JS awake or guarantee HTTP writes while JS is suspended.
- Podcast Media3 cache/session-v2 identity remains byte-compatible and is not
  routed through audiobook persistence.
- iOS and non-Media3 fallback use app-lived `expo-audio`, lock-screen metadata,
  background audio mode, chapter-relative clipping, periodic checkpoints, and
  queue transition callbacks. Real unattended iOS background auto-next remains
  a physical-device release qualification item; do not infer it from unit tests.

The Mobile Library mirrors the Reading Sources cover shelf: cover and title
presses start normal listening and open Now Playing, track count lives on
the neutral cover overlay, and subscribed RSS covers own the unsubscribe action.
Durable covers resolve through the same source-cover helpers and render with
`CachedCoverImage`; temporary feed-preview capabilities remain uncached. The Add
audiobook sheet starts with a compact RSS/file/Cancel chooser over the visible
Library. Keep RSS URL entry compact and expand only for a loaded feed preview;
Back dismisses the keyboard and returns to the chooser. This form uses a
transparent, keyboard-aware RN Modal instead of Expo UI's hosted-input sheet.
Its height is capped against the available modal viewport, with one padding-based
keyboard avoider on both platforms. The modal explicitly draws edge-to-edge so
screen-coordinate keyboard events match its layout; Android native resize alone
is insufficient. Choices and RSS content remain scrollable
on short screens or large text, with Cancel reachable. Subscription returns to
the refreshed shelf instead of implicitly opening or playing the book.

The two-column Mobile audiobook shelf starts with two rows (four cards), adds
one row per batch, and uses a bounded render window without truncating books.
Its adjacent pager may already be mounted while Books is selected. Keep card
bodies memoized behind latest committed action callbacks so callback-only shelf
updates do not redraw artwork; metadata, theme, playback and action availability
still update normally. Later cards and their controls must remain reachable.

Normal listening expands into the Podcast-derived now-playing layout, while the shared
global `PlayerBarView` remains the single collapsed Podcast/Audiobook bar.
The scrollable action rail uses the same inset, start alignment, and minimum
pill widths as Podcast. Audiobook keeps Speed, Chapters, and Transcript.
Its expanded speed stepper shows the Podcast gauge beside the numeric rate
without repeating “Speed.”
Chapter lists offer individual chapter downloads, cancellation, and retries.
**Remove downloads** remains available when the book has downloaded chapters;
there is no **Download book** action in the Mobile Chapters sheet.
Now Playing exposes **Enter intensive listening** for the current available chapter.
Missing/preparing/failed transcripts use Intensive's existing generation/status/retry
surface; entry never generates automatically. An admitted retained RSS chapter can
play in Intensive without transcript segments or a live media grant. The file hash
identifies its audio session; a live transcript can supply text only when its source
revision matches the retained chapter. It pauses/checkpoints the normal owner,
then replaces Now Playing with Intensive so Back cannot revisit the retired normal
owner's empty screen. It discards a late handoff after account, chapter or route retirement. Ordinary
Library entry still starts normal listening; no deep link or prior Intensive
history is required to discover an existing transcript.
Intensive remains route-owned, starts masked, and keeps bookmark actions hidden
until reveal. Its back/play/forward row uses the normal Podcast player's
unboxed skip buttons, play disc, and spacing without gaining Podcast Clip Plans
or Live CC; skips still seek by 15 seconds. Its completed initial progress read seeds the native
player once per account/runtime, chapter and recording session. Checkpoint/ACK
records, transcript refreshes and renewed URLs are not audio initialization inputs.
A denied source retires playback; an explicit media retry uses the latest grant
and the last observed position.
`useAudiobookIntensiveProgress` persists native observations and owns pause/exit
saves independently of changing duration metadata; it never writes a loader's
synthetic zero. Late account/route work cannot publish a successor's conflict
state or reinstall a retired native handle after initial seek.

## Explicit Downloads and Offline Admission

Audio payloads, retained metadata/cover/transcript, progress outbox, and learning
outbox have separate ownership. **Remove downloads** deletes only managed audio
and retained media snapshots. It must not delete subscription, progress, Study
Basket state, tombstones, or history.

Every completed manifest is versioned and contains the verified owner scope,
book/stable chapter identity, source revision, locally computed file SHA-256,
positive observed size, storage handle, chapter range, retained metadata/cover,
and optional source-matching transcript snapshot. Retain edition order and the next stable chapter ID
so a partial offline snapshot cannot silently skip a missing middle chapter.
Never persist bearer tokens or signed media URLs.

A verified `ExplicitDownloadOwnerBinding` admits retained local content. Lease
expiry, network loss, backend outage, and token refresh failure do not revoke
that binding. Explicit logout, account removal/switch, owner-record corruption,
or runtime mismatch withdraws admission immediately and fails closed. The
binding is not authentication and cannot authorize new server operations.

- Browser Web keeps progress and learning outboxes, but does not own audiobook
  audio payloads or advertise retained audiobook admission. Desktop renderer
  still uses IndexedDB for its small metadata and outboxes.
- Desktop uses the Electron main process for streaming download/hash/publication
  and `noquitlingo-audiobook://download/...` for retained playback. Large bytes
  never cross IPC as base64. RSS Intensive can play the verified requested
  chapter without a transcript or fresh grant. Later text must match that
  chapter's stable ID and recording revision. See
  [Desktop Runtime](desktop-runtime-release.md).
- Mobile uses account-hashed app document directories and atomic JSON indexes.
  Two operation slots cover acquisition through cleanup, including cancelled
  operations. Publisher transfers omit cookies, validate each redirect, and
  stream bounded chunks to staging. These JS-driven downloads do not promise
  completion while JS remains suspended; background playback is a separate
  owner. Publication requires a complete successful transfer, positive bounded
  size, matching response length when provided, and a locally computed hash;
  index failure removes the newly published payload. Disk-first Library, Now Playing, and
  progress queries use `networkMode: "always"`; optional server work cannot gate
  cold-offline reads.

Every final publication rechecks owner/runtime generation inside serialized
storage work, including after awaited metadata retention and native renames.
Download completion cannot clear a revoked admission binding. Desktop retirement
also invalidates pending protocol responses and destroys active retained streams.

A retained download can remain playable after unsubscribe or feed removal.
Explicit removal validates that the target belongs to the managed root and
releases active ownership first. Stale devices cannot resurrect a removed
learning item without an explicit revival mutation.

## Progress and Chapter Learning

Progress is local-first. Web IndexedDB and Mobile `progress-v1.json` durably
stage an event before sending it. Each request carries stable chapter identity,
source/local-file evidence, an idempotent `progress_event_id`, and optional
`if_updated_at` basis.

Backend writes are transaction-serialized (PostgreSQL advisory lock; SQLite
early write transaction). Replaying an event is idempotent. Rewinds are valid.
Source/local-file revisions are private item evidence, not a claim of server-verified
recording equality. A stale conditional write yields an explicit conflict containing both cursors.
Web asks which position to use instead of choosing the furthest timestamp.
Mobile Intensive Listening does not show a position picker or resolve the
conflict automatically. Late ACKs cannot erase a newer staged mutation.
Routine checkpoints retain an unresolved conflict without adopting its server
basis; only an explicit user choice resumes synchronization.

Audiobook Study Basket scope is built from account, content origin, book ID, and
stable `track_id`. Media/transcript revisions and timing/text snapshots are item
evidence, not durable chapter identity. Audiobook mutations are versioned and
idempotent, merge additions, preserve explicit tombstones, and require explicit
revival after removal. Mutation receipts are bounded to 128 and tombstones to
50,000. Tombstones require explicit revival even at an equal or newer mutation
basis. Merge and locking rules live in `app/services/learning/study_basket_service.py`,
not the HTTP router. Podcast retains its existing full-state Study Basket contract.

Web stores audiobook learning state in its dedicated `STUDY_STORE`; Mobile uses
`learning-v1.json`. Both stores survive download removal and merge asynchronous
hydration without erasing edits made while hydration was in flight.

## Current Activity

Audiobook playback publishes a domain-owned Current Activity contribution with:

- `resource.id = track_id`;
- `resource.sourceId = book_id`;
- explicit audiobook playback/background-task capabilities.

Never use display order as resource identity. Background task projection admits
only the active owner/platform and must not serialize owner scope. Download
stages are `preparing`, throttled `downloading`, and `saving`; task cleanup runs
in `finally`.

## Schema and Migration

Alembic revision `d1a4b7c9e203` adds RSS feed/alias/subscription state, progress
receipts, source-revision transcript publication identity, and versioned Study
Basket fields. Desktop immutable local schema revision 9 adds the matching RSS
and `rss-audiobook-learning-v1` ledger entries without discarding legacy
learning data.

For API changes, edit Pydantic models first and follow the generated-contract
workflow in [API Client](api-client.md). Persistence changes must cover both
PostgreSQL and the Desktop local ledger; the default SQLite pytest setup is not
PostgreSQL concurrency evidence.

## Verification

Use [Backend Testing](backend-testing.md) for feed, persistence, and PostgreSQL
coverage; [Frontend And Mobile Testing](frontend-mobile-testing.md) for shared,
Web/PWA, and Mobile gates; and [Desktop Runtime](desktop-runtime-release.md) for
main-process storage and protocol checks. Apply the final touched-area gate from
[Post-Change Verification](post-change-verification.md). Native background and
visual qualification follows
[Mobile Podcast Android Media3 Automation](mobile-podcast-android-media3-automation.md).

## Troubleshooting

- **Wrong chapter after refresh:** inspect `track_id` and tombstone/reconciliation
  aliases. Never repair by persisting the current array index.
- **Transcript shown with wrong audio:** source revision and URL equality do not
  prove byte equality. Inspect publisher changes and explicitly regenerate the
  transcript rather than silently replacing a published file.
- **Download shown ready too early:** verify complete transfer, positive bounded
  observed size and response length where available, local SHA-256, atomic payload
  publication, then manifest/index commit in that order.
- **Download/library badge disagreement:** verify admitted account/backend owner
  scope before checking files.
- **Cross-account task or playback leak:** retire owner admission synchronously,
  then inspect generation guards on every late callback/publication.
- **Desktop retained file fails:** inspect main-process owner admission, hashed
  index, approved backend URL, range response, managed-root path/symlink checks,
  and startup orphan cleanup. Do not bypass with renderer filesystem access.
- **Mobile shared-file chapter jumps:** Media3 time is chapter-relative; Expo
  source time is absolute and must subtract `startTimeSeconds`.
- **Progress moved forward unexpectedly:** do not merge by max position. Preserve
  the rewind or surface the conditional conflict.
