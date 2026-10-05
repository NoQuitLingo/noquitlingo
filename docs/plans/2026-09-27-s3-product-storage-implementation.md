# Managed storage and optional Cloudflare implementation plan

## Status and reading order

**Implementation in progress; complete, tested slices are committed separately.** An unchecked phase can contain substantial implemented work alongside remaining code and acceptance gates; it does not mean every item in that phase is missing. Neither experiments nor automated package gates establish complete product acceptance. Live-provider and production-environment checks must follow their separately authorized scope; production release/cutover and plan purchases remain separate decisions. Any live data migration still requires the backup rehearsal and preservation gates below.

1. Read the [target design](2026-09-27-s3-product-storage-design.md) for decisions and invariants.
2. Read the [current S3 foundation playbook](../playbooks/s3-storage-foundation.md) for the already-implemented SDK/configuration contract.
3. Follow this document for implementation slices, tests and rollout gates. Read each linked domain playbook before changing its owner; it describes current behavior, not this target.

These two plans are the only feature specifications. Local experiment reports, raw harnesses, pass counts and old checklists are supporting evidence, not dependencies or competing plans. Extract deterministic synthetic fixtures and tests into owned packages during implementation; do not ship private corpus data or depend on ignored files.

**Confirmed V1 scope:** managed local/S3 storage across every listed file domain, private Library Entries/global byte reuse, one member-packed canonical plus exact maps, and bounded forward-navigation-only chapter read-ahead. Optional CF delivery covers eligible S3-backed chapter cores, managed images/comic pages and PDF bytes, with independently authorized server fallback. **Audio storage/import/transcripts remain in scope, but managed audio delivery stays on the server; CF audio is deferred.** PDF block caching is a separate disabled-by-default optimization, not a prerequisite for CF PDF streaming or a completed production feature.

**Production migration scope:** the owner has authorized a rehearsed, one-time move of uploaded books and related content assets to the configured S3 destination, with all account and learning state preserved. **Dictionaries are excluded:** do not upload dictionary sources/artifacts or change their existing mounts, storage, or configuration. Progress, notes, review history and other relational state remain in PostgreSQL; S3 stores managed file bytes, not a replacement learning database. No permanent legacy-serving layer is required. This authorization does not permit discarding missing content/history or reclaiming originals before recovery and read checks pass.

Keep gzip level 6 initially. Up to three members/128 KiB is the starting chapter-batch qualification candidate, not a universal limit. Do not add level-9 tuning, eager-on-open warming, a second chapter-object set, an adaptive storage format, HLS or transcoding.

Implement coherent slices with tests alongside completed behavior, not a rigid test-first ritual or one giant unverified rewrite. These phases are development/commit boundaries, **not independently deployable partial privacy/storage rollouts**. Run the complete matching gates over the final change range before handoff/push. Do not run a production upgrade until separately requested.

### Production storage checkpoint — 2026-10-02

The authorized storage cutover is applied on Release **v0.6.32**, Runtime
**2.1.9**, Alembic **5fb8c1d3a6e7**. Tencent COS stores the managed content.
The cutover initially selected server delivery; the later transport rollout is
recorded below. This migration is complete and must not be replayed.

- Migrated 269 books/private Library Entries and one avatar, with 3,177 verified
  managed objects (5,164,082,651 bytes) in the main move. Audio stays server-served.
  Original files and dictionaries were retained; dictionaries were not uploaded.
- The prepared restore and actual production matched across 93 tables, 210,255
  rows and 68 sequences. Existing account/learning state was preserved, apart
  from the explicitly reviewed publication/index/cursor-link changes.
- Real browser verification exposed four publications whose retained thumbnail
  metadata lacked managed variants. An additional fresh-backup/transaction-
  rollback rehearsal preceded their correction: eight exact retained WebP
  variants, three distinct hashes, no re-encoding or source/unit replacement.
  All pre-existing resource mappings were preserved, including one original cover.
  The supplement preserved 91 guarded tables, 195,304 rows and all 68 sequences.
- The supplement passed 32 real server requests: eight exact GET bodies, eight
  HEADs, eight foreign-account 404s and eight conditional 304s. No advertised
  managed thumbnail remains unmapped. Fresh strict-TLS Chromium showed 12/12
  visible covers ready and successful EPUB, PDF Range, Comic, audiobook Range
  and avatar reads, with no page errors, HTTP errors or mutating API requests.
  Four request failures were counted without causal classification; this is not
  a claim of complete client lifecycle acceptance.
- Thirty-six protected/unreadable AZW3 sources and three inactive missing-source
  records remain explicitly unactivated; their originals/history were not
  discarded or silently declared migrated/readable. The owner accepts these
  records remaining inactive; their recovery does not block implementation closure.

### Production ticket delivery checkpoint — 2026-10-03

**Release v0.6.38 was qualified with `CONTENT_DELIVERY_BACKEND=edge`.** The
operator subsequently selected server delivery; see the current setting below.
Runtime remains **2.1.9**, Alembic remains **5fb8c1d3a6e7**, maintenance is off, and the existing
PostgreSQL image is unchanged. Worker commit **84406b7** locally verifies Ed25519
tickets and reads exact Tencent COS objects. **There is no Tunnel, backend
permission/context callback, HMAC compatibility path, or Worker service secret.**
The application continues to use its working IP-based HTTPS backend.

- The backend checks current permission when issuing/renewing tickets; the Worker
  verifies signature, scope and expiry on every request, including cache hits.
  Previously issued tickets can remain valid for at most **300 seconds** after
  withdrawal, account revocation or disabling edge. Emergency revocation retires
  the verification key/deployment. Audio remains server-delivered; PDF blocks
  remain disabled.
- Two real-runtime defects were fixed before this successful enablement: cold
  Settings validation importing database models, and middleware gzip making a
  ticket envelope's wire `Content-Length` differ from Fetch-decoded bytes.
  Configuration validation is now model-free; finite control JSON is identity-
  encoded without relaxing client bounds or ordinary content compression.
- The final backend fast gate at **6ec2e2c61** passed **11,037** tests with
  **2,313** explicitly classified environment/opt-in skips and no failures.
  Separate ticket integration passed **402** cases, including **200 real
  PostgreSQL** cases. The complete frontend fast gate passed **17/17** tasks;
  the sibling gate passed **250 operator + 1,140 Worker** tests, typecheck and
  both dry builds. These counts are scoped evidence, not native acceptance.
- A disposable live Cloudflare/COS probe passed exact image/PDF/chapter reads,
  independent chapter parity, real cache MISS/HIT and expired/tampered-ticket
  denial, with all four test objects and its Worker removed.
- After v0.6.38 deployment, actual production Chromium loaded **12/12 visible
  shelf covers**, then checked cover/EPUB/PDF Range/Comic edge-to-server parity,
  HEAD, conditionals and anonymous denial: **28 edge requests**, including
  **20 cache hits**, with no page errors, leaked credentials, capability URLs
  or unexpected mutations.
- Post-deployment sandboxed Electron, using a private profile and an already
  permitted loopback origin, loaded **12/12 covers**, verified cross-origin Comic
  bytes against the authenticated server and rendered PDF cold/reopen journeys:
  **35 successful edge requests**, including **20 PDF ranges** and **13 cache hits**.
  No user profile, production CORS configuration or renderer security was changed.
  Earlier desktop attempts used a disallowed origin and seeded credentials after
  application bootstrap; their failed receipts are retained, not product fixes.
- Native diagnosis reproduced the PDF error on settled opens and explicit retry,
  not only rapid Back/reopen. The hosted WebView returned valid HEAD metadata with
  a non-null Fetch stream; the client incorrectly rejected the stream object before
  any document GET. The correction cancels that unused stream without reading it,
  preserves metadata checks and drains cleanup before releasing the request queue.
  Four new regressions, the complete 17-task client gate and the real PDF-worker
  build contract passed. Deployed v0.6.37 then passed actual Android cold-open,
  background/resume and settled reopen at page 139: real canvas plus populated
  text, with the executing module pinned to the corrected build. Both opens
  consumed 12/12 exact-length Cloudflare ranges to EOF. CDP still emitted some
  `ERR_ABORTED` events; those did not imply consumer truncation. Full-document
  and independent upstream/writer teardown accounting remain separate gates.
- A separate Electron PDF-open attempt returned backend 503 for ticket issuance
  and page thumbnails. An isolated production-byte diagnostic reproduced its
  admission mechanism: a 32-thumbnail burst filled the 16 reader leases and
  12 storage-work slots; idle/drained ticket reads passed. The correction bounds
  thumbnail demand instead of increasing backend limits. The two-in-flight,
  document/resume-gated queue passed the complete frontend gate and actual
  sandboxed Electron cold/reopen at page 139. It is deployed in v0.6.38; a fresh
  post-deployment Electron run again verified 62 thumbnail requests with at most
  two active, 20 exact Range EOFs, two drained initial-stream cancellations and
  zero 503s. Both opens rendered real canvas and text, with no page errors,
  credential leaks or unexpected mutations. Backend admission limits are unchanged.

The transport rollout did not repeat file migration, rewrite learning rows or
upload dictionaries. The original plan owns this change; no second plan is needed.
The deployed source is **e5c137136**. Private live receipts are under
`offline-ticket-release-20261003-08`,
`offline-ticket-product-browser-20261003-04`,
`offline-ticket-product-desktop-20261003-07` and
`android-pdf-head-qualified-20261003-03`; earlier receipts and failed attempts
remain retained. The Android receipt qualifies the shared HEAD fix in v0.6.37;
v0.6.38 adds the Web/Electron thumbnail queue without changing that native path.

Private operator evidence and recovery inputs remain outside Git. The main
cutover is recorded under `production-offline-copy-20261002-01`; the cover
supplement and browser check are under `production-cover-repair-20261002-03` and
`production-browser-server-20261002-02`, respectively. No original/provider
reclamation was performed as part of this acceptance.

### Current operator setting — 2026-10-03

The owner changed `CONTENT_DELIVERY_BACKEND` to `server`. A read-only check of
the running production App confirmed **delivery `server`, storage `s3`**. Preserve
that choice: ongoing acceptance must not reenable edge or recreate the service
unnecessarily. Tencent COS continues to hold the same managed publications;
server delivery does not copy them back, rerun migration or rewrite learning
state. Historical edge qualification above remains evidence, not the current
routing mode. Already-issued tickets retain their bounded expiry.

### Fresh S3/server lifecycle checkpoint — local candidate, 2026-10-03

A fresh, disposable SQLite App with real Tencent COS passed actual Chromium
upload → Ready → second-account identical-byte upload → browser reading progress
→ sandboxed Electron resume → account-only removal → explicit reimport → Electron
resume. Item, unit and artifact identities stayed stable; withdrawing one account
immediately denied its core/progress reads without affecting the other owner.
The saved sentence remained **7** before/after Electron Back and after reimport.
All four test-owned COS objects were deleted after the App drained; private client
profiles were removed. No production database/configuration, original files or
dictionaries were changed. Both built clients and product sources were pinned.

This acceptance found and fixed a client defect, not migration loss: centered
virtual Reading restoration exposed earlier sentences and saved a layout-driven
position when leaving the reader. Restored viewports now wait for intentional
wheel, touch, keyboard, scrollbar or imperative navigation before saving progress;
deliberate backward navigation remains valid. Six focused regression variants,
the complete client gate (**17/17 tasks; 13 cached**), Web build and the maintained
real-browser removal/reimport test passed. The corrected source is **local, not
part of deployed v0.6.38**. Evidence: `s3-server-lifecycle-20261003-04`.

This is fresh EPUB intake/lifecycle evidence for Web and remote Desktop with
SQLite and real COS. It does not close PostgreSQL races, native upload/account
switching/downloads/background audio, Desktop Local-Only, or crash/outage/collection
acceptance. The separate Web/Desktop local-first Reading work is not complete.

### Native picker checkpoint — local candidate, 2026-10-03

A physical Android with a fresh isolated SQLite App and real Tencent COS passed
native DocumentsUI EPUB selection → upload → native Reading → account-only
removal → explicit picker reimport. The original source hash, item identity and
saved sentence **8** survived reimport. The second test account's catalog remained
empty. All four owned COS objects were deleted after App drain; the phone's
original active account, saved sessions, manual sign-in backend setting and
unrelated ADB mappings were restored. Production remains S3/server and was not
migrated or reconfigured. Evidence: `s3-native-lifecycle-20261003-03`.

The candidate fixes two measured transport boundaries: Expo's native File is not
a global Blob, so multipart's third filename argument did not preserve the
picker name; Expo's default fetch then rejected the correct native URI part.
Native one-shot intake now passes the URI/name/type through a lazy native XHR
transport under the existing shared auth/account owner. Browser File transport
is unchanged. The complete client gate passed **17/17 tasks (13 cached)**,
including **1,934 Mobile Vitest and 891 Mobile Jest tests**. The unrelated
playlist-removal test now awaits its asynchronous user event without weakening
assertions or extending deadlines. This is local code/device evidence, not a
production deployment.

The first run also found a shelf defect: the populated page could not override
the admitted empty source directory. The correction refreshes directory
membership and state alongside only the fixed Books page. Empty/loaded and
foreign-account regressions pass; the subsequent physical-device run displayed
the first uploaded book **without manual Refresh**.

### Bounded native session checkpoint — local candidate, 2026-10-03

Comic/Audiobook sessions no longer call Expo File.slice, which hydrates the whole
source. Native transfers use one explicitly read-only FileHandle, read at most
**4 MiB** at a time regardless of the advertised server maximum, and check source
size, actual post-read position and exact committed acknowledgements. The handle
closes after outstanding transfer work settles, including cancellation/account
retirement, and before completion. Browser Blob slicing is unchanged. Focused
cases cover virtual 2 GiB resume, early/padded EOF, malformed controls/ACKs and
cleanup. The complete client gate passed **17/17 tasks (5 cached)**, including
**1,959 Mobile Vitest and 891 Mobile Jest tests**.

A freshly built physical Android selected a **7,680,461-byte** two-track WAV ZIP
through DocumentsUI. The real App received exactly **4,194,304 + 3,486,157 bytes**
in two successful PATCHes, then published Ready to real COS. Both original audio
component hashes matched; the native shelf showed two tracks. Chapter switching
and a short background/resume advanced the second track from 3s to 42s; paused
progress persisted at 44.498s. Another account's Reading and Audiobook catalogs
remained empty. All eight test-owned COS objects were deleted after App drain;
the original phone accounts, backend and unrelated ADB mappings were restored.
Evidence: `s3-native-lifecycle-20261003-04`.

This is **not full native lifecycle acceptance**. The checkpoints below add
pause/reselect/resume, account transitions during transfer and native Comic ZIP
evidence. Device peak memory at 2 GiB, long background playback, offline downloads,
crash/outage and PostgreSQL acceptance remain separate. These changes are local
and are not deployed to production; production remains S3/server.

### Native interrupted-transfer checkpoint — local candidate, 2026-10-03

The physical Android resumed the same **7,680,461-byte** audiobook ZIP after
Pause → process restart → real DocumentsUI reselection. The authoritative session
and file IDs stayed unchanged. Its first **4,194,304 bytes** were not resent;
only the remaining **3,486,157 bytes** committed after reselection. The two-track
shelf appeared automatically, without manual Refresh.

A second distinct ZIP exercised account A → B → A during transfer. Switching to
B canceled the actual native request, removed A's pending status, and showed an
empty B audiobook library. Returning to A required source reselection and retained
exactly the same committed 4 MiB offset. Explicit Cancel then persisted `canceled`
without publishing another book. Two test-only transport barriers delayed one
second-chunk request each before the real App; they observed actual client
disconnects, never fabricated acknowledgements or changed product offsets.

All four resulting COS objects were read and hash-verified, including both exact
original recordings (**7,681,475 total object bytes**), then deleted after App
drain. The original four saved phone accounts, active account, manual backend,
Library route and unrelated ADB mappings were restored; APK/source hashes were
unchanged. Owned fixture files and secret placeholders were removed. No production
database/configuration, dictionaries or original user files changed. Evidence:
`s3-native-resume-20261003-06/qualification-result.json` and `cleanup-result.json`.
This proves the tested SQLite/real-COS/native interruption paths, not a 2 GiB
physical-device memory measurement or full network/power-loss coverage.

The journey also exposed incorrect cancellation feedback: a successfully canceled
upload was presented as a failed upload. Web/Mobile now render the existing
localized canceled status neutrally, without failure/replacement actions or an
all-files-added claim. Actual failures still take priority. The shared queue waits
for cancellation replies before advancing/settling and ignores retired-account
replies. The complete client gate passed **17/17 tasks (10 executed, 7 cached)**,
including fresh shared, DOM and native-component cancellation regressions. Receipt:
`final-1g8b67d7`. A subsequent commit gate exposed an unrelated PDF test race:
canvas presence was incorrectly treated as thumbnail readiness. The test now
awaits the actual thumbnail and retains the exact source/navigation assertions;
reader behavior and deadlines are unchanged. The final full client gate passed
**17/17 tasks (8 executed, 9 cached)**, including all 18 continuous-navigation
cases (`final-_psck2n2`). The presentation correction is local code/component
evidence, not a claim that a newly rebuilt APK has been installed.

### Transcript runtime checkpoint — local candidate, 2026-10-03

Actual sandboxed Electron with real COS/server delivery passed private transcript
selection during playback: the audio element/source stayed unchanged, playback
continued without reset/pause, both choices survived reload, and the second
account's choice was unchanged. Physical Android also persisted both choices and
retained the new choice after process restart, without additional ASR work.
However, it exposed two real gaps: Library had no visible Intensive entry, and
playing audio reset to paused/zero during the journey. The latter's trace shows
progress saves feeding audio initialization before the selection request, not a
proven failure of the text-refresh callback. Native acceptance is **not complete**.

The isolated test used two controlled synthetic ASR results, real App/SQL/media
and four exact hash-verified COS objects (7,681,475 bytes). All four objects were
deleted after owner drain; the phone's original four accounts, backend, route,
APK and unrelated ADB mappings were restored. No production configuration/data or
dictionaries changed. Evidence: `s3-transcript-clients-20261003-07`; external ASR,
RSS publisher availability and native playback continuity are not claimed passed.

The local correction adds a visible Now Playing → Intensive action, including the
existing missing/failed-transcript generation/retry surface without automatic ASR.
A domain progress hook now saves observed native positions instead of feeding ACKs
back into audio creation. Initial resume is scoped to account/chapter/recording;
text refresh and renewed audiobook grants keep the existing player, while denial,
recording replacement and explicit retry retain their separate lifecycles. Late
initial seeks are drained without installing stale handles. External Podcast
URL-replacement behavior is unchanged. The final full client gate passed **17/17
tasks (4 fresh, 13 cached)**, including **921 Mobile Jest** and **1,959 Mobile
Vitest** cases (`final-ct_0qz0g`). The composed playback/progress regressions are
native-handle simulations, not yet a rebuilt-device acceptance claim.

The rebuilt physical Android subsequently passed the real COS/server journey
(`s3-transcript-clients-20261003-08`): tap-only Library → Now Playing → Intensive,
missing-transcript generation entry without auto-generation, advancing playback
at 19 → 42 → 66 → 116 seconds across progress saves, transcript selection and
background/foreground, and paused restart at the same 117-second cursor. Both
private choices persisted; the other account's selection/progress stayed unchanged.
Twenty-eight progress writes succeeded, with only the two fixture ASR calls.
All four exact COS objects were verified and deleted; original accounts/settings
and unrelated ADB mappings were restored. The candidate was installed in place
using the existing development signer, with identical application payload and no
app-data clearing. Production remains unchanged.

This journey found one further navigation defect: Intensive retires normal playback,
but Back could revisit its empty Now Playing screen. The follow-up replaces that
route rather than pushing it. Its complete client gate passed **17/17 tasks**,
including all **17 Now Playing cases**, **921 Mobile Jest** and **1,959 Mobile
Vitest** tests (`final-tzlv9g80`). Rebuilt Android **45b0dfad3** then passed both
missing-transcript header Back and ready-transcript Android system Back to the
Audiobooks shelf, without the retired-player error. Twenty-two progress writes
succeeded and exit preserved the cursor; the other account stayed unchanged.
All four exact objects were independently verified/deleted and the original four
accounts, backend, route and ADB mappings restored. Evidence:
`s3-transcript-clients-20261003-09`. This closes the observed native entry,
progress-reset and return-navigation defects; external ASR/RSS publisher,
explicit-download and unattended long-audio breadth remains separate.

### Configured provider check — 2026-10-03

The owner confirmed revocation of the temporary `lumoralingo-prob` Cloudflare
credential and authorized a few small synthetic OCR/ASR calls. No new edge
credential, Tunnel, production configuration change or personal book upload was
needed. Production still reports **S3 storage / server delivery**.

The current file-backed OCR adapter successfully sent one generated **1,400 × 450**
PNG to the configured PaddleOCR official API. All **17 expected words** were
recognized in three regions; the call took **178.912 seconds**. The borrowed
input stayed intact and all temporary files were removed. Production's two OCR
adapter modules predate this implementation, so the current modules were loaded
only in a separate temporary process; the running App/image was not replaced.
This is real-provider input/output evidence, not deployed end-to-end OCR, native
model memory or large-result qualification.

The configured remote ASR could not accept the **5.745-second** generated speech
clip: its hostname returns **EAI_NONAME** from production, while the OCR control
hostname resolves. No transcription job was submitted. This is a worker-address/
DNS blocker, **not evidence of an invalid account or API key**. The owner then
clarified that this hostname points to the local machine and authorized using
that machine directly instead of requiring the public address for qualification.

The existing Windows GPU runtime subsequently passed one real HTTP multipart
upload → async job → polling → Cohere recognition → Qwen forced-alignment journey.
All **13 spoken words** were present in **two valid timed segments**; the job took
**33.018 seconds**, including cold model loading. Both pinned models were already
cached; network access outside loopback and model downloads were disabled. The
current worker's missing/invalid/valid-key boundaries returned **401/403/404** for
an unknown job with the loopback-auth shortcut disabled. The worker drained and
its listener/upload/chunk files were removed; the borrowed input was unchanged.
An independent receipt check corrected only the helper's precision label: the
unchanged engine selects native **FP16**, not emulated BF16. No inference rerun,
online ASR charge, database access or learning-state change was required.

**The synthetic provider checks now pass; production-to-worker reachability does
not.** The temporary local worker was stopped, and production's unresolved public
hostname/configuration was not changed. An always-on reachable worker remains an
operational requirement if production later uses that worker, separate from the
passed model/adapter check and remaining RSS/long-audio acceptance. The owner has
explicitly authorized the local machine and already-configured online ASR for
implementation tests; repairing the old public hostname or adding permanent
worker infrastructure is not a prerequisite for this implementation. Safe evidence:
`live-provider-acceptance-20261003-01`, `-02`, and
`local-asr-acceptance-20261003-01` (including independent receipt verification).

### Native Comic lifecycle checkpoint — local candidate, 2026-10-03

The same physical Android passed real DocumentsUI Comic ZIP selection → automatic
shelf → page 2 → settled reopen → account-only removal → explicit picker reimport
→ page-2 resume against isolated SQLite and real Tencent COS, with delivery
`server`. Both 590-byte uploads completed through native session PATCHes. The
reader's original-image URLs returned the two exact source PNGs; an unrelated
account received 404 for the bundle and both pages. Removal hid the shelf item and
denied those reads without changing the complete saved progress row. Last-owner
removal retired the three objects; reimport reattached them with unchanged item,
unit and object identities and retained the same learning row.

All three test-owned COS objects were deleted after App drain. The original four
saved accounts, active account, manual sign-in backend, Beta-off preference and
unrelated ADB mappings were restored; the installed APK and product sources were
unchanged. No production cutover, configuration change or dictionary upload ran.
Evidence: `s3-native-lifecycle-20261003-05`. The probe's incorrect variant-URL and
last-owner-state expectations were corrected against the existing contracts;
this did not require product changes. This qualifies the ZIP journey, not all
native compression formats, OCR execution, 2 GiB device memory, downloads,
Local-Only, long-background playback or PostgreSQL races.

### Bounded Comic OCR input checkpoint — local candidate, 2026-10-03

Managed Comic OCR now streams only the admitted original page into an existing
private, disk-budgeted workspace. Local Paddle borrows that path through lazy
prediction/normalization; Official API uploads use at most **64 KiB** multipart
chunks on the App's bounded workers. Repeated cancellation drains active reads
and native inference before closing handles or deleting the page. Queue-time and
final-publication access/revision checks are unchanged; no archive materialization,
image optimization, new storage pool or larger RAM budget was added.

The grouped local/fake-S3 matrix passed **197/197**: **66 PostgreSQL, 66 SQLite**
and 65 provider/service regressions, with no skips. A **24 MiB+ original** succeeded
under the unchanged **64 MiB** reader budget, with exact-byte/extent checks;
withdrawal, provider failure and repeated-cancellation cleanup passed. Owned test
schemas, container and listener were removed. Evidence:
`ocr-files-postgres-20261003-01`. This qualifies bounded input transfer, not an
actual Paddle model's native memory, live external OCR, or unbounded result data.
Production remains S3/server and was not changed.

### Bounded mandatory study-output checkpoint — local candidate, 2026-10-03

Managed Reading state and bundle responses no longer rebuild complete mandatory
highlight/unclear arrays in RAM. Existing request-private SQLite retains exact
second-pass canonical keys and lookup provenance; byte-admitted mastery pages
mark only matching typed keys after short account-scoped SQL phases. Ordered
cursors encode the mandatory arrays into private JSON files. State keeps its
per-row Pydantic/null policy; bundle keeps its extensible/null policy. Account
models and reduction scratch retire before the final live admission check;
only completed output and bounded send buffers survive through delivery.

The grouped matrix passed **368/368**, with **174 PostgreSQL, 174 SQLite and
20 unparameterized cases**, no skips. Both ordinary and paged histories served
**8,000 distinct terms** when the previous aggregate output charge exceeded the
unchanged reader budget. Separate encoding of 20,000 highlights plus 6,000 unclear
rows stayed below 1 MiB of traced Python allocations; this is not native/RSS
measurement. Lookup facts, mastery, parity, no-SQL-during-file-work, repeatedly
cancelled mastery/encoding and failed/final sends passed. Owned PostgreSQL/schema/
listener cleanup completed. Evidence: `study-output-postgres-20261003-01`.
The complete backend fast gate then passed **11,063 tests**, with **2,331
explicit environment/opt-in skips** and no failures/errors; all 1,363 source/test
file hashes stayed unchanged. This fast gate does not replace the separate
PostgreSQL matrix. Read-only ownership review found no actionable defects.

The interaction-controls follow-up removes unused event payloads and unrelated
well-formed events inside SQL, before guarded driver transport. Simplify-stage
order, scalar types, absent/null distinctions and malformed-event failures are
preserved; nonstandard SQLite JSON remains with the existing decoder rather than
silently converting NaN to null. Both ordinary and paged responses preserve all
unclear records despite multi-megabyte unused event data. Its grouped matrix
passed **393/393** (**186 PostgreSQL, 186 SQLite, 21 unparameterized**), no skips;
source hashes and owned-database cleanup passed. Evidence:
`study-controls-postgres-20261003-02`. The final backend fast gate at `9bd094321`
then passed **11,075 tests**, with **2,343 explicit environment/opt-in skips**,
zero failures/errors and unchanged hashes for all 1,365 source/test files. The
skips include unavailable PostgreSQL URLs; the separate 393-case matrix supplies
real-PostgreSQL evidence for this slice.

These changes close aggregate mandatory-output hydration and unused interaction
payload transport, **not all of #81**. Individually huge consumed values, alias
inventories/navigation, wordbook and optional collocation admission still need
explicit solutions. Production remains unchanged at S3/server.

### Single-record study working-set correction — local candidate, 2026-10-03

A concrete remaining refusal was reproduced with **8,000 ordinary clicked words
in one learning record**. Paging records alone could not help because the old
reservation expanded the entire array for Unicode normalization. Undecoded SQL
spooling now defers that working charge; replay admits one decoded row and
normalizes small measured batches into the existing private SQLite reduction.
Complete highlights, second-pass Unicode/mastery behavior, lookup counts and
unclear records are preserved. No history limit, truncation, larger global
budget, migration or compatibility layer was added.

The real state/bundle regressions return the complete result under **32 MiB**.
A separate synthetic allocation check measured approximately **1.17 MB** traced
Python peak for 8,000 distinct words and **4.83 MB** for a large Unicode-expansion
value, below their respective working reservations. This is not native RSS or
whole-process concurrency evidence.

Independent review caught a transient two-row overlap in the first sizing pass:
Python obtains the next decoded row before rebinding loop variables. The
reproducer measured **15.21 MB** against a **12.87 MB** reservation. Explicitly
retiring the row and last batch before advancing reduced the same peak to
**8.01 MB** without increasing admission. Three weak-reference regressions cover
sizing, measuring and writing; all 17 projection unit tests passed. The corrected
12-module matrix passed **490 tests**: **234 SQLite, 232 PostgreSQL and 24
unparameterized**. Two PostgreSQL-only U+0000 cases were explicitly skipped;
there were no failures/errors. Source hashes, drained clients and owned database/
schema/listener cleanup passed. Evidence: `study-batches-postgres-20261003-02`;
private allocation evidence: `study-batch-memory-20261003-01`. The complete backend
fast gate then passed **11,103 tests**, with **2,353 classified environment/opt-in
skips**, zero failures/errors and unchanged hashes for all **1,366** source/test
files (`final-4_g21tg7`). PostgreSQL evidence comes from the separate matrix, not
those skips. The plan was updated during validation; executable sources stayed
frozen.

This addresses large arrays of ordinary values, not arbitrary-size raw SQL rows,
single lexical scalars, or all alias/navigation/wordbook/collocation inventories.
Those boundaries remain explicit; production remains unchanged at S3/server.
The verified correction is committed as **9fffff738** on `dev`, without a push.

### Collocation intermediate reduction — local candidate, 2026-10-03

A selected cached phrase can expand to many duplicate candidate occurrences even
when its final useful output is small. After measured candidate RAM refusal, the
span reader now applies the existing deduplication/nested-noise policy in private
SQLite scratch and admits only surviving results. First payload wins, but later
harder duplicates still participate in filtering enclosing phrases. Ordinary
small reads stay unchanged; no shared RAM increase, partial response, generation,
new publication format or legacy-serving layer is added.

The real SQL integration case reduces **8,000 candidates to 200 exact results**,
reused at two sentence positions under the unchanged **16 MiB** test allowance.
It verifies closed SQL during file work and released scratch before return.
Repeated cancellation during reduction/result reading drains the worker before
RAM/disk release. Independent interval cases preserve ordinary policy and reject
changed sizing before returning output. The grouped gate passed **535 tests**,
including **66 PostgreSQL and 66 SQLite** cases, with no failures/errors/skips;
all **1,367** source files were unchanged and owned PostgreSQL/schema/listener
cleanup passed. Evidence: `collocation-reduction-postgres-20261003-02`.
Earlier attempts exposed a non-closing unit fixture and missing test workspaces;
both were corrected. A controller-only startup failure ran zero tests; the final
controller explicitly waits for PostgreSQL TCP readiness. Whole-process/native
memory and genuinely oversized final results remain distinct from this successful
intermediate-reduction check. The final-range backend gate below covers this change.

### Image failure ownership and current journeys — local candidate, 2026-10-03

The two historical image 503s do not have enough retained evidence to identify
an initiating cause. Passing reruns are not a causal explanation. Current image
owners now emit request-correlated, finite phase/type/code facts without prompts,
paths, URLs, provider messages or SQL parameters. Generation abandonment failures
are logged separately and cannot replace a primary failure or cancellation;
otherwise-successful work still reports a failed cleanup rather than hiding it.

The focused gate passed **466 tests**, including **130 PostgreSQL and 130 SQLite**
cases, with no failures/errors/skips. Injected real member-file failures preserve
safe HTTP errors and release owners; concurrent generated-image publication and
connection lifecycle cases also passed. All 1,369 sources were unchanged and the
owned PostgreSQL schemas/container/listener were removed. Evidence:
`image-diagnostics-postgres-20261003-01`.

Both actual Chromium journeys then passed: generated-image shared cache and
revoked-session access, plus original-image private bytes and withdrawal. The
first browser attempt exposed two stale **v1** test expectations; they now assert
**v2**, without weakening the required negotiation. The corrected run passed
**2/2**, with 1,431 sources unchanged and owned processes/listeners/workspaces
closed (`final-r74i2r3s`). Production is unchanged. These are verified diagnostic
and failure-ownership corrections plus current acceptance, not a claim that the
historical intermittent 503 causes are known. The final-range backend gate below
includes these changes.

### Real RSS and offline native checkpoint — local candidate, 2026-10-04

Two separate checks now cover the real public publisher rather than a substituted
feed or trimmed audio fixture:

- The actual RSS/transcription owners subscribed two private accounts to a
  15-chapter LibriVox edition and downloaded a complete **696-second,
  5,569,158-byte** chapter. The cached local Cohere GPU engine produced 144 timed
  segments; normalized SQL publication, private selection, explicit second-account
  reuse without another inference, and account-only unsubscribe passed. No model
  download, production access or S3 publication occurred. This is owner-level
  integration, not one combined browser-to-ASR-to-phone journey or an ASR accuracy
  score. Evidence: `rss-live-publisher-20261003-02`.
- Actual Chromium preview/subscription and publisher playback passed against a
  fresh App. A physical Android downloaded the same chapter; its computed file
  digest matched the independently downloaded original. With Wi-Fi/cellular off,
  the test backend's ADB reverse removed and the App process restarted, the
  retained library opened and played locally. Offline seeking and background
  playback advanced **137 → 265 seconds over 127 seconds**, with the same process
  and **zero backend requests**. After reconnect/reopen, download-only removal
  retained the cursor; a fresh Chromium resumed at **299.008 seconds**. The other
  account's shelf remained empty and its book request returned 404.

The physical-device memory sample was 298,960 KiB PSS / 467,480 KiB RSS, **not a
peak or 2 GiB-device qualification**. This also does not establish multi-hour
playthrough. The phone's four original accounts, active account, manual backend,
radio settings, route and unrelated ADB mappings were restored. The owned App,
client profiles and listeners drained; no managed provider objects were created.
Production storage/delivery and dictionaries were unchanged. Client evidence:
`rss-client-acceptance-20261003-01`.

Windows Electron download acceptance remains **blocked**, not passed: the real
IPC returned `invalid_request`, and its approved source manifest returned 200.
The system resolver supplied a `198.18.x.x` fake-IP answer for the publisher;
calling the exact product transport independently confirmed `unsafe_url` before
HTTP. The existing public-DNS guard was not weakened. Ubuntu/macOS test hosts
also supplied fake-IP answers; the JP host had public DNS but lacked the Desktop
runtime prerequisites. Earlier publisher 522/525 failures and two controller
locator mistakes remain in the evidence; later passes do not repair those
upstream failures or turn the failed Desktop journey into acceptance.

The final source-range gates at **7b64ed6d6** pass: backend **11,122 passed,
2,359 explicitly classified skips, zero failures/errors**, with all 1,369 monitored
files unchanged; `pnpm test:ci` **17/17 tasks, 7 cached and 10 uncached**, clean HEAD
before/after. The backend skips include PostgreSQL opt-ins, platform-only cases
and absent dictionary/EPUB fixtures; separate real PostgreSQL results above remain
necessary. Gate evidence: `final-7ykycyam` and `final-client-range-20261004.log`.

### Native 2 GiB upload and long-recording checkpoint — local candidate, 2026-10-04

The physical Android journey exposed and corrected three distinct boundaries:

- Android's Downloads provider labels WAV as `audio/x-wav`. Mobile now admits that
  picker alias alongside `audio/wav`; filename and backend codec validation remain
  unchanged. The original disabled-file attempt transferred no bytes.
- Expo FileSystem 57.0.6 constructed content-URI channels without retaining their
  `ParcelFileDescriptor` owner. Independent device read/write probes reproduced
  descriptor collection closing live channels. The pinned pnpm patch uses
  `AutoCloseInputStream`/`AutoCloseOutputStream`; both survived 60 forced-GC rounds
  and closed with their channel. Earlier real uploads stopped after one or two
  4 MiB chunks. The exact JavaScript guard that threw was not instrumented.
- A successful patched-source APK build still selected Expo's precompiled Maven
  AAR. Actual DEX inspection proved the old constructors remained. Mobile now
  selects `expo-file-system` through `expo.autolinking.android.buildFromSource`.
  The final build executed its Kotlin/Java compilation, and the exact candidate
  DEX contained both AutoClose constructors before installation. The earlier
  two-chunk failure therefore did **not** test the native patch.

At **d6b0ff8b1**, an in-place same-signer update preserved all four original
accounts and settings; 1,704 non-signature APK entries were unchanged by local
re-signing. The actual picker then uploaded **2,147,483,648 bytes in 512 separate
4 MiB chunks**, with exact offsets and cumulative 200 acknowledgements. The
session linked to one Ready asset. Stored managed bytes matched the original
SHA-256, and the verified accepted-package manifest described **11,184.8104375
seconds** of stereo PCM. The other account had an empty shelf and book-detail 404. This was a fresh **Local/server** App with SQLite, 64 MiB reader RAM and an
explicit **8 GiB scratch allowance**, not default-capacity or real-S3 qualification.

Actual native playback discovered the three-hour duration, sought beyond 2h39m,
then advanced **120.976 seconds over 120.479 seconds** while backgrounded; all
nine observations were playing in the same process. After foreground checkpoint,
a cold process restart resumed at **9,928.855 seconds**. The final server-acknowledged
cursor was **9,974.423 seconds**. Native late reads received 206 ranges starting at
bytes **1,836,663,596** and **1,905,629,036** of the same 2 GiB object.

Across cold start, picker, complete upload, playback and restart, **905 passive
samples over 1,379.609 seconds** recorded kernel process RSS high-water
**556,028 KiB** and maximum sampled PSS **457,430 KiB**. Sampling used
`dumpsys meminfo --local`, not the earlier app-callback/explicit-GC sampler.
This qualifies the tested 2 GiB **input**, not a constrained 2 GiB-RAM device,
an instantaneous PSS maximum, real publisher material, or an uninterrupted
multi-hour playthrough. The fixture is synthetic PCM silence. The upload-process
logcat buffer had rotated before final collection; do not claim complete absence
of logged errors from that buffer.

Two controller failures remain preserved: the initial checker incorrectly
required nullable local-book fields populated by the RSS projection, and a later
controller token expired. Verified manifest/byte receipts replaced the former
assumption; renewing only the disposable controller sessions restored admission.
Neither correction repeated the upload or changed product permissions.

Focused MIME tests passed **99 cases**. The final native-patch/autolinking focused
set passed **69 cases**, and `LUMORA_TEST_VERBOSE=1 pnpm test:ci` passed **17/17
tasks: 13 cached, four freshly executed Mobile tasks** (1,964 Vitest tests,
921 Jest tests, typecheck and lint; seven tooling tests were reported separately).
The final client audit verified 5,150 tracked working-file hashes; nine dotenv
paths were deliberately not read, while all 5,159 tracked index entries stayed
unchanged. Normal commit gates passed. Build inputs and all 1,898 monitored
source hashes were independently checked before the update.

The owned native session, phone fixture, backend, memory observer, listener,
ADB reverse and credential placeholders were removed or drained. Original active
account, four-account inventory, manual server/custom flag, Books route and
unrelated ADB mappings were restored without clearing app data. Exact owned
runtime/failed-attempt evidence remains retained. Production and dictionaries
were unchanged. Evidence: `native-handle-apk-20261004-02`,
`native-source-client-gate-20261004-01`, and
`native-large-audio-20261004-04/{qualification-result,cleanup-result}.json`.

### Retained-data reader audit — 2026-10-03

A read-only audit restored the verified **2026-10-02 10:55:29 UTC** backup into
an owned disposable PostgreSQL instance. It compared all **147,276 original rows
across 83 tables** before/after; every value was unchanged. This is historical
backup evidence, **not a current production inventory or full reader journey**.

- All **299** audited alias-item projections fit the unchanged **64 MiB** budget.
  The largest consumed payload was **522,775 bytes**, with a 50,253,216-byte
  reservation; the slowest measured equivalence resolution took **49.367 ms**.
- The larger account's conservative largest-3,000 lookup selection contained
  2,329 rows and reserved **5,095,168 bytes**. The backup had no global-click or
  unclear-interaction rows, so it supplies no real-data coverage for those paths.
- Maximum title, lookup-word and shared-wordbook-word lengths were respectively
  **246, 87 and 36 UTF-8 bytes**. The worst 24 cached-collocation JSON values
  reserved **7,767,296 bytes**; this sizes input, not every possible output.

No observed admission failure justified a new alias-revision framework, arbitrary
input limits or a compatibility layer. Individual oversized values and optional
result aggregation remain explicit design/coverage gaps rather than being marked
solved by this audit. Prioritize serving real workflows and reproduce a concrete
failure before broadening the abstraction. Evidence: `reader-data-audit-20261003-01`;
all 1,365 monitored source/test files, backup and helpers stayed unchanged. SQL
clients drained; the owned container/listener were removed. No production/provider
access, configuration change or dictionary upload occurred.

### Live journal and native crash checkpoint — 2026-10-03

An isolated SQLite journal and **three small synthetic Tencent COS objects**
qualified real process exits after PUT/before receipt save, after receipt save/
before Ready, and after provider DELETE/before SQL completion. Restart recovered
both receipt cases under the same identities without another PUT. An ambiguous
write explicitly marked failed stayed failed and was retired for cleanup, not
silently retried. Typed-reference withdrawal, the 30-day grace and active reader
leases prevented premature collection. Restart completed the interrupted exact
receipt deletion; another sweep did nothing. Across these cases there were
**three SDK PUT calls and four idempotent SDK DELETE calls**, with all three
objects independently confirmed absent and no pooled SQL connection held during
provider calls. This does not assert the SDK made no internal network retries.

A separate real FFmpeg process survived its Windows workspace owner's forced
exit. Startup recovery retained the exposed workspace while FFmpeg was alive,
and still retained it after native death until explicit owner review. After
confirmed native drain, exact test-owned cleanup removed the workspace/marker.
No PID/age guessing, broad scratch/bucket sweep or new supervision framework was
added. An initial harness attempt timed out waiting for buffered FFmpeg output
and violated its own drain-before-release obligation; its failure receipt is
preserved. Explicit output flushing and failure-path native drain corrected the
harness, without repeating the already-passed S3 operations or changing product
code.

Evidence: `live-s3-crash-20261003-01` plus
`native-scratch-crash-20261003-01/qualification-result.json`. Sources were
unchanged; owned processes, scratch and cloud objects were cleaned up. Production
configuration/data and dictionaries were untouched. This closes the specific live
journal/deletion and exposed-workspace review gates in #72, not live PostgreSQL
concurrency, Linux/macOS native crashes or hardware power-loss certification.

### Local-Only recovery correction — local candidate, 2026-10-03

Self-verification reproduced a concrete restore defect: managed files were copied,
but their journal receipts still named the old machine's absolute storage root.
The private installation copy now rebinds only local intent/receipt locations to
its new approved `.managed-objects` root. Ready/retired byte identities must match
verified archive entries; absent non-ready bytes remain recovery evidence. S3
receipts, object/publication identity, keys, hashes, timestamps and learning data
are unchanged. Backup roots now use the same canonical binding as managed storage,
without accepting a symlink/reparse root itself; ancestor aliases remain portable.
No ordinary-read security check or compatibility layer was relaxed/added.

A second runtime audit reproduced Windows `PermissionError` when backup copied
an idle owner's locked scratch marker. Archives now omit only the content-root
`.managed-work` subtree, leaving live owners alone and retaining all durable
`.managed-objects`, originals and nested same-named imported directories. Links
remain rejected. The initially running full gate/build were deliberately stopped
before this correction; those interrupted runs are not acceptance evidence.

The four-module recovery gate passed **77/77** tests, no skips. It includes a full
managed archive/install/read/replay round trip, unchanged S3 rows and learning,
missing non-ready bytes, rejected external/corrupt references before installation,
real ancestor aliases, and backup with a live scratch lock. Read-only review
identified the canonical/lexical root mismatch, which is now covered. The packaged
Electron recovery journey uploads and reopens an actual managed EPUB. Both fresh
packaged Windows journeys now pass: ordinary restore and restore with a damaged
read cache. They drive the real Settings backup, native cancel/confirm, closed-
owner installation and cross-profile restart; the restored managed EPUB, private
note, outbox, content and retained safety copy remain available. Damaged-cache
recovery quarantines only disposable cache data and preserves explicit downloads.
Owned sidecars, listeners and extraction directories drain on normal exit.

The complete backend fast gate at `abb437e51` passed **11,090 tests**, with
**2,343 explicit environment/opt-in skips** and zero failures/errors; all 1,366
monitored source/test files were unchanged. This is not additional PostgreSQL
qualification. Final-collector packaged receipts are `final-6euwoq_g` and
`final-f_oepnyg` under the private `lumora-owned-qualification` evidence root.

Packaging exposed independent toolchain defects. The pinned pnpm 11 collector
selection uses electron-builder's existing declared-dependency traversal, avoiding
both unused-manifest file-handle exhaustion and four incorrect dependency versions.
Its regression runs with Node's isolated test runner so cleanup hooks cannot hide
a failed assertion behind exit zero. No replacement collector was invented.
More importantly, freezing the developer's existing
Python environment had bundled optional Torch/CUDA libraries: a **3.82 GB**
backend spent most startup time extracting them. The build now uses an isolated,
locked runtime environment, without modifying the developer's environment or
increasing startup deadlines. The rebuilt backend is **95,778,144 bytes**; archive
metadata confirms no optional GPU libraries, and built/packaged hashes match.
The frozen SQLite 3.53.4 probe passed WAL/FULL, 200 concurrent updates, foreign-key
and integrity checks. Final Desktop smoke and E2E passed; independent ASAR
inspection matched **all 53 runtime dependency versions** against the installed
tree. The final client gate passed **17/17 cached tasks**, with seven freshly
executed runner checks; it is not a fresh rerun of every client test. No
dictionaries were uploaded; production remains unchanged at S3/server. Build
inventory evidence: `frozen-runtime-isolation-20261003-01`.

### Demand-only lookup aliases — 2026-10-04

A real Reading-state regression with **4,000 ordinary historical aliases** exceeded
whole-graph admission under the unchanged **64 MiB** budget. On that preflight
refusal only, the reader now pages this account's possible history source IDs and
loads just their consumed paths. The existing resolver still owns chained-anchor,
cycle, unmapped and eight-hop behavior. SQL phases close before decoding/resolution;
path batches split only on preflight refusal, and workers drain before their RAM
loans retire. No persistent alias index, revision framework, larger budget or
legacy-serving path was added.

Candidate paging uses stable source identity, not mutable lookup timestamps.
Every candidate page is inspected and every retained matching ID is charged.
The existing final SQL query still selects the **global latest 3,000 matching
rows**, rather than a pruned set of sources or the first 3,000 unrelated histories.
Factual bootstrap counts remain counts of unique normalized terms. Repeated
lookups and concurrent deletions have explicit regressions; managed publication
rechecks retain the existing alias-revision fence.

The first PostgreSQL attempt hit the unchanged statement deadline while testing
membership against repeatedly reconstructed nested JSONB. An uncorrelated alias-key
relation replaces that expression. Self-review also reproduced an empty-key
discrepancy with the authoritative resolver; the narrow path now ignores blank
alias keys, with real-state/path regressions. The final seven-module matrix passed
**204/204**: **101 SQLite, 101 parameterized PostgreSQL and two PostgreSQL lifecycle
tests**, with no skips/errors. All **1,373** source hashes and owned SQL/schema/
container/listener cleanup passed (`alias-demand-postgres-20261004-03`).

The first complete-gate invocation accidentally included a trailing `.` and
collected a dictionary utility outside `tests/`; its missing `mdx_path` fixture
caused a setup error. That failed receipt is retained, not reported as a green
gate, and the utility was not changed or quarantined. The replacement launcher
pins the intended `pytest tests --ignore=tests/e2e` scope. That exact C:-volume
run then reported **11,139 passed, 2,381 skipped, five failures and one teardown
error**, involving an invalid worker workspace, PDF scratch cleanup and Comic
snapshot-directory disappearance. Sources were unchanged. All five failing nodes
passed a single four-worker observational follow-up; that does **not** establish
the earlier failures' cause. The exact full gate on an owned E: temporary root,
with passive directory observations and unchanged guards/budgets/test selection,
reported **11,142 passed, 2,381 skipped, two failures and no teardown errors**.
The RAR rebuild exceeded its existing 120-second process limit; the EPUB
session-boundary test timed out awaiting worker entry, before its pool assertion
or concurrent replacement ran. Read-only SQL inspection of the retained synthetic
fixture supports eventual materialization, but does not identify the delayed
phase. Earlier directory failures did not recur; their cause remains unknown.
These Windows runs are not green gates; their causes remain open under #177/#178.

The exact full backend fast gate then passed once on the existing Linux runner:
**11,162 passed, 2,363 classified skips, zero failures/errors** in 1,755.42 seconds
(`alias-demand-linux-20261004-01`). Selection remained `pytest tests
--ignore=tests/e2e -m "not external and not manual" -n auto --maxprocesses=4
--dist=loadfile`. Skips comprise 2,298 PostgreSQL-dependent cases, 37 missing
LDOCE fixtures, 12 missing real-converter cases, nine platform-specific cases,
one missing EPUB fixture, four optional `lzokay` cases and two opt-in dictionary
performance cases. The separate 204-case matrix supplies focused PostgreSQL
coverage, not every skipped PostgreSQL workflow.

The frozen source, all seven current code/test overlays, Python/native/JS tools
and controller inputs remained unchanged; generated test/build additions were
recorded separately. The owned process group drained and the temporary remote
root was removed after evidence retrieval. Python matched the current `uv.lock`;
the reused API-generator closure was unchanged, while the cached whole JS lock
has reviewed Mobile/Desktop-only differences. This is **backend-only** validation,
not new client or native qualification. The Linux pass does not explain or close
either Windows failure group.

This closes the reproduced whole-graph admission pattern, **not all of #81**.
Very large matching-ID sets, whole unclear-row inventories, indivisible raw values
and other result bounds still need separate qualification/alternatives. Existing
indexed navigation already bounds ordinary neighbors. No native/whole-process
memory or unlimited-history latency claim is made. Production remains unchanged
at S3/server; failed attempts and detailed evidence stay in the private
`alias-demand-20261004` qualification directory.

### Compact frozen reader inventories — 2026-10-04

Frozen study membership now streams **numeric controls only** in at most 128-row
driver pages into fixed-width ID/size pairs. Slices are views; count/sum/max and
uniqueness checks remain in the data statement's own snapshot. Shared SQL relations
project numbers before materialization, rather than spooling the selected JSON
bodies. SQL still closes before decoding/file work; repeated cancellation drains
the cursor before its RAM loan retires. No staging table, migration or larger
reader budget was added.

A real **150,000-row** regression exceeds the former whole-inventory reservation
at 64 MiB, retains every row with less than 16 MiB charged, and checks Python peak
allocation against that loan on SQLite and PostgreSQL. This is not unlimited
inventory or database-native/whole-process memory qualification. Matching-ID bind
representation, indivisible values and the remaining reader bounds stay open.
The broader preceding matrix passed **497 tests with three PostgreSQL-only NUL
skips**. After projecting numeric controls before the shared SQL relation, the
final focused inventory/study-page matrix passed **77 with one PostgreSQL NUL
skip**, including duplicate/growth/cancellation checks; all 1,373 source hashes
and owned PostgreSQL cleanup passed. Full backend results over this slice and the
following membership slice are recorded in the full reader-bounds checkpoint.

**Evidence-retention correction:** later inspection found the earlier C:-TEMP
qualification directories missing, including their raw logs/JUnit. The deleting
actor and its relationship to historical failures are not established. Surviving
controller summaries and extracted failure texts remain available; surviving E:
receipts were copied outside TEMP. New gates immediately retain logs, JUnit and
source manifests in the ignored qualification directory. Do not describe the old
C: raw artifacts as still retained. Detailed observations live in
`windows-directory-investigation-20261004`; current SQL receipts are in
`compact-inventory-postgres-20261004-02`.

### Compact lookup membership — 2026-10-04

Demand-only alias selection now appends bounded source-ID pages into one admitted
JSON byte bind. The final SQL query consumes an uncorrelated membership relation,
not one bind per source or a retained Python set. Exact IDs, account isolation,
resolver semantics and the global latest-3,000 matching-row policy are unchanged;
duplicate membership cannot multiply result rows. Encoding, buffer growth,
freezing and driver-copy allowances remain charged through use, with worker drain
before cancellation releases the loan. No staging schema or larger budget was
introduced.

The five-module SQLite/PostgreSQL matrix passed **86/86 with no skips**. Its real
50,000-source/50,003-row case fits the unchanged 64 MiB budget, uses at most four
SQL parameters, preserves the exact 3,000-row result window and keeps measured
Python peak inside the membership loan. Unicode, quoting, SQLite NUL, empty
membership, admission refusal and cancellation are covered. Existing real-route
4,000-alias growth and concurrent timestamp/deletion tests also pass. This is not
50,000-path resolver-latency, database-native-memory or unlimited-history proof;
indivisible raw values and the broader reader qualification remain open. All
1,375 inventoried source hashes and owned PostgreSQL cleanup passed. Receipts:
`lookup-membership-postgres-20261004-01`. See the following full-gate checkpoint.

**Desktop environment follow-up:** namespace-only public DNS works on the owned
Ubuntu probe, but verified vendor Electron 43.1.0 cannot start its sandbox there.
The secure user-namespace probe also fails; no unsafe sandbox flag, privileged
host change or product guard relaxation was used. A read-only JP probe confirms
public publisher DNS but lacks required Desktop libraries and display/runtime
tools. Neither prerequisite probe is an RSS download/offline acceptance pass.

### Full reader-bounds gates — 2026-10-04

The frozen **56f1c6316** Linux backend fast gate passed **11,170 tests**, with
**2,371 classified skips**, no failures/errors. It used the exact four-worker
selection in the verification commands below. All 5,156 archived source records,
runtime/tool inventories and staged inputs remained unchanged; the owned process
group drained and its exact remote root was removed after evidence retrieval.
Skips comprise 2,306 PostgreSQL-dependent cases, 38 missing fixture cases,
16 missing optional dependency cases, nine platform-specific cases and two
opt-in performance cases. The separate focused SQLite/PostgreSQL matrices above
are not a substitute for every skipped PostgreSQL workflow.

The same candidate's Windows full gate finished **11,151 passed, 2,389 skipped,
one failure, no errors**. Its sole failure was the CLI test's empty-stderr
assertion: the private diagnostic observer used PID-only exclusive filenames, and
Windows reused a PID whose earlier receipt remained. The collision happened in
`sitecustomize`, not the product CLI. All 1,375 source hashes remained unchanged;
1,633 copied artifacts are retained. The full run remains red; correcting the
observer and passing a focused check cannot retrospectively turn it green or
explain the older directory-disappearance/native-timeout failures. Evidence:
`reader-bounds-{linux,windows}-20261004-01`. A deterministic same-PID observer
reentry then reproduced the original collision and preserved two complete records
with per-interpreter nonce filenames. The exact formerly failing CLI node passed
with both empty-stderr assertions intact; all 1,375 source hashes and 13 retained
receipt hashes matched. This private harness correction is verified, but the
corrected full Windows gate was still pending at that checkpoint
(`observer-reuse-20261004-01`).

The corrected-observer full Windows run subsequently finished **11,151 passed,
2,389 skipped, one failure, no errors** across 13,541 cases. Its sole failure was
`test_audiobook_refresh_releases_single_connection_pool`: the 10-second wait for
entry into the paused indexing phase expired **before the pool assertions ran**.
The preceding real native WAV validation envelope took 13,109 ms; subsequent
indexing completed after the test's `finally` released the barrier. This establishes
slow phase entry, not the specific cause inside worker setup/validation/cleanup.
It does not demonstrate connection retention or explain older native timeouts.
All 1,375 source hashes and 2,285 original/copied evidence hashes were verified.
The gate remains red; evidence is retained in
`reader-bounds-windows-20261004-02`.

The focused pool-boundary test now injects the real `validate_audiobook_package`
through `asyncio.to_thread`, matching the existing generation-integration seam.
It preserves zero-checkout, entry/query/completion deadlines and Ready assertions;
the neighboring resumable-session test still uses the supervised native worker.
The two-module focused gate passed **18 tests**, with **13 explicit PostgreSQL
opt-in skips** and no failures/errors. The changed test took 1.515 seconds and
the unchanged native-worker neighbor 8.589 seconds. All 1,375 source hashes and
five retained receipt hashes matched (`audiobook-pool-phase-20261004-01`). This is
a test-boundary correction, not a product timeout increase or a causal explanation
of earlier slow workers. The next complete Windows backend gate remains required.

### Sealed oversized click-array reads — 2026-10-04

Oversized saved click arrays now use bounded SQL element pages and private scratch
frames instead of whole-row hydration. Frozen row identity/byte ceilings and
independent data-statement guards remain. Before reduction, one complete SQL
observation must reproduce the length-framed fingerprint of every captured
marker/value: same-size changes and ABA edits cannot publish a mixed logical row.
SQL closes before file/JSON worker operations; repeated cancellation drains work
and retires payloads before releasing their memory loans. Physical spool frames
are counted separately from logical history rows. No schema, larger reader-RAM
budget or new JSON parser was introduced.

The real SQLite/PostgreSQL × Local/deterministic-S3 matrix passed **135 tests**,
with **two expected SQLite-only skips** for the actual asyncpg buffer check and
no failures/errors. Both PostgreSQL buffer cases passed: the adapter fetches at
least 50 rows even with a one-row iterator request, and its real ≥3 MiB payload
is covered by the corrected reservation. All eight 40,000-distinct-phrase cases
passed through state/bundle with unchanged **64 MiB reader RAM** and explicitly
owned **1 GiB test scratch**. This is not a production scratch-limit change,
request-latency benchmark, native-database-memory bound or live-provider test.

Coverage includes JSON null/empty/non-string values, Unicode/escaping, same-size
and ABA changes, deletion/ownership/growth/withdrawal races, and cancellation with
automatic GC enabled and disabled. Plain PostgreSQL JSON can retain escaped NUL,
whereas TEXT cannot bind/store it. The reader now excludes only impossible NUL
mastery lookups there, preserving the saved highlight and pagination cursor;
SQLite's exact persisted-NUL mastery matching remains intact. Whole-row and paged
regressions both pass, including one-candidate pages.

Earlier failed receipts remain: whole-row RAM refusal; a separately diagnosed
128 MiB test-scratch shortage; an invalid SQL-NULL fixture; and PostgreSQL NUL
TEXT binds. These are distinct mechanisms, not one retrospectively green run.
All **1,379** source hashes and five original/copied receipt hashes matched;
owned PostgreSQL clients, schemas, container and listener were drained/removed.
Evidence: `reader-array-postgres-20261004-03`, with failures in preceding scopes.
The oversized-array paging fallback refuses individual raw JSON elements above
64 KiB; this is not a universal schema limit on the ordinary whole-row path.
Other indivisible values and broader reader performance/resource qualification
remained separate at this checkpoint; see the residual admission decision below.

The complete Windows gate at **197c10b2a** then finished **11,170 passed,
12 failed, 2,423 skipped, no errors**. The failures were eight aggregate-output
and four mastery-batch cases. Two exact-node private diagnostics reproduced
`TypeError` in their existing batch-size observers: the NUL-filter change supplied
a generator where the previous bounded tuple was available. The follow-up keeps
SQLite's original tuple and a bounded filtered PostgreSQL tuple, without weakening
assertions, NUL behavior or admission. This is separate from historical storage
503s and native timeout causes.

The expanded **seven-module** SQLite/PostgreSQL matrix—including both root and
integration study-projection suites plus state mastery—passed **239 tests** with
the same **two expected SQLite asyncpg-only skips**, no failures/errors. It covers
the formerly failing batches and explicitly asserts tuple size, empty NUL-only
PostgreSQL pages and continued traversal. All 1,379 source hashes, retained
receipts and exact owned PostgreSQL cleanup matched. Failed full-gate evidence is
retained in `reader-array-windows-final-20261004-01`; diagnostics and the passing
expanded matrix are in `mastery-sequence-diagnostic-20261004-01` and
`reader-array-postgres-20261004-04`.

The complete Windows backend fast gate then passed once at **df7a4a9d5**:
**11,182 passed, 2,423 classified skips, no failures/errors**, across 13,605 cases
(152 warnings; 1,655.80 seconds pytest). It used the maintained
`-n auto --maxprocesses=4 --dist=loadfile` command. Skips were 2,338 unconfigured
PostgreSQL cases, eight PostgreSQL-specific cases, 37 Linux/POSIX cases,
37 missing dictionary goldens, one missing EPUB fixture and two opt-in dictionary
performance cases. This does not substitute for the separate PostgreSQL matrix.
All 1,379 source hashes and 2,283 original/copied evidence hashes matched;
`reader-array-windows-final-20261004-02/evidence/parent-verified.json` records the
parent audit. Earlier failed runs and unknown historical causes remain retained.

### Residual reader admission decision — 2026-10-05

The remaining admission assessment distinguishes ordinary accumulated history
from an arbitrarily large indivisible value. Indexed navigation, demand-only
alias paths, compact row inventories and lookup membership, streamed mandatory
outputs and sealed distinct-click pages now address the reproduced aggregate
failures without increasing the **64 MiB** reader budget or truncating results.

Keep finite admission for a single value or consumed interaction-control row
that cannot fit. The **64 KiB element ceiling belongs to the oversized click-array
paging fallback**, not a universal word-length schema limit; a whole row admitted
by the ordinary path remains governed by that path's measured reservation.
Required data is never silently dropped to return a partial success. Refusal
before payload hydration and complete loan/workspace retirement are intentional
resource boundaries, not support for unlimited JSON strings.

No additional interaction-log parser or SQL maximum shortcut is justified by
normal repeated study requests: `record_learning_command` creates a new record
for each request, rather than appending events to an old row. Existing row paging
handles that growth. Current handwritten Web/Mobile/shared API callers do not
produce `interaction_events`; arbitrary direct API submissions still require
finite admission. A generic incremental JSON reducer or compact stage-only SQL
shortcut would need independent malformed-value, duplicate-key, ordering and
numeric-type parity. Neither is introduced merely to accept an unbounded
single submission. Revisit this decision if a concrete supported workflow
reproduces an indivisible-value failure, rather than raising limits or refusing
ordinary aggregate history.

The unchanged-source focused gate at **e12728a69** passed **71 tests**, with
**75 classified skips** (73 unconfigured PostgreSQL cases and two SQLite skips
of asyncpg-only checks), no failures/errors. It covers giant-value refusal without
truncation, projected controls, distinct-array growth, same-size/ABA/eligibility
changes, cancellation and pre-driver accounting. All **1,379** source hashes
matched. The preceding actual PostgreSQL matrix and complete Windows gate remain
separate evidence; this run does not repeat them. Private receipt:
`final-euu8hdja` under the owned native qualification directory.

This completes the residual admission assessment for **#81**, not unlimited
individual-value/event-list support or a database-native/whole-process memory
claim. Actual server-to-provider read-ahead, resource and OCR qualification
remain **#69**; earlier checkpoint statements of remaining admission work are
superseded only to this stated extent.

### Real small-asset client acceptance — 2026-10-04

A fresh real COS/server App and SQLite fixture exercised the actual sandboxed
Electron 43.1.0 shell and existing Android APK. Electron avatar acceptance passed
all eight phases: three real picker uploads, normalized 512×512 WebP bytes,
replacement, private/anonymous denial, saved-account changes, sign-out and Blob
retirement (40 independent HTTP probes and 11 authenticated renderer reads).
Temporary profiles were removed; no sandbox-disabling switch was admitted.

Electron generated-image lifecycle acceptance also passed: real reader lookup
and visualization controls, exact fixture PNG bytes, two decoded Blob images,
close/reopen retirement, shared authenticated cache without book membership, and
revoked-session denial. Only external image/LLM synthesis was controlled; auth,
SSE delivery, image validation, storage and rendering were real. This image run
observed explanation HTTP/renderer behavior, **not raw SSE-body protocol events**.
Two earlier observation attempts remain failed: DevTools had no response body,
then a completion predicate never finished. The product reader intentionally
cancels after its terminal event; the later image-specific case does not erase
those failed observation receipts.

Android used API-admitted fixture content, not a native content picker, then real
reader lookup/generation controls. The decoded image was observed on-device;
close/reopen and background/resume re-admitted it with a fresh successful read.
Independent HTTP probes verified exact bytes, private headers, conditional/HEAD
semantics, anonymous denial and shared access by an account without the book.
There was one controlled image-provider invocation across both clients. A strict
screenshot RGB comparison failed and is retained; visible decode and HTTP-byte
equality do not claim exact display-color parity or a native byte hash.

**Native avatar failure and correction:** the real Photo picker/crop returned a
sanitized `TypeError` before any avatar POST reached the server. Source diagnosis
points to calling `AbortSignal.throwIfAborted` on React Native's smaller signal
interface. The installed `abort-controller` package lacks that method, and a
focused real-AuthService regression reproduced the exact pre-fetch `TypeError`.
The shared client now checks `aborted`, preserves an available cancellation reason
and otherwise emits `AbortError`; entry/body and host-renewal guards retain their
runtime fences. Native-style live/pre-aborted/during-JSON/host-renewal cases and
existing browser/runtime ownership cases passed (27 focused tests).

The complete client gate passed **17/17 tasks: 12 freshly executed, five cached**;
7,636 tests passed in the executed API/Shared/Web/Mobile suites. Both changed
source hashes and HEAD remained unchanged during the run. Evidence:
`avatar-native-abort-20261004-01`. These tests did not themselves establish device
acceptance; the corrected-APK journey below supplies that separate evidence.
Multipart transport and global fetch were not changed.

The fixture is closed: all four original accounts, active account, manual backend,
Books route and permissions were restored; original account/library UI trees
matched exactly. Only the two owned photo records/files, owned reverse mapping,
listener and seven fresh-database COS objects were removed. Source/APK hashes were
unchanged; production and dictionaries were untouched. Evidence, including failed
oracles and exact cleanup receipts, is retained under
`small-assets-native-desktop-20261004-01`. Review-clip, native transport-policy,
OCR and remaining reader/intake resource journeys are separate outstanding scopes.

The corrected **23214ad71** ARM64 APK then passed actual native avatar acceptance
against a fresh real COS/server fixture. Same-signer installation retained app
data and all four original accounts; the built DEX still contained the corrected
file-descriptor owners. Three real picker/crop uploads produced normalized
512×512 WebP avatars. **40 independent HTTP checks** covered exact body equality,
private headers, GET/HEAD/conditional behavior, anonymous/foreign denial and
retired-key rejection. Alice's and Bob's identical red inputs produced identical
normalized bytes at distinct private URLs. Six owned screenshot crops verified
native presentation, not exact display-color parity or a native byte hash.

A 29.48-second background interval had no avatar reads; foreground re-entry kept
the same process and made fresh successful reads. The empty Bob account did not
read/display Alice's avatar. Saved-account switching, Alice logout, placeholder
presentation and Bob's saved-session re-entry completed. The final execution-only
runner reused already-recorded Bob upload/switch/logout evidence rather than
repeating those mutations; it performed saved-session re-entry and restoration.

The parent independently verified HTTP/crop hashes, exact original account,
manual-backend and ready-Library UI trees, unchanged source/APK hashes, listener
closure and owned reverse/directory removal. Both owned photo records and both
remaining fresh-database COS objects were removed; permissions, all four original
accounts and their active account were preserved. Evidence:
`native-avatar-acceptance-20261004-02` and
`pi-deepseek-mobile-20261004-01/parent-verified.json`. Earlier picker-order oracle
and tool-access failures remain retained. Native avatar acceptance is closed;
other client/provider scopes are not implied complete.

The APK build succeeded, but Expo Doctor's version-alignment phase reported
20 patch-version mismatches (20/21 checks passed), including the pinned/patched
`expo-file-system@57.0.6` versus recommended `~57.0.7`. This is a separate dependency
health item, not an all-green Doctor result; no exclusions or incidental SDK
upgrades were introduced to qualify this storage fix.

### Explicit Desktop fake-IP DNS trust — local candidate, 2026-10-04

The owner selected an explicit trusted-TUN option rather than changing machines
or weakening the default public-address guard. Desktop now reads the host-local
`network.trustedDnsCidrs` setting, accepting canonical IPv4 subnets within
`198.18.0.0/15`; the requested pool is `198.18.0.0/16`. It is not an audiobook
preference, an account-synced setting, or a field accepted from RSS/capabilities.
Invalid writes are refused; invalid on-disk network settings disable additional
trust without resetting the other settings. Empty trust remains the default.

Publisher requests retain signed-source approval, credential isolation, DNS
pinning and per-redirect checks. Trust never permits literal fake/private IPs,
local hostnames, unsafe IPv6 forms, or HTTPS downgrades. The hidden destination
behind a trusted TUN is the operator's responsibility. The same explicit setting
is passed only to Desktop-owned backend processes as the existing
`PODCAST_TRUSTED_DNS_CIDRS`, already consumed by Podcast and RSS audiobook audio.
An absent Desktop setting preserves the operator environment; an explicit empty
list withdraws additional trust. Remote backend policy is never changed.

Focused typecheck, publisher/IPC, settings and environment checks pass, as do
both complete Desktop smoke and E2E gates over the final source. Actual Electron
IPC verifies settings persistence, rejection without replacement, and clearing;
all 143 monitored Desktop source/script hashes stayed unchanged during the final
gates and were independently checked afterward. The initial E2E expected a
thrown error instead of the existing IPC contract's `null` refusal; its failed
receipt is retained separately. The corrected gate asserts both refusal and
unchanged saved trust. Evidence: `desktop-dns-trust-20261004-01` through `03`.
This implementation gate is separate from the real publisher journey below.
No production configuration changed.

### Desktop RSS with explicit DNS trust — local candidate, 2026-10-04

Source **585197c38** passed a fresh real App/SQLite fixture configured for
COS/server and actual sandboxed Electron **43.1.0**. The real LibriVox feed
returned preview/subscription 200s and a private fifteen-chapter library. The
696-second chapter first failed with the expected default-deny IPC result;
explicit host-local `198.18.0.0/16` trust then permitted its actual publisher
redirects and download. Original IPC, the retained download record and an
independent local-protocol read matched **5,569,158 bytes**, SHA-256
`8c24694f4c0c59bb07ead129e715d303966a4ea6aa7972872e63439806faf1ac`.

- Warm Chromium-offline playback advanced from the retained local file; actual
  keyboard seeking and pause saved **45.029865 seconds**.
- A new sandboxed Electron process reconstructed the download and resumed at
  that exact cursor. Before product window creation, an owned session-level
  guard denied HTTP API/external requests, including service-worker traffic;
  the existing local static Web shell remained available. Local-protocol playback
  advanced to **46.592447 seconds**. Independent server receipts counted **zero
  API requests**, and the Node observer counted **zero publisher requests**
  during the cold phase. This is not whole-machine or Node network disconnection.
- The other account had an empty library and received book-detail 404. Separately,
  real typed preload owner revocation/readmission produced local-protocol
  **404/206**; this assertion is not UI account-switch acceptance.
- Download-only removal emptied the local manifest while preserving server
  membership and acknowledged progress at **46.632093 seconds**. No renderer
  page errors or observed publisher credential leaks occurred.

All **2,272** inventoried source/build files were independently rehashed without
change. The owned App drained; its listener, two Electron processes and private
profile were absent afterward. No managed objects were allocated: RSS media
remains publisher-owned, so this is not a managed-object upload gate. No phone,
real account, production setting, original or dictionary was changed. Evidence:
`rss-desktop-trusted-dns-20261004-03`, including the parent audit receipt.

Earlier receipts remain separate: attempt 01 failed after two redirects without
capturing the final IPC failure; a later transport pass does not explain it.
Attempt 02 completed the exact download/warm playback but stopped on the
harness's incorrect assumption that no service worker existed. Attempt 03 used
pre-window Electron session denial and independent server accounting rather than
removing that safety assertion without a replacement.

### Real Electron review-clip checkpoint — local candidate, 2026-10-04

Actual sandboxed Electron **43.1.0**, a fresh SQLite App and real COS/server
passed nine phases: manual evidence → plan → confirmation → AAC cutting and
multipart upload → native validation/managed publication → private HTTP → review
playback → first answer/schedule → authoritative reload. The actual **34,316-byte**
canonical upload matched its source/canonical hashes and independent server GET
bytes. Nineteen HTTP probes covered GET/HEAD, 304, exact 206 Range, 416 and
foreign/anonymous denial. Playback advanced, the completed session and schedule
survived reload, and exactly one upload occurred with zero source fallback
requests or page errors.

The 4.108-second WebM source was seeded into the isolated renderer's CacheStorage
through current account-scope helpers. This qualifies the real Electron cutter,
transport, managed asset and review lifecycle—not the download UI, Desktop file
IPC or Android Media3 exporter. No API/media responses or playback methods were
mocked; the fixture's unrelated controlled ASR seam was unused.

The single actual test passed with zero retries/skips. Parent checks rehashed
**2,527** source/build files, including **59** Desktop output files, and verified
owned process/profile/listener absence, empty managed scratch and deletion of the
one allocated COS object. No production or original account state changed.
Evidence: `review-clip-desktop-live-20261004-03`.

The earlier failures remain recorded: scope 01 failed collection because its
copied spec's `import.meta` was compiled as CommonJS outside the Web package.
Scope 02 completed the product journey but its teardown queried Playwright's
process dispatcher after closing it. Its leftover profile was removed only after
independent owned-process absence checks. Scope 03 retained the ChildProcess
handle before close and passed both the journey and cleanup. Android clip
qualification remains separate.

### Native review clips — local candidate, 2026-10-05

The unchanged **23214ad71** Android APK passed a fresh real App/SQLite/COS-server
journey against source **21e44a9cf**. Actual native controls downloaded the
publisher MP3, played/paused it, marked one manual Clip and saved once. Media3
exported **483,748 bytes** of 22,050 Hz stereo AAC. The real backend normalized
that already-cut input to **43,035 bytes** of 32,000 Hz mono AAC LC, lasting
5.036 seconds. Independent multipart, retained-file, SQL, protected GET and
FFprobe checks verified source and canonical identities separately; normalization
must not be mistaken for byte-identical source reuse.

**38 independent HTTP checks** before and after review covered owner
GET/HEAD/304/206/416, anonymous 401, foreign-account 404 and an empty foreign
inventory. Actual native playback changed to the Pause control and paused again.
A 7.78-second paused background/foreground interval retained the process and
playable review item. One Understood answer completed the session and scheduled
the Clip; reopening remained complete. Removing only the source download through
the native UI retained the managed asset and schedule, with no duplicate upload.
The synthetic transcript and seeded subscription do not qualify ASR or RSS
subscription UI; button callbacks do not establish measured playback advancement
or a native byte hash.

The parent rechecked **3,271** source/build hashes, the unchanged APK, permissions,
radios and exact original account/backend/ready-Library trees. All four original
accounts were restored. The owned listener/process/reverse were drained, prior
reverse mappings preserved, and the single allocated COS object deleted.
Evidence: `review-clip-native-live-20261005-02/parent-verified.json`.

The earlier native scope's 503 remains preserved. A controlled paired probe
identified an invalid qualification environment: replacing Windows Store Python's
`USERPROFILE` disabled its base-interpreter launch path, causing WinError 6 at the
multiprocessing start gate before Clip preparation. Inheriting that OS variable
made the unchanged worker normalize successfully; the corrected fixture also
passed a native-process preflight before device mutations. No product supervisor
or resource limit was relaxed. The original 503's initiating exception was not
captured, so this reproduction is not independent stack attribution for that
request or an explanation of the separate historical incidents. Source-download
removal is proven; deletion of every failed app-private staging file is not.

### Native image-page EPUB and CBR picker — local candidate, 2026-10-05

The unchanged **23214ad71** Android APK passed an actual system-picker import of
an image-page EPUB against source **6cc5a85e8** and a fresh App/SQLite/COS-server
fixture. The 15,378-byte input reached Ready; native navigation visited pages
1 → 2 → 3 → 2 and reopened on page 2. Independent SQL and protected HTTP checks
verified all three original page hashes in OPF spine order, not filename order.
The other account's shelf was empty and its bundle/page requests returned 404.
These checks do not establish exact display-pixel parity or OCR acceptance.

A genuinely compressed CBR was disabled in the actual Android picker before any
upload. A read-only provider query identified `application/x-cbr`, which was
missing from the picker filter. The correction adds only that observed alias;
filename/destination checks and server validation remain unchanged. **68 focused
tests** and the full client gate passed: **17/17 tasks**, **4 newly executed** and
**13 cached**, including **2,887 fresh Mobile tests**. A rebuilt-APK CBR journey is
still required; source tests alone do not qualify native selection or delivery.

All four original accounts, the manual backend, ready Library, beta-feature
preference, APK, permissions and radios were restored or verified unchanged.
The owned listener/process/reverse, two exact staged input files and four COS
objects were removed; independent fixture originals and failure evidence remain.
Evidence: `native-comic-formats-20261005-01/` and
`native-cbr-mime-20261005-01/`. The first credential helper had a stale ownership
prefix and refused before typing; that harness failure is retained separately
from the later successful EPUB journey and the observed CBR picker refusal.

### Expo patch alignment — local candidate, 2026-10-05

The 20 SDK 57 patch-version mismatches reported by the earlier APK's Doctor phase
are aligned to Expo's recommended versions. `expo install --check` now passes;
React Native 0.86.3 and Worklets 0.10.1 remain pinned. The file-system 57.0.7 patch
is byte-identical to the prior ownership fix. The audio 57.0.5 patch changes only
the removed publication-version context and its base hash; all **11 installed
patched-file postimages** match the existing fixes. Source-built FileSystem and
audio's disabled precompiled publication remain intact. No upstream ownership fix
was assumed merely from a patch-version bump.

The focused patch/picker gate passed **73 tests**. The full client gate passed
**17/17 tasks**, with **6 newly executed** and **11 cached**; **5,349 fresh tests**
passed across Mobile and Web. Only the Mobile lockfile importer changed, together
with its Expo dependency graph. Evidence: `expo-patch-align-20261005-01/`.
The subsequent **d710af92c** ARM64 build passed **21/21 Doctor checks** and
executed all **1,126 Gradle tasks**, including native FileSystem/audio compilation.
The parent verified all **1,898 source/build hashes** and the APK's actual
`AutoCloseInputStream`/`AutoCloseOutputStream` instructions before installation.
The existing authorized local signer matched the installed app; all **1,704
non-signature APK entries** remained identical through signing. An in-place
`install -r` preserved the four original accounts, manual backend, preferences,
permissions and radios. No uninstall, data clearing or key transfer occurred.
Evidence: `native-cbr-expo-apk-20261005-01/`.

### Compressed CBR native acceptance — local candidate, 2026-10-05

The rebuilt **d710af92c** APK passed a fresh Android/App/SQLite/COS-server
journey. Through the actual system picker, the 60,029-byte CBR became selectable
and was selected **once**. Its single upload returned 201/200/202 and reached
Ready. The original RAR contains a genuinely compressed JPEG, not only stored
members. The reader opened and, with controls visible, reopened settled on
**PAGE 1/1**. This single-page fixture proves neither nonfirst-page progress nor
multipage ordering; the separate image-page EPUB journey covers ordering.

**Six independent HTTP checks** verified an empty foreign shelf, foreign
bundle/page 404s and the exact **40,372-byte** original JPEG. The protected page
was independently observed fetching its prepared S3 object, with **zero source
archive reads** during that check; this is not inferred from a cache hit. The
parent verified **3,271 source/build hashes**, restored all four original
accounts and the exact backend/preferences/ready-Library state, and verified the
APK, permissions and radios unchanged during the journey. The owned process,
listener, reverse mapping, single staged input and **five COS objects** were
removed; fixture originals and evidence remain.

Preserved harness failures include a Windows text-decoding error, an unsupported
CLI help command and an empty virtual Downloads-provider view. Navigating the
actual device storage's `Download` directory exposed the already staged file;
no filter relaxation, MediaStore injection or upload retry was needed. An initial
page-counter wait also missed hidden reader controls; the later visible-controls
open/reopen evidence is separate. Parent-completed native actions and cleanup
are recorded in `native-cbr-formats-20261005-02/parent-verified.json`; the earlier
partial child receipts are not relabeled as passes. OCR and reader resource
qualification remain separate.

### Live S3/server reader resource trace — 2026-10-05

Three fresh App/SQLite/COS profiles each imported the same synthetic twelve-chapter
EPUB through HTTP, then requested **0 → 1 → 2 → 6 → 7**. Valid forward-navigation
hints accompanied consecutive moves; the first open and jump remained exact.
Every one of the five successful responses matched an independent whole-canonical
projection. This is an actual HTTP client → App → bucket measurement, **not** a
browser/native navigation journey or exhaustive reading of all twelve chapters.

| Retention profile         | Reader provider GETs | Transferred bytes | Unused chapter-member bytes | Maximum charged reader RAM |
| ------------------------- | -------------------: | ----------------: | --------------------------: | -------------------------: |
| Normal 32 MiB             |                    6 |            11,204 |                       3,240 |                    704,989 |
| Disabled                  |                   15 |            17,803 |                           0 |                    692,663 |
| Synthetically full 32 MiB |                   15 |            17,803 |                           0 |                 34,247,095 |

The normal profile batched chapters 1–3 and 7–9; chapter 2 needed no provider GET,
and unused members were exactly **3, 8 and 9**. Its additional span gaps cost
**84 bytes**. Counts exclude one independent oracle GET per profile. Disabled
retention and a deliberately retained 32 MiB test-only cache entry both preserved
bounded successful foreground reads, with no optional expansion; the full cache
entry remained retained throughout. This controlled pressure is not an observed
customer workload or a change to the **64 MiB** global allowance.

All reader phases reserved **zero disk-work bytes**, with empty scratch at the
observed snapshots. Charged RAM is not process memory: sampled process-lifetime
working-set peaks were **288,763,904 / 288,608,256 / 289,013,760 bytes**, respectively,
and include startup/import. Physical scratch observations are samples, not peak
measurements. Each profile's slowest observed chapter response was below 0.28s;
these five-request synthetic traces are not latency SLOs or user-capacity claims.

Every observed provider stream reached exact-length EOF and closed; open/read/
close observations had no checked-out SQL connection. Hot foreign-account and
withdrawn-owner reads returned 404 before provider access. All three Apps and
engines drained with zero active leases/charges, all listeners closed, and all
**twelve exact owned COS objects** were deleted. The parent independently checked
**1,379 unchanged source hashes** and the receipts. Evidence:
`reader-live-s3-20261005-02/parent-verified.json`.

The preceding scope failed before App import: its minimal Windows environment
omitted `SYSTEMDRIVE`, and interpreter startup created a literal `%SystemDrive%`
directory that violated the harness preflight. A paired `python -c pass` probe
reproduced that behavior and eliminated it by inheriting only that variable.
The corrected scope changed no product source or ownership guard. The failed
receipt and paired probe remain preserved. Actual-client OCR and any remaining
client navigation-policy qualification are separate.

### Actual-client official OCR qualification — 2026-10-05

A fresh real Chromium → App/SQLite → COS journey imported one explicitly titled
synthetic CBZ through the file chooser, observed automatic Ready shelf refresh,
and rendered the exact **23,942-byte, 1400 × 450 PNG**. One actual **OCR Scan**
click invoked the configured official PaddleOCR API once: **2.227 seconds**, three
normalized regions and **104 UTF-8 text bytes**. All expected fixture words and
three visible original-coordinate region controls passed. The browser did not
redownload its displayed original merely because OCR completed.

A new Chromium context logged in normally and reopened the reader through real
HTTP. The full normalized result, including identity, revision, engine and
`generated_at`, matched without another scan. The independent SQLite audit found
exactly that private persisted result. The foreign account had an empty shelf,
status 404 and scan 404; no second provider invocation occurred. Actual removal
UI named retained learning state, supported Cancel, then withdrew only the owned
entry. The old-revision OCR request and reopened reader were denied, with no stale
regions or original image remaining. This is new-context online reopen, not an
offline cache-first or native OCR claim.

The official provider received a leased original file and preserved it until
return. Provider entry/return observed zero SQL checkouts; scan charged high-water
was **802,331 RAM bytes / 23,942 disk bytes**. The workspace then returned to zero.
Process-lifetime working-set peak was **300,785,664 bytes**, including startup and
import, not an isolated OCR peak or remote-model memory bound. All owners, streams,
App/engine and browser processes drained; the listener closed and all **four exact
owned COS objects** were deleted. The parent checked **2,902 source/build hashes**.
There were no page errors; five hashed browser request failures were recorded
without causal classification, rather than called a zero-failure network trace.

The browser journey itself passed. Its enclosing controller then failed a test
oracle that compared integer `User.id` with textual auth/OCR owner identity.
A separate **read-only** audit used the actual string identity contract and passed
full SQL/result/privacy/resource/cleanup parity, without replaying the browser or
provider. All 34 prior receipts/helpers remained unchanged. Authority:
`ocr-live-client-20261005-03/parent-verified.json`; the original controller exit 2
remains recorded, not overwritten.

Earlier scopes remain separate: an untitled fixture's incorrect title assumption
and an unscoped storage-init script failed before OCR; a later real scan succeeded
but an unbounded browser observation wait timed out before reopen. That wait did
not record its exact pending operation. A controlled Blob-response probe refuted
one proposed explanation. The final helper restricts observation to required finite
bodies, bounds drains and records phase receipts; its pass is not a retrospective
explanation of the old timeout. Production and the phone were not accessed.

This completes the finite **#69** server-resource/actual-OCR qualification. The
thin Web/Android UI-navigation-to-provider join and native delivery-policy cases
remain explicit **#73** client acceptance, not evidence supplied by the HTTP trace.

### Actual Web navigation-to-provider qualification — 2026-10-05

A real Chromium UI joined the existing server trace: ordinary login, actual TOC
selection **0 → 1 → 2 → 0 → 6 → 7**, Back to the article list, then direct reopen
of chapter 7. The fixture had twelve chapters, imported through the real App into
COS. No route interception, auth seeding or client-supplied test navigation hints
were used. All **seven core and seven personal-state GETs** returned 200; all
seven cores matched the independent whole-canonical `include_sentences=false`
projection.

Only consecutive foreground moves supplied the correct previous source/revision.
Cold open, backward movement, jump and reopen supplied neither hint. Each action
had one core demand and an explicitly measured **1.7-second negative-observation
window after readiness**, without further chapter demand. Observed learning
mutations referenced only visited units. This finite window is not a claim that
no later unrelated application task can run.

Across core and personal-state delivery, **27 provider GETs transferred 36,129
bytes**. Exactly two multichapter batches covered **1–3 and 7–9**; the containing
hit for chapter 2 did not advance the batch. Cold/back/jump/reopen reads had no
multichapter expansion, and every stream reached exact-length EOF and closed.
Personal-state reads can duplicate exact streams: this is not the HTTP-only
six-GET benchmark. Concurrent short core/state SQL phases also mean aggregate
pool samples are not proof of one request holding a connection across provider
I/O; the separate session-boundary evidence remains authoritative.

Browser, App, engine, streams and charges drained, the listener/process closed,
and all **four exact owned COS objects** were deleted. The parent verified
**2,902 unchanged source/build hashes**. There were no observed page, reading
request, observer or cleanup errors. Authority:
`reader-ui-s3-20261005-04/parent-verified.json`.

Three earlier harness failures remain preserved: a chapter-1 prefix also matched
10/11; exact button-name matching missed appended progress text; and an exit
assertion wrongly expected a URL change although Reading renders its article list
within the same route. The last failed run also recorded a browser-close deadline.
The passing helper uses the actual title span and list-state contract, with no
product changes. This closes the **Web** navigation join only; Android navigation,
native transport and the finite recovery-policy cases remain **#73**.

### Actual Android Fetch transport qualification — 2026-10-05

The existing SDK57 Android development client ran the current product
`mobileChapterDelivery.edgeRequest` through actual `expo/fetch`, not a mocked
Fetch implementation. This used production-mode, fully bundled JavaScript,
React Native **0.86.3**, and an owned HTTP-loopback observer. No application build,
installation, account seeding or data clearing was needed.

A positive control first proved that the native runtime stored and sent a unique
dummy cookie, authorization header and referrer. The product transport then
received deliberately hostile headers and caller options. Both its ordinary
request and manual-redirect request omitted cookies, authorization, referrer and
the extra non-allowlisted header, while retaining Accept and the dummy capability.
Exactly one of each request occurred. The redirect returned **302** and the
independent target ledger recorded **zero follow-up requests**.

Expo reported **`redirected: true`** on that unfollowed 302. Its Android response
implementation derives the property from OkHttp's `response.isRedirect`, so a
strict false-value test was an incorrect oracle. The shared consumer already
rejects redirect status/flags; it was not relaxed. Keep the native flag and the
independent no-follow observation distinct.

The exact dummy cookie was expired once and its absence verified. Both original
developer-launcher preference files were restored byte-for-byte, all owned Metro/
HTTP processes and listeners closed, and the owned emulator was shut down without
wiping its data. **1,773 source hashes** remained unchanged. Authority:
`native-network-probe-20261005-06/parent-verified.json`.

Earlier isolated harness failures remain preserved: Metro readiness, private-root
lazy-chunk resolution, production-mode chunk location, and the incorrect redirect
flag assertion. `--no-dev` alone did not remove lazy loading; the final private
harness used Expo's supported `EXPO_NO_METRO_LAZY=1`, without substituting product
transport code. This is actual **Android transport** evidence, not a production
HTTPS, iOS, release-APK or full consumer negotiation/recovery claim. Those policy
transitions and the Android UI navigation join remain scoped **#73** work;
production delivery was not changed from S3/server.

### Actual Android navigation join and restoration — 2026-10-05

The installed release APK on the physical Android phone opened the twelve-chapter
owned COS book through Library → Reading, then selected **0 → 1 → 2** through the
native TOC. All **three core and three personal-state GETs** completed with 200,
matching admitted identity/revision; all cores matched the independent canonical
projection. Cold open supplied no navigation hint; the two forward entries supplied
previous chapters 0 and 1 with the correct revision. Native titles, tokenized prose
and TOC controls were observed, with **1.7-second negative-observation windows**
after each forward readiness check.

The complete core/state sequence used **13 provider GETs / 17,524 bytes**, including
one **3,281-byte batch for chapters 1–3**. The containing hit for chapter 2 did not
advance that batch. Reader RAM high-water was **6,842 bytes**, reader disk high-water
was zero, and all streams reached EOF and closed. This is not the HTTP-only six-GET
profile, native back/jump/reopen coverage, or evidence of learning mutations; none
were recorded by this scoped observer. Concurrent short SQL phases preclude a
global-zero-pool claim during all provider observations.

**The controller remained failed:** its supervised 2,400-second deadline expired
before restoration finished. It nevertheless drained the actual App and engine
and deleted all **four exact owned COS objects**. The parent subsequently verified
closed processes/listener, zero final charges, and **3,152 unchanged source hashes**.
The original four accounts, active account, manual backend, custom-backend toggle,
preferences, Library/Books route and unrelated ADB mappings were restored exactly;
only the owned account/reverse was removed, with no app-data clearing. The late
restoration receipt does not change the original controller exit code **2**.
Authority: `reader-native-s3-20261005-01/parent-verified.json`.

Earlier input/readiness failures remain preserved: an accessibility placeholder
was mistaken for a field value; one ADB text command retained only a prefix;
Back discarded an unsaved Add Account server draft; and an idle-wait result was
mistaken for a fresh UI tree. During restoration, a retained Accounts screen was
stale; a cold app restart showed all four original saved accounts before the owned
account was removed. Its initiating cause is not established. These observations
do not turn the failed controller into a passing end-to-end run. The scoped native
forward-hint join is demonstrated; finite delivery recovery transitions remain
**#73**, separately from **#57** optional-edge teardown.

### Actual browser chapter recovery qualification — 2026-10-05

Eleven cases ran the unchanged `readingCoreResource`, Web delivery adapter and
`authService.login/authFetch` in Chromium against an isolated real App/SQLite/COS
fixture. A process-local, certificate-pinned TLS fault origin supplied controlled
edge responses; it was **not Cloudflare**, a provider proxy, or production delivery.
The successful edge body came from the independent canonical oracle. Negotiation,
renewal and fallback used actual authenticated App routes, without Fetch/Response
mocks or route interception.

The cases covered valid bytes, eligible transport fallback, classified expiration
followed by edge success or capacity fallback, refusal of a second renewal,
terminal denial/integrity/cancellation, a bad body digest, actual caller abort, and
edge switch-off after descriptor issuance. Per flight, observations showed at most
**one renewal and one independently authenticated fallback transition**, unchanged
selection/revision/binding, and no fallback after terminal refusal or abort.
Session credentials stayed off all **14 edge requests**; independent pinned-route
checks returned **401 without a session, 404 for the other account, and 409 for a
changed binding**. Successful cores matched the independent projection.

Switch-off used a genuinely new App process with the same owned database, origin
and secret, started with server delivery. To keep the test inside the unchanged
15-second client deadline, its imports were prepared beforehand under a guard
that observed **zero database checkouts and no App creation**. Only after the first
App drained was the second allowed to create/start. The handoff took **2.406
seconds**; the admitted chapter request completed in **4.527 seconds**, with one
renewal returning ordinary pinned server JSON, not another descriptor.

Both Apps, engines, all **11 provider streams**, browser and TLS listener drained;
all **four exact owned objects** were deleted. The parent independently verified
**2,723 source hashes** and ten helper hashes unchanged. Authority:
`chapter-recovery-live-20261005-04/parent-verified.json`. Earlier scope 01
misclassified a fallback path ending in `/core` as an initial request. Scope 03
passed ten cases but failed the switch-off check after a **14.169-second cold
restart**; its renewed request did not complete, and its exact client error was
not retained. Both failures remain preserved; the staged pass does not establish
the latter's initiating cause.

This closes the scoped **browser chapter recovery** check, not actual wall-clock
capability expiry, native policy, PDF/cover policy, or independent live edge
teardown. Those distinct remaining **#73/#57** boundaries are not inferred from
these eleven cases. No production setting or product source changed.

### Actual browser media recovery corrections — 2026-10-05

The controlled-TLS media matrix exposed two product defects, not merely test
expectation differences. A real PDF **304** completed with zero wire bytes while
Chromium exposed a non-null empty stream; the shared owner incorrectly rejected
that stream's presence. An actual image **302** under `redirect: "error"` became a
Fetch TypeError, which incorrectly permitted authenticated fallback. No redirect
target was followed, but that alone did not establish terminal refusal.

The PDF owner now retains its conditional ETag, length, range, encoding and MIME
guards, cancels the control stream without reading it, and returns a bodyless
response only after cancellation settles. A deferred-cancellation regression
also verifies header-queue ownership. The shared image edge hop now uses manual
redirects so its existing redirect guard can refuse them terminally; authenticated
request options remain unchanged. Cover and original-image tests, including
Web/Mobile transport assertions, cover the same shared correction.

The fresh real Chromium/shared-owner → authenticated App/SQLite/COS matrix passed
**15/15 cases**, with **24 backend requests and 16 external requests** across the
cases. It verified exact cover/PDF bytes, conditional reads, one bound renewal and
one authorized fallback, terminal denial/integrity/cancellation, and actual caller
abort. The same PDF owner retained server-only fallback across exact **0–63** and
**64–127** ranges and its final empty 304; Range/If-Range/If-None-Match and validators
were preserved. The present-but-empty browser 304 stream was observed again and
accepted correctly. The image redirect was terminal, with **zero target requests
and zero fallback requests**. Both independent foreign-account reads returned 404.

All **eight provider streams** closed, all **ten exact owned objects** were deleted,
and cache/disk/pool charges, owned processes and App/TLS listeners drained. The
parent independently matched **2,723 source hashes and eight helper hashes**.
Authority: `media-recovery-live-20261005-05/parent-verified.json`. The earlier
13-pass/two-failure runtime and all preceding harness failures remain preserved.
No production setting or device state changed.

Shared focused tests passed **266 cases**, Mobile focused tests passed **45**, and
`pnpm test:ci` passed **17/17 tasks: thirteen cached, four freshly executed**.
Earlier full-gate failures remain recorded: four platform expectations still
required the old edge option, and a separate watcher control could finish before
observing its injected output-lock error. That test fixture now awaits its exact
error under the unchanged deadline; all four focused watcher controls and the
complete gate pass, without changing product watcher settings.

This is actual browser **consumer-policy** qualification using controlled TLS,
not actual Cloudflare, a provider proxy, UI/native policy execution, hot-cache
wall-clock expiry/key retirement, denied backend renewal, or independent upstream
termination. Those remaining **#73/#57** scopes are not inferred from these cases.

### Actual backend-denied renewal qualification — 2026-10-05

Three actual Chromium consumer owners—chapter core, cover and PDF—were qualified
against real App/SQLite/COS admission after withdrawal. The chapter and cover
obtained separate descriptors for one owned Reading book. The controlled TLS
origin held their classified-expiry responses while the actual
`libraryEntriesApi.remove` call removed that account's entry using its **public
catalog ID**, not a shared storage ID. Releasing the responses caused both owners
to attempt renewal; the backend returned **404**, and neither owner fell back.
The separate owned PDF entry followed the same sequence through its document owner.

Across the two phases there were **six authenticated consumer GETs, two successful
owned-entry DELETEs, and three credential-free external GETs**. Each consumer made
one initial request and exactly one denied renewal. Chapter binding, media revision/
validator and PDF Range/If-Range/If-None-Match remained unchanged. Capability hashes
correlated each external request with its actual descriptor; no session header,
cookie or referrer reached the external origin. Foreign-account 404 checks occurred
before withdrawal, and both removal responses retained the learning-data contract.
The phases ended with 250 ms negative-observation windows and no extra requests.

All **three cases passed** in the single automation invocation. The parent then
independently verified the original wire receipts, **2,723 source and eight helper
hashes**, all **ten owned objects deleted**, all **five provider streams closed**,
zero final charges, and absent owned processes/App/TLS listeners. Authority:
`renewal-withdrawal-live-20261005-01/parent-verified.json`. Post-run verifier mistakes
(nullable state PID and an inline audit method name) remain recorded; correcting
those read-only checks did not repeat the journey or change its successful exit.

This closes the scoped **real backend-denied renewal** check. Expiration was a
controlled HTTP classification, not elapsed ticket lifetime or Cloudflare cache/key
retirement. No product source, production configuration or device state changed;
independent optional-edge termination is qualified separately in the **#57** checkpoint below.

### Live hot-cache expiry and key retirement — 2026-10-05

A new disposable Cloudflare Worker running unchanged revision `84406b7d1` and one
synthetic COS WebP passed **13/13 actual HTTP checks**. A real 30-second signed
source grant/ticket produced MISS then HIT. After **27.734 seconds of actual
waiting**, the same ticket's GET, conditional GET and HEAD returned 401; the two
JSON refusals were `capability_expired`. Fresh tickets under keys A and B still
hit the same cached object. No ticket dates, source expiry or live clock were
rewritten to manufacture expiration.

The maintained operator then installed only key B using the first deployment's
exact version/settings/topology fences and acknowledged attempt. The new version
correctly began with MISS, then HIT (`cross_version_cache: false`). The saved
key-A ticket still had **207.379 seconds** remaining when tested, yet GET,
conditional GET and HEAD all returned 401; JSON refusals were `access_denied`.
Key B continued to hit after those refusals. Every successful body matched the
36-byte original and every public response remained private/no-store.

Both operator invocations exited successfully without forced process termination.
The parent independently checked all **51 source/helper hashes**, both deployment
fences, unchanged repositories, and fresh read-only confirmation that the exact
Worker and synthetic object were absent. The token copy was removed. Authority:
`edge-expiry-retirement-20261005-02/parent-verified.json`. No backend, database,
device, production setting, callback, tunnel or product source was changed.

Scope 01 remains a failed run: its first signed read returned `access_denied`,
with no retained ticket/time observation sufficient to establish the initiating
cause. Scope 02 added offline verification through the unchanged Worker verifier
and finite response-date observations; its pass does **not** explain that earlier
refusal. This is live cache/ticket-primitive qualification, not another native/UI
consumer journey or independent upstream/writer teardown proof.

### Finite client qualification reconciliation — 2026-10-05

The remaining finite **#73** joins now have scoped evidence: actual Web and
Android navigation-to-provider hints; installed Expo credential omission and
manual-redirect behavior; real chapter/media consumer recovery, one bound renewal
and one independently authorized fallback; terminal refusal/cancellation; actual
backend-denied renewal after withdrawal; and live hot-cache elapsed expiry/key
retirement. These complement—not replace—the earlier actual client intake,
account retirement, protected-asset, PDF renderer, RSS, offline and audio journeys.
Managed audio has no eligible delivery-ticket kind and retains its authenticated
server/publisher/download owners; the delivery-admission matrix rejects audio.

This closes **#73's finite implementation/acceptance scope**, not a platform ×
provider Cartesian matrix. The native navigation evidence remains the explicit
three-chapter forward join with its preserved controller-timeout boundary; native
Fetch evidence is not a release-APK full recovery matrix. Historical failures are
not erased by current passing gates. Independent optional-edge upstream/writer
termination and slow/full-PDF deadline qualification are recorded separately under
**#57** below; unexplained historical failures retain their separate investigation
scopes. Production stays on S3/server by owner choice.

### Independent live PDF stream teardown — 2026-10-05

The remaining **#57** owner/deadline gate passed **six actual HTTPS cases** against
a disposable Cloudflare Worker and two synthetic, valid COS PDFs. This was a
private snapshot of Worker revision `84406b7d1`, with reviewed scalar observation
taps around the existing provider reader, writer, cancellation promises and final
lease/operation release. A secret-protected six-ID/120-second diagnostic mailbox
stored only those finite counters **after** the original owners drained. It was
not a product PDF cache. Neither the mailbox nor its responses contained content
bytes, tickets or signed source URLs. No provider proxy, backend callback,
automatic request trace or production-setting change was used.

The staged typecheck and **61 PDF runtime tests** passed. The maintained operator
fenced both installations; only the private snapshot's configured deadline changed
from the existing **10,000 ms default** to its existing **15,000 ms maximum**.
Neither maintained repository was edited.

| Case                     | Client bytes | Provider-reader bytes | Accepted writer bytes | Worker-owned duration |
| ------------------------ | -----------: | --------------------: | --------------------: | --------------------: |
| 10 s, complete small PDF |    1,049,129 |             1,049,129 |             1,049,129 |              1,766 ms |
| 10 s, exact range        |      524,288 |               524,288 |               524,288 |              1,407 ms |
| 10 s, caller abort       |       65,536 |             5,245,512 |             5,245,512 |                786 ms |
| 10 s, slow large PDF     |   12,476,808 |            12,875,784 |            12,871,688 |             10,000 ms |
| 15 s, complete small PDF |    1,049,129 |             1,049,129 |             1,049,129 |              5,827 ms |
| 15 s, slow large PDF     |   12,668,620 |            12,672,716 |            12,668,620 |             15,000 ms |

The full/range cases independently observed provider EOF and successful writer
close, with exact client hashes and no cancellation. The abort and slow cases
observed **no provider EOF and no successful writer close**. Instead, provider
reader cancellation and writer abortion both settled successfully; the writer's
closed promise settled/rejected. Every case released both locks, the fill lease
and the operation. The slow cases reported `deadline_exceeded` at exactly the
configured deadline, rather than misclassifying a short body as a complete PDF.

These measurements deliberately distinguish boundaries: the abort had already
handed about 5 MiB to Cloudflare while the caller consumed only 64 KiB. Buffered
client consumption of the slow truncated bodies ended at **17.673/21.933 seconds**,
not at the 10/15-second Worker deadlines. This proves bounded Worker-owned
teardown, **not zero over-read, a bound on Cloudflare's output buffers, physical
provider TCP accounting, or arbitrary-duration whole-document delivery**. It does
not repeat the previously qualified PDF.js/Android/Electron renderer journeys.
The independently authorized server baseline remains necessary and production
remains S3/server.

The parent reconstructed the staged taps, checked **54 original source/helper
hashes** and both deployment fences, rechecked exact body/prefix hashes, and made
fresh read-only checks that the Worker and **both exact objects** were absent.
All **six diagnostic mailbox entries** were deleted, processes/owned client sockets
closed, the API-token copy and short staging runtime path were removed, and no
configured Cloudflare API/S3 credential values were found in retained artifacts.
Source/evidence remains private and preserved. Authority: `pdf-stream-live-20261005-03/parent-verified.json`.
Scopes 01/02 stopped before any PDF case at route/clock-readiness guards; they
remain failed evidence, and the successful scope does not establish their causes.

### Unresolved historical investigations — 2026-10-05

Finite implementation and current acceptance gates **#68/#69/#73/#81/#57** are
complete within their documented scopes. Four forensic tasks remain open rather
than being relabeled as fixes or inferred from later passing tests:

- **#102:** the original intermittent member-response 503 lacks its initiating
  exception; subsequent diagnostics and successful image journeys do not identify it.
- **#177:** original owned temporary evidence directories disappeared without an
  available OS deletion attribution; retained copies are not the missing audit trail.
- **#178:** earlier native full-gate entry/timeouts remain causally unexplained;
  phase-isolated and full passing gates establish current behavior, not the past cause.
- **#188:** the first isolated live ticket request returned `access_denied` without
  sufficient original ticket/time observations to identify its refusal stage.

These are not evidence that the implemented storage cutovers or current gates are
missing. Resolving their original causes requires additional contemporaneous
failure evidence or a causally matched reproduction; another unrelated passing
run cannot supply that evidence. No production rollout, cleanup of originals or
relaxation of limits/security is authorized by this reconciliation.

### Finite intake qualification reconciliation — 2026-10-05

The remaining **#68** intake cases were Android image-page EPUB and genuinely
compressed CBR, not another format × platform × provider Cartesian matrix.
Both now have actual picker → Ready → reader/reopen evidence above; EPUB proves
multipage order and the CBR check proves prepared-page delivery without reading
the source archive. Together with the earlier owner-selected bulk import,
converted-book/RAR5 gates, actual interrupted native transfer, live-COS publication
journal recovery and real PostgreSQL serialization/replay checks, this closes
that finite intake task. No additional uncovered PostgreSQL intake race was
identified by the reconciliation.

This is not universal hardware/codec/provider qualification. In particular,
Backblaze's opt-in authenticated product-intake journey is not established by
the Tencent journey or earlier storage-module probes. Actual OCR and reader
resource measurements remain #69; optional-edge teardown and unexplained
historical failures remain separate. Supported intake and original-input
preservation contracts are unchanged.

### Reconciled implementation scope

Read the completed-slice notes and the production checkpoint above before treating
older umbrella checkboxes as missing code. Local/package tests are not substitutes
for the remaining device, failure-lifecycle and optional edge acceptance:

| Area                     | Implemented milestones                                                                                                                                                                                                                                            | Remaining implementation and acceptance                                                                                                                                                                                                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Intake/publication       | Direct Reading/Comic/Audiobook intake, owner-selected fresh bulk intake, exact packed artifacts/maps, covers, large-core lane, generation fencing and startup recovery                                                                                            | Finite #68 intake qualification is complete as reconciled above. Additional provider/hardware claims require their own opt-in evidence; historical identity-preserving migration is separate from fresh intake.                                                                                                             |
| Managed server readers   | EPUB core/state/bundle/images/read-ahead, sealed oversized click-array pages and batched study reduction, PDF byte ranges/file leases, Comic pages/OCR integration and real official-provider synthetic OCR, Audiobook server streams                             | #81 finite-value assessment and #69 live reader-resource/actual official-OCR gates are complete as scoped above. Web navigation, the scoped Android forward join/Fetch isolation and finite #73 delivery recovery checks are demonstrated above. The native controller deadline failure remains preserved.                  |
| Optional delivery        | Offline Ed25519 tickets, private image/chapter caches, uncached PDF transport and maintained operator; real COS/Cloudflare, Chromium, Electron and Android PDF journeys qualified                                                                                 | The finite #57 COS reader/writer/lease teardown and 10/15-second deadline gate is complete above. Arbitrary-duration full downloads, additional provider/fleet/load claims require separately scoped evidence. PDF blocks and audio edge delivery remain excluded.                                                          |
| Transcripts/small assets | Managed/RSS normalized transcripts, historical file conversion, startup recovery, private selections/Web/Mobile pickers; real-COS Electron/Android transcript selection/playback; real local GPU HTTP ASR; avatars, review audio, generated images and relocation | Real RSS owner/ASR, Chromium playback, Android offline and Windows explicit-trust download/cold-resume checks pass within the scopes above. Real-COS Electron and Android review-clip lifecycles now pass as scoped above. Permanent production ASR connectivity remains a separate deployment choice.                      |
| Maintenance/removal      | Account-only withdrawal, retained learning, last-entry liveness, 30-day grace, exact deletion, fair collection, startup recovery, targeted rebuilds; real-COS journal crashes and Windows native-exposure review                                                  | Broader live PostgreSQL concurrency and native-platform qualification; historical migration/recovery is complete.                                                                                                                                                                                                           |
| Clients                  | Shared account-fenced delivery; Chromium/Electron real-COS EPUB lifecycle; Android EPUB/Comic ZIP lifecycle, bounded audiobook intake/playback, exact pause/reselect/resume and account retirement; PDF Range EOFs; packaged Windows Local-Only recovery          | Windows RSS explicit-trust download and API/publisher-unavailable cold resume pass; finite #73 recovery and #57 scoped stream-owner qualification are complete above. Actual 2 GiB input upload, sampled Android memory/RSS high-water and late long-recording seek/background/cold-resume pass; see evidence limits below. |
| Migration/release        | Rehearsed production S3 cutover and v0.6.38 ticket rollout; preserved account/learning state, retained originals and repaired cover variants; see production checkpoints                                                                                          | Finite #73 client and #57 stream-owner acceptance are complete as scoped above. Original reclamation and any new production release remain separately authorized work.                                                                                                                                                      |

The native large-input checkpoint does not establish operation on a 2 GiB
physical-RAM device or uninterrupted three-hour playback. Neither is a numeric
hard gate in the target design: retain them as evidence limits, not implied new
hardware procurement or endurance requirements. The actual long/background,
late-seek and cold-resume evidence above remains scoped to the tested device and
synthetic input.

Two historical failures remain unexplained: generated-image PostgreSQL publication
and an isolated original-image member-response 503. Later green runs are not causal
fixes. The corrected chapter fixture's workspace allowance is a separate issue.
Shared test-source contracts and exported query result types are now repaired;
its maintained `typecheck` script runs in the complete Web/Mobile fast gate.
The historical runtime failures remain open rather than being silently closed
by later passing runs. The owner has now confirmed revocation of the temporary
experimental token. Real synthetic OCR and local GPU ASR checks now pass without
additional credentials or model downloads. Production's configured ASR hostname
still does not resolve; an always-on production worker is a separate deployment
choice, not a failed model/adapter check or a blocker to authorized local/configured
online ASR tests. Android remains available for real-device acceptance.

## 1. Constraints that must survive implementation

- Independent deployment choices: local/S3 for new publication and server/CF for eligible delivery. Local/server is the default; CF is optional and never required by Desktop Local-Only. Clients never receive provider signing credentials or durable locator authority. A bounded, short-lived exact S3 read grant may travel inside a signed edge ticket; it is not encrypted, must never be logged/persisted, and is not a client fetch URL.
- CF selection changes only byte/content delivery. FastAPI/database permissions, upload processing, personalized overlays and learning mutations remain backend-owned. Backend requests and ticket issuance/renewal check current access. Every edge request verifies the signed scope and expiry locally, including cache hits, HEAD and conditionals; already-issued tickets have at most a five-minute revocation lag. No second CF database is introduced.
- No CF-specific UI, user/provider settings, product copy or public provider-selection flag. The backend selects provider-neutral delivery URLs/capabilities. After operator setup, one default-off `server|edge` deployment switch enables/disables eligible routing through normal config reload, without content movement, per-book setup, code edits or client rebuild/OTA.
- Audio always uses the authorized server path in V1, including audio stored in S3. Preserve external publisher-audio behavior and explicit device downloads. Deferring CF audio does not defer managed audio storage migration.
- Private per-account Library Entries and globally deduplicated physical bytes are different identities. All direct and aggregate access paths must agree.
- Keep existing book/unit/source identities and learning references. Do not mass-reparse or merge historically distinct items during the storage migration.
- Parsing runs from bounded local inputs in existing workers. S3 SDK/file operations stay off the event loop; provider and worker waits never retain database sessions.
- Original files, exact converted EPUBs, complete canonical artifacts, and required member maps must be recoverable without permanent local copies. The selected EPUB path reads exact independently compressed members from one canonical file, without a duplicate chapter-object set or mandatory full-artifact materialization. Semantic identity stays independent of the physical gzip representation.
- Image access mappings are prepared during import: validated ZIP member extents where qualified, standalone images for RAR/unsupported direct-member forms. Do not duplicate every original image by default or require a full archive download for one page.
- Validate/fingerprint inputs before Ready, then serve exact managed immutable publications in both storage modes. Remove cold whole-source hash/snapshot work only after that boundary replaces mutable-path serving. No new PDF block-checksum system or general per-range hashing layer.
- Normalized transcripts stay in domain-owned database publications; original imported subtitles remain stored assets.
- A failed S3 upload offers a new upload, not an automatic storage-retry queue. Crash/orphan/deletion reconciliation is still mandatory.
- Removing a library entry retains learning state. Unreferenced bytes have a 30-day recovery period; reference acquisition and deletion must serialize safely.
- Automatic parser upgrades target recorded stale versions only. Cache loss is not parser invalidation or content removal.
- Keep this lean: no new distributed job platform, public object ACLs, direct S3 client delivery, per-user bucket UI, billing feature, or dedicated legacy ownership playbook.

## 2. Implementation ownership map

The proposed persistence/interface names below are design seams, not claims that these APIs already exist. Final table/field names should be selected with the smallest schema that proves the migration and invariants; do not build a plugin framework to model hypothetical storage backends.

| Area                                              | Current owners to evolve                                                                                                                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S3 primitives / explicit configuration            | `app/services/core/s3_storage.py`, `app/config.py`                                                                                                                                    |
| Shared managed-file lifecycle / local leases      | A small core service beside the S3 foundation, with filesystem and S3 adapters; reuse `app/services/content/core/source_snapshot.py` where its lease/integrity contract fits          |
| Intake, validation, recovery, content publication | `app/services/content/upload/{module,store,adapters,validation,audiobook_validation}.py`                                                                                              |
| Upload/content persistence                        | `app/models/content/{content_upload_orm,content_orm}.py`, Alembic, `app/db/local_schema.py`                                                                                           |
| Private library admission and projections         | `app/services/content/reading/instance_library_access.py`, `app/services/content/index/content_index_query_service.py`, source-summary/subscription/collection/progress services      |
| Reading parsing / artifacts                       | `app/services/content/reading/reading_content_indexer.py`, `epub_index_builder.py`, `book_conversion_service.py`, `app/services/content_providers/epub/`                              |
| Comic parsing / assets / OCR                      | `app/services/content/comic/`, `app/services/content_providers/comic/`, `app/services/content/ocr/`                                                                                   |
| Audiobook package / index / media / transcripts   | `app/services/content/audiobook/`, `app/services/content_providers/audiobook_provider.py`                                                                                             |
| Protected byte routes                             | `app/api/routers/content_interfaces/{content_bundle,audiobook}.py`, avatar and review-audio routes                                                                                    |
| Small durable assets                              | `app/services/core/managed_user_avatar.py`, `app/services/learning/managed_podcast_review_assets.py`, `app/services/ai_tools/image_generation.py`                                     |
| Scheduled work                                    | `app/services/content/index/{content_index_service,content_index_coordinator}.py`, `app/services/content/reading/epub_access_backfill.py`, `app/app_factory.py`                       |
| Shared upload experience / API contract           | `app/models/content/content_upload_schemas.py`, `packages/api`, `packages/shared/src/utils/contentUploadQueue.ts`                                                                     |
| Web/Desktop and Mobile                            | `apps/web/src/features/content-upload/`, `apps/mobile/src/features/content-upload/`, media/cache/avatar/library owners                                                                |
| Optional ticket issuance and descriptors          | Backend domain admission/publication owners and account-authenticated routes; Pydantic descriptors and Ed25519 signing, never Worker-owned permission state                           |
| CF gateway, projection and internal caches        | Isolated sibling `../lumoralingo-content-delivery/` (separate Git repository) with pinned Wrangler/configuration and deterministic parity/transport tests; not the ignored harness    |
| Backend-selected client delivery and fallback     | `packages/api`, shared domain resource owners, Web `apps/web/src/utils/mediaUrl.ts`, and admitted native/Desktop adapters; one bounded delivery owner, not a second global API client |
| Operations                                        | Existing rebuild/adoption tools, explicit managed-content import/migration, optional Worker deployment/rollback, and Self-host/Desktop recovery boundaries                            |

Relevant contracts: [uploads](../playbooks/content-upload.md), [EPUB/content protocol](../playbooks/content-protocol-epub.md), [source library](../playbooks/content-source-subscriptions-v1.md), [PDF](../playbooks/pdf-runtime.md), [comics](../playbooks/comic-content-protocol.md), [audiobooks](../playbooks/audiobook-system.md), [API client](../playbooks/api-client.md), [client caches](../playbooks/client-read-cache.md), [async sessions](../playbooks/async-database-session-boundaries.md), [environment configuration](../playbooks/environment-configuration.md), and [database migrations](../playbooks/database-management.md).

## 3. Dependency-ordered work

### Phase 1 — Managed objects, publication receipts, and bounded local work

**Core owners:** `managed_files.py`, `managed_storage.py`, `storage_work.py`, `storage_read_cache.py`, `storage_materialization.py`, `storage_workspace.py`, and `configured_managed_files.py` under `app/services/core/`; internal schema is `managed_storage_orm.py`, Alembic `f3c6d9e1a425`, and Desktop ledger revision 11. See the [implemented contract](../playbooks/s3-storage-foundation.md#managed-file-lifecycle). The App lifetime is wired through `content/runtime.py`; domain intake/scratch and reader navigation still require their direct-job/read cutovers. The infrastructure does not independently enable product S3 storage.

- [x] Define the small managed-file interface for immutable publication, verification, streamed reads, materialization leases, and reference-safe deletion.
- [x] Persist object identity, backend/locator, digest/size, operation intent, exact provider receipt, publication state, and retirement/deletion evidence. Allocate the immutable key before PUT. Keep credentials out of persistence and public DTOs.
- [x] Add the filesystem adapter and wrap the existing S3 module. Local paths must stay under approved managed roots; neither caller filenames nor arbitrary DB URLs become file paths or provider destinations. Published managed paths are never overwritten in place; changed bytes receive a new identity. External mutable import folders are not live serving authorities.
- [x] Add a closeable streaming-body seam to the S3 foundation. Preserve its bounded `read_range` helper; do not stretch that helper into an unbounded in-memory response. For the selected packed EPUB delivery, use exact bounded member reads and small adjacent ranges under the confirmed forward-navigation gate; a remote native indexed-gzip/file-like adapter is not required on the ordinary chapter path. First opens and jumps must not acquire eager read-ahead merely because adjacent ranges are supported.
- [x] Implement explicit lifecycle ownership for shared SDK clients and workers. Cancellation must not close an SDK body/client or delete a staged file while a worker still uses it.
- [x] Add single-flight materialization and leases with a total byte budget, disk reservation/free-space checks, and eviction of idle cache entries only. Include parser scratch, intake, prepared-image batches, snapshots, and in-flight reads in capacity reasoning; independent nominal caches must not silently multiply disk use.
- [x] Provide optional, byte-bounded immutable unit/image read caching with shared miss coalescing. Shared package metadata, recent decoded units, compressed read-ahead members, and in-flight buffers must share global capacity reasoning; do not allocate an unbounded cache per book. Cache admission failure must allow a bounded uncached read; never make a full local artifact or free disk-cache slot a normal read prerequisite. Keep raw shared bytes separate from account-specific response overlays.
- [x] Bound speculative count/bytes/concurrency separately from foreground admission. Cancel or skip look-ahead first under pressure, protect foreground leases, and do not cancel another consumer's shared read. Require exact object/representation/unit or range identity; do not assume an ETag is a content hash or that a partial read verifies whole-file SHA-256.
- [x] Keep local as the default. Validate S3 configuration explicitly when selected; persisted references remain bound to their original backend/location. Do not silently fall back to filesystem after S3 errors.

**Focused evidence:** both adapter contracts; corrupt/short reads; atomic download replacement; concurrent materialization; cancel/close ordering; exhausted disk; cache disabled/full with successful bounded foreground reads; no speculative eviction of leased bytes; coalesced misses with independent consumer cancellation; mixed local/S3 references; wrong endpoint/bucket; credentials rotation; ambiguous PUT receipts; and exact-version deletion. Use deterministic fake providers, plus existing foundation tests. No production calls.

### Phase 2 — Private Library Entries and globally shared content bytes

**Membership substrate implemented:** `library_entries` (Alembic `a4d7e0f2b536`, Desktop revision 12) retains one active/removed entry per account and stable SourceItem. The frozen conversion copies explicit preparatory owners and linked upload claims, preserving inactive items and claim/learning history; unassigned operator rows receive no grant. `content/core/library_entries.py` provides SQL admission plus transaction-owned inclusion/removal primitives and a shared item-lock order. The singular owner column is retired by `c6f9a2b4d758` / Desktop revision 14; explicit operator adoption now writes entries and never revives removed ones. Runtime route/query integration remains below; the new table alone does **not** make the old shared-library runtime private. Deploy only after the complete privacy/storage conversion gates.

- [x] Add account-owned Library Entry persistence, including active/removed state and retained content/learning linkage. Distinguish this from upload attempts/claims and shared canonical content.
- [x] Define typed content-to-object references for source files, render inputs, canonical artifacts, physical member maps, resource manifests, reader images, and covers. Retain exact unit-to-delivery mappings so one request need not fetch every chapter. Model image access as a validated source-member mapping or standalone object, not a general-purpose remote filesystem. Small-asset domains retain their own typed ownership links.

  Implemented in `content_publication_{orm,schemas}.py` and `content/core/content_publications.py` (Alembic `b5e8f1a3c647`, Desktop revision 13). Immutable resource variants are whole object, exact gzip member and qualified ZIP member; parser validation remains the importer's responsibility. One admitted SQL read resolves a single resource/unit. Activation/replay checks exact current index identities, acquires managed liveness with the private entry, and retires an old publication transactionally. Account withdrawal retains metadata/history and only detaches active-publication liveness after the last entry. These service primitives are tested on SQLite/PostgreSQL with both byte adapters. Direct domain import/read integrations are described in Phases 3–4; ordinary account-only removal UI is described in Phase 8. They are not independent full-feature acceptance.

- [x] Ensure byte deduplication can converge across accounts and concurrent attempts without merging distinct domain/package identities. Audit the current global `ContentUploadAsset.sha256` and storage-path uniqueness constraints instead of assuming they already implement the target model.

  The upload identity audit is implemented: `d7a0b3c5e869` / Desktop 15 replaces bare-hash uniqueness with `(content_kind, format, sha256)` and preserves distinct package semantics. Managed-upload path uniqueness still protects the current filesystem publication and is not treated as byte deduplication. Reading/Audiobook activation consumes only current server-received intake intent, atomically with readiness and private inclusion. Historical/failed claims and completion/recovery replay do not revive removed entries; an explicit new intake can. Non-empty SQLite/PostgreSQL conversion and concurrent inclusion tests cover child/entry/history retention. Physical upload-component publication through the shared managed-byte owner remains Phase 3.

- [x] Establish one admission rule for imported content and a reusable SQL/query form. Apply it before narrow counts, metadata hydration, direct-ID shortcuts, and worker/provider resolution. A null owner or legacy path must not grant access.

Indexed EPUB/PDF/Comic catalog/unit queries, Reading identity/filename/cover resolution, shelf-item opens, source-title aliases and Sentence Review context now use SQL entry admission. Unit status responses no longer cache permission; materialization rechecks membership after worker completion. Source summary/count/search/page projections and collection inventories/AI context also filter in SQL before hydration. Every summary cache request includes live durable membership, including fresh/stale hits across workers. Progress/notes resolution and replay now require admitted indexed identities; missing aliases never scan/reindex a library from the request. Direct Comic bundles/images/covers, progress revision checks and OCR status/scans/jobs require live membership before file work, including final publication after provider waits. Comic HTTP assets are private/no-store. SQLite/PostgreSQL tests cover separate inclusions, withdrawal (including lock waits and queued/in-flight OCR), non-hydration of foreign metadata and retained learning. Continue now filters imported content before candidate limits and metadata hydration; fresh/stale cache reads include live imported/RSS/Podcast membership, so another worker's withdrawal cannot retain the old projection. Device-local audiobook history never hydrates a same-ID server book. Local Audiobook catalog/detail/tracks and the unified player now require indexed private membership; metadata comes from SQL, not folder scans. Audio/cover GET/HEAD/Range and transcription requests check current entry/asset readiness before file work, including requests carrying account-scoped media capabilities. Operator folders are no longer anonymous. Local ASR also rechecks after queue waits and before final publication under the same item-first withdrawal lock, including a fresh admission statement after PostgreSQL lock waits; removed requesters cannot publish a staged result. Reading/Audiobook upload-entry activation now consumes current intake intent instead of granting all historical claimants. Exact managed-revision capability binding remains Phase 4; the remaining storage/client cutover still gates deployment.

- [x] Convert any existing preparatory owner records into private entries. Replace the old ownership policy path rather than maintain both a singular canonical owner and competing entry grants. Unassigned operator rows remain non-public until the explicit migration chooses their owner. The global runtime bypasses still require the separate admission-integration task above before deployment.
- [x] Add explicit PostgreSQL/Alembic and Desktop immutable SQLite-ledger conversions, including non-empty managed-upload fixtures. Preserve claim/history attribution, old source/unit IDs, inactive items, and historical learning references. Real PostgreSQL and SQLite conversion/rollback fixtures cover these primitives; the restored-production-backup rehearsal remains Phase 9.
- [x] Separate owner-entry removal from the existing admin/global asset-delete endpoint. Do not retain a compatibility route that can accidentally delete other users' shared bytes.

  `DELETE /api/content/library-entries/{kind}/{item_id}` and `libraryEntriesApi.remove` are account-only, including for admins/Local profiles. The old global HTTP route and client wrappers are removed. Withdrawal retains content/learning/claim identities, cancels only the caller's pending intake, and detaches managed references only after the last inclusion. Intake activation fences older intent even if its item link was resolved after withdrawal. Shared client-cache mutation routing invalidates only the admitted account's rebuildable projections. Actual UI actions/confirmation are connected in Phase 8; complete import/retirement qualification remains Phases 7–9.

**Focused evidence:** A owns/B does not; B uploads identical bytes and obtains its own entry; both share physical bytes; A removes its entry while B continues reading; unauthenticated/direct-ID/count/collection access does not leak content; removed entry reimport restores its own progress. Test non-empty pre-change schemas and concurrent attach/remove on SQLite and real PostgreSQL.

### Phase 3 — Direct import/index publication and complete reader assets

**Reading, Comic and Audiobook direct intake are connected; remaining reader/client cutovers and qualification are pending:**

- **Completion admission:** receiving-session completion/cancellation now serialize in the database. Only the committed finalizing-transition winner schedules; HTTP replays read canonical state, while startup recovery can resume the same persisted intent. SQLite/PostgreSQL tests cover independent service instances, competing completion/cancel, rollback and foreign-account denial. `e8b1c4d6f970` / Desktop revision 16 adds a unique nullable per-asset `processing_id` without guessing fresh intake from existing rows; non-empty SQLite/PostgreSQL, rollback and replay conversion gates cover it. Reading now assigns the token to each received attempt, atomically claims queued validation, fences stale status/failure/activation callbacks, and retains a distinct staging path on explicit re-upload. The single App registry drains the prior owner before starting its one fresh received successor; startup protects/resumes the same nonterminal token. Audiobook now uses accepted session IDs for generation ownership: competing sessions join rather than publish; historical replay cannot revive failed intent; publication/index/failure/recovery and cleanup are fenced. App-local weak locks serialize the transitional shared path through old-owner drain. This is not multi-process exactly-once execution; ambiguous operation-journal reconciliation remains pending. Reading now uses its token for direct managed components and atomic index/publication/private-inclusion activation.
- **Reading intake:** the App injects its managed-file owner into `ContentUploadModule`. Received EPUB/PDF and converted-book jobs use a single bounded `reading_preparation.py` worker, publish complete receipts/maps, then atomically activate the exact index, publication and current eligible claims. Original input and exact converted EPUB are retained; shared fallback titles never use a private picker name. One-shot intake reservations and the 2 GiB preparation ceiling share the cache/work budget; provider waits hold no DB session. Replays do not parse again; a fresh upload can reattach retired bytes or rebuild deleted ones while preserving catalog/unit identities. Late cancellation retains committed received intent. Transitional scanner guards cannot overwrite/deactivate these DB-managed items. Remaining product readers, managed-operation crash reconciliation, additional platform/live-provider qualification and final scan retirement are still pending; this is not independently deployable storage acceptance.
- **EPUB:** `reading/epub_import_builder.py` parses one accepted render input once, packs the complete canonical, qualifies images and writes bounded index/navigation/resource metadata. The fresh worker returns only a small summary. `epub_import_publication.py` publishes the complete source/render/canonical/map/resource set. `activate_managed_epub_index` preserves the existing unit/reference-migration policy in a short item-locked transaction.
- **PDF:** `reading/pdf_import.py` publishes one original plus its bounded directory, preserving actual flat/hierarchical attestation and rejecting stale revision/build activation.
- **Comic:** `comic/comic_import.py` preserves natural/spine page order and original fidelity. Qualified ZIP pages use exact spans; alternate-codec ZIP/RAR originals are prepared/published/released one page at a time. The path-free directory and cover aliases activate with the existing single Comic unit. Explicit `content_kind="comic"` sessions accept one archive file through shared capacity/chunk/completion ownership. `comic_preparation.py` runs supervised native validation before complete receipt/map activation; the session generation survives restart and fresh reimport preserves identities. Scanners skip managed items. Alembic `f9c2d5e7a081` / Desktop 17 widens the two domain CHECKs without reclassifying rows; downgrade refuses existing Comic assets/sessions.
- **Audiobook:** `audiobook/audiobook_import.py` binds the existing validator's accepted-package fingerprint and per-component evidence to managed audio, original subtitles, cover, metadata and one directory. Stable logical tracks share original physical recordings; M4B chapters do not create audio copies. Item-locked activation rejects unreviewed ordinal/recording/clipping changes and typed reads require the exact indexed package revision. Received sessions now use bounded `audiobook_preparation.py` preflight/workspaces and publish directly without finalizing or scanning a legacy directory. Generation-fenced activation commits index, publication, current claims and linked session together. Replay and same-token restart preserve identities; explicit fresh intake reattaches retained receipts or rebuilds deleted bytes. Scanner guards preserve managed rows. Transfer-wide session accounting now reserves the complete declared input until deletion/shutdown; committed offsets account existing bytes and startup restores all input capacity before scheduling. Creation/completion drain after caller cancellation, chunk commit uncertainty never erases possibly committed input, and expiry rechecks after session-lock waits. Ambiguous provider-journal reconciliation remains pending.
- **Workspace admission:** `StorageWorkspaces` shares the materialization disk budget and only evicts idle cache entries. Fresh workers can receive a leased workspace that routes native/Python/SQLite temp files, checks size/entry/free-space ceilings, and rejects oversized fast-return candidates after native teardown. Native open-file growth and temp routing are tested on Windows and JP Linux. This is portable supervision with free-space headroom, not a hard OS disk quota. Reading one-shot intake and resumable sessions are now accounted through their input lifetime, including restoration before startup scheduling. Existing written bytes do not require double free space. Lowered budgets fail closed without erasing durable intent; initialization/expiry/failed cleanup and ambiguous SQL commits have dedicated SQLite/PostgreSQL tests.
- **Shared lifetime:** `content/core/file_preparation.py` owns deterministic component operations, verified receipts and cancellation-safe preparation cleanup. Bounded fresh processes establish POSIX groups/Windows Jobs before native work and drain descendants on every exit, including repeated cancellation. `content/runtime.py` now owns one App-lived upload module and managed-file runtime; HTTP requests reuse the same admission, session locks and task registry. The outer lifespan drains uploads before storage shutdown, including startup failure and repeated cancellation.

SQLite/PostgreSQL × local/deterministic-S3 tests cover exact reads after deleting preparation inputs, replay, rollback, withdrawal and last-reference retirement; EPUB also covers lock-wait rechecks. Actual native tests cover RAR4/stored-RAR5 literal selection and CRC errors, generated MP3/AAC/M4B validation and Windows/JP-Linux worker cleanup. Windows Calibre qualification now exercises generated MOBI/AZW3 plus DRM-free MOBI under the AZW extension through real HTTP intake, exact converted-EPUB retention and private source-independent chapter reads on SQLite/PostgreSQL with local/deterministic-S3. Stored RAR5 `.rar`/`.cbr` intake also passes Windows/Linux native listing/preparation and private exact-page routes, including nested Unicode names. The resulting RAR listing fix explicitly selects UTF-8 and normalizes native separators before existing safety checks; ZIP validation is unchanged. This does not qualify encrypted Kindle formats or every RAR5 compression mode. Reading received-intake tests now run real native EPUB/PDF preparation through the App module on SQLite/PostgreSQL and local/deterministic-S3 storage, including retention revival, post-deletion rebuild, partial publication, cancellation, workspace cleanup and withdrawal. Audiobook received-session tests also cover local/S3 component reads after input removal, SQLite/PostgreSQL pool-size-one separation, atomic rollback, competing current claims, stale activation, retirement/rebuild and same-token restart. Comic received-session tests cover actual upload-to-bundle/page HTTP paths for CBZ, alternate-codec ZIP, image-page EPUB and RAR4, plus domain rejection, partial provider failure, restart, private withdrawal and retirement/rebuild on both SQL engines and byte adapters. Remaining ordinary readers, clients, additional native compression/platform and live-provider qualification are still pending.

- [x] Replace `publish into scanned tree -> refresh entire scope -> discover upload` with per-content candidate/index publication driven by the accepted operation.
- [ ] Evolve `ContentUploadStore` so a local worker path is temporary preparation, not the durable identity or readiness check. Remove assumptions that recovery must find a canonical managed-upload directory on disk.
- [ ] Make completion/finalization idempotent. Verify server-committed bytes, atomically claim the existing intake transition and persist processing intent, with a DB uniqueness/CAS boundary that permits one logical processing operation per intake. Repeated completion returns canonical state without starting another job. Persist component keys once before writes; recover ambiguous writes/crashes without duplicate activation. Do not add a parallel state machine, promise exactly-once provider execution, or automatically retry terminally failed uploads.
- [ ] Reuse existing bounded Reading/Audiobook validators and fresh-process parsing. Preserve limits, media codecs, DRM/protection checks, archive traversal defenses, and stable safe errors.
- [x] Add Comic intake through the shared import machinery and resumable transfer where needed. Reuse the existing archive/7-Zip/EPUB-comic parsers and limits; do not add 7z, PDF-as-comic, OCR-as-import, or other new formats.
- [x] Make the destination domain explicit for overlapping inputs, especially ZIP and EPUB. Validate actual content against that choice; reject an incompatible choice with a safe actionable response.
- [x] Publish exact converted EPUBs and canonical parsed artifacts through managed storage while retaining semantic artifact keys. Keep the existing disk-backed parsing/scratch and bounded IPC contracts.
- [x] Implement the selected Approach 3 member-packed canonical format using the existing codec's fragment boundaries. Preserve the exact complete decoded envelope and semantic artifact key; do not keep another permanent set of chapter bodies or compress the whole member stream inside an outer layer. Use a versioned physical format, not a new logical chapter model or automatic multi-format selection. Keep gzip level 6 for the initial plan; the level-9 experiment does not expand this implementation scope.
      `epub/artifact_pack.py` implements physical format v1 and a required strict map. The codec announces exact fragment offsets during its existing streaming pass; independent gzip-6 members reconstruct the complete canonical bytes, including rich documents. Offline repacking verifies old canonical bytes without reparsing the source EPUB. Determinism, exact fragment/full-envelope parity, disk-backed oversized chapter streaming and owned-partial cleanup are covered. The targeted EPUB publication service binds these members to actual managed receipts; upload/runtime integration and ordinary remote reader routes remain unchecked.

- [x] Publish the complete packed object and exact member map before activation. Bind physical format version, immutable receipt, compressed offset/length, decoded bounds, existing fragment digest, and original unit identity. The authorized DB unit/publication read supplies the mapping; retain compact durable repair metadata. Standard full canonical loading must still reproduce the same artifact, including richer parser data. No second source parse.
- [ ] Qualify cold/sequential/jumping performance on the target server-to-provider route and full product path. Measure persistent artifact/map bytes, isolated read amplification and complete-traversal request count. Keep sequential gains and early-exit/jump regressions visible; the selected format/batching policy is not a universal speedup or user-capacity guarantee.
- [ ] Verify large-unit behavior against current response/decode bounds. If transport subdivision is needed, it cannot change logical chapters or merely move unbounded assembly into the API process. Do not silently reject existing supported books during migration. Required member mappings are durable publication data, not disposable local acceleration.
- [ ] Prepare revision-bound image/cover access mappings. For qualified ZIP/CBZ/EPUB entries, persist validated compressed extents, codec, decoded bounds, and existing integrity evidence from import. Qualify ZIP64/data descriptors, local/central-header consistency, encryption, supported codecs, and expansion limits. Unsupported direct-member forms that are valid imports use bounded prepared images; RAR/CBR keeps that prepared-object path. Preserve opaque `pages/{index}` identities and original fidelity for OCR; optional display optimization remains separate.
      The shared `content/core/zip_members.py` import primitive now validates exact ZIP extents (including local ZIP64 and data descriptors), streams existing CRC/output checks, and prepares supported alternate-codec entries without extracting qualified duplicates. Targeted EPUB/Comic services bind their complete image/cover mappings to managed receipts; Comic's bounded sequential preparation also covers RAR through the existing native owner. Actual upload workspace admission, additional native compression/platform qualification and route/OCR integration remain part of this unchecked item.

- [x] Stream/publish required packed artifacts, maps, and images in bounded work. Record every component's intent/receipt; the book remains non-ready until its complete required serving/resource mappings are verified. Do not retain a duplicate extracted original when a qualified member mapping suffices, or warm every unit locally after upload.
- [x] Activate index units, active artifact/resource pointers, and the private entry in short transactions. Retain old active data on candidate or reference-migration failure.
- [x] Add explicit owner-selected bulk import using the same domain pipeline. Original input folders are acquisition sources, not live library authorities; do not delete input files as an import side effect.

`scripts/import_managed_content.py` consumes a bounded, explicit version-1 manifest
and numeric active owner. Dry-run fingerprints the exact selected acquisition
bytes without upload intent; apply requires that fingerprint and an offline
assertion. Reading and Comic single files and Audiobook file/ZIP/explicit-folder
inputs reuse the existing upload owner, private inclusion and limits. Each item
drains before the next; terminal failure stops the batch without automatic retry
or source deletion. The bytes actually received are verified before completion.
SQLite/PostgreSQL × local/deterministic-S3 integration covers real EPUB/Comic/WAV
preparation and authenticated product reads, source preservation, duplicate stable
identities, foreign denial and owner/inventory changes. This is fresh intake,
not a historical-ID-preserving or resumable migration tool; format/platform/live
provider qualification remains separate. See the [operator procedure](../playbooks/content-upload.md#explicit-fresh-bulk-intake).

**Focused evidence:** EPUB, PDF, MOBI/AZW/AZW3, direct/folder/ZIP audiobook, and every supported comic container; concurrent/repeated completion before/during/after processing and restart; exactly one logical activation/reference set; metadata-only duplicates vs different package layouts; parser failures; image extraction limits; partial cloud publication; crash at each publication boundary; global reuse with private overlays excluded. Do not conflate all duplicate byte sequences with identical book editions or chapter order.

### Phase 4 — Authorized reads independent of permanent local sources

**Personal admission no longer depends on chapter size:** every admitted managed
EPUB `/bundle` and `/reading/state` request now uses the bounded file/account
owners, including default-threshold small chapters. Content-only small core keeps
its workspace-free immutable cache and conditional behavior. Independent ordinary
projection parity, actual learning/wordbook/cached-collocation state, mandatory
pressure vs optional omission, canonical/alias identity and post-file withdrawal
are covered by a 538-test SQLite/PostgreSQL × local/deterministic-S3 focused gate.
The new personal path currently performs three exact streams and transient file
work even on warm small chapters; this is not performance acceptance. Arbitrary
individual account values/final output alternatives, compressed-spool reuse
and real-client/provider qualification remain open. Small core forward batching
is described below; personal response spools remain exact.

**Whole-object server response primitive implemented, remaining domain cutovers pending:**
`content/core/managed_byte_response.py` accepts a freshly authorized resource
snapshot, after its SQL session is closed. It serves whole/single/suffix/open-ended
GET/HEAD, revision-bound validators and safe 416 responses with private/no-store
and identity encoding. HEAD/304 open no provider body; GET uses one contiguous
stream and 64 KiB chunks without materialization or cold hashing. Actual ASGI
fixtures cover disconnect, truncated/extra bytes, failed sends, AnyIO/repeated
cancellation, revocation and pool-size-one session release. Managed streams now
reserve finite teardown ownership before opening, so saturation or a foreground
queue deadline cannot skip body close. This is not native-player, Cloudflare or full reader acceptance.

**PDF product-route cutover implemented for managed publications:** existing
bundle/asset endpoints resolve current private membership and publication before
closing SQL. Metadata uses the imported bounded directory; document HEAD/304 do
not open bytes, and whole/Range GET streams its exact receipt. Explicit native
text-window and page/thumbnail requests alone lease materialized source bytes,
without a second snapshot/hash. Actual HTTP upload-to-read tests cover both SQL
engines and byte adapters, warm-cache withdrawal, stale revision denial and
file-only cleanup. Legacy mutable sources retain their verification. Remaining
file-only consumers and actual client/native stream qualification,
live providers and data migration still gate complete PDF acceptance.

**Managed EPUB ordinary-route cutover implemented for the bounded projection lane:**
existing bundle, Reading core/state and image endpoints admit exact maps, close
SQL and fetch only shared directory/package plus the requested gzip member, or
one qualified/prepared image. They reuse the canonical codec/provider projection
and backend personal overlays; no source/archive/full-canonical read, native seek
index, reparse or decoded legacy core cache is used. Request-scoped reservations
include decoding/model/serialization lifetime. Import-time image aliases retain
full-path/OPF-relative/unique-basename precedence without duplicate bytes. Real
SQLite/PostgreSQL × local/fake-S3 HTTP tests cover full-canonical projection
parity, exact cold spans, warm reuse, original removal, HEAD and warm revocation.
The shared budget currently rejects oversized in-process projections with safe
503; **complete incremental large-unit/shared-context reader integration and
qualification remain release gates**, not a new supported-book limit. Oversized
Reading core/state and decorated bundles have the alternate lanes detailed below;
unadmittable individual wordbook/account/cache-hit alternatives are still incomplete. Image transport now has
the alternate HTTP lane described below. File-only consumers and real
client/provider qualification are also pending; the small-core read-ahead slice
below does not establish performance or full-reader acceptance. Prepared
shelf-cover delivery is implemented below. No full EPUB acceptance is claimed
by this slice.

**Foreground-only small-core read-ahead:** the existing core demand accepts an
advisory previous canonical unit/revision, not arbitrary offsets. A SQL-only
planner re-admits that predecessor and at most two following units from the same
live publication/object; missing or over-budget neighbors shorten the optional
prefix. Candidate limits are three members, 128 KiB total compressed span, 1 MiB
summed decoded bytes and 16 KiB cumulative gaps. Shared range borrowing keeps one
physical buffer/charge and decodes only the requested member. Containing hits
never force a batch; pressure falls back to the mandatory exact range. Prepared
large cores, conditional reads and personal responses do not expand.
Web and Mobile replace eager settle-time core prefetch with an ephemeral,
one-shot intent on the actual known next navigation. Entry/resume/back/jump,
review, refresh and retries do not create intent. Cache/Query hits and joined
reads retire unused hints; account/focus/cancellation retirement cannot revive
them or cancel another consumer. Intent is not persisted or added to cache keys.
SQLite/PostgreSQL × local/fake-S3 route tests verify exact physical spans, neighbor
reuse without recursive fills, optional refusal, conditional reads, live withdrawal
and single-connection separation. Shared and native-component tests cover demand
handoff and retirement; browser navigation covers the actual TOC actions without
mocking the reader. The complete frontend/mobile fast gate passes. These are not
live-provider or native-runtime results.
Native/Electron and live-provider timing/amplification qualification remain open;
this is not a universal latency or provider-cost claim.

**Managed EPUB alias cutover implemented:** image routes resolve book/filename
aliases through the existing ranked SQL admission without inventing a chapter.
Bundle/core/state routes use the indexed-only progress owner's canonicalization
and persisted legacy aliases, never a guessed old ordinal. Canonical IDs drive
projection/overlays; requested IDs remain in core/state responses. Known managed
missing identities/units/maps fail closed instead of entering mutable readers.
SQLite/PostgreSQL × local/fake-S3 service and HTTP tests cover the alias set,
nonzero legacy remapping, forbidden ordinal guesses, incomplete publications,
metadata-only image HEAD, stale revisions, warm reuse and live withdrawal.
Exact managed units and book-asset aliases now use narrow live SQL snapshots;
unused item/unit JSON and title TEXT stay out of these reads, and ranked alias
collisions use a closed, batched cursor. All managed chapter/core/state responses
re-admit the original canonical item/unit and complete resource map after file
work, before returning core 200/304 or attaching overlays, without the broad
artifact/library lookup. HTTP tests cover withdrawal, revision and unit changes
during file work. Legacy chapter-alias canonicalization still belongs to the
progress owner; this slice does not establish bounded whole-reader acceptance.

**Bounded member-to-file prerequisite implemented:** `managed_resource_read.py`
shares exact gzip/ZIP/whole-object validation across byte and file sinks.
`write_resource` uses one exact contiguous stream, fixed 384 KiB RAM admission,
exclusive output creation and drained worker/file teardown. The caller retains
an admitted workspace through request completion, including cancellation after
validated output closes. Tests cover oversized output, corruption, short/extra
reads, saturated workers, shutdown and final workspace reclamation. This does
**not** complete oversized EPUB projection: giant records/shared context and
account overlays still need incremental projection and streamed HTTP ownership.

**Incremental canonical indexing prerequisite:**
`content_providers/epub/fragment_index.py` validates canonical member files into a
private request-workspace SQLite span index. Giant strings and keys are scanned
in chunks; parent links avoid a depth-sized Python stack, and token copies use
at most 64 KiB writes. Sorted decoded-Unicode keys, finite canonical numbers,
escaping, ignored fields and EOF remain validation gates. Index-page capacity is
explicit and retryable; preexisting files are never adopted or removed. This
primitive underlies the file-backed core/state paths described below. The subsequent
`epub/block_projection.py` stage now emits validated block/sentence arrays and
small progress facts from spans, sharing the ordinary explicit block field set.
Tests compare core/bundle defaults, coercions, nulls, range checks, anchors, page
indexes and empty sentences; >20 MiB scalar/attribute fixtures and large arrays
stay under 4 MiB traced Python memory. Numeric string fallback is differential-
tested against pinned Pydantic. Output quotas fail retryably before exceeding
reservation. Shared-context validators now retain descriptor strings as spans,
validate complete package/manifest shapes and bind selected chapters independently
of short-read boundaries. The streamed TOC projector uses disk path bindings and
ancestor targets, preserving first-wins/explicit-fragment precedence, OPF-relative
normalization and fallback/inheritance policy. Deep trees and real SQLite page
exhaustion have regression coverage. Lexical token-count sizing bounds index
reservations without multiplying giant string bytes, but does not replace
canonical validation; the directory index's extra package/TOC rows must also be
reserved. Complete content-only core/bundle composition now copies giant title,
full-text and arbitrary metadata spans without assembling them. Legacy text-only
classification uses the same revision-bound sentence count already computed by
the index owner, separately from the block/wire count. The narrow SQL selection
bounds serialized JSON before returning a typed count and rechecks it after byte
work. `reading/epub_prepared_read.py` coordinates exact three-resource spooling,
token-sized index admission, intermediate projection and a separately retained
output workspace. Raw/index/scratch/RAM owners exit before yielding the completed
file; partial failures and repeated cancellation drain workers before cleanup.
Oversized Reading core now uses this file-backed representation through a lazy
ASGI owner. The exact item/unit/publication is re-admitted after preparation and
before either 200 or 304; output ownership survives final send, send failure and
disconnect. Core uses identity encoding to avoid event-loop gzip. Small cores
retain the existing byte-cache/model lane. Real local/fake-S3 × SQLite/PostgreSQL
tests cover complete decoded parity, exact three-resource reads, canonical and
legacy/book aliases, conditional withdrawal, canceled preparation, final-send
ownership and an imported giant-sentence chapter with a 20 MiB read-RAM budget.
Facts-only inspection now shares complete context/descriptor/block validation and
returns detached identity, progress totals and collocation eligibility without
serializing chapter content or TOC. Its preparation releases raw/index/RAM owners
before returning; callers must still re-admit and own separate account snapshots.
Oversized state now consumes those facts instead of hydrating discarded content. Account snapshots have separate shared
RAM admission based on SQL-serialized UTF-8 and row/container overhead. The data
statement independently gates actual bytes/row count before driver hydration,
including preflight growth races and SQLite NUL text. Blocking JSON decoding,
Unicode normalization/mastery and wire serialization run only after SQL closes;
Unicode expansion is charged through the repeated normalization peak. State
bypasses the legacy overlay cache, preserves canonical/requested identities,
indexed navigation and resume totals, rechecks after all preparation, and retains
reservations through final send/cancel. Insufficient account admission fails
retryably rather than returning empty state. Optional collocation bootstrap now
reuses those three raw files: filtered/stripped sentence ordinals and the existing
anchor policy select at most 24 disk-owned text extents. Incremental cache hashing
preserves existing identity. Only selected durable cache rows are byte-admitted;
misses/cached-empty results never hydrate/tokenize text. Nonempty hits reuse the
ordinary normalizer with additional token/occurrence/output admission. Raw/window
files are released before headers, retained response ownership survives final
send, and final authorization still applies after optional work. Capacity omits
only the optional snapshot (not a fake empty cache hit); integrity errors do not
fail open. SQLite/PostgreSQL × local/fake-S3 tests include complete state parity,
three reads total, independent account state, withdrawal/replacement, cancellation
and a real imported giant sentence with 20 MiB read RAM. Decorated `/bundle` now
reuses those raw inputs and account snapshots, validates only personal fields
through the existing bundle model, and composes a single private JSON file from
spans. Core rejects decoration input; bundles append only allowed account fields
and resume metadata without changing immutable identity/TOC. Final authorization
precedes headers. Validated personal fields now become request-private encoded
files before article projection: SQL/model/normalization reservations retire only
after encoding drains, and the article copies that JSON with bounded buffers.
The two working sets no longer have to fit simultaneously. Raw/decoration/index/
scratch owners exit before headers; only completed output and send buffers survive
final send, cancellation and failed sends. Pre-write/output admission may retire
optional collocations and then optional wordbook highlights, at most once per
layer; started encoding/projection, provider or integrity failures never retry. Local/fake-S3 on both SQL
engines cover decoded ordinary-route parity, null/unset behavior, cached
collocations, exact three reads, aliases, withdrawal/replacement, admission
priority and final lifetime, including a real oversized import at 20 MiB RAM.
Wordbook `book_code` requests now use the same file lane. The wordbook domain
owns shared exact-match/mastery/sequence SQL predicates; the reader admits only
numeric book identity and selected words, never unused name/description fields.
A bounded matcher consumes canonical full-text spans after SQL closes, preserving
Python lowercase/Unicode-boundary semantics, exact stored-word matching and row
multiplicity without a chapter-sized token set or giant unmatched-token buffer.
SQLite/PostgreSQL tests retain optional-highlight failure semantics and ownership;
an actual giant import preserves selected highlights within the 20 MiB read budget.
Large aggregate wordbook inventories now have a disk-token/keyset-page alternative:
preflight RAM refusal alone changes the read plan, each SQL page has a separate
byte gate, and only selected hits retain memory across pages. A private fixed-record
index verifies actual token bytes rather than trusting hash equality, includes
provisional invalidated prefixes in disk admission, and closes native handles
before SQL. Keyset progress uses the maximum selected ID, not incidental guarded
SQL result order. An initial ID high-water bounds concurrent inserts; short pages
observe live mastery/sequence policy, not an invented durable inventory revision.
Both SQL engines/storage adapters cover parity, adaptive page admission, partial
failure retirement, cancellation, exact three provider reads and final revocation.
Nonempty cached hits with giant sentence/token text now have a bounded alternative:
stream exact UTF-8 extents, preserve original regex ordinals and whole-token Unicode
lowercase with candidate-bounded state, count actual pre-nested candidates, then
admit and replay their shared normalization policy. Raw-token Latin/CJK eligibility
still observes giant suffixes after a dotted-I normalized prefix has ended. Explicit
matches/nearest repairs are selected before eligibility; overlaps and earlier-start
ties remain unchanged. All repeated snapshot positions contribute to output RAM.
Integrity validation includes unmatched tails and invalid cached-item sets; no SQL
session or file handle crosses worker phases. This is not an arbitrary-output
streaming guarantee: alternatives for unadmittable cached JSON, large intermediate
candidate/final result sets, account/neighbor/wordbook values and native/client/live-provider
qualification remain open; this is not complete large-reader acceptance.
Indexed reader bootstrap bypasses unused whole-TOC flattening when authoritative
SQL neighbors are already present. Managed state mastery reads now select only
exact typed keys consumed by the overlay's existing second normalization, in
bounded bind batches with independent byte gates. They do not load unrelated
mastery inventories, conflate words/phrases or change factual lookup counts.
Empty candidates issue no mastery query. Repetitive study histories now use a
separate guarded raw-transport snapshot: SQL measures and gates count, total UTF-8
bytes and largest-row bytes before driver hydration. Complete raw selections plus
one expanded row are admitted without multiplying every repeated record by the
full domain-projection charge. After the unchanged short SQL phase closes,
`epub_study_projection.py` reuses per-row normalization and reduces highlights,
lookup provenance and ordered unclear records into private page-limited SQLite
scratch. Preparation releases raw references/admission before loading the separately
admitted reduced result; only output remains charged through final send. A
complete-transport preflight refusal now selects `epub_study_pages.py`: guarded
metadata-only frozen IDs/order/byte ceilings, adaptive admitted ID pages, and one
request-private raw spool replayed by both reduction passes. Every page closes
SQL before file/worker work and rechecks managed publication admission. Captured
members contribute live page values, not a stronger cross-page SQL snapshot;
new inserts cannot extend the selection, while missing/ineligible/grown pages
abort rather than silently truncate. Cancellation drains and drops page/control
references before capacity reuse. The ordinary complete-transport path remains
unchanged. Identity inventory, individually expanded rows, scratch and actual
output can still refuse capacity; SQLite-native memory is not bounded by the
driver gate. Study alias lookup now projects only consumed resolver controls in
SQL; unused migration diagnostics and locators do not enter reader transport.
It selects an exact active indexed unit under account membership and pins the
managed item's identity, correcting the erroneous comparison between source-book
ID and canonical artifact digest. JSON types, ordered segments and the existing
multi-hop/anchor policy are preserved. Individual selected values, actual alias
controls and remaining account/neighbor snapshots retain their separate open
gates. Windows and frozen Linux qualification
cover real SQLite/PostgreSQL plus local/deterministic-S3, ordinary-route parity,
live page mutation/withdrawal, adaptive admission, repeated cancellation and
GC-independent input retirement. This is not a live-provider or native-client
memory/performance qualification. The alias-controls follow-up passed 197 focused
SQLite/PostgreSQL tests, including 81 real-PostgreSQL cases and actual managed
state reads retaining legacy lookup history under oversized unused diagnostics.
Account/item collisions, inactive/withdrawn owners and consumed-control growth
remain enforced; this is not an alternate lane for oversized consumed controls.

A current-backup S3 rehearsal exposed an overly conservative lexical charge on
alias-only controls: 522,775 serialized bytes reserved 133,897,216 bytes, while the
pure resolver peak was 1,464,687 bytes. A separate 96x decode-only control profile
now retires the graph before study SQL and separately admits surviving IDs; the
64 MiB reader ceiling and lexical >=256x profile are unchanged. All 217 readable
EPUBs in that backup fit this control profile. The six-module gate passed 293
cases (146 PostgreSQL, one intentional PostgreSQL NUL skip), and the formerly
failing book passed 14 real-S3/JWT HTTP requests with original-row/sequence and
independent backup-recovery checks. This closes that measured refusal, not the
remaining arbitrary-field bounds or the complete production migration.

**Bounded original-image HTTP alternative implemented:** the shared member
response spools one exact compressed member into an admitted temporary file,
validates it before headers and streams <=64 KiB worker reads. Whole objects
remain diskless; small EPUB images keep shared-byte warm reuse. HEAD/304 uses
admitted metadata only. The common response owner retains files/workspaces and
RAM through final send, including disconnect, repeated/AnyIO cancellation and
saturated-worker teardown. EPUB image/original-cover routes use this owner;
Comic original-byte RAM refusal exits its small-lane leases before selecting it,
without retrying integrity/provider failures or allocating pixels. Real HTTP
fixtures cover local/fake-S3 on both databases with 384 KiB RAM admission and
larger exact original images, removed inputs, one image GET, conditional/live
withdrawal and no workspace residue. This does not complete giant chapter/context
projection, oversized OCR, real provider or native/client acceptance.

**Managed Comic service and product-route cutover implemented:** the existing
bundle and page/cover GET/HEAD endpoints use freshly admitted publication maps,
shared bounded directory/member reads and existing pure display transforms.
Original OCR bytes have an explicit service path, now used by the App-owned OCR
service and batch scheduler. No archive snapshot/hash/materialization is needed for ordinary
pages. Optional page optimization skips unadmittable pixel work and returns the
already-admitted original; HTTP original RAM refusal uses the bounded streaming
alternative above. OCR's bytes consumer retains its separate admission contract. Prepared cover routes now stream their import-time variants
without native pixel work. SQLite/PostgreSQL × local/fake-S3 tests exercise real product
routes, full-directory projection parity, stored/deflate/prepared bytes, exact
revision/bounds, missing inputs, warm revocation, single-connection separation
and canceled read cleanup. Native/client/live-provider qualification and
remaining file-only consumers
still gate complete acceptance.

**Prepared shelf covers implemented for EPUB/PDF/Comic:** the admitted native
import worker produces optional bounded thumbnail/large WebP derivatives. Strict
recipe/dimension/digest metadata is included in the immutable directory; all
prepared receipts precede atomic index/shelf activation. Original EPUB/Comic
cover aliases retain their original image/member without another full-size copy;
PDF page-zero rasterization is dimension-bounded before allocation. Equal small
variants share physical bytes. Unsupported/over-budget optional cover pixels do
not reject an otherwise valid item; failed writes/publication cannot activate
incomplete aliases. Existing local-book/Comic cover routes perform live admission
and stream exact prepared objects, with metadata-only cold HEAD/304 and no
source hydration, native pixel work or mutable cover cache. Tests cover cleanup,
private withdrawal/conditionals, SQL-free IO and retained originals. Remaining
non-unit EPUB aliases, large originals and actual client/provider qualification
still gate complete reader acceptance.

**OCR owner integration implemented:** managed Comic status and batch jobs read
the imported directory; page scans send exact original member/prepared bytes to
the existing OCR provider. Managed PDF scans lease source bytes only for native
page rasterization, without another snapshot/hash. Queue waits re-admit the
managed input; existing final locked revision/membership checks remain. The App
owns OCR limiters/jobs/session factories and drains their work before storage
shutdown, including tasks canceled before starting. Real HTTP/SQL tests cover
warm revocation, queue/provider-wait withdrawal, PDF rasterization, batch work and
repeated cancellation with deterministic OCR providers. External OCR/native
large-image qualification remains separate.

**Managed Audiobook audio/cover/media-capability cutover implemented:** ordinary
routes now resolve current membership and typed receipt maps before closing SQL.
Whole/Range GET uses one contiguous stream; HEAD/304 performs no byte/directory
read. Capabilities bind account/book/track/purpose plus exact package revision;
unversioned grants remain legacy-only, and missing managed data cannot fall back
to scanner paths. Capability creation reads bounded immutable metadata only.
SQLite/PostgreSQL × local/fake-S3 HTTP tests cover received upload, input removal,
ranges/validators, withdrawal/stale grants, no path/hash/materialization work and
disconnect cleanup. Normalized bundles and managed ASR are now integrated below;
native clients, historical conversion and live-provider qualification remain
pending. Audio remains server-delivered in V1.

- [ ] Resolve an authorized DB content/publication snapshot, close the session, then perform storage/file work. Recheck the publication where activation/derived writes require it.
- [ ] Update Reading, Comic, PDF, and Audiobook providers/read services to consume storage-backed content/resource references instead of discovering files by path. Preserve exact active artifact/document revision checks.
- [ ] Read the requested EPUB member and necessary shared package data through the exact published receipt/offset mapping. First opens/resumes/jumps stay exact. Only a real move to the next logical chapter in the same active reading flow/revision may enable a small adjacent batch on a foreground cache miss; serve hits without forcing more reads. Retain extra members compressed within optional admission limits, and decode/check each before its eventual delivery. Oversized required chapters fall back to an individual bounded read, not a speculative-budget error. Reuse canonical projection plus existing fragment checks; personal overlays stay outside shared content. Do not re-hash the whole gzip, import a native seek index, or read every article for this normal path. Missing maps/objects fail explicitly; no request-time full-index rebuild, reparse, or whole-book hydration.
- [ ] Remove mandatory whole-source hash/snapshot copying from normal chapter/PDF/page reads only after exact managed immutable references establish source identity. Preserve protections for remaining mutable legacy paths and leases for file-only workers. Do not replace those guarantees with mtime/size assumptions, new PDF block hashes, or per-range whole-file verification.
- [ ] Stream PDF/audio whole and Range requests without full materialization; preserve `HEAD`, `206`, `416`, `ETag`, lengths, identity encoding, bounded memory, and disconnect cleanup. HEAD must not open a local snapshot. Use one provider stream per contiguous range, not a provider GET per small response chunk. Reuse the same public content/media endpoints.
- [ ] Preserve PDF.js/native player range and buffering ownership, genuine backend-attested PDF policies, native HEAD-first/chunk behavior and current-canvas priority. Do not equate an audio chapter with a byte range or automatically warm entire next tracks. Server streaming is the complete baseline; the separately gated CF PDF block option in Phase 5 must not become a storage dependency or an audio cache.
- [ ] Serve comic/EPUB images through validated member/object mappings. Fetch only a member's bounded compressed span and decode/check that entry, or read its prepared object; never accept arbitrary client offsets or require a full archive/central-directory lookup per page. A missing map/object is a controlled incomplete-publication/repair issue, not an unchecked fallback to another revision.
- [ ] Give parser/OCR/text extraction/file-only ASR callers explicit materialization leases where a local path is genuinely required. Avoid a second unbounded snapshot copy on top of an already verified immutable materialization. Measure PDF text-window/thumbnail jobs separately: a reader may trigger them after canvas readiness, so partial byte delivery alone does not make the entire session diskless.
- [ ] Enforce ownership on all metadata and derived-resource routes, including OCR, source summaries, collection AI inputs, Continue, progress resolution, old filename aliases, and direct item/unit IDs. Disable anonymous operator-folder bypasses for imported libraries.
- [ ] Bind app media tokens to user/resource/revision and current access, including new Range requests after removal. Keep stored URLs token-free and S3 locations out of product responses.

**Focused evidence:** cold chapter/image reads after clearing only owned caches; no original/converted EPUB dependency or compulsory full-canonical materialization; packed-member exact range/length, full canonical compatibility and unchanged decoded bytes; zero speculative chapters on first open/resume/jump; bounded batching only after consecutive foreground navigation; prefetch cannot advance the gate or recurse; bounded decompression and oversized units without identity drift; member-map/object absence fails explicitly; ZIP member revision/codec/output bounds and prepared fallback; denied direct identities/aliases; no listing-time provider scans; exact-revision replacement races; no cold whole-source hash/copy or full `download_file` for managed PDF/audio byte streaming and HEAD; separately admitted PDF text/raster jobs; delayed Range/background playback; canceled streams releasing leases; correct private cache headers; no app credentials at provider boundaries.

### Phase 5 — Optional CF book/image/PDF delivery, with server baseline intact

#### Approved change: offline-verifiable delivery tickets

User-approved replacement for synchronous Worker-to-backend permission checks.
This supersedes the live-authority requirement in the original S3 delivery plan.
The replacement is deployed; see the production ticket checkpoint for passed
checks and remaining native lifecycle work. Authenticated server delivery remains
the independent baseline. No Tunnel is required by this design.

##### Decision

The backend checks current account epoch, Library Entry, publication and exact
resource identity when issuing or renewing a grant. Cloudflare verifies a short-
lived Ed25519-signed ticket locally before every response, including cache hits,
HEAD and conditionals. No Worker authority/context HTTP callback remains.
Because the product is pre-release, remove the old HMAC protocol, service-secret
configuration and callback endpoints rather than retaining compatibility routes.
Authenticated server fallback is the current baseline, not a legacy adapter.

A ticket lasts at most 300 seconds and no longer than the presented access token
or its exact S3 read grant. Removal, logout/revocation or a server-mode switch
prevents new grants; an already issued grant remains usable until expiry. An
emergency can retire the Worker verification key/deployment. An admitted stream
may finish after expiry; no new request may start with an expired ticket.

The backend private signing key is domain-separated from its existing SECRET_KEY.
Only its raw Ed25519 public key is installed in the Worker. No account password,
backend access token, S3 signing key or service-authentication secret goes there.

```mermaid
sequenceDiagram
    participant App
    participant Backend
    participant CF as Cloudflare Worker
    participant S3 as Private S3
    App->>Backend: Request content with account login
    Backend->>Backend: Check current access, sign short-lived ticket
    Backend-->>App: Ticket and authenticated fallback route
    App->>CF: Content request with ticket header
    CF->>CF: Verify signature, scope and expiry locally
    alt Complete content is cached
        CF-->>App: Verified cached content
    else Cache miss or uncached PDF
        CF->>S3: Exact short-lived signed read
        S3-->>CF: Content bytes
        CF-->>App: Validated content bytes
    end
```

There is no Cloudflare-to-backend permission request in this flow.

##### Wire contract

Resolution envelopes retain `version: 1` and `X-Lumora-Delivery-Capability`;
the only supported edge opt-in is `X-Lumora-Accept-Delivery: v2`. The preceding
`v1` opt-in is rejected; absent opt-in keeps ordinary server bytes. No installed-
client compatibility layer is needed. The opaque capability is compact JWS,
maximum 32 KiB ASCII. Control JSON responses are bounded at 64 KiB and use
`Content-Encoding: identity` so Fetch-decoded bytes match their exact declared
length. Credentials never enter URLs or persistent client caches. Header: exactly `alg: EdDSA`, `typ: lumora-delivery+jwt`, and `kid` (first
16 lowercase hex characters of SHA-256 of the raw public key).

Tickets are signed, not encrypted. Exact, short-lived S3 read URLs inside the
payload are themselves bearer grants, bounded to the same expiry; they are not
provider signing credentials. Clients transport the opaque ticket only in the
edge header and must not log, persist or use embedded URLs directly.

Payload fields (all required, no additional fields):

- `version: 2`, `deployment_id`, `audience` (canonical public Worker HTTPS origin)
- `issued_at`, `expires_at` (integer UTC seconds; interval 1..300)
- `user_id`, `token_version` (issuing account/epoch binding; not a live edge check)
- `kind`, `item_id`, `variant`, `revision`, `validator`
- `authority`: the existing strict complete-GET immutable delivery plan
- `context`: null except for chapter cores, where it is
  `{encoding: "gzip", data: <canonical base64url>, decoded_length, sha256}`

The authority source is an exact receipt-checked presigned GET with If-Match,
valid only through ticket expiry. Whole images/PDF permit client-selected ranges
within that same object; Range is added by the Worker, not part of the full-object
signature. Packed/ZIP members retain their exact signed range. No arbitrary URL,
provider host, object path or source header is accepted. Existing MIME, length,
digest, EOF and cancellation checks remain mandatory.

Worker configuration replaces authority origin/service secret with
`DELIVERY_ORIGIN` and `DELIVERY_PUBLIC_KEYS` (JSON array of one or two objects,
each exactly `{kid, key}`; `key` is canonical base64url raw 32-byte public key).
Deployment, exact S3 location allowlist, CORS, deadlines and private named cache
entrypoints remain. Signature verification precedes semantic payload parsing,
provider IO and cache access. Public/internal error envelopes must not echo data.

##### EPUB context without callbacks

During issuance, the backend reads its existing immutable context byte cache,
compresses the already Python-projected context and binds it inside the signed
ticket. It does not read the chapter or publish permanent per-chapter copies.
Work and response buffers remain charged, and account/maps/controls are rechecked
after preparation before issuing a ticket.

On a private chapter MISS, the Worker decodes the authenticated context under the
existing shared fill owner, verifies its exact length/hash, then fetches the
selected packed member and projects the core. The existing 256 KiB decoded
context, 1 MiB input and 4 MiB output limits remain. If the complete signed ticket
cannot fit the 32 KiB transport profile, a valid chapter uses ordinary server
Reading instead. This is an optional edge profile, not a new supported-book limit.

##### Verification and rollout

- Independent Python/Worker signature fixture; tampering, algorithm/key/scope,
  expiry, range and conditional tests; prove zero backend callbacks.
- Preserve image/chapter/PDF byte, cache, bounded work and cancellation suites.
- Client tests retain credentials isolation, finite renewal and server fallback,
  with the new bounded opaque-ticket/control sizes.
- Scoped PostgreSQL/backend integration plus complete relevant package gates.
- Live disposable Worker/S3 and then product MISS/HIT/HEAD/Range/expiry checks,
  including a real authenticated browser read; do not equate local cache doubles
  with Cloudflare cache acceptance.
- Commit verified slices. Do not repeat the completed production file migration,
  change learning rows, migrate dictionaries or deploy a Tunnel for this change.

#### Earlier implementation checkpoints

The following checkpoints record the preceding live-authority implementation. Its per-request callbacks and immediate-revocation requirements are superseded by the approved ticket contract above; unchanged byte, integrity, isolation and lifecycle requirements still apply.

Depends on the managed publication, admission and server-read boundaries in Phases 1–4. This phase does not move upload/processing to Workers or defer any audio storage work.

**Internal signed-read prerequisite implemented:** `S3ObjectStore.presign_exact_read`
returns a short-lived, redacted URL plus signed method/validator/range headers.
It preserves exact version/location checks without changing existing URL-only
callers, fetching bytes or granting application access. Deterministic SDK tests
bind headers, range, version and method; a synthetic live B2 probe verifies
whole/HEAD/range reads, rejects changed/omitted signed headers and removes its
exact test object. This prerequisite is not edge delivery acceptance.

**Initial backend authority implemented:** App-owned logical resolution now
supports prepared book covers and whole PDF server routes. Public descriptors
contain only provider-neutral routes and an explicitly requested, short-lived
capability; the internal authority requires a separate deployment credential and
rechecks the original account epoch, current permission and exact representation
on every GET/HEAD/conditional request. This initial checkpoint admitted only
qualified whole prepared covers on B2; the bounded original-image extension is
recorded below. PDF, local/other providers and chapter/audio owners remain
server-routed. Shared pure HTTP planning prevents conditional
and Range drift, signed source requests stay service-only, and server fallback
independently requires current session auth plus the original validator. Disabled
configuration is provider-free; bounded credential overlap and backend-only
capability signing are separate. Initial prepared-cover client routing is described
below; projection/context schemas, other resource clients and live edge qualification
remain open. These backend seams do not establish optional-delivery acceptance.
Focused backend qualification passed 801 cases together, including actual
SQLite/PostgreSQL admission, local/deterministic-S3, real JWT epoch/expiry,
conditional/range parity, cancellation/closure and existing auth/byte/runtime
regressions. Exact source expiry is checked after signer admission against the
actual SigV4 timestamps, so queue delay cannot extend the capability lifetime.

**Prepared-cover Worker implemented locally:** the separate sibling repository
`../lumoralingo-content-delivery/`, initial commit `9d3d11f`, owns pinned Wrangler,
strict version-1 authority validation, a non-cacheable public gateway and a private
completed-image entrypoint. Every request checks backend authority first, including
hot-cache orchestration, HEAD and 304. Exact allowlisted B2 sources, bounded WebP
bodies, validators, lengths, SHA-256 and cancellation are checked before internal
cacheability. Finite error categories distinguish renewal, permitted server
fallback and terminal refusal. Local workerd tests (133), typechecking and a
Wrangler deployment dry run passed; no Worker has been deployed by this slice.
The cache-double tests do not prove distributed caching/collapse, and four owned
fill slots do not bound platform cache/output buffers. Live B2/Worker wire behavior,
cloud disconnect/teardown, live operator qualification and other content forms remain open.
PDF block caching and all audio edge delivery remain disabled.

**Protected Worker setup implemented locally:** sibling commit `aefec45` adds
`npm run operator -- --input <absolute-target-json>`, with explicit `--doctor`
and `--apply` modes and protected token/service-secret file inputs. The default
is a redacted offline plan: no credentials, network, writes or Wrangler execution.
Generated named environments preserve gateway/cache isolation and carry explicit
nonsecret ownership bindings. Doctor checks exact account/routing/settings and
the backend service-authentication differential; missing/drifted Workers and
server-mode authority never report ready. Apply checks reviewed remote identity,
rechecks after building, records one durable attempt and performs one atomic
code+secret deploy. No automatic retries, DNS takeover, account-subdomain
registration, paid upgrades, rollback or stale-lock deletion occur. Existing
workers.dev subdomains are supported; custom domains must already be attached
and dedicated. The operator never enables backend delivery.
The grouped local gate passed 96 operator tests, 133 workerd tests, typechecking,
and both source/generated-config dry builds without configuration warnings.
Windows native temp stays in short, private run directories; journal/deadline
and child closure ownership are retained. No live doctor/deployment was run.
Control-plane API behavior, live cache/provider flow, cloud plan eligibility and
cross-client enable/disable remain qualification gates, not implied by these
local results.

**Prepared-cover negotiation and clients implemented:** managed book metadata uses
actual numeric SourceItem IDs on a stable cover GET. Web/Mobile negotiate on that
ordinary authenticated request, so disabled/ineligible delivery returns bytes in
one request without a resolver probe. HEAD/304 never mint capabilities or open a
body. Original verified access-token epoch/expiry is retained; refresh/local
identities stay server-only. One shared media-flight owner bounds renewal and
permitted fallback, keeps the first revision/validator, and fences completed bodies
against account/runtime retirement. Direct-image renewal after switch-off and
missing-byte 304 repair remain on the exact server identity. Private/no-store WebP
bytes use bounded view-only leases, not persistent/native caches or raw-URL escape
paths; malformed/denied/changed content cannot use stale fallback.
Focused backend qualification passed 724 cases together across actual
SQLite/PostgreSQL and local/deterministic-S3 admission/transport where parametrized.
Shared transport/cache/hook regression coverage passed 172 cases in five files.
The full Web/Mobile fast gate passed (`pnpm test:ci`, 16 tasks). A stable-source,
real-backend Chromium journey passed: actual picker/import, decoded 320×480 Blob,
exactly one negotiated browser GET, and 64 GET/HEAD/conditional/access/withdrawal
probes against SQLite/local storage. A frozen Mac portable backend gate on
`91f07543f` passed 9,294 cases with 1,639 skips; that gate does not supply
PostgreSQL coverage. A separate frozen Ubuntu/PostgreSQL full gate on the same
commit passed 10,886 cases with 62 skips and no failures/errors. Its passing image
race cases do not independently explain the earlier intermittent publication
failure. This is not a live edge journey. Live CF, native and Electron
qualification remain open, not implied by these results.

**Bounded original-image slice implemented, combined qualification in progress:**
EPUB/Comic now project sparse, revision-bound image hints from their exact imported
maps and actual numeric SourceItem identity. Existing block paths/page identities
remain unchanged. Prepared EPUB projection builds a request-owned disk alias index
instead of hydrating the complete image map. JPEG/PNG/WebP images advertise the
new lane only when transferred and decoded bytes each fit 2 MiB; larger and other
valid images retain the original server asset path, not a failed-small-lane retry.
The stable authenticated original GET negotiates in one request. It preserves
exact bytes, live GET/HEAD/304 admission and the existing whole-image versus ZIP
Range policy, without the optional Comic optimizer or source hydration.

The separate Worker commit `9781180` adds whole-original and exact ZIP-member
profiles without changing the prepared-cover wire. Pinned pako 3.0.2 uses bounded
synchronous callbacks, strict EOF/input/output/CRC checks, task-boundary cancellation
and explicit codec cleanup under the existing four-fill owner. Whole originals
require SHA; archive ranges do not claim a whole-source hash. Original trailing
bytes are retained while prepared-cover RIFF validation remains strict. The stable
local gate passed 96 operator and 285 workerd tests, typechecking and both dry
builds. No deployment or live B2/Cloudflare acceptance is implied.

Shared transport binds advertised revision/variant identity, excludes negotiated
URLs from raw/native fallback, and separates original cache identity from covers
and optimized pages. Web/Mobile measurement and previews use the same owned
Blob/data-URI leases as visible images. Focused source checks passed: 476 grouped
backend authority/HTTP cases, 232 projection/prepared-reader cases, the full shared
suite (1,736 cases), Web DOM/unit and Mobile hook/native-component groups. The
complete `pnpm test:ci` gate passed all 16 tasks. A frozen focused Ubuntu gate with
exactly the original-image overlays passed 771 cases, including 203 PostgreSQL
cases, without failures or skips. Real Comic and Reading browser journeys now
pass. Reading checks exact PNG/JPEG bytes, decoded Blob reuse for preview, the
unadvertised 2.36 MiB PNG's raw route and 64 private HTTP/access/withdrawal probes;
HEAD/304/denials open no provider body. Its fixture now separates archive and
reader-relative paths and awaits the actual image responses, not unrelated global
API idleness. An earlier isolated PNG 503 reached the member-response owner but
its underlying cause is still unproven; passing later reads do not close that
runtime qualification gap. Bounded safe failure evidence is retained by the
fixture. Native/Electron and live enable/disable/revocation remain separate
release gates; this is not completion of chapter/PDF edge delivery.

**Chapter-core slice — implementation boundary:**

- Use one `packed-gzip-chapter-core-v1` representation over the existing exact
  chapter member. Keep `ReadingCoreResponse`, parser/learning identities and the
  file-backed large/server lane unchanged. Do not publish separate chapter copies.
- A separately prepared `epub-core-context-v1` contains the artifact/source-item
  identity, bounded article descriptors, the existing Python-projected TOC and
  resolved image aliases. Cache context by deployment/publication/item, exact
  directory/package identities and projection version, not account or signatures.
  Do not send this content in every authority response or port TOC resolution to
  JavaScript. Requested aliases, filename, selected chapter and sentence variant
  remain explicit output-varying admission inputs, not user overlays.
- Start qualification with the ordinary lane's 1 MiB summed decoded input bound,
  1 MiB selected compressed member, 256 KiB completed context, 4 MiB completed core,
  depth 32 and 32,768 JSON tokens. These limits select edge eligibility; oversized
  or valid unqualified values keep the full authorized server reader. Bound JSON
  structure before hydrating models. Distinguish valid lane refusal from corrupted
  bytes or mismatched identities, which must never invite fallback.
- Keep one chapter fill within the existing four-fill owner. Decode exactly one
  gzip member with bounded raw-inflate output, header/trailer integrity, complete
  input consumption and the recorded decoded SHA. Drain all codec/digest work
  before releasing ownership. Do not let concatenated-gzip convenience decoding
  consume the adjacent chapter or create a second warming chain.
- Negotiate on the existing admitted core request. Service-authenticated context
  reads re-admit and recheck after byte work; retain the exact post-work admission
  fence before completed chapter output. Personal state remains on Reading state.
  Completed-body validators describe actual serialized output, not a descriptor
  fingerprint. Cross-runtime JSON structural parity does not imply byte-identical
  serialization or interchangeable body hashes.
- The client keeps the existing content-cache identity and one-shot navigation
  owner. External requests omit backend credentials. Renewal and the single
  independently authorized server fallback cannot replay foreground intent or
  splice response bodies. Worker batching, live provider cost/CPU and cross-client
  qualification remain subsequent gates, not evidence supplied by codec/goldens.

**Chapter foundation checkpoint:** the pure Python bundle and TOC owners now
serve both ordinary reads and bounded context projection. Eleven frozen ordinary
core goldens cover aliases, null/default metadata, sentence slots, Unicode spans,
TOC policy and image precedence. Context preparation reads only directory/package,
uses the shared generated-byte cache, and drains cancellation before releasing
workspace charges. The corrected grouped local gate passes **203 tests**, with
**28 opt-in PostgreSQL skips**; initial failures were an invalid provider-lease
assertion during pure projection and a missing Windows-spawn guard in the ignored
runner, not repaired product behavior. Separate cache ownership tests pass **138**.
The sibling single-member gzip and pre-hydration JSON primitives are committed;
its full local gate passes **589 Worker / 96 operator tests**, typecheck and both
packaging dry runs. These prerequisite counts predate the connected slice below.
Live/cross-client acceptance remains open.

**Connected chapter-delivery checkpoint:** the existing core GET now negotiates a
separate strict chapter descriptor without exposing provider receipts or mixing
personal state. Service authority/context and the independently session-authorized
file-backed fallback bind canonical/requested IDs, revision and every output
control. The pinned fallback route may renew on opt-in, or serve normal JSON after
edge is disabled; its public binding is deployment-neutral, not an ETag. Context
hits and server preparation recheck account epoch/publication/maps after work.
Generated OpenAPI declarations are synchronized.

The frozen 17-module Ubuntu gate passes **1,273 tests with no failures or skips**,
including **197 PostgreSQL** parameter cases, from `54f9889ee` plus exactly eleven
backend/schema/test overlays. An earlier local large-fixture 503 was traced to its
256 MiB workspace allowance; using the product-default 4 GiB allowance for that
fixture preserves production limits and passes the real file-backed large path.
This is distinct from the unexplained earlier original-image browser 503 above.

Sibling commit `12a55f7` adds the pure projector and private `CompletedChapter`.
Eleven independent Python goldens match parsed core JSON. Context, provider range,
single-member gzip, preflight, projection and actual-body hashing share the
four-fill owner. Both initial and post-cache live authority checks precede public
GET/HEAD/304; Unicode MISS input uses bounded base64url rather than raw header JSON.
The final guarded gate passes **871 Worker / 98 operator tests**, typecheck and
both source/generated dry builds. Its first full attempt failed a new test's
ordinary-object versus null-prototype JSON assertion, not configuration semantics;
the corrected assertion preserves strict parsing and export validation. All 35
gate source hashes stayed unchanged; only maintained README documentation changed
afterward. Cloud cache/collapse/disconnect, real-provider CPU/cost and native/
cross-client delivery acceptance remain open.

Shared `chapterDelivery.ts` now connects Web/Mobile Reading and Sentence Study
without a second content cache. It strictly validates descriptors, pinned renewal
and independent fallback, hashes actual bounded edge bytes with platform crypto,
and leaves ordinary/large server JSON uncapped by edge limits. External requests
omit session credentials and refuse redirects. Mobile uses Expo streaming fetch
for protected negotiation too. One deadline owns bounded recovery and drains late
headers, body cancellation and native digest completion; client fetch capacity
remains charged until underlying work settles, including account retirement.

The complete credential-free `pnpm test:ci` gate passes **all 16 tasks with no
cache reuse**, with **5,049 source hashes unchanged** during verification. Its
repeated Podcast first-test timeout was isolated to cold lazy React Native
`TouchableOpacity`/Animated module loading; eager real-component initialization in
test-module setup preserves every interaction, assertion and deadline. The full
Mobile Jest suite then passes **888 tests**, followed by the complete gate. The
isolated-port Web bootstrap contract also passes **both tests** without touching
the existing development server. Failed runs and instrumentation evidence remain
retained. These automated gates do not establish actual browser/native cookie and
redirect enforcement, live cloud or cross-client behavior; those acceptance tasks
remain open.

#### Current implementation checklist

- [x] Define strict backend-owned versioned delivery plans and immutable chapter context. Resolve current permission/publication in short SQL phases; bound and compress context inside chapter tickets, with personal state excluded. Valid oversized optional profiles retain server delivery.
- [x] Issue and renew account/resource/revision-bound Ed25519 tickets through ordinary authenticated routes. Verify signature, scope and expiry locally for every edge request; remove service-authenticated authority/context callbacks and HMAC compatibility. Keep tickets and embedded exact presigned read grants out of logs, URLs and persistent client state.
- [x] Validate independent storage/delivery settings, canonical edge audience, deployment and public keys without network or database-model imports at startup. Defaults remain local/server. Route local/unqualified receipts and all audio to the server; admit only exact qualified B2/COS locations, never inferred or rewritten receipts.
- [x] Maintain the pinned setup/deploy and redacted doctor entrypoint. Validate account, route/audience, public verification keys and deployed version/configuration. Support workers.dev without mandatory custom DNS. Consume the protected CF API token without command-line/log disclosure; no backend probe/service secret, automatic purchase or unrelated-resource takeover.
- [x] Enable/disable through normal backend configuration recreation without file migration, re-upload or client rebuild. Server-mode rollback stops new tickets; existing grants expire within 300 seconds. Key/deployment retirement is the separate emergency-revocation boundary. Successful recreation and earlier rollback receipts are retained.
- [x] Implement the isolated Worker package, uncached public gateway and non-public internal cache entrypoints. Verify tickets before GET/HEAD/conditionals/cache access. Reject unknown plans, destinations and redirects; exact provider reads use `cache: "no-store"` with receipt/range/length checks.
- [x] Implement bounded packed-member decode and pure chapter projection with Python/JS parity goldens: complete chapter core, sentence/block anchors, alias/representation variants and oversized-unit routing. Cache completed successful content-only responses. Decode the revision-bound context embedded in the verified ticket on a miss; do not fetch it from the backend or port the full EPUB parser/provider into the Worker.
- [x] Implement qualified EPUB/CBZ/image-page EPUB member reads and standalone prepared-image delivery with complete decodable images, existing integrity/output bounds and variant identity. Cache completed images; unsupported-but-valid import forms use the server or prepared-object representation rather than disappear. RAR/CBR extraction remains at import, not the edge.
- [x] Implement correct PDF HEAD/Range/whole-response streaming with intrinsic known lengths where required (`FixedLengthStream` or an equivalently verified runtime contract), validators, single/suffix/open-ended/invalid ranges, `If-Range`/conditional semantics, bounded backpressure and final cleanup. No compulsory PDF disk copy, body fetch for HEAD, per-range SHA scheme or whole-file edge fill. Preserve backend-attested loading policy through metadata; streams do not generate it. Local implementation gates pass; real transport/runtime acceptance remains unchecked below.
- [x] Cache complete immutable content internally by deployment/revision/resource/representation, never credentials/signatures. Public output stays private/no-store; real MISS/HIT is verified. No cached permission, distributed lock or edge-driven prefetch loop is introduced. Forward-navigation read-ahead remains under the existing foreground owner.
- [x] Define bounded recovery categories: eligible transport/capacity failure versus expired ticket, denial, invalid range, integrity/response errors and cancellation. Only approved failures allow a fresh, independently authenticated server read; no raw provider messages, byte splicing or recursive retry.
- [ ] Qualify real PDF.js/native stream lifecycle before enabling CF PDF. Retain the existing unexplained post-payload terminal-event findings as open acceptance work. Separately observe upstream bytes/EOF, writer progress, downstream cancellation and client receipt; neither one `complete` boolean nor a nonblank canvas is sufficient. Tests must reject truncation, incorrect ranges/validators and mixed revisions without misclassifying an explained intentional HEAD cancellation.

**Focused evidence:** current backend issuance/renewal permission and local signature/expiry checks on hot-cache requests; ticket/origin isolation; changed revision/representation; unknown or retired keys fail closed; bounded revocation lag rather than a synchronous authority callback; cache expiry/eviction and canceled shared fills; exact Python/JS projection parity; image-member bounds; PDF range/conditional byte parity and known length; streams and owned work released on cancellation. Use committed synthetic fixtures, then separately authorized B2/CF checks. CF audio/native playback caching is not part of this phase.

#### Optional PDF block gate — keep off until independently qualified

- [ ] If implementing the measured optimization, cache complete bounded internal 200 blocks by immutable object/format/block identity and explicitly slice the client response. Do not split S3 files or treat arbitrary cached 206 responses as full blocks. Large/full requests remain bounded uncached streams.
- [ ] Choose block size and total fill-byte, memory, concurrency and post-disconnect budgets from matched cold/warm/early-exit workloads, not the prototype's 1 MiB/four-read defaults. Measure internal copy amplification as well as B2 savings; background fill reuse cannot become unbounded work after every client leaves.
- [ ] Resolve the PDF terminal-event/cancel-close qualification, prove exact conditional and end-of-file behavior, and run actual Web/Mobile/Desktop PDF journeys plus concurrent mixed workloads. Three successful warm samples are not production load or native acceptance.
- [ ] Record the enablement decision separately. If this gate is incomplete, ship qualified uncached CF PDF streaming with blocks disabled, or retain server PDF delivery if the baseline itself is not qualified. Do not delay the rest of storage or add audio caching to satisfy this optional optimization.

**Uncached PDF implementation checkpoint:** managed directories now advertise an
exact token-free revision hint. Stable backend GET/HEAD negotiation preserves
ordinary server bytes, no-body conditional behavior and independently admitted
fallback. `whole-pdf-v1` binds a bypass-only exact source; Worker commit `bf4b903`
uses one provider stream, initial/final live authority, `FixedLengthStream` and
admission retained through teardown. No PDF cache, whole-file hash/buffer or byte
splicing is introduced. The existing Worker deadline currently covers the whole
body (10 seconds default, 15 maximum); slow/large full responses are not qualified.

Shared `PdfDeliverySession` and both Web/native-hosted HTML entries retain fresh
backend authentication, credential-free edge Fetch, account/session cancellation,
exact Range/validator checks, and per-document finite renewal/fallback. Fallback
pins that document to the server; terminal or exposed-body errors do not restart.
The full Worker gate passed 946 tests plus 98 operator tests/typecheck/two dry
builds. The complete Web/Mobile fast gate passed all 17 tasks with no cache reuse;
Web build, asset-URL/lint and 122 ordinary browser cases also passed (32 dedicated
fixture-gated skips). Real PostgreSQL/local/deterministic-S3 PDF integration passed
within the frozen 556-test backend gate. A separate real local-backend Chromium
journey also passes: actual picker/import, nonblank first/second canvases, exact
Range bytes, retained page-two resume, other-account denial and withdrawal. All
14 provider streams drain; nine browser Range readers reach exact-length EOF,
and the two intentional full-response probes cancel before consuming bytes.
Chromium's request event still reports `ERR_ABORTED` even for those completed
range readers, so request-event status alone is not terminal-byte evidence. The
test observes native reader calls without replacing bodies and records both
signals independently. Initial observer/navigation assertion failures are
preserved; this does not explain the historical cloud terminal-event finding.
These results are not live CF/B2, native OS or Electron acceptance. Keep default
server delivery and the PDF-block gate unchanged until those journeys pass.

**Configured Tencent COS edge profile:** backend negotiation now accepts exact
configured regional COS receipts as well as B2. Worker `c33cce9` uses
`S3_ALLOWED_LOCATIONS` with exact virtual-hosted bucket/appid/region and managed
key-prefix admission; accelerated/internal/custom endpoints remain excluded.
All signature, receipt, byte-integrity and version checks are unchanged. The
four-module SQLite/PostgreSQL gate passes 397 cases (159 real PostgreSQL); the
Worker gate passes 998 cases plus 106 operator tests, typecheck and both dry
builds. A separate synthetic configured-COS experiment verifies signed GET,
Range and HEAD and deletes its one owned object. That does not yet prove
Cloudflare-to-COS reads. Live Cloudflare control-plane permissions now work, but
an actual disposable Worker confirms the current IP-literal authority origin is
refused (1003); a DNS hostname with publicly trusted HTTPS is required before
product deployment/doctor. Temporary probe Workers were removed. Backend server
mode remains the default; production content has not been cut over.

### Phase 6 — Database transcripts and remaining durable file domains

**Audiobook normalized substrate and managed runtime implemented; historical conversion pending:**
`0ac3d6e8b192` / Desktop 18 adds a deduplicated canonical-JSON document relation,
a nullable document link on the existing immutable chapter/source publication,
and account-selected publication pointers. Composite foreign keys preserve exact
book/track/source/language scope without granting access. Existing paths, IDs,
revisions and timestamps are retained; no file is parsed or selected for a user
by the schema migration. A populated normalized target cannot be structurally
downgraded by discarding its text or selections. The pure imported/provider
SRT/VTT/LRC codec is extracted without changing its parsing semantics; RSS keeps
its existing separate parser. SQL-only normalized publication and private-choice
primitives now cover exact duplicate convergence, fixed-default initialization,
retained choices and compare-and-set replacement on SQLite/PostgreSQL. They do not
grant access or hydrate text. Pure bundle projection retains provider parity;
per-cue native preparation can write digest-bound temporary canonical documents
without collecting every cue. SQL-to-file read transport now verifies bounded
UTF-8 slices in short sessions, with request-owned disk and drained cancellation;
this bounds application hydration, not native database TEXT processing. A
file-backed bundle projector now validates canonical cue spans and copies giant
text/dense cue sets without complete model or wire hydration, preserving ordinary
provider output. `1bd4e7f9c2a3` / Desktop 19 adds operation-owned SQL transport
parts; file publication uses bounded short-session writes and atomic database-side
assembly, without hydrating the whole document in Python. Exact replay, duplicate
convergence and cancellation cleanup are covered; database-native aggregation and
import concurrency still need qualification. Managed import build 2 now prepares
one original sidecar at a time and atomically binds normalized chapter publications
and fixed imported defaults with activation. M4B chapter publications share text;
account selections are neither inferred nor reset. Explicit reimport rebuilds an
older import contract while retaining package and unit identities. Both managed
bundle routes now use SQL-only admission/default selection and request-owned file
projection, retaining private progress and choices. Exact membership, unit,
publication and choice are rechecked before headers; disconnect/cancellation and
maximum-directory/dense-cue/giant-text tests cover both SQL and storage adapters.
Status reads no subtitle files. Catalog/book/track readiness now projects exact
account selections or fixed imported defaults in batched metadata-only SQL, with
active publication/unit/source binding and no changes to shared import flags.
The App-owned managed ASR path now reuses existing
bounded jobs/leases, acquires one verified recording workspace, retains native work
through cancellation, and normalizes into SQL without generated SRT authority.
Item-first final fencing rechecks membership/source/lease/selection; normalized
chapter publication, account choice and job completion are atomic. Physical work
owned by another account/chapter returns retryable busy without private job data.
Startup now retires interrupted managed/RSS ASR jobs and exact attributable SQL
transport parts before publishers resume. Bounded keyset phases never hydrate text
or delete complete documents/publications/private choices. Legacy/unknown owners
are preserved, cancellation drains whole SQL phases, and recovery failures keep
new ASR admission closed. It runs only after the previous App and domain publishers
stopped, not as a periodic/distributed lease or automatic retry queue. Explicit
historical conversion and real-client/provider load qualification remain acceptance
gates. Explicit source-bound selection now uses metadata-only keyset listing and
the existing private compare-and-set primitive, with a required source revision
and previous selection. It never chooses on list reads, publishes client text,
starts ASR or changes another account. The recovery/ASR/normalized-publication/App
regression gate passes 309 tests, including 113 real PostgreSQL cases, with no
skipped or deselected cases and unchanged frozen sources. The selection API's
11-module qualification passes 386 tests, including 160 real PostgreSQL cases,
with four expected SQLite-only lock-test skips. Explicit Web/Mobile pickers share
an ephemeral account/runtime-fenced owner, fresh conflict recovery and text-only
refresh; no choice lists are fetched at startup or persisted. These gates do not
establish live-provider, native runtime or historical-conversion qualification.

`2ce5f8a0d3b4` / Desktop 20 adds generated-text evidence for exact verified audio
bytes, whole-recording coverage, language and generation profile. SQL-only append
and lookup never hydrate text, select for an account, or infer evidence from imported
or historical publications. SQLite/PostgreSQL tests cover incompatible inputs,
concurrent replay, retained account choices, migration/reopen/failure invariants and
guarded downgrade. Managed ASR now appends evidence under its publication fence and
reuses it only for explicit compatible non-forced requests. Reuse performs no audio
or workspace I/O, preserves distinct edition/chapter identities, and never replaces
another account's choice. Forced regeneration runs the engine. Server-owned local
engines expose versioned compatibility fingerprints; unknown or user-overridden
providers opt out. The current request-language policy remains automatic (`und`),
not the UI locale or an inferred new language-selection API. Native engine memory
and real-provider qualification remain open.

The managed Audiobook Web workflow now has a real-process/browser gate at
`tests/e2e/test_managed_audiobook_browser.py`: independent account uploads converge
on the same book, actual chapter-two audio plays, own transcription becomes ready
without reopening or restarting playback, and Intensive Listening loads matching
text. One account can explicitly select another compatible publication and switch
back while its real detached audio element/source/playing state/cursor remain
uninterrupted; the other account's choice stays unchanged. Withdrawal rejects a
still-unexpired conditional HEAD capability, and explicit reimport restores each
account's own selection. The fixture
uses production auth/runtime/SQL/media with a controlled ASR engine, not mocked API
or media responses. Upload-batch shelf refresh and selected-track/status refresh
are wired for Web and shared Mobile logic. This does not qualify a live provider,
S3 route performance, native Mobile/Desktop, historical/RSS conversion or migration;
those gates remain open despite the passing backend and frontend suites.

**RSS normalized runtime cutover implemented:** new App-owned RSS generation uses
validated URL inputs or admitted temporary files, the shared limiter/jobs/heartbeat,
and exact canonical documents rather than permanent SRT. Current membership/source
is re-admitted after slow work; final item/unit/subscription-incarnation/job locks
and selection CAS fence publication. Explicit non-forced requests may reuse an
exact chapter/revision/language publication; ordinary reads never select the
latest shared result or infer verified audio equality from RSS metadata. Force
changes only the requester, preserving another account's choice and any prior
valid choice on failure. Shelf readiness projects distinct item IDs rather than
hydrating every chapter; shared path/status flags are not personal authority.
Historical path/revision evidence is retained even across feed refresh for later
explicit conversion. Transcript GET validates and streams a request-owned spool
with a final admission check and drained send/disconnect cleanup. Public schema
now preserves the same empty and finite unusual cues as the canonical format.
Focused Windows checks pass (116 passed, 60 opt-in PostgreSQL skips). A separate
frozen 17-module gate passes 433 tests, including 132 real PostgreSQL cases, with
zero skips and six existing external-marked legacy fixture exclusions. Source,
overlay, runtime and cleanup checks pass; an auxiliary evidence script's incorrect
parametrization assumption is retained as a failed diagnostic, with those six
exclusions manually reconciled rather than retrying tests. Selection UI/API uses
the shared explicit picker described above. Historical conversion and real
client/provider acceptance remain open; no live ASR/provider result is claimed.

**Managed avatar server path implemented; cutover qualification remains open:**
`3df6a9b1e4c5` / Desktop 21 adds a nullable typed object link without changing
legacy keys, account metadata or timestamps. New uploads normalize in owned
bounded workers and atomically publish the account link/liveness reference.
Equal bytes converge without sharing keys or permission; failed/canceled work
preserves the previous picture. Authenticated GET/HEAD/304 recheck the current
account and key, use private/no-store transport, and never fall back to the old
public directory. Startup retires only exact interrupted request-operation holds.
The focused SQLite/PostgreSQL × local/fake-S3 suite covers schema preservation,
normalization, replacement, races, cancellation and HTTP denial. Web now uses
authenticated, bounded, revocable Blob images; Mobile uses admission-fenced bearer
images without persistent caching. Both picker flows retire late account work.
The real local-browser journey verifies upload/replacement, decoded 512-square
images, matching private HTTP bytes, saved-account switching/logout and old/foreign
GET/HEAD/conditional denial. The complete frontend fast gate also passed.
`scripts/migrate_user_avatars.py` now supplies dry-run-first offline relocation:
verified original WebP bytes, fingerprint-bound source/target/owner inventory,
independent account activation and retained originals. Nonterminal receipt recovery
never repeats PUT; a terminal failed attempt needs an explicitly chosen new UUID
and separately reviewed inventory, never an implicit retry or journal reset.
Focused SQLite/PostgreSQL × local/deterministic-S3 qualification covers migration,
private domain ownership and real HTTP routes. Native/Electron, live-provider and
restored-production-backup qualification remain required before a complete cutover.

- [ ] Replace audiobook generated-SRT/path authority with immutable normalized database publications. Retain domain jobs/leases, language, source evidence, and transcript revision; keep text out of shelf/list queries.
- [ ] Normalize retained imported subtitle originals into application transcripts without changing their selected semantics/timings. Create exports on demand; do not keep a second generated-file source of truth.
- [ ] Keep Podcast shared episode publication and revision behavior. Do not turn Podcast jobs or personal study data into globally visible records.
- [ ] Support compatible transcript reuse for server-verified uploaded audio, language, and track/range coverage; keep a user's selected transcript stable when another account regenerates. Do not claim exact-byte identity for unchanged publisher URLs or RSS metadata.
- [ ] Move normalized avatar bytes behind the managed-file boundary and current user ownership. Handle replacement cleanup and account-switch/login presentation without retaining public random-key access as an unnoticed bypass.
- [ ] Move Podcast review clip assets behind the same byte lifecycle while retaining clip validation, owner-scoped logical records, exact upload evidence, and independent review semantics. The schema prerequisite (`4ea7b0c2f5d6` / Desktop 22), bounded native preparation, App-owned publication/recovery and private server GET/HEAD/304/Range paths are implemented. Owner/source-before-canonical reuse and independent Asset retention preserve existing semantics; known legacy records fail closed pending explicit byte conversion. Focused SQLite/PostgreSQL × local/deterministic-S3 and actual native HTTP tests pass. A real Chromium journey verifies browser cutting/upload from an account-scoped offline fixture, byte-identical canonical M4A preservation, private Range playback and first-review scheduling across reload; it does not qualify download UI. Explicit retained-byte conversion now uses `scripts/migrate_podcast_review_assets.py`: fingerprint-bound offline inventory, unchanged original audio and Asset/history metadata, atomic typed references, nonterminal receipt replay and deliberately new attempts for terminal failures. The combined native/SQLite/PostgreSQL × local/deterministic-S3 gate passes. Native/Desktop, restored-production-backup and live-provider/release qualification remain completion gates.
- [ ] Move generated image bytes out of `GeneratedImage.image_data` into stored-object references, preserving generation/cache behavior and authorized access. The schema (`5fb8c1d3a6e7` / Desktop 23) preserves historical rows/bytes and permits exactly one inline/link representation; populated links block downgrade. The App-owned managed writer, native exact-byte validation, bounded shared generation and authenticated GET/HEAD/304/Range reader are connected. Global word/context cache semantics remain shared across active authenticated accounts, not private library membership. Disabled generation keeps existing managed content available; known inline or incomplete rows fail closed. Web uses bounded authenticated Blob presentation; Mobile uses admission-fenced bearer images without persistent caching, and shared lookup changes retire stale attempts. Explicit `scripts/migrate_generated_images.py` conversion binds the reviewed offline inventory, stages bounded SQL BLOB chunks and rechecks complete metadata/chunk hashes under the activation lock. It preserves IDs, metadata and bytes, supports nonterminal receipt replay and requires a deliberately new reviewed attempt after terminal failure. The complete frontend fast gate and grouped native/SQLite/PostgreSQL × local/deterministic-S3 checks pass; a preceding intermittent concurrent-generation failure remains under diagnosis rather than being claimed fixed. The real local-browser journey now covers Books upload/chapter selection, actual lookup SSE and visualization, exact protected Blob bytes, close/reopen retirement, shared-account reuse and revoked/anonymous conditional denial, with only external image/LLM seams controlled. Native/Electron, live-provider and restored-production-backup acceptance remain completion gates.
- [ ] Keep plain text, OCR results, wordbooks, OPML records, live TTS/CC, external publisher audio, and device-owned downloads outside the new blob-persistence scope.

**Focused evidence:** imported and generated subtitles, compatible/incompatible reuse, concurrent generation, old revision retained during forced work, non-empty transcript/image migration, avatar replacement and denial, review audio Range reads, and feature flags that do not destroy existing stored content.

### Phase 7 — Targeted scheduling, removal, and cleanup

**Managed targeted rebuild runtime implemented:** all four native activation
owners record an independent version-policy digest; converted EPUBs also record
the converter version. Bounded SQL-only candidate discovery selects active,
included publications whose recorded policy is stale, without scanning paths or
hydrating units. Unrecorded historical policies are not automatic rebuild work.
The App owns one active rebuild and at most three scope owners. Item-locked claims
record exact input/target/operation evidence; unchanged failures are suppressed
across Refresh/restart, and explicit retries require one operator-selected item.
Managed receipt preparation retains originals, converted render identity and
Audiobook order/clipping/private choices. Final activation rechecks live inclusion,
publication, source and policy in the existing atomic domain transaction; old
content remains active on refusal, cancellation or rollback. Startup releases only
exact interrupted rebuild holds, after the previous App has stopped.

Startup/hourly/Refresh and the rebuild CLI now use this owner, not inventory or
shallow filesystem scans. Read-path corruption never schedules a parser job.
Account status filters in SQL and exposes no global work counts. Coordinator and
native ownership drain before storage closes. RSS/feed refresh remains separate.
The corrected 25-module Linux/local/deterministic-S3 gate passed 715 tests,
including all 174 real-PostgreSQL cases (two expected SQLite row-lock skips).
It includes native receipt-only rebuilds and the actual Refresh HTTP route; the
Windows route/runtime group separately passed 345 tests. The initial gate exposed
a PostgreSQL bound-JSON GROUP BY mismatch; the fixed shared expression and both
retained-source checksum regressions are qualified without discarding that failure.
Historical library conversion and live provider crash behavior remain separate
gates; this cutover does not discover/migrate unrecorded operator folders.

**Received-upload startup recovery connected:** before opening upload admission,
`ContentRuntime.recover()` releases abandoned known upload-component holds,
keyset-pages pending/failed byte journals, and only then resumes durable domain
jobs. Current resumable generations remain protected; unknown/operator keys are
untouched. Exact receipt recovery never repeats PUT or reactivates a failed
operation. Row-local malformed/provider failures do not stop later records;
database-wide failures fail admission closed. Recovery excludes live publishers,
and cancellation/shutdown drain owned SQL/provider work. A separate immediate
then hourly collection pass uses the existing exact-reference protections with a
32-object bound. SQLite/PostgreSQL × local/deterministic-S3 focused qualification
passed (310 passed, four malformed-value cases SQLite-only). A real local process
crash after EPUB PUT/before receipt commit recovered the same accepted asset to
Ready without another PUT. This does not qualify live S3 crashes, crashed-workspace
reclamation, other domain job recovery, parser scheduling, or the migration/release
gates below.

**Fair collection connected:** the same App-owned collector now walks a bounded
`(retire_after, id)` keyset sweep rather than repeatedly selecting the oldest
cohort. Frozen sweep eligibility prevents newly due objects from postponing old
failures indefinitely. Leases, references, malformed/missing exact receipts and
provider failures consume a candidate slot and advance progress; reaching the end
wraps for a later retry without exceeding the per-call candidate bound. Cursor
state is private and disposable, not an access grant or deletion claim. Existing
locked rechecks, 30-day policy, exact receipts, SQL-free provider waits and drained
cancellation remain authoritative. SQL/driver failures propagate and retain the
failed candidate for the next call; no bucket scan or upload retry is added.

**Exact disposable scratch recovery connected:** create-only versioned sibling
markers retain OS locks through actual work/teardown. Bounded startup preflight
reclaims only known unexposed or proven-drained sessions; unmarked, malformed,
linked, special, unknown and native-exposed crash residue remains untouched.
Exposure guards are durable before lending a path, because an unlocked API marker
does not prove its native descendants died. Windows handles share deletion so a
losing cleaner's open handle cannot race normal marker retirement; nonblocking
locks and exact identity checks remain mandatory. Real Windows/Linux process
crash, concurrent cleaner and cancellation tests pass. This is deliberately not
a general directory sweep, periodic fairness claim or permission to delete
native-exposed residue without separate operator evidence.

- [x] Replace startup/hourly filesystem inventory scans in both modes with narrow DB eligibility checks and the existing bounded task/worker ownership.
- [x] Trigger accepted imports directly. Automatically schedule affected content when recorded parser/converter/index fingerprints require a rebuild. Do not key eligibility to local path/mtime or cache presence.
- [x] Keep the current valid publication while rebuilding; reuse compatible shared content work rather than rebuild once per account. Persist failed input/build/policy fingerprints and require explicit retry or a relevant change before trying them again.
- [ ] Retire native sidecar backfill as a remote serving requirement after the clean-cut packed-format conversion. Cache loss must not rehydrate every artifact. Required member maps are published before activation and repaired explicitly outside requests; purely optional local/build acceleration does not determine inventory or normal read eligibility.
- [x] Keep RSS/feed refresh separate. Rework library Refresh and rebuild tools so refresh does not perform implicit import or unnecessary reparsing.
- [x] Implement owner-entry removal and exact-content revival without deleting notes/progress/review history. Content-dependent reads/review links must report missing access honestly; do not erase history to hide broken links.
- [x] Implement last-reference retirement with a 30-day deadline. Include all domain references and active publications, not just upload claims; retirement must stop when content is legitimately reattached before deletion wins.
- [x] Persist cleanup intent, serialize deletion versus new references, and preserve exact receipts until deletion is confirmed. Sweep only owned tracked objects. Cache eviction and durable object deletion must have different code paths.
- [ ] Reconcile interrupted operations at startup without automatically resurrecting explicitly failed uploads. Bound maintenance work and provider pressure; no new external queue infrastructure.

**Focused evidence:** unchanged hourly pass makes zero semantic parses; restart/cold cache does not deactivate books; one outdated publication yields one compatible rebuild; failures do not loop; reference/deletion races; 30-day boundaries; retained historical metadata with expired byte references; provider deletion failure followed by safe reconciliation; one malformed record does not block startup.

### Phase 8 — Cross-client imports, visibility, removal, and feedback

**Explicit Comic intake connected in clients:** the existing API adapters and
sequential shared queue accept Comic CBZ/CBR/ZIP/RAR/EPUB sessions, preserving
`input_kind="file"`, reselect destination, committed-offset resume and
finalizing-only polling. `useContentUploadSelection` owns generic EPUB/ZIP
ambiguity; no unresolved batch submits before confirmation, and later selections
cannot implicitly confirm it. Web/Desktop and Mobile shelf Add actions supply
Reading/Comic/Audiobook intent. Drafts, native/browser picker results and batch
notifications are fenced across account/runtime retirement. Comic catalog and
progress previews refresh on own-account completion. All 15 locales and real
Light/Dark chooser/paused-Comic Storybook surfaces are authored. The complete
Web/Mobile fast gate passed (16 tasks), and the Web Storybook build/native story
registry check passed. A real App/browser journey now covers generic ZIP/EPUB
confirmation, explicit Comic-shelf intake, automatic shelf refresh, both decoded
image pages, independent identical-byte ownership and conditional/HEAD withdrawal
while the other account remains readable. Its initial failure exposed a managed
progress path still consulting the scanned library; progress now uses SQL-only
unit/publication/receipt admission, with final locked rechecks before writes.
The new progress matrix passed 84 SQLite/PostgreSQL × local/fake-S3 cases without
provider/file work. Native-host component tests do not prove OS picker/gesture
behavior or Electron/runtime/provider acceptance. Native client journeys and the
remaining transport gates below are still separate work.

**Account-only removal UI connected:** one shared admission-bound confirmation
owner serves Web and Mobile Books details, Comic cards and backend-member
Audiobook actions. It captures exact catalog identity, coalesces pending presses,
retains safe retry feedback and retires account/runtime/unmount callbacks. Cancel
sends no mutation; existing mutation routing refreshes only the admitted account.
Authored copy in all 15 locales names retained notes/progress/review history and
excludes other accounts/device downloads. Plain text, RSS unsubscribe and
unrelated Desktop-local/download-only recordings retain their separate commands.
Books detail retirement is selection-owned even if catalog invalidation removes
the row before the mutation callback. Real production Light/Dark confirmation,
busy and retry stories exist on both platforms. The complete Web/Mobile fast gate
and Storybook build/registry check pass; 12 Web Light/Dark desktop/narrow story
states also pass semantic/layout checks. Real App/browser workflows cover Reading,
Comic and Audiobook confirmation/cancel, automatic shelf withdrawal and explicit
reimport with retained identities/progress or transcript choice. Comic catalog
history now requires exact indexed membership before hydration: retained progress
cannot recreate a removed item as a missing-file card. An active entry with
unavailable indexed content still retains its honest missing-file card. The
focused SQLite/PostgreSQL catalog/membership matrix passes. Native/Electron
journeys and live-provider qualification remain open; component/browser evidence
must not be presented as those runtime results. Complete backend qualification
remains separate from these focused gates.

- [ ] Change backend Pydantic schemas first; generate API types before client code uses new kinds/entry/publication fields.
- [x] Extend the shared upload queue, Web/Desktop picker/drop flow, and Mobile picker for comics and explicit ambiguous-format destination. Keep account retirement, sequential transfer, progress, cancel/reselect/resume semantics, and the existing supported-platform limitations.
- [ ] Keep file reception, validation, parsing, publication, Ready, and terminal failure honest in the UI. S3 failure should offer a new upload, not an invisible long-lived retry task.
- [x] Add owner-entry removal with wording that names retained learning records. Remove admin-global deletion assumptions from ordinary library actions.
- [ ] Update protected avatar/resource handling, centralized Web `mediaUrl.ts`, shared cache descriptors, native/desktop media adapters, and any approved download-route guards. Do not add raw bucket URLs or persist bearer capabilities.
- [ ] Integrate one account-aware, provider-neutral transport owner for backend-selected content-core/media routes, using backend-issued opaque resource/revision capabilities and an admitted delivery origin. Do not branch on a public CF flag, expose provider settings, or hard-code the Worker hostname into a client build. Keep refresh/login and ordinary APIs on the backend; do not widen generic auth transport to arbitrary origins. Local receipts, ineligible representations and every managed audio request route to the server even when CF is enabled. Local-Only never depends on a public Worker.
- [ ] Implement at most one independently authorized server fallback for the design's allowlisted edge failures. Distinguish expired capability renewal, denial/withdrawal, integrity/invalid-response errors, invalid ranges, cancellation and transport failure. Preserve revision, Range and validators. A partly consumed response needs consumer-owned restart/resume, not byte splicing or an unbounded retry loop.
- [ ] Preserve actual chapter-core response parity and compose personal overlays separately. Respect edge browser `private, no-store` in rebuildable caches and native images; keep explicit download/offline admission separate. Cache/resource identity stays token-free across URL renewal, account switching and CF enable/disable.
- [ ] Qualify CORS origin/header exposure and bounded preflight caching without caching permission. Test first interactive canvas separately from raster preview and full app startup on Web, native PDF and Desktop. CF must preserve real PDF load policies, not fabricate eligibility or replace renderer optimizations.
- [ ] Preserve device download/offline admission rules independently of backend storage. An existing device download is not a reason to authorize a new server request.
- [x] Align existing Web/Mobile content-only prefetch with the selected forward-navigation-only policy, rather than add independent eager client/server chains. Distinguish actual foreground next-chapter navigation from first opens, resumes, backward/non-consecutive jumps, and speculative requests. Carry that intent through the existing reading/prefetch flow; do not infer it from global cache state or GET ordering across users. Intent is a hint, never authorization or permission to exceed backend limits. Share in-flight reads and never recursively expand the window from a prefetch. Retire speculation on focus/account/revision changes and cancellation without disrupting another foreground consumer. Preserve zero learning/progress mutations from speculative work. Qualify the initial three-member/128 KiB candidate and final memory/concurrency budgets on the actual client/backend path.
- [ ] Update shared view-model logic, localization catalogs, and actual production Storybook presentations for newly changed flows. Do not add a second per-platform upload business implementation.

**Focused evidence:** two real accounts, imports/removal/reimport on each client, Comic first page/OCR, EPUB text/images, PDF Range reads, audiobook long/background playback, protected avatars and review clips, offline retained downloads, and account A -> B -> A retirement. Repeat eligible reads with CF on/off, cold/warm edge state, forced retryable edge failure, denied renewal, hot-cache ticket expiry and emergency key retirement. Confirm managed audio never contacts CF, denied/cancelled requests never fallback, and unsupported units do not become unreadable. Test the actual renderer/native/Electron boundaries, not only API mocks.

### Phase 9 — Migration tooling and release qualification

**Restored-backup schema admission:** the observed `d1a4b7c9e203` database has
an older asset-backed transcript schema than a fresh database built from the
same revision's current source. The complete restored-backup upgrade exposed
this at `0ac3d6e8b192`; isolated synthetic source-only fixtures had not represented
that historical shape. The unreleased normalized conversion now recognizes the
known empty legacy table, locks/proves emptiness, and changes only its schema.
It retains audio-asset/source evidence, rejects populated or hybrid history before
DDL, and never substitutes an audio-byte hash for publisher-source identity.
See [the migration boundary](../playbooks/database-management.md#historical-rss-audiobook-schema).
The five-module SQLite/PostgreSQL qualification passes all 25 cases, including
nonempty-history refusal and transactional rollback. The complete 14-revision
upgrade from the current verified backup to `5fb8c1d3a6e7` also passes: every
original persisted row/value and sequence is preserved, the only retired columns
belong to the proven-empty historical table, expected private-entry conversion
matches, and a second backup restore reproduces the baseline. Instrumentation
views are not persisted-row invariants. No production schema, service, or content
was changed; backup creation disabled retention deletion for that invocation.
This is schema/recovery evidence, not ownership adoption, coordinated file
relocation, cross-client acceptance, or production rollout.

**Current-backup file rehearsal (partial):** the isolated restore contains two
active accounts; explicit operator adoption targets account 1 only. Baseline
comparisons cover 82 persisted tables, 147,260 rows and 68 original sequences.
One retained EPUB and one PDF have completed actual CLI dry-run, apply, exact
replay, private HTTP reads with copied legacy inputs unavailable, and fenced
rollback. A separate avatar conversion preserved the exact 46,748-byte original
and account fields, with owner GET/HEAD/304/206, other-account/anonymous denial,
no-op repeat, and no checked-out SQL connection at file open.

Four retained Comics have also completed that CLI/read/replay/rollback sequence:
477 page references and 12 independent old-reader samples, 136 real-JWT ASGI
requests across 12 read runs, exact original bytes and no archive reads after
activation. Display optimization was disabled. The ordinary in-memory Comic path
has no ETag: conditional requests correctly returned 200, not an invented 304.
The fifth Comic remains unqualified. A format listing alone did not establish
RAR decoding; the rehearsal uses the already-pinned release 7zz binary proven
against actual compressed input, not the distro binary lacking a RAR decoder.

The additional 71-item available Reading cohort is complete (47 EPUB/24 PDF).
The continuation independently reconciled 28 earlier complete results, then
qualified the remaining 43 without reexecuting them. An offline 6 GiB logical
SQL-snapshot allowance is explicitly separate from unchanged 64 MiB HTTP/32 MiB
retained-cache limits; it is not a runtime-limit increase or measured RSS. Item 29
exposed a real bundle admission failure: required state and the fixed 16 MiB
article projection exceeded shared RAM when overlapped. Private-decoration
encoding now retires the account models before article projection. The corrected
cohort passed CLI dry-run/apply/exact replay/rollback, sampled first/middle/last
EPUB-unit HTTP, PDF checks, unchanged old rows/sequences and ownership cleanup.
This is sampled HTTP coverage, not exhaustive projection or native acceptance.
The focused fix gate passed 173 with 148 opt-in PostgreSQL skips. A subsequent
complete backend run finished normally: 11,097 passed, nine failed and 2,244
skipped; it was not green. The stale scalar/discriminator fixtures and leaked
CLI logging state now pass their 149-case grouped check. Windows sidecar repair
was separately diagnosed with a live editor holding task files; unchanged code
passes all five repair states outside the watched checkout. The final complete
backend gate at `f3255407b` now passes: **11,121 passed, 2,248 skipped, zero
failures/errors**, with all 1,355 App/test source hashes unchanged. Skips remain
explicit: PostgreSQL/configuration/interleaving, optional fixtures/dependencies,
platform-specific and opt-in dictionary-performance cases. This is the full
backend fast gate, not live-provider, native-client or PostgreSQL acceptance.

Another 50 inventoried production inputs (602,133,466 exact bytes) were copied
and hash-verified. Five more EPUBs and all 21 remaining PDFs have completed the
same CLI/read/replay/rollback checks, bringing available Reading qualification
to 99/123. The PDF-only continuation independently reconciled prior successes
and held the other 24 EPUBs open rather than silently skipping them. Its 84 CLI
operations and 189 ASGI requests passed with old rows/sequences and both accounts
preserved. One held EPUB exposed a genuinely absent historical image declaration:
all 20 present images qualify, the missing declaration is neither a selected cover
nor referenced by any of its 16 canonical articles, and its old asset reader also
returns unavailable. Retained-only preparation now preserves that unavailability
without changing canonical content or surviving aliases; fresh imports and actual
corruption remain strict. The six-module local regression gate passes 160 cases,
with 42 explicit opt-in PostgreSQL skips. The corrected rehearsal completed ten
more EPUBs, including the previously refused book, bringing available Reading
qualification to 109/123. A later post-replay invariant query lost its disposable PostgreSQL
connection (SQLSTATE 08003); that item's replay command itself succeeded, but its
snapshot/rollback and thirteen unattempted books are not claimed complete. Inputs,
source hashes and owned-resource cleanup passed. No production data or failed
journal was changed.

Both retained Audiobooks have now completed actual CLI dry-run/apply/exact replay/
rollback and real-JWT loopback HTTP: all 88 frozen logical tracks through both
bundle APIs, 282 requests, two complete recording hashes (806,064,946 bytes), six
ranges, metadata-only HEAD/304 and private-account denial. Anonymous media reads
correctly return 404 without opening a file. Original IDs/order/titles/clips and
all baseline rows/sequences are preserved; copied inputs were unavailable during
HTTP and restored afterward. All file work observed zero SQL checkouts and all
owned streams/workspaces/listeners/PostgreSQL resources drained. These retained
recordings have no subtitles; this is not evidence for nonempty transcript
conversion or native codec playback.

These are PostgreSQL/local-storage and ASGI/loopback checks, not native playback,
browser/cross-client or live-provider acceptance. Missing historical EPUB
canonicals and other unqualified inputs still block full cutover; do not silently
reparse or discard their learning identity. This backup's historical generated-
image, review-audio and prepared-transcript tables are empty, so it cannot prove
nonempty conversion for those domains. No production schema/runtime/file cutover
or source reclamation has been performed.

**Fresh-backup/S3 continuation:** the later verified backup contains 82 original
persisted tables, 147,272 rows and 68 original sequences. The full 14-revision
schema upgrade and independent restore preserve them. A verified input plan now
covers 269 readable books: 217 EPUB-family, 46 PDF, four Comic and two Audiobook,
plus the existing avatar. It binds 1,181 copied/prepared inputs (4,504,239,449 bytes),
including 68 selected covers. This is an input inventory, not 269 completed S3
migrations. Thirty-six already-failed protected AZW3 originals and their selected
covers remain preserved, not bypassed or claimed readable; three inactive records
still lack source inputs. Dictionaries remain explicitly excluded.

All 140 missing indexed EPUB canonicals have genuine, hash-verified preparations;
138 have exact logical-unit signatures. The remaining two have only independently
proven selector-context changes, not new source IDs or sentence spans. Their
one-time manifest-bound rehearsal on the configured real S3 provider now passes:
16 objects/36,124,123 bytes, two active publications, 28 real-JWT ASGI requests,
actual core/cover bytes, conditional/private denial, and exact-operation replay.
All 92 active unit identities and 176 inactive historical units survive; exactly
36 cursor locators change only their proven selector context, with no timestamp,
href, anchor or learning-row changes. All other original rows and sequences match,
and independent backup recovery succeeds. All 16 exact owned S3 objects and the
disposable database were removed. Normal runtime same-version admission remains
strict; there is no self-alias, generic remapping or compatibility switch. This
limited real-provider gate does not establish whole-inventory or cross-client
acceptance, and production has not been cut over.

Runtime 2.1.9 adds explicit `update --keep-maintenance` and locked `resume` so
schema deployment cannot reopen ingress in the middle of a content cutover.
The grouped Linux lifecycle/installer contracts pass all 31 cases with unchanged
inputs. This is fake-Docker contract coverage, not a production rollout; stopping
background writers and proving data continuity remain operator responsibilities.

The final backend fast gate at `e64314418` passes **11,147 tests**, with 2,252
explicit skips and all 1,356 source hashes unchanged. The offline two-book
rehearsal used a separate measured 256 MiB metadata allowance (121,803,936-byte
peak logical charge); HTTP retains its unchanged 64 MiB total/32 MiB cache bounds.
Earlier failed rehearsal receipts remain evidence: inactive rows were mistakenly
counted as current units, offline snapshots were initially charged to the HTTP
budget, and two independent-oracle assumptions incorrectly rejected unchanged
empty units/counts. These were operator-check corrections, not relaxed runtime
content, corruption or learning-continuity rules.

**Selected standalone Reading covers:** retained EPUB/PDF inventories now accept
an explicit fingerprinted `cover` input. Exact JPEG/PNG/WebP bytes publish once
with `cover-source` provenance and `cover` display aliases; optional derivatives
are separate resources. Receipt-only rebuilds retain that selected original
rather than replacing it with an embedded image or PDF page raster. The grouped
Windows check passed 306 cases with 160 explicit opt-in PostgreSQL skips. The
five-module Linux matrix passed 215 cases, including 92 real-PostgreSQL cases,
with no skips; the new exact-byte migration/read/rebuild/rollback checks passed
all eight local/deterministic-S3 cases. This closes the implementation gap, not
the production sidecar inventory or live cutover.

**Fresh all-file rehearsal:** a newer verified backup preserves 82 tables,
147,272 rows and all original sequences through the full schema interval and
recovery. A real configured-S3 retained-EPUB apply/replay/read/rollback rehearsal
also passed with actual account JWTs, source inputs unavailable during reads,
and exact cleanup of its four owned objects. This is product-route ASGI evidence,
not browser/native or Cloudflare acceptance. Of 63 genuinely rebuilt missing
canonicals, 61 have exact persisted unit identities; two retain sentence/span
counts but differ in fragment selectors and remain unqualified. A new hash alone
is not permission to rewrite learning identities. Production schema/runtime and
files remain unchanged; dictionary resources remain excluded.

**Exact retained-EPUB preparation prerequisite:** `reading/epub_relocation.py`
reuses the existing candidate/publisher formats. It verifies and repacks the exact
retained canonical envelope, including rich documents and old build/schema/unit
identity, without parsing/converting the render or re-projecting SQL index rows.
Approved detached entries retain their values/order and must bind exact canonical
source IDs/member ordinals. The original canonical package supplies TOC/resource
metadata; fresh intake and relocation share image/cover preparation. Package
metadata is bounded before hydration, chapter bodies remain streamed, and both
input fingerprints are rechecked. Only a newly created partial candidate may be
removed. Existing publication primitives can activate these physical references
without index replacement; operator inventory, journal, resume/rollback and
inactive-row policy belong to the separate command below, not this preparation
function. The seven-module Linux qualification
passed 156 cases, including all 48 PostgreSQL cases; two existing SQLite-only
lock-interleaving skips were matched to passing PostgreSQL counterparts. Tests
cover retained old versions, full-envelope/core/image parity, source-independent
HTTP reads, unchanged index/learning rows and transaction rollback with both
byte adapters. The 8 MiB package-hydration ceiling remains an explicit worker
capacity boundary, not proof that every historical metadata shape can migrate.

**Retained-EPUB operator slice:** `scripts/migrate_retained_books.py` uses an
explicit version-1 inventory and active numeric owner. Dry-run creates a protected,
OS-locked, atomically written journal binding SQL rows, exact input bytes, target
storage and operation identities. Apply/resume uses the reviewed fingerprint;
only this run's pending component receipts may be reconciled. It preserves index
and learning rows, retains inactive items as complete prepared publications, and
never revives removed entries. Physical-reference rollback is fenced to unchanged
item/unit/entry state, retires only this run's publication and removes only its
new grant. Originals/receipts remain. Recovery can recognize SQL commit after a
lost journal-progress write. This is not a schema/runtime downgrade or a portable
journal-backup format: its ownership marker binds the original local directory.
Other book-domain adapters and production backup rehearsal remain open. See the
[operator procedure](../playbooks/content-protocol-epub.md#offline-retained-epub-relocation).
The final ten-module Linux gate passed 312 cases, including all 80 PostgreSQL
cases, with four exact platform/dialect skips. The three-module Windows gate
passed 123 with 32 opt-in PostgreSQL and three POSIX-FIFO skips. Real subprocess
CLI dry-run/apply/reopen/rollback and authenticated HTTP reads are covered, along
with native journal locks, retained originals, inactive rows, changed-input/account/
metadata refusal, cancellation, terminal PUT failure and lost-progress recovery.
These are local/deterministic-S3 results, not production or cloud acceptance.

**Retained-PDF adapter:** the same journal accepts an explicit original-only PDF
entry. It requires the current indexed checksum, stable source/unit identity and
page count, then uses the existing native PDF preparation/publisher. Mismatched
actual pages fail before PUT. SQL index/unit/learning rows, old unit-model
versions, titles, inactive history and originals remain unchanged; only the
reviewed physical cutover/grant is activated. Interrupted final progress writes
resume exact verified receipts without another native parse or PUT. Tiny
EPUB/PDF candidate metadata reads now allocate their measured byte lengths,
not the format ceiling. See [PDF relocation](../playbooks/pdf-runtime.md#offline-retained-pdf-relocation).
The eleven-module Linux gate passed 246 cases (all 104 PostgreSQL cases), with
only two existing SQLite row-lock skips and passing PostgreSQL counterparts.
The Windows five-module check passed 75 with 46 opt-in PostgreSQL skips. Actual
private HEAD/Range/conditional/full-body and bundle routes work with the retained
source removed from its original path; rollback and interrupted-progress replay
preserve exact original bytes and rows. These are local/deterministic-S3 checks,
not live-provider, native-client or backup-rehearsal acceptance.

**Retained-Comic adapter:** an explicit original plus a private revision-bound
legacy page-entry map supplies the reviewed ordinal identity. Existing archive
qualification checks the exact member/page set; migration then preserves the
approved order, including when it differs from current natural/spine sorting.
Indexed title/metadata/cover, source/unit IDs, historical null checksum, inactive
history and learning remain unchanged. A different/missing page or cover cannot
silently activate. ZIP members remain ranges; RAR/alternate-codec fallback uses
one prepared original at a time. Its common publisher now owns a measured page
RAM reservation through native work, provider publication and cleanup; rebuilds
no longer duplicate that charge. Journal resume/rollback uses the same exact
operation receipts. See [Comic relocation](../playbooks/comic-content-protocol.md#offline-retained-comic-relocation).
The final thirteen-module Linux gate passed all 497 cases, including 212 real
PostgreSQL cases, with no skips. It covers managed intake/read/rebuild regressions
as well as actual relocated ZIP, alternate-codec ZIP, EPUB-comic and native RAR
page HTTP bytes, admission/cleanup, inactive rows and rollback. The final Windows
migration module passed 18 with 18 opt-in PostgreSQL skips; the earlier grouped
unit/CLI check passed 45 with 16 opt-in PostgreSQL skips. Frozen sources, runtime
and native tools remained unchanged. Live provider, backup and native-client
acceptance are not inferred from these local/deterministic-S3 gates.

**Retained-Audiobook compatibility prerequisite:** zero-byte original subtitles
now remain exact retained objects and normalize as empty present documents. Only
subtitle components may be empty; fresh intake validation is unchanged. Ordinary
player/compatibility routes and receipt-only rebuilds preserve empty vs missing
without initializing a private choice during import. Candidate, reader and rebuild
directory loads use measured bytes, retaining the existing ceilings and exact
receipt checks. This does not implement the Audiobook journal adapter, historical
publication conversion, original/derived-default precedence or backup rehearsal.
The sixteen-module frozen Linux gate passed all 567 cases, including 126 real
PostgreSQL cases and all four SQL/storage combinations, with no skips. The Windows
five-module check passed 118 with 64 opt-in PostgreSQL skips. Checks include exact
zero-byte stored receipts, private ordinary HTTP empty-vs-missing results, normalized
defaults, input removal and receipt-only rebuilds. These are local/deterministic-S3
checks, not native-client, live-provider or migration acceptance.

**Retained-transcript SQL prerequisite:** `audiobook/transcript_relocation.py`
attaches a verified normalized document only to an exact reviewed legacy binding,
preserving ID, public revision, language, path evidence, cue count and timestamps.
A separately approved default retains the journal's explicit ID/revision/instant.
Neither path infers the latest text or changes private selections. Changed history,
unverified document references and conflicting IDs/scopes fail closed; caller
transactions own rollback. Bounded private snapshots read no transcript text.
These primitives do not discover or convert historical files, replace source/item
fencing, or implement the Audiobook migration command. The seven-module Linux
gate passed 265 cases, including all 96 PostgreSQL cases; four exact SQLite
item-lock skips had passing PostgreSQL counterparts. All 48 new conversion cases
passed across both SQL engines, covering empty text, stat-derived public revisions,
concurrent replay, conflicts, caller rollback and unchanged private choices.
The Windows focused check passed 24 with 24 opt-in PostgreSQL skips. Frozen
sources and tools were unchanged. A saved evidence checker initially used the
wrong parameter ordering for known SQLite skips; its narrow correction reconciled
the existing receipts without rerunning pytest or weakening assertions.

**Retained-Audiobook adapter:** the existing journal command now accepts an
explicit, receipt-bound audio map instead of discovering or re-importing a folder.
It preserves recordings, reviewed track order/clips, zero-length clips, original
subtitle roles, generated defaults (including empty documents), public revisions,
unit/source IDs, historical metadata and private choices. The retained V2 manifest
is distinct from unchanged fresh-intake V1. Only technical managed references are
added; inactive history stays inactive. Current-source selected path-only history
must be explicitly normalized first, not silently treated as the latest default.
Receipt-only rebuild, exact committed replay and unchanged-state rollback are
covered; new private choices legitimately block rollback rather than being deleted.
See [Audiobook relocation](../playbooks/audiobook-system.md#offline-retained-audiobook-relocation).
The final twenty-module frozen Linux gate passed **910**, including all **260 real
PostgreSQL cases**, with three expected Windows-only skips. The matching Windows
gate passed **650**, with 260 opt-in PostgreSQL and three POSIX FIFO skips. Both
used the same eighteen source overlays, which remained unchanged. Actual private
HTTP range/bundle reads succeed with the retained folder removed; rollback restores
legacy routing. Deterministic local/S3 storage and synthetic OGG-byte coverage do not
establish native codec playback, live provider or current-backup acceptance.

A later physical Windows journal stress run captured `PermissionError`, native
error 5, specifically at atomic replacement after 621 writes. Replacement now
retries only Windows errors 5/32/33, at most five attempts/340 ms of waits, retaining
ownership and checking exact unchanged marker, source and destination controls.
Persistent denial, changed inputs and unrelated failures still stop safely; this
is not an import/provider/SQL retry. The new module passed all fourteen cases on
Windows, including an actual held native reader handle, and thirteen on Linux
(one Windows-only skip); the bounded physical stress completed 1,000 replacements.
Earlier historical journal failures lack captured native errno and remain causally
unproven; these later results do not identify an external actor or retroactively
explain those failures.

**Historical transcript file converter:** `scripts/migrate_retained_transcripts.py`
now takes an explicit publication/item/file/receipt/parser inventory and private
journal approval. Distinct forgiving RSS SRT and strict local SRT/VTT/LRC policies
preserve legacy cues, source/public revisions, IDs, languages, path evidence,
counts, timestamps and all account choices. Native output and existing SQL-text
transport are bounded; no media/provider work, generated-file authority, default
inference or automatic discovery is added. Committed replay needs no original;
uncommitted progress is re-derived and exact rollback refuses intervening changes.
See [historical conversion](../playbooks/audiobook-system.md#offline-historical-transcript-conversion).
The final nine-module frozen Linux gate passed **600** cases, including all **171
real PostgreSQL cases**, with four SQLite-only lock-interleaving skips and passing
PostgreSQL counterparts. All 88 new integration cases passed, including explicit
conversion unblocking reviewed Audiobook cutover and preserving the account's
exact text/revision through both ordinary HTTP bundle routes after input removal.
Windows compatibility passed 385 with 131 PostgreSQL-related skips; its focused
new integration and cutover runs additionally passed 84 + 4 across both SQL engines.
Six source overlays and earlier evidence remained unchanged. No live-provider,
native-client or current-production-backup acceptance follows from these gates.

- [x] Add a dry-run-first, resumable **operator migration command**, distinct from automatic retry of a user upload. Require an explicit account, approved inventory mapping, and source/target storage configuration. Reviewed EPUB/PDF/Comic/Audiobook adapters and historical transcript conversion are implemented; the full migration rehearsal remains separate.
- [ ] Preserve stable source/item/unit IDs, active artifact keys, exact converted EPUB bytes, inactive rows, learning timestamps, aliases, and personal records. Retain historically distinct items even if object bytes converge.
- [ ] Copy verified original/render inputs, repack exact existing canonical envelopes into the member format, and prepare exact chapter/image mappings. Verify full decoded envelope, semantic key, and every selected projection before physical-reference activation. Preserve old gzip/receipt evidence until rollback gates pass; do not force a new parser or chapter-identity change.
- [ ] Record source and target receipts and cutover status durably. Interrupted operator work must be inspectable and safely resumed or rolled back; no broad directory or bucket cleanup.
- [ ] Rehearse the full migration interval and data move against a current restored production backup and an isolated copy of required files. Compare user-visible invariants and run cross-client reads/writes before any live change.
- [ ] Update relevant existing playbooks when behavior is implemented: S3 foundation scope, content upload/library/EPUB/Comic/Audiobook contracts, environment variables, backup/recovery, and test commands. Do not document proposed behavior as already shipped.
- [ ] If Self-host installed environment/Compose/backup behavior changes, bump the immutable Runtime version and run its focused runtime gates. Qualify the frozen Desktop sidecar and local schema, not only Python source tests.
- [ ] Document and test a short operator quickstart using the maintained setup/preflight, backend settings and normal configuration reload. Include Ed25519 public-key/deployment rotation, authorized content/expiry smoke, the maximum 300-second revocation lag, exact owned-resource cleanup and the one-switch `CONTENT_DELIVERY_BACKEND=server` rollback. Installed Self-host uses App recreation; `docker restart` does not apply edited env values. Ordinary local/S3 server installs must not require Wrangler, CF secrets or DNS setup. Confirm CF plan/media terms and B2 egress eligibility before separately authorized deployment; no automatic purchase, DNS change or Quick Tunnel in production. Add no CF-specific user UI.
- [ ] Rehearse CF disable/rollback independently from storage cutover: the same publications remain readable through the server without relocation or a parser rebuild. Keep the CF PDF block option off unless its extra gate passes. Do not gate all storage/server-only delivery on deferred CF audio experiments.
- [ ] Run the complete gates below. Record failures and fix them; do not skip/quarantine affected tests or substitute a provider probe for product verification.

## 4. Required acceptance matrix

| Axis       | Cases                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Backend    | Local filesystem; S3-compatible adapter; changing default with existing references; mismatched bucket/endpoint fails explicitly                                                            |
| Provider   | Deterministic fake; opt-in Tencent COS and Backblaze storage; exact B2/COS edge profiles require separate live Cloudflare qualification; other providers stay server-delivered             |
| Delivery   | Local/server, S3/server, eligible S3/CF; mixed local references; CF disabled with no CF config; oversized/unsupported server path; audio remains server-only                               |
| Enablement | Scripted setup/preflight; backend-only enable/disable without rebuild/re-upload/migration; missing/invalid config; issuance outage; already-open readers; verification-key rotation        |
| Edge       | Local ticket verification on every request, cache hit/miss/expiry/eviction, revision isolation, concurrent fills, hot-cache expiry/key retirement, denied renewal, bounded server fallback |
| PDF gate   | Known-length HEAD/Range/conditional responses, actual native cold/resume/reopen, stream terminal accounting; blocks off by default; cold/abort/memory bounds if enabled                    |
| Domain     | Reading source formats and converted artifacts; Comic formats/pages/OCR; audiobook packages/audio/subtitles; avatars; review clips; generated images                                       |
| Access     | Anonymous, owner, other account, identical-byte second owner, removed owner, stale token/alias, collections/count/search/Continue/direct asset                                             |
| State      | Cold start; empty caches; duplicate upload; partial publication; crash/restart; S3 outage; cancellation; disk exhaustion; removal/reimport; last-reference collection                      |
| Revision   | Old active artifact preserved; source mismatch; parser upgrade; failed reference migration; optional cache loss; missing required member map/object                                        |
| Database   | Production-like PostgreSQL races/JSON constraints; Desktop SQLite migration ledger, writer boundaries, failure/reopen/idempotence                                                          |
| Client     | Web, Desktop remote and Local-Only, Mobile; native background Range requests and explicit offline downloads                                                                                |
| Migration  | Non-empty old upload/claim/transcript/image fixtures plus the actual restored production library shape, including another account's retained learning                                      |

Key negative assertions:

- Library listing never lists S3 or scans the content directory.
- An unchanged maintenance interval parses no book and does not hydrate the complete artifact library.
- A cold EPUB chapter does not access the original/converted book or require full canonical materialization; cache loss does not trigger a semantic reparse. Resolve exact member offsets through the authorized publication and bound decompression. First opens/resumes/jumps fetch no speculative chapters; only consecutive foreground navigation may enable bounded nearby batches. Speculative calls must not masquerade as foreground navigation or recursively warm the book.
- A cold comic page/EPUB image uses its member/object mapping without a compulsory full archive download. Managed local PDF/comic reads do not hash/copy the entire source because the read cache is cold.
- Disabling/filling optional cache still permits bounded foreground reads. Speculation never evicts in-use bytes, writes progress, recurses through a whole book, or duplicates another consumer's in-flight read.
- Ordinary PDF/audio byte streaming and HEAD do not allocate or materialize a whole media file. PDF text/raster jobs remain separately measured and admitted; this assertion does not hide their local-file needs.
- Cross-account reuse reveals no private uploader/history metadata and never grants hash-only access.
- No delete or cleanup path can remove bytes still needed by another entry/domain/publication.
- No public ordinary DTO, log, persistent client cache or diagnostic exposes provider signing secrets, signed S3 URLs, raw provider errors or filesystem/object locations. The explicit signed ticket contains a bounded exact S3 bearer grant; it is not encrypted and must stay in the opaque header-only transport, never persistent resource identity.
- No private content/HEAD metadata/304 is served before local ticket verification, including hot-cache hits. Current access is checked at backend issuance/renewal, not through an edge callback; previously issued tickets have the documented bounded revocation lag. There is no public internal-cache route, cached permission response or CF permission database.
- Audio and unqualified/local references do not reach CF. CF failure cannot publish local fallback storage, bypass denial, mix revisions, recursively retry or trigger full-book warming.
- No claim of production PDF transport acceptance follows solely from a canvas or exact byte count while unexplained lifecycle failures remain; block concurrency alone is not a cancellation-byte budget.

## 5. Verification commands and evidence

During implementation, start with the affected existing focused suites plus new contract/lifecycle/migration tests. New test module names should be concrete once the corresponding boundary exists. Do not claim these future tests ran while writing this plan.

Final matching gates include:

```bash
uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -n auto --maxprocesses=4 --dist=loadfile
uv run pytest tests/integration -m integration -v
pnpm turbo gen:types
pnpm check:api-types
pnpm test:ci
pnpm --filter @lumoralingo/web run lint:asset-url
pnpm test:desktop:smoke
pnpm test:desktop:e2e
```

Use `./scripts/test.ps1 -Full` when the final Web/media/auth/bootstrap delta meets the full-gate criteria in [post-change verification](../playbooks/post-change-verification.md). Add actual frozen-sidecar/SQLite, client process, native-device, and Storybook/visual checks for the touched surfaces; neither browser tests nor native mocks replace them.

Use the safe `LUMORA_TEST_POSTGRES_URL` convention from [backend testing](../playbooks/backend-testing.md) for real Postgres concurrency and migration suites. The default pytest SQLite environment is not PostgreSQL evidence. See [frontend/mobile testing](../playbooks/frontend-mobile-testing.md), [Desktop runtime](../playbooks/desktop-runtime-release.md), and [visual verification](../playbooks/visual-automation-verification.md).

The new Worker package must add owned test, typecheck and Wrangler dry-run/build scripts, include them in the matching workspace gate, and document their actual commands when created. Its gate covers Python/JS projection goldens, descriptor validation, origin allowlists, Range/conditional parsing, no public cache bypass, revocation, fill bounds, cancellation and fallback classification. A live CF smoke uses a separately authorized temporary Worker and exact new private objects; local simulator success is not CF cache/streaming evidence.

Opt-in provider checks must load `.env.s3` internally without displaying/reading its contents as text, use only synthetic owned keys, avoid SDK debug logging, and confirm cleanup of exact versions. Extend from foundation round trips to a real authenticated product import -> index -> cold read -> Range/image -> removal journey. Keep provider results separate from deterministic test results.

Measure behavior as well as pass counts: catalog object requests, cold chapter/image transferred bytes and first usable content, next-unit latency, consumed versus unused speculative bytes, repeated-range request amplification, cache hit/eviction rates, number of parser invocations, maximum active materializations/worker count, stream memory use, cache/staging high-water bytes, and retained old-publication readability during replacement. Qualify the selected packed-member format with reproducible current-code indexed/exact-read controls on committed synthetic fixtures, then representative opt-in real fixtures and actual server-to-provider paths. Historical local measurements are context, not a required test input or release threshold. Include persistent bytes, publication object count, cold and rapid-sequential reads, and the selected forward-navigation-gated batching. Verify exact first opens/jumps and bounded unused-prefetch costs; the new format is not faster for every tested workload. ZIP member images should be compared with prepared originals/optimized variants. Include sequential/jumping/early-exit readers, cache disabled/full, large units, and concurrent foreground/background work; synthetic provider timings do not establish user capacity.

## 6. Production migration runbook

The owner authorized the book/content S3 migration after rehearsal, excluding dictionaries. The completed cutover is recorded in the production checkpoint above. The steps below remain reusable execution gates for another move, not permission to repeat the completed migration. Reobserve production before any further mutation; private inventories and recovery inputs remain in protected operator evidence.

### A. Baseline and rehearsal

1. Observe the current Release, actual Alembic revision, candidate commit range, filesystem inventory, available disk, current accounts, and active stored-publication references. Enumerate **every** schema revision from the observed revision through the candidate, including preparatory ownership changes if still unshipped. Do not infer the production revision from the local checkout.
2. Verify the explicit target account resolves to the user-approved account ID 1. Do not choose the first user or a numeric default implicitly.
3. Capture invariant counts and representative identities for every domain, active/inactive item, account entry, progress/cursor, note and review linkage, transcript revision and stored dependency before mutation. Preserve another account's history without granting shared access. Test non-empty upload/claim/session/image tables even if the live inventory happens to be empty.
4. Produce a reviewed per-item mapping: old content/unit identity, selected owner, source/render/artifact checksums and active versions, target receipts, required delivery dependencies, and image-member/object mappings. Keep sensitive filenames/paths in protected operator evidence, not committed documentation or public logs.
5. Take a verified current database backup plus a coordinated recoverable copy/snapshot of the original/render/artifact files and relevant runtime configuration. Store recovery material outside the working disk budget when needed; do not assume the SQL backup includes files.
6. Restore into a disposable PostgreSQL environment and isolated file/object namespace. Rehearse the complete conversion, interrupted resumption, rejection of changed inputs, and rollback. Verify representative before/after client journeys, not just row counts or Alembic upgrade/downgrade mechanics.

### B. Controlled move and cutover

1. Arrange the user-approved period when the app can be unavailable. Block ordinary content/learning mutation while taking the final consistent snapshot and applying the cutover. Do not promise a duration without measuring transfer/processing throughput.
2. Apply the rehearsed schema/ownership conversion. Assign imported operator inventory to the confirmed account 1. Preserve every other account and its learning rows; do not grant shared-library access as a compatibility fallback.
3. Transfer existing files in place with stable-input checks; do not first copy the whole library into new staging. Measure free space and worst-case per-object/per-page scratch against the real reservation limits. Provision temporary capacity if the work cannot fit; never silently lower safeguards.
4. Verify durable source/render bytes and repack the exact canonical envelopes into independently compressed members. Preserve full decoded content and semantic keys while recording new physical checksums/receipts and exact member maps. Prepare image maps or necessary standalone images from exact existing inputs. Verify selected-unit projections match the previous canonical reader. Preserve active semantic artifact keys and original chapter/page/track identities. Unexpected missing/corrupt/mismatched inputs stop that item/cutover for explicit resolution; do not silently regenerate different content.
5. Commit target storage references and private entries only when the required publication is complete. Maintain an inspectable manifest/journal of completed and incomplete items. Do not discard old receipts or source files during the copy phase.
6. Start the candidate behind the maintenance boundary. Initially suppress semantic parser upgrades unrelated to this relocation so storage-continuity verification is not mixed with changed chapter content. Re-enable the agreed version-based scheduler after the cutover checks; unchanged fingerprints must remain no-ops.
7. Verify actual authenticated catalog, counts, reading/chapter images, cold comic pages/OCR, PDF ranges, audiobook seek/Range/transcripts, avatar, progress, and review history through the complete server path. Test another account's denial without deleting its records. Verify representative Web-to-Mobile state continuity and Desktop/local-mode behavior. Enable the separately qualified CF route only after storage continuity passes, then repeat eligible content/access/fallback checks; managed audio stays server-delivered.
8. Reopen the app only after acceptance. Reclaim verified old managed bytes/cache copies only through an explicitly reviewed path list and after independent recovery requirements are met. No recursive cleanup of arbitrary library folders, unrelated sidecars, provider prefixes, or user input folders.

### C. Rollback and ongoing recovery

- Before source reclamation, rollback must restore the rehearsed database/runtime/files combination, not merely point the old application at the new schema or change an environment flag.
- After local originals are reclaimed, rollback/recovery also requires retained object versions or an independent file backup. Document that boundary before reclamation; a default-switch flag cannot restore deleted bytes.
- The current default SQL-backup retention is 14 days; the agreed unreferenced-object grace is 30 days. Verify actual operator settings and any provider lifecycle rules. Older/manual backups may require longer protected object retention; the grace period alone is not a backup guarantee.
- Keep references needed by live publications, retained recovery points, and active work protected. Confirm provider version deletion semantics and do not delete a whole versioned key history based on an unversioned assumption.
- Rerun a restore exercise against an isolated namespace and verify readable bytes, not just a successful SQL restore.

## 7. Definition of done

- [ ] No product file domain in scope still assumes a permanent source under a scanned library folder.
- [ ] Local and S3 implementations pass the same domain/privacy/publication contracts, including audio. Concurrent/repeated upload completion and crash reconciliation cannot duplicate logical publication.
- [ ] CF is optional, defaults off, and serves only qualified book/image/comic/PDF representations through backend-authorized issuance/renewal and local per-request signature/scope/expiry verification, with at most 300 seconds of revocation lag. The independently authorized server path works with CF absent/disabled/unavailable; denial never becomes fallback. Audio does not use CF.
- [ ] Worker deployment, protocol/schema versioning, CORS, capability/origin isolation, verification-key rotation, cache limits and matching package gates are owned and documented. Internal shared content contains no personal overlays.
- [ ] No CF-specific product UI/settings or public provider-selection flag exists. The maintained setup/preflight and backend configuration are enough to enable CF; one setting and normal reload disable it. No client rebuild, source edit, re-upload or content migration is needed. Old routes retire safely and server rollback works during a CF outage; disabled startup has no CF dependency.
- [ ] Real PDF streaming/client completion is qualified before enabling CF PDF. Its block optimization remains disabled unless cold-fill/early-exit costs, memory/cancellation bounds and conditional/terminal semantics pass the extra gate; deferred audio-edge work is not reported as implemented.
- [ ] Global byte sharing cannot become shared private-library visibility or coupled deletion.
- [ ] Reader mappings/assets, complete packed EPUB artifacts and exact member maps, and DB transcripts survive cold caches/restarts. Normal unit-first reads work without a disk cache or cold whole-source hash/copy; nearby batches are optional under admission, start only after consecutive foreground navigation, and never recurse. First opens/resumes/jumps remain exact.
- [ ] Normal scheduled work is DB-driven and targeted; parser upgrades are safe, bounded, and non-looping.
- [ ] User uploads fail honestly without the rejected automatic-retry feature.
- [ ] All three clients support comic intake and safe new ownership/removal/media behavior.
- [x] Current production data has a rehearsed, evidence-backed preservation and recovery path.
- [ ] Full matching gates, real cross-client journeys, and explicitly requested live provider checks pass.
- [ ] Existing playbooks accurately distinguish implemented behavior from future scope; no new legacy ownership playbook or temporary agent-memory notes were added.
- [ ] Deployment and reclamation remain separate, explicit operator authorizations.
