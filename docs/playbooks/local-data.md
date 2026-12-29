# Local data

The product local-data owner lives in `packages/shared/src/localData/`. Feature
read models query committed records independently of remote synchronization.
The implementation plan is [Product local-first](../plans/2026-10-04-lumoralingo-local-first-implementation-plan.md).

## Feature registration

`productRegistry.ts` composes the shared declarations and the existing preference,
import, annotation and account owners. Both app bootstraps attach the same registry
before installing commands/recipes and assert the completed composition. Local
command IDs name actual replay handlers; delegated owners keep their own journals.
Every feature declares who prepares its data or why acquisition is on demand.
`LocalDataRuntime.featureCoverage()` exposes platform-filtered resources, policies,
owners, commands and installed recipes for engineering inspection. Registration is
not runtime qualification. PDF annotations have their own exact-revision create/delete
journal and geometry contract; they do not use note commands. Native-hosted PDF
routes those operations to the native business store through a session-bound bridge,
with no WebView-owned journal. There is no dedicated native Video/YouTube feature
at this baseline.

## Source boundaries and coverage

`scripts/local-data-inventory.mjs` is the finite source inventory for the 19
registered features, guarded consumer roots, delegated ownership seams, and
exact legacy route exceptions with removal criteria. Do not exempt directories
or count an exception as migrated. The AST guard follows relative imports and
re-exports to helpers, rejects raw transport/storage and unbounded namespace or
computed imports, and recognizes type-only imports. Exact synchronization-owner
symbols are allowed only in their named files. Mobile Clip Review plays the
verified local audio lease; it has no direct bearer-token exception. Review
artwork uses the media cache's existing mobile image transport.

- `pnpm local-data:boundaries`: inspect consumer/helper ownership.
- `pnpm local-data:coverage`: read registered declarations and print source
  policy/platform/preparation/command/test-source/limitation rows.
- `pnpm local-data:coverage:check`: require complete declaration inventory.
- `pnpm local-data:check`: the two source checks and AST regression fixtures;
  wired into `pnpm test:ci` and the security-guardrails workflow.

These commands are authored, not executed for this source-only delivery. The
report always says `not-run` for runtime qualification; presence of a test file
does not prove a restart journey. A mixed route exemption does not permit new
unowned helpers or exempt its guarded read-model seam. This is a maintainability
guardrail, not a JavaScript security sandbox or a whole-codebase dataflow proof.
The delivery coverage table is in
[the final source report](../plans/2026-10-04-local-first-final-report.md).

## Durable ownership

- Mobile stores `client-data/client-data.sqlite` under the private document root.
  It borrows the existing OP-SQLite connection/executor, with DELETE/FULL rather
  than disposable-cache durability. Missing native storage is a save failure.
- Desktop main owns `userData/client-data/client-data.sqlite`, WAL/FULL, independently
  of the Python sidecar. Reads and writes share its transaction queue; transaction
  callbacks use the private connection so readers cannot observe intermediate rows.
  Renderer access uses bounded, validated typed IPC, never SQL.
- Browser uses the separate `noquitlingo-client-data` IndexedDB database. Read/write
  transactions request strict durability; unavailable storage cannot become an
  in-memory successful save.
- Business records, pending operations and sync checkpoints have no TTL. Normal
  cache cleanup and cache repair never open or delete this database.
- Existing Reading/page bookmarks, audio downloads and progress outboxes retain
  their owners. Register/delegate them instead of copying their pending work.

Records and their checkpoint commit in one transaction. SQLite ingestion batches
pending-entity checks and removals by collection, and upserts in parameter-bounded
statements inside that same transaction. Do not expand bulk ingestion into one
native round trip per row: the Mobile executor also serves foreground reads, whose
queue-admission deadline is independent of transaction completion.
Local mutations and their operation intent also commit atomically. Operations use
stable retry identities and monotonic local sequences. Acknowledgment retires only its exact operation
and sequence; newer pending edits protect their local projection from ingestion.
Conflicts/restrictions preserve pending payloads without replaying them. SQLite
acknowledgement clears only the validated operation's exact entity and matching
pending marker, never an account-wide record scan. Replay blocker lookup uses a
partial SQLite index of quarantined operations; IndexedDB v2 adds an
entity/state/sequence index without replacing records or journal entries. Its
replay selection caches the earliest blocker per entity only for that read
transaction, preserving sequence order and conflict/restriction boundaries.

Each replay command execution has a 15-second whole-operation deadline, even if
transport ignores abort. Its child context fences local reads and commits before
and after storage while retaining the original account epoch/generation. Timeout
leaves the original operation pending and blocks only its entity for that batch;
late results cannot acknowledge it or start projection commits. Receipt commits
remain outside this deadline. Already-started storage transactions still complete
atomically under their serialized owner; a request timeout is not rollback.
Transient replay failures also have a per-operation, admission-scoped exponential
cooldown, capped at five minutes. Preparation wakeups, local edits and metadata
refreshes do not bypass it. Pending identities and same-entity order stay intact;
unrelated entities can still replay. A new account admission retires cooldown
state, not the durable pending operations.

Local pagination uses deterministic order plus entity ID. Both SQLite and
IndexedDB compare the same UTF-16 ordering. Explicit-ID SQLite queries use the
existing composite primary key, then sort only the selected rows. An ordering-index
scan can inspect the entire collection when the limit includes a sentinel beyond
the requested IDs, blocking unrelated foreground reads. Full ordered-page queries
retain their ordering indexes and seek composite `(order_key, id_key)` cursor
ranges rather than rescanning earlier pages. Filters and account scope stay unchanged.
Remote batches upsert known entities; absence from an offset page is never a deletion. Domain code must supply explicit
tombstones or a validated complete snapshot before retiring membership.

## Retained representations

Reading finale readiness uses revision-bound chapter index/count metadata from
retained content, not the arrival of live learning state or the absence of a TOC
successor. An explicit live successor still takes precedence. Library ingestion
and admitted book opens retain bounded canonical/filename pointers to the existing
`library-items` row; finale artwork reads those pointers locally, respects removal
markers, and falls back to a one-item lookup only when identity is missing. It must
not scan the shelf or delay the pull affordance behind optional metadata refresh.

Content delivery opt-in and tickets use v3. The public resolution shape stays v1.
The backend admits exact content before adding `X-NoQuitLingo-Local-Retention: v1`,
`X-NoQuitLingo-Content-Key`, `X-NoQuitLingo-Content-Revision`, an ETag, and
`Cache-Control: private, max-age=0`. The same fields bind direct and negotiated
200/206/304 responses; a 304 never repairs a missing file without an unconditional
read. Descriptor/capability/renewal/error envelopes remain no-store. Transport
caches are bypassed; only the scoped application owner persists approved bytes.

Managed cover catalog URLs now use `v` as the publication revision, and the route
rejects a different revision instead of returning newer bytes under that URL.
Chapter keys include the exact requested source and sentence representation; the
body's revision must agree with the retention header. Worker v3 validates signed
image/PDF retention headers and derives chapter headers from signed controls after
completed-body validation. Old ticket versions are rejected. Signing-key derivation
is unchanged; deploy the paired Worker/backend/client cutover together after gates.

Stored content has an explicit `retention.kind: revision` marker bound to its ETag.
This marker bypasses time-based display/expiry. JSON and page images keep their
byte/LRU budgets; covers have no aggregate count or byte quota. `retainUntil`
is only a deadline for unmarked temporary rows; marked
rows store their actual validation time there, never a fabricated future time.
SQLite adds a nullable JSON marker transactionally; old rows stay temporary.
Mobile reusable bytes/indexes live in private `client-content/` beneath Documents.
Warm image leases remain bounded and finite. Transient acquisition failure cannot
withdraw verified stored bytes; authoritative denial stays a separate owner action.

## Native retained access

AuthService writes a retained local binding only after successful `/auth/me`
verification. It contains scoped identity and safe display fields, no credentials,
roles or entitlements. Its key and lifetime are independent of the 24-hour cached
session lease. Mobile and Desktop enable this capability at bootstrap; browser
retains the existing authentication contract.

An expired token clears network credentials without revoking retained access.
Explicit logout, account removal and confirmed revocation retire the applicable
binding. A stored account profile alone and a decoded JWT alone cannot create a
binding. Account selection always captures a new runtime; late work must not
publish into a subsequent A → B → A activation.

Retained local access does not authorize network operations or admin privileges.
Remote work still passes through the existing authenticated transport. Capture
`captureLocalAdmissionGuard()` only for an already-admitted local owner, together
with its store/cache epoch and exact document checks. It survives ordinary token
expiry; it grants no admission on its own. `captureRuntimeGuard()` still fences
HTTP credentials/provider responses. Both retire on account/storage/origin changes,
logout/removal and revocation, including A → B → A. Long-lived local ports, bookmark,
activity and saved-result owners must not become permanently inert on expiry.
Desktop
Local-Only remains a separate stable profile and continues using its existing
loopback/local owners without an internet gate.

## Preparation and observation

`LocalDataRuntime` owns activation, scoped notifications, refresh cooldowns,
bounded metadata/asset preparation and command replay. Recipes do one bounded
batch and yield; checkpoints survive restart. Foreground reads query local storage
without a connectivity probe. Query observes local data with `networkMode: always`;
remote synchronization has its own lifecycle and failure state.

Preparation recipes may declare a completed-sweep `refreshMs`; the default is
five minutes. A continuation still yields for one second, and accepted feature
mutations can wake the affected recipe immediately. Recipes with durable success
state may return an absolute `nextRunAt`; repeated hints must not move that deadline.
Statistics uses its published checkpoint for five-minute return-focus freshness and
thirty-minute clean background freshness. Activity writes and accepted mutations
coalesce at the five-minute deadline; manual refresh forces acquisition.

Podcast thumbnail preparation follows committed subscription and feed metadata,
not a scan of saved episodes on startup. Each client checks current membership
before preparing the show cover and the newest five episode rows per subscribed
show, using the feed's ordered parent index. Shared show artwork is reused;
missing images do not extend the window. Older thumbnails load on demand.
Unsubscribing stops preparation without deleting history or listening progress.

Library cover and Reading-directory scans commit their scheduling cursor before
the request. Resource acquisition has a separate revision-bound, durable retry
checkpoint, so a missing first resource cannot starve later entries or become a
successful preparation receipt. Confirmed denials use a thirty-minute retry
cooldown; transient failures use exponential backoff up to five minutes.
A changed resource identity/version or explicit foreground acquisition can recover
sooner. Do not permanently block all directory 404 responses: some represent an
index publication that is not ready yet.

Successful background Learning target/Study preparations, Podcast subscriptions,
Recently Played/feed heads, and complete Reading unit directories retain a
thirty-minute freshness window across runtime restarts. Learning queue metadata
still refreshes every five minutes. Learning preparation inputs include the queue
item or Study source/document revision and the local evidence edit fence; content
revision alone cannot represent due/session/progress state. Relevant accepted
learning, library, subscription and Reading-progress changes persist preparation
hints before waking these owners. General timing uploads retain their display and
Statistics refresh effects without invalidating content preparation. Foreground
resource acquisition and explicit retry keep their existing authority.
Partial directories continue their saved offset; a changed document starts at zero.
Complete directories revisit dynamic status when due or hinted, rather than using
document revision as permanent freshness. A successful head preparation covers only
the bounded Podcast head and does not claim older episode pages were acquired.

Recipes marked `localOnly`, including `statistics:cleanup`, remain eligible in the
foreground while offline; they must not make remote requests or enable replay.
Normal recipes and command replay still require foreground online/loopback
availability. Backgrounding pauses all preparation scheduling, including local-only
recipes; already-started transactions retain their completion owner.

Android Live Assistant calls defer new network-backed preparation batches from
audio preparation until call teardown, including mic mute and reconnects.
`deferNetworkPreparation()` does not change connectivity, cancel in-flight
work, block foreground reads, or stop command replay or local-only cleanup.
The last release wakes the scheduler without invalidating freshness.

A successful network response is not a durable receipt. Preparation can claim
ready only after committed metadata and essential content are present. A failed
refresh does not hide committed data or prevent local pagination.

Accepted API mutations map cache domains to affected local feature IDs in
`mutationEffects.ts`. `requestRefresh(features)` makes only those resources and
recipes due, including their in-flight continuation revisions; the no-argument
form remains global. Typed accepted EPUB/plain-text progress mutations refresh
the exact Continue resource and the source's Study preparation. A validated server
confirmation directly updates its retained directory chapter; it does not request
the directory again or invalidate its preparation freshness.
They do not wake Library catalogs, vocabulary, Podcast lists, Review queues or
Statistics. Reading activity uploads retain their existing distinct effects.
`requestResourceRefresh` and `requestRecipeRefresh` fence in-flight work without
resetting sibling readers' cooldowns. Other `user-state-preview` mutations still
conservatively refresh that domain's shared readers. This is refresh eligibility,
not a replay-backoff reset.
Accepted Podcast completion-sync mutations and confirmed finishes through Desktop's
ordinary position endpoint acquire the existing Recently Played snapshot without
waiting for the ambient metadata recipe. Desktop requires explicit completion intent,
a finished response, and no timestamp conflict. These acquisitions retire or wait
out older foreground reads and respect account-epoch and foreground-availability
fences. Periodic cursor writes only expire Continue and Recently Played for the next
read; neither stale conflicts nor heartbeat activity signal completion.

Commit notifications carry bounded record identities and checkpoint IDs, not
record payloads. Resources may declare exact `recordIds` for selected collections
and the `checkpoints` used by their local read (an empty list means none). Composite
readers must extend these declarations when they add dependencies. Missing record
metadata, including journal/receipt changes, retains conservative notification
behavior. Own checkpoint publication and admission/restriction changes must remain
observable. Library directory/page readers declare their own checkpoint and source
record dependencies; unrelated preparation checkpoints and open-target updates must
not reread shelves. Dedicated Audiobook/Comic shelves observe their publication
checkpoint and admission/removal markers, not candidate staging or old-run cleanup.
Status notifications retain the existing hook behavior; narrowing those render-only
updates is separate from filtering committed-data rereads.

## Catalog and Reading owners

`features/podcast.ts` merges subscriptions, feed pages and batch/detail/history
metadata into scoped entities. Progress previews remain optional and never supply
playback authority. Saved completion can render as an account-scoped historical
fact before a refresh settles; it is not current session, scheduling or media
admission. Do not erase finished history merely because a refresh is held or fails.
Full records survive partial ingestion; subscription membership
is published only after the complete response commits. Local windows and remote
acquisition have separate identities and error states.

`features/library.ts` persists directory/entities/membership; shelf responses carry
server-verified open targets bound to canonical item and document revision. The
shared resolver uses those targets before requesting an online resolution. A source
metadata row does not attest that its shelf or selected collection has loaded.
Without acquired membership or a complete page checkpoint, the page remains
unknown; never project metadata-only storage as an empty page or a zero count.
An acquired partial shelf remains queryable, including zero matches in its saved
membership; this is distinct from a shelf that has never been acquired. Usable
partial pages remain visible, and a complete empty page or an authoritative absent
source remains a valid empty result. Dedicated catalog/filter views must not claim
no matches while later catalog pages are still loading. Composite audiobook reads
wait for each applicable backend, device-library and download owner before claiming
an empty union. Directory collection chips may appear before a dedicated catalog;
represent its unknown All count as unknown, not zero. In Books, the read model's
`directoryItemCount` is the whole-source count; a selected page's `item_count` may
be collection-scoped and must not relabel the All chip. Podcast feed metadata alone
similarly does not establish an acquired episode window for the selected filter.
Explicit Library Entry removal hides local membership while retaining learning content.
Absence from a filtered or offset response cannot retire membership. A refreshed
page may nominate stale rows for bounded, exact canonical `item_id` checks against
the unfiltered source; only a successful empty exact lookup can publish a removal
marker, fenced against concurrent Library edits. Keep retained content and learning
records. Active local search must reread its loaded window when committed shelf
state changes, without requiring the user to retype.

Reading unit directories retain exact document revisions. Mobile Reading and
Sentence Study selectors share the account-scoped catalog and mode-aware directory
owner; catalog Retry explicitly refreshes that owner. Web/Desktop uses the existing Reading bookmark
controller and lifecycle, including local restoration and conditional replay;
review authority remains a separate boundary. Page and lifecycle bookmark syncs
serialize HTTP for the same storage/account/backend/source independently of the
short local storage transaction. Each caller retains its cancellation and account
fence; newer local saves remain available while an upload is pending. Unknown
acknowledgments retain their frozen receipt for replay.
Home projects Reading Continue from that bookmark store and saved entry metadata.
It does not create another cursor.

Directory ingestion atomically retains each unit's source/document-to-directory
membership in indexed `open-targets` parents. Successful progress responses carry
only allowlisted confirmation fields through the scoped API notification: matching
source/document identity, server anchor and timestamp. Reading replay's success
attests its submitted document/content versions even when its response omits the
document revision; other endpoints must return the matching revision explicitly.
The original response stays available to the progress owner; a retired auth activation cannot publish its
confirmation payload. Accepted Reading progress queries only that source's owners,
revalidates the current directory revision, Library target and removal marker, and
updates the retained chapter's progress/status from the confirmed anchor and known
progress total. Backward moves remain valid; this is a display projection, not a
second reading-position owner. Missing/malformed confirmations, unknown totals or
absent memberships do not trigger directory requests or a full-catalog fallback.
Older directories acquire membership on their next normal acquisition.

Projection notifications serialize within the runtime and retain the captured
account admission epoch. The chapter update and a per-Library progress fence commit
atomically under document/removal guards. Foreground and ordinary background
directory requests capture that fence before transport, including retained filename
aliases, so an older response cannot replace a newer confirmed chapter projection.
The ordinary directory scan retains its cursor, freshness, partial-page continuation
and retry rules. Progress confirmation creates no directory-refresh queue or hint
and does not wake that recipe; periodic acquisition and explicit refresh still work.

Preparation shares the existing foreground/connectivity lifecycle. One metadata
and one small-asset slot rotate across feeds, libraries, thumbnails and Reading
material. Reading uses the active chapter plus at most 20 recent entries as roots,
with their known previous/next-two directory positions. Sparse directory pages
cannot turn distant units into neighbors, and prepared chapters never become new
roots. Persist the candidate cursor and per-representation retry state so a missing
or large chapter cannot monopolize preparation after restart. Terminal chapter
failures stop automatic preparation for that revision until an explicit retry;
ordinary unavailable/network failures retain their bounded backoff.

Reading's block representation (`includeSentences: false`) and Study's explicit
sentence representation (`true`) are separate retained identities. Prepare both
through `features/readingMaterial.ts`; Reading Review reuses that owner for its
block text and essential images. Each turn handles one representation and at most
two image acquisitions. Text readiness requires a cache-only retained read of the
exact revision. Before marking assets complete, reopen every image without network
acquisition. Missing hints, bytes, persistence or access keep the result partial;
saved text is not an audio-availability claim. Preparation checkpoints record an
observation, not a lease: the opening content/media owner still checks current
availability after eviction. Study evidence uses the same bounded neighborhood.
Podcast backend artwork supplies content-hash-bound retention; temporary fallback
and discovery bytes retain their separate policy. React Query admission preserves
revision-retained results without changing validation timestamps.

## Activity and statistics

Reading, visual reading and Sentence Study share `ContentActivityBuffer`: measured
intervals split at actual calendar boundaries, use stable event IDs across retries,
and drain in requests of at most 300 seconds. Local acceptance follows a committed
activity record plus operation; the server claims the receipt and increments totals
in the same transaction. Resume remains with its existing owner.

Podcast v3 sessions start locally and retain the playback source context separately
from listening intervals. Android Media3 opt-in v3 playback measures activity in the
native `PodcastActivityStore`, transfers exact interval IDs to the shared journal,
and acknowledges only after commit. V3 native progress facts cannot also enter the
legacy position-based activity catch-up. Older shells retain the v2 path. A rebuilt
native shell is required to qualify the new timing owner. Review-active v2 events
use the activity journal, not both this journal and the general analytics queue.
Reading Review and active Podcast Clip Review both contribute to the **Review**
series. Clip-review intervals do not contribute to Podcast listening or its
per-show ranking.

Statistics snapshots use one database view for canonical daily data, daily feed
records, window boundaries and positive matches for the client's unresolved event
IDs. The request requires either at most 1,000 inline candidate IDs (including an
empty list), or a candidate set registered through bounded 1,000-ID pages. Registered
sets are account scoped, append in exact order and seal at the declared count before
snapshot calculation. PostgreSQL uses REPEATABLE READ for both aggregate and
membership queries. Candidate predicates apply inside both activity/review receipt
branches; yearly account receipt sets are never downloaded or materialized for
reconciliation. Inline matches return with metadata; registered positive matches
use frozen receipt pages. Server artifacts expire after 15 minutes; client
contributions have no TTL.

SQLite and IndexedDB atomically advance `activity:revision` with local activity
writes; upload acknowledgments do not advance it. Acquisition captures that revision,
the active report and pending publication identity. Every staging/publication commit
compares all three fences. A peer write or publisher causes a bounded retry rather
than publishing a stale report. Uploads continue throughout acquisition. Positive
matches still present locally carry forward from the previous complete publication;
transport acknowledgment alone cannot establish membership. Acquisition commits
bounded pages, then publishes one active checkpoint after every page is stored.
Only that publication advances durable successful freshness; failures and restarts
do not reset it. Foreground synchronization drains validated pages to publication
within a 30-second elapsed acquisition budget, checked between completed pages;
each remote metadata/feed/inclusion phase has a parent-signal request deadline of
at most 15 seconds and no more than the remaining budget. Already-started local
transactions retain their serialized completion owner, never a timeout rollback.
Timeout preserves the original partial checkpoint; snapshot expiry stops the
foreground attempt with 410 rather than spinning new snapshots. Background
preparation remains exactly one bounded page per turn. A background page expiry
uses the durable terminal pending checkpoint to defer new acquisition for the
30-minute background refresh interval, including after a runtime restart. Local
activity changes do not bypass that expiry backoff; an explicit user refresh
retains its existing single immediate replacement budget. An expired/incomplete
acquisition leaves the previous snapshot visible. Transport acknowledgment never
suppresses a local contribution: only an
exact inclusion in that visible snapshot does. Review milliseconds merge before
flooring. Offline date rollover reprojects known days and reports partial coverage;
UI exposes the saved as-of time.

SQLite and IndexedDB schema 3 clear duplicate ID-valued ordering on existing
`statistics-inclusions`, preserving exact IDs, payloads and pending work.
New inclusions use empty ordering plus the existing ID tie-breaker. Mobile
establishes DELETE/FULL durability before the SQLite migration.

`statistics:cleanup` persists a bounded metadata scan cursor across restarts and
advances past protected first pages. It preserves each timezone's active snapshot
and partial acquisition, removing superseded day/feed/inclusion children in
bounded batches before their metadata. Activity contributions and pending operations
are never cleanup targets. Removal commits check the active checkpoint atomically;
statistics reads revalidate publication before returning, preventing totals from
being combined with a partially removed inclusion set. This is logical artifact
cleanup, not file compaction; startup does not run automatic `VACUUM`.

## Lists, notes, vocabulary and preferences

Podcast favorites/playlists use typed set/create/rename/add/remove/move/delete
commands with transactional backend receipts. Notes keep UUID/expected-version
commands, conflicting text and server tombstones. Wordbooks have an immutable UUID
`lifetime_id` in addition to their numeric routing ID. Edits and paginated entry
reads must supply that lifetime; neither a missing row nor a reused numeric ID
acknowledges an old command. Exact stored receipts remain replayable after deletion.
Prepared entry checkpoints are lifetime-scoped, and pages carry a content revision;
interrupted acquisition cannot publish mixed entry versions. Existing ambiguous
commands must remain conflicted, never acquire the current row's lifetime. Explicit
mastery uses the same Unicode NFKC/casefold identity as the server and projects
locally without assigning review Ratings or due dates.

`LocalBatch.ifCheckpoint` fences remote acquisition against both new local edits
and their acknowledgments. SQLite and IndexedDB check this in the record/checkpoint
transaction. A snapshot started before a new edit cannot overwrite it after its
pending operation has already been acknowledged. Duplicate receipts for an already
retired operation are obsolete no-ops, including their projections and checkpoints.
`LocalBatch.ifRecord` atomically checks an existing record's revision before a local
edit and its journal commit; Wordbook edits use this to reject replacement races.

Highlights have one durable owner. Web hooks and the Mobile snapshot bridge observe
client-data; their previous localStorage/MMKV copies no longer receive writes.
Preferences retain their existing scoped pending keys. The v2 pending format keeps
per-field identities plus a frozen sending batch; backend receipts make lost replies
safe, and acknowledgment cannot remove a newer field edit. Pending writes restore
before HTTP and remain separate from ordinary cache repair.

## PDF annotations

PDF highlights are immutable geometry plus an explicit deletion tombstone. Local
creates use a stable client UUID; existing highlights keep their server IDs. Replay
binds the exact source/revision and validates the original geometry, with one atomic
transaction for the effect, exact command receipt and Desktop Local-Only outbox.
Lost replies reuse the same identity. A revision conflict never moves a highlight
onto another document or discards the pending geometry.

The shared annotation owner stores accepted writes and intent atomically in
client-data. Reads restore saved highlights before an independent refresh. Bounded
keyset synchronization includes explicit tombstones and starts a new sweep after
completion; absence from a page cannot delete a highlight. An edit checkpoint fences
acquisition, replay failure and later edits. Pending changes remain protected from
remote ingestion and older receipts. The Mobile WebView exposes only session-bound
read/create/delete operations for its PDF; native owns validation and durable writes.
No raw storage, foreign source, credential or caller-selected HTTP endpoint crosses
that bridge. Source implementation and native qualification remain separate gates.

## Audio, visual content and saved results

Visual manifests use an explicit content-only projection. Exact-revision page
images bind source, page, document revision and byte digest; PDF raster fallback
uses the same image owner as preparation. [PDF reader policy](pdf-runtime.md#automatic-pdf-page-cache)
owns full-page acquisition; the general visual job checks only the current
PDF image locally. It still prepares nearby comic images. Full documents remain
with their existing file/delivery owners. Preparation reads completed OCR via
GET and never starts a scan. Memory-pressure original Comic fallbacks without
retention metadata remain temporary and must not produce a durable-ready receipt.

Audiobook chapter pages stage by revision before publishing their book pointer.
RSS transcripts bind both source and selected transcript revisions and omit job
state from retained responses. Player text restoration never waits for live media
credentials. Audio files and resume still use the download/progress owners; a saved
transcript is not an audio-availability claim.

Structured dictionary results are retainable only for distributable or user-owned
sources with source-record hashes. Artifact format version is not content identity.
Initial explanations and sentence simplifications save only successful terminal
text, keyed by all prompt inputs and explanation language. Partial/error streams,
provider envelopes and contextual follow-up conversations are never saved. Voice
history retains final text only; reopening it never restarts capture or synthesis.

## Learning evidence

`features/learning.ts` owns prepared learning material and durable evidence. A
prepared queue is a saved eligibility snapshot, not a newly computed due queue.
`useReadingTargetReview` uses this owner for contextual word/phrase/sentence targets,
each with a UUID and independent Schedule. Workspace task keys are
`reading_target:<UUID>`, never old numeric Sentence/Reading identities. Podcast
review IDs remain positive integers. Replay checks current material, schedule and
attempt under the domain locks; Reading target lock order is source publication/Unit,
account, target, Schedule, then attempt. Global Known uses account, target, Schedule
without acquiring a source lock. A stale basis is a preserved conflict, never an
automatic rebase or new Rating.

`/api/learning/local/*` uses typed commands and the transactional command receipt
owner. Receipt, evidence, domain effects and Desktop Local-Only outbox commit
together. Exact operation UUID/payload retries return the stored result even after
the schedule advances. Reading targets use the shared server FSRS owner; the
`podcast` domain here means whole-episode Review and keeps its legacy scheduler.
Podcast Clip Review has a separate preparation/evidence protocol over its existing
FSRS owner, described below. A durable local acceptance may advance the reader but
cannot invent a Rating, Transition or due date, or claim confirmed synchronization.
Local session references remain opaque until replay.

`reading-target`, ordinary `study` and whole-episode `podcast` use protocol 3.
Snapshots, evidence and receipts carry an explicit `learning_language` and
content revision. The opaque basis binds the account, domain, target and
applicable scheduling/rating policy versions.
Clients bind evidence to the material actually opened; preparation or background
refresh cannot silently rebind a visible exercise. `after:<UUID>` resolves only an
exact receipt for the same account, protocol, language, domain, target and
content revision. Unknown versions,
missing predecessors and changed material are conflicts.

`target.start` identifies one UUID attempt for the admitted target/cycle;
`target.help` adds a deduplicated event UUID and bounded help kind; `target.complete`
carries the attempt UUID and exact durable `evidence_count` watermark. Cached,
streamed and native-hosted help must await committed disclosure evidence before
its first non-whitespace content is visible, once per logical response, not per
chunk. Failed admission exposes no content; pending/failed help blocks completion.
No questions, answers, prompts or provider errors enter these evidence records.
Target/cycle/attempt, source/revision and account/admission fences apply throughout.

The server's `reading-target-help-v1` mapper uses the strongest help: none → Good,
`hint`/`follow_up` → Hard, `full_meaning`/`still_unclear` → Again, never automatic
Easy. FSRS and dates remain server-owned, including Desktop Local-Only's Python/SQLite
backend. Accepted completion is immutable; a failed next-target read retries
advancement only. Restore active/pending evidence before refreshed queue projections.
Retired numeric `sentence`/`reading` commands remain preserved conflicts, not new
UUID commands, executable legacy grades or silently rebased evidence. Historical
rows and migration provenance remain intact; see
[Content Review Queues](content-review-queues.md#historical-data-and-migration).

Study evidence binds the prepared source revision. Ordinary word taps also need
a prepared `study` subject in readable, sentence-based mixed chapters, even when
`supports_sentence_study` is false. That flag controls entry to Sentence Study,
not Reading history. Do not prepare sentence evidence for page/region coordinates
or unsupported languages. Ordinary Reading queries and applicable Study enrollment
use the target owner without becoming review attempts
or recreating aggregate schedules. Observations are append-only, while progress and
completion count distinct sentence indexes using each sentence's latest observation.
Repeating a sentence can replace its clear/unclear projection without increasing
the studied count; historical lookup highlights remain available.
A transport retry keeps its UUID and cannot append another observation. Provider
generation is excluded from replay; saved learning results use the existing
deterministic diagnosis owner. Storage failure blocks acceptance. Account retirement,
content withdrawal and conflict preserve the journal without applying it to another
account or revision.

## Podcast Clip evidence and audio

`features/podcastClips.ts` prepares up to 100 Clips per new/due queue through
`/api/podcast-review/local/prepare/{new|due}`. Preparation does not create a server
session. A local `clip.start` records the exact ordered selection, content/schedule
basis and expected server session. Existing server sessions require every pending
Clip in the same order; new local sessions can select a ready subset. `clip.answer`
records comprehension and assistance against that frozen selection. Replay delegates
Rating, Transition and due-date changes to the existing Clip FSRS owner.

Restore active and still-unacknowledged sessions before refreshed inventory counts.
A preparation denial blocks admission without discarding evidence; explicit Retry
can revalidate that queue. Only successful preparation removes its restriction.
Replay conflicts remain quarantined with their dependent evidence. Local observers
read committed state, retire old account epochs and preserve admitted sessions across
transient reads. Duplicate answer clicks cannot create multiple pending answers.

`podcastClipAudio.ts` owns scoped bytes independently of upload queues: Asset ID,
canonical SHA-256, retention key/revision, MIME, exact length and reopened files must
agree before publishing readiness. Each asset is bounded to 16 MiB and each account
scope to 128 MiB / 256 files. Preparation leases protect selected bytes until the
session/operation commit; active and pending sessions and playback leases prevent
eviction. Background preparation uses persisted retry backoff and cannot evict
another window's files. Foreground start attempts at most three missing assets.
An existing server session that cannot fit its full pending audio remains unavailable.

Mobile uses private Documents files, Desktop uses its restricted file bridge, and
Browser uses a separate IndexedDB Blob store. Web/Mobile detach their player before
releasing the lease and preserve playback across equivalent metadata projections.
A failed retained audio read offers Retry without falling through to a remote URL.
These source contracts require the deferred native/packaged-runtime qualification;
a completed upload or saved metadata alone does not establish offline audio readiness.

## Verification

Exercise the same record/checkpoint, admission, pagination and operation-receipt
contract against native SQLite and browser IndexedDB. Device qualification must
use ordinary preparation, real process restart and the supported native artifacts.
Track implementation separately from executed qualification; record commit/build
identities and preserve failed results. See the implementation plan's acceptance
matrix and [Post-change verification](post-change-verification.md).
