# All-client local-first runtime audit

## Status and mandate

**The audit is not complete. Broad runtime execution is paused pending a
user-selected, explicitly approved observation-led Desktop pilot. Completed repairs
have separate artifact-bound verification. Partial assertions, prerequisite checks
and regression gates do not establish complete scenario or breadth qualification.**

The user requests **all supported Desktop and Mobile local-first scenarios**,
not just the cover failures. The extension retains its declared ownership scope.
The user subsequently approved **targeted standalone Web/PWA qualification**,
not the complete browser offline matrix. Diagnose using observed storage,
network, rendering and synchronization behavior before deciding what to fix.

The planning source baseline was `2e61f38ee`. The first execution candidate is
`5303096cf0cc0d1933674b02372bb4423cbb1659`, frozen as an ordinary source archive
with SHA-256 `3c6058916e42c8c0d4cc6c771d621e8cbfe9bf7bdbf6954421e34e86cc9f7304`.
Freeze each later fix/build separately; a checkout, installed client, production
backend and delivery Worker can have different versions.

The user permits **device-specific verification subagents, pipeline parallelism,
running a real backend when needed, and real local/dev accounts**. At most **three
verification subagents** may run concurrently; main owns application changes and
commits. These permissions do not authorize production faults/deployment, device
resets, worktrees, unbounded provider jobs, pushes or changes to original data and
security policy. Physical iPhone is unavailable: hardware-only cells remain
explicitly blocked, without preventing approved available-device execution.

Earlier autonomous breadth execution and no-question instructions are superseded
by the current pilot approval gates below. After the user accepts the pilot method
and authorizes broader execution, retain the full approved scope rather than
stopping after a few convenient journeys. Do not weaken contracts or fabricate
qualification to satisfy a completion instruction.

### Current direction: real automation and observation-led diagnosis

The user's starting observation is that offline Desktop shows the book cover in
Continue / "Pick up where you left off" and most Podcast covers, while Books and
Comics shelf covers fail to load locally. This is a reported symptom and a lead,
not a current-artifact reproduction or proof of one shared cache cause.

The primary audit unit is **a real, UI-automated user journey with correlated
network, storage and rendering observations**. Running test suites, observing
network connectivity, or logging a successful cache function alone is insufficient.
Use traces to establish what the user actually received, where its data/bytes came
from, which dependencies were attempted, and what changes under each fault and
lifecycle transition. Tests support diagnosis and regression verification; they
are not the main runtime-audit deliverable.

**Agreed cover intent:** a content cover actually displayed through ordinary
online UI use should normally remain available locally during offline navigation
and after a normal quit/relaunch, without clicking Download or invoking special
preparation. Hold the admitted account/backend and content revision constant.
This does not promise unseen whole-library acquisition, access after revocation,
or retention of private no-store avatars. If existing response/admission policy
conflicts with this intent, identify that conflict explicitly and fix the proper
owner only after diagnosis; never globally ignore no-store or extend auth leases.

The user selected **Home page** as the first pilot, reviewed the previous
environment and preservation approach, and then approved starting this pilot only.
The reported cover discrepancy is its starting lead. Observe Home metadata and
actually displayed cover variants; do not infer complete Home, Reading or playback
qualification from these cover observations. Pilot boundaries:

- **Target:** server-connected Desktop, using a source-bound frozen artifact,
  an owned profile/account/content namespace and the real Windows dev/PostgreSQL
  backend. Local-Only remains in the broader scope, not an interchangeable pilot.
- **Acquisition:** ordinary UI actions and actual decoded/displayed covers.
  No diagnostic prefetch, direct business-data seeding, forced cache warming,
  durable-row polling, or extra waits until a cache result turns green. Record
  natural foreground opportunity and actual publication timing.
- **Two distinct faults:** selected-backend-only failure while other networking
  remains available; and external-network unavailability for the owned client,
  keeping necessary loopback services available. Independently prove each scope
  across participating renderer, Electron main, Service Worker and native
  transports. An API 503, browser offline toggle or connectivity flag alone is
  not whole-client offline evidence. If a safe control cannot establish the
  required scope, report that variant blocked rather than changing host policy.
- **Two lifecycle observations per fault:** warm navigation/return in an existing
  session and a complete normal quit/relaunch preserving the same owned storage.
  This is an online baseline plus four fault/lifecycle observations, not four
  independent product scenarios. Abrupt kills/clock/storage faults are not part
  of this initial pilot unless separately declared later.
- **Observation strategy:** reuse passive network/request and existing owner
  diagnostics first. Add small bounded, opt-in, privacy-safe instrumentation only
  for missing attribution. Use profiling for a concrete timing/work question;
  neither maximal logging nor a full performance suite is a default prerequisite.
- **Evidence:** actual UI/decode state joined to cover candidate/variant identity,
  admission/revision, storage publication and reopening, request attempts versus
  genuine receipts, failures and recovery. A blob/local URI label is not proof of
  durable bytes. Storage inspection is a separately declared diagnostic phase,
  not a means of creating or warming the measured state.

**Approval gates:** the user approved starting the Home-only pilot after the
environment review. Preserve the old artifacts/data/evidence; use a fresh owned
profile, source-bound services and append-only attempt receipts. Successful
controlled external delivery does not qualify the embedded-sidecar startup path.
Run only this pilot. Broader execution waits for the user's acceptance of
its demonstrated workflow, including honest limitations, and explicit go-ahead.
Retain **all clients, Desktop first**: full applicable Desktop/Mobile journeys,
targeted standalone Web checks and the extension's separate ownership scope.

For a demonstrated defect, the approved sequence is **fix → verify → commit →
notify the user**. Preserve the original failure and test the causal explanation
against a control/refutation before a scoped main-agent fix. Freeze any changed
artifact/instrumentation identity, repeat the real failing journey and affected
boundaries, and run the smallest reliable change-scoped static/regression checks.
Commit a verified logical part through normal hooks; do not silently skip red
checks or commit an unresolved repair as completed. Notify only the actual outcome,
with the commit/evidence and any remaining limits. A fix or notification does not
automatically authorize the broader audit, push or release.

Reuse successful frozen producers; do not rebuild or create diagnostic scaffolding
without a concrete need. Artifact, source, actor, fault and process-safety checks
are safeguards for the chosen journey, not substitutes for it. In particular, a
Local-Only business-SQLite gate is not evidence for server-connected cover
retention; its historical failure and release limitations remain visible. Linux
remains on its recorded ownership HOLD. Earlier failures, partial results and
restoration uncertainty are not rewritten by this planning update.

### Approved setup choices

- **Web depth:** targeted standalone browser/PWA retained-data, transient-outage,
  write/replay, account-isolation and cross-client checks. Exclude comprehensive
  PWA cold-offline launch, browser eviction and multi-day offline campaigns.
  Desktop's Web-rendered routes retain full Desktop qualification; this reduction
  does not remove shared code or weaken accepted-write/invalidation contracts.
- **Backend:** use the Windows real local/dev backend and PostgreSQL. The user
  confirms Windows, Mac, Ubuntu and the Android device share a network. JP is a
  spare host, not the selected backend; no JP provisioning is needed.
- **Native builds:** matching Android/iOS builds may be updated in place with
  original-artifact capture and a verified restoration/data-safety contract.
  Never uninstall, wipe or bypass a signature/migration failure.
- **Live providers:** bounded real LLM/voice/OCR/ASR fixture calls are permitted.
  Existing local or production secret configuration may be consumed by the
  relevant processes, but **secret values must not be inspected, displayed or
  exported to the assistant, prompts, logs, traces or artifacts**. Prefer already
  configured local providers; permission to use provider credentials is not
  permission to change production or test on production learning data.

### First execution preparation checkpoint

- Real Windows FastAPI runs against an owned PostgreSQL 18.1 database copy at
  revision `82ebe4f61029` and a separate content copy. The original dev database
  and content remain outside test mutations. Normal API login verified the
  documented dev account; eight isolated audit accounts were registered normally.
- Lane-owned transparent transport gates forward genuine positive responses.
  Independent controls proved normal success, scoped 503 and transport failure,
  while the real backend remained reachable; the gate was restored afterwards.
- Mac and Ubuntu reached the Windows backend and their dedicated gates over LAN.
  Windows, Mac and Linux production Web/Desktop source builds completed. This is
  build/reachability evidence, not user-journey or performance qualification.
- Mac produced an owned packaged arm64 Desktop artifact and a Release simulator
  app. Its newly created audit simulator was not yet installed/launched at this
  checkpoint; the existing user's simulator and checkout were preserved.
- Windows ARM64 Release compilation completed after a preserved offline-dependency
  failure. Its signer differs from the installed phone. The original public APK
  was captured; no uninstall, wipe or incompatible install occurred. A build using
  the existing approved preview identity must resolve this before in-place use.

Exact sanitized preparation evidence stays under ignored
`.local/local-first-runtime-audit/2026-10-08/`. Private credential mechanisms are
separate from exported traces and reports. Matching packaged/native launch,
restoration, provider operation and real scenario assertion gates remain open.

### Questions each scenario must answer

1. What did the user do, and what exactly became usable?
2. Did its information/bytes come from memory, durable local storage, a download,
   browser/native transport caching, the backend, an edge or a provider?
3. What requests were attempted and actually reached a server, before and after
   the screen became usable? Which owner initiated them, and why?
4. What changes when the server stops responding, when internet is unavailable,
   when the app restarts, and when connectivity returns?
5. Are accepted local writes still present, replayed safely, and visible on the
   other clients? Are account and document boundaries preserved?

```text
User action
    |
    +--> Local business records ------> metadata / pending edits
    +--> App content/media store -----> bytes / text / saved results
    +--> Explicit download owner -----> available audio / document
    +--> In-process / transport cache -> potentially warm-only content
    |
    +--> Independent synchronization --> backend / edge / provider
    |
    v
Actual UI / decoded image / painted page / advancing audio / committed save
```

A title is not a saved cover. A transcript is not playable audio. A raster PDF
page is not the interactive PDF binary or WebView shell. A successful response is
not a durable save, and a local save is not a server acknowledgment.

## 1. Coverage contract: nothing silently omitted

Create a versioned scenario manifest before running the audit. Start with the 19
features in `scripts/local-data-inventory.mjs`, then reconcile against:

- Web routes in `apps/web/src/App.tsx` and
  `apps/web/src/currentActivity/productActivityRoutes.json`;
- Expo routes under `apps/mobile/app/`, `apps/mobile/src/navigation/routes.ts`,
  all Library/Podcast/Review tabs, drawers, modals and inline actions;
- Desktop runtime, profile, file, download and lifecycle behavior beyond the Web
  renderer, including Remote/self-hosted and Local-Only;
- the sibling MV3 extension's routes, content controls, background worker and
  provider/integration contracts;
- actual observed request families and unregistered/legacy product surfaces.

Each user-visible route/control belongs to a manifest row or a documented alias
of another journey. Debug/development surfaces are explicitly marked; do not
silently count them as production guarantees or silently discard them.

Every row names: scenario ID, normal entry/actions, applicable clients, owner,
expected offline contract, preparation mode, required bytes/revisions, readiness
assertion, mutations/retained state, network transitions and artifact references.
An unexplained surface/request or undeclared applicability remains an open item.

### Numbered inventory and exact counting gate

The initial source inventory is complete: **661 product journeys, 38 shared-owner
checks and 28 diagnostics: 727 stable records**, plus 40 preserved shared-action
aliases. It reconciles 99 route/layout entries, 351 ownership entries, 19
registered features, six exact legacy seams and 17 helper seams. Candidate drift
was reconciled without adding routes or inventing runtime outcomes.

The current persisted inventory contains 17 target slots, 4,065 finite branch
assertions and **48,733 proposed scenario/target/transition campaigns**. The earlier
48,726 count preceded seven additional iOS-simulator recovery campaigns. These are
not atomic test counts, execution estimates or passed qualification. The ddd1063
source reconciliation remains a scoped proposal, not runtime qualification or
canonical promotion. Real fixtures, applicability, runner bindings and evidence
still govern each verdict. The 86 physical-iPhone campaigns are hardware-blocked;
three embedded-native PDF recovery target cells still require explicit
source/runtime qualification. Keep product, shared-owner, diagnostic, campaign
and executed-assertion counts distinct.

The mandate remains all supported Desktop/Mobile local-first journeys, not
cover-only work, with the approved targeted standalone Web depth. Nineteen
registered features, fifteen transitions, route counts and unit-test totals do
not replace the stable journey inventory or establish coverage.

Before runtime qualification, publish a numbered scenario/client/state matrix.
A **scenario** is a supported user journey/action with a distinct local-data,
content, mutation, admission or lifecycle contract. A **case** is that scenario
executed on one declared client target in one applicable state/variant. One screen
can own many scenarios; one scenario can require many cases.

Count and report separately:

1. unique product scenarios, with stable IDs and source/owner references;
2. required per-client/OS cases under the approved scope: full applicable T01–T15
   variants for Desktop/Mobile and explicit targeted Web safety cases;
3. real executed passes/failures, blocked/unverified cases and genuinely
   non-applicable combinations with evidence-backed reasons;
4. cross-client writer→backend→reader cases and performance repetitions, without
   disguising repetitions or contract/unit checks as additional product coverage;
5. explicitly approved out-of-scope standalone Web campaigns, separately from
   genuine N/A and missing-environment cases. Excluded is not passed or qualified.

The required-case denominator is the sum of the approved in-scope
scenario/target/state rows, not a guessed fixed number. Missing a required runner
or device leaves its case unverified, never out of scope. Client policy differences
can change expectations; only an explicit scope decision can reduce qualification.

Completeness requires reconciling actual routes, tabs/modals and controls, shared
owners/recipes/commands, platform-only flows, legacy exceptions and observed
request families. A separate completeness check must find no unexplained consumer
or supported action. Observed new dependencies add rows before the audit closes;
version the matrix and retain the old counts/reasons rather than rewriting failed
runs out of the report.

Do not begin the breadth runtime audit before the initial numbered inventory and
exact totals are reviewable. Environment preparation and inventory research can
proceed in parallel. Every required case must receive evidence or an explicit
fail/blocked/unverified disposition; those dispositions account for scope but do
not constitute a fully passing qualification. No top-N scenario cap, convenient
sampling or source-only pass may be presented as “all scenarios covered.”

### Targeted standalone Web requirements

These are coverage requirements, not a claim that Web needs only six test cases:

- Loaded views retain eligible usable data during timeout/5xx; no freeze, retry
  storm or fabricated empty success. Missing assets have honest recovery.
- Browser-owned local storage and media restoration are exercised through real
  representative consumers of each distinct owner/policy, not only mocked images.
  Normal document reload can be tested with the static shell available; it is not
  a full cold-offline PWA launch claim.
- Accepted local mutations commit durably, preserve pending/newer edits across
  reload, report required-save failure honestly and replay without duplicate
  effects. Cover each distinct journal/receipt owner, not every screen×state pair.
- Account/backend/revision isolation and authoritative withdrawal remain intact;
  browser admission is not replaced with the native retained-binding policy.
- Real Web writer/reader → backend → other-client consumption is verified where
  state is shared, including changes originating on Desktop/Mobile.
- Network attribution includes active Service Workers and browser transport cache
  where applicable; those layers cannot quietly make an outage probe online.

Do not add exhaustive standalone-browser OS/engine, physical eviction, PWA cold
launch or multi-day soak campaigns without a new scope decision. Shared Web UI
still runs the complete applicable Desktop journeys. Reliable change-scoped
regression/static checks remain required for touched code; widen to package/shared
or full gates for broad/shared impact, uncertain coverage or an explicit request.
Reduced runtime qualification is not permission to skip relevant checks or weaken
browser data safety, and full suites are not the default cover-pilot workflow.

### Client targets

| Target            | Distinct runtime boundaries to qualify                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web browser       | Targeted production-browser outage/retained-data, local commit/replay, account isolation, normal reload and cross-client checks; no exhaustive browser/OS campaign              |
| Installed PWA     | Targeted supported-session recovery and active Service Worker request attribution where relevant; full cold-offline launch, eviction and multi-day offline campaign excluded    |
| Desktop           | Actual Electron main/preload/renderer, SQLite/private protocols; packaged embedded assets; Windows, Linux and macOS target status separately; Remote/self-hosted and Local-Only |
| Android           | Actual native release/preview shell, Hermes, OP-SQLite/private files, native audio, background/foreground and hosted PDF; no Metro dependency in cold acceptance                |
| iOS               | Actual native release shell and corresponding storage/media/WebView behavior; simulator and physical-device evidence never conflated                                            |
| Browser extension | Installed MV3 build, popup/content/background contexts and worker suspension/restart, owned cache/queue, backend integration; Chrome/Edge status recorded                       |

### Available hosts supplied by the user

| Host / connection        | Existing application checkout                            | Planned responsibility                                                                                                         |
| ------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Local Windows            | `C:/work/lumoralingo`                                  | Windows Electron, Chromium/Edge Web/PWA, coordination; independent Android lane uses the attached ADB device                   |
| `ssh operator@mac-dev.example`  | `/Users/operator/Documents/Github/side-project/lumoralingo` | macOS Electron, browser-engine checks, iOS Release simulator; physical iPhone only if attached and available                   |
| `ssh operator@linux-dev.example` | `/home/operator/Documents/github/side-project/lumoralingo`   | Linux Electron, Chromium/Firefox Web/PWA, installed extension; confirm sibling extension checkout availability                 |
| ADB-connected mobile     | Native installed artifact, not a source checkout         | Dedicated Android qualification lane; inventory the actual device/build before assigning it                                    |
| `ssh operator@staging.example`   | Empty server; checkout/service setup not yet inspected   | Available spare host; Windows selected for the real dev backend, so no JP provisioning is planned                              |
| `ssh operator@production.example` | Existing production runtime                              | Optional separately scoped production health/policy/version comparison; never the outage-injection or destructive test backend |

### Read-only readiness checkpoint

SSH access to all three supplied remote development hosts works. Local Windows
and the ADB-connected ARM64/API36 Android device respond. This is environment
readiness—not application/build or offline qualification.

- Windows has the pinned pnpm, Python3.13, JDK17, Android SDK and Electron. The
  local PostgreSQL database is reachable in a read-only transaction and the
  documented active dev account exists. FastAPI on8000 is not running yet.
- Mac has Xcode, simulator runtimes and managed Python3.13 already installed;
  its original venv is3.11 and its default pnpm differs from the candidate pin.
  Prepare candidate-owned dependencies without altering that environment.
- Ubuntu has Python3.13, Electron dependencies, the sibling extension, an active
  X11 session and an isolated Xvfb option. Actual GUI/browser access is unverified;
  empty SSH `DISPLAY` alone is not a blocker. About37GiB disk remains (92%used).
- JP has4CPUs, roughly8GiB RAM and35GiB disk free, but lacks the backend/tooling
  stack; unattended administrative access is not established. The user selected
  the existing Windows dev backend, so JP preparation is not required.
- Checkouts differ: Windows `2e61f38ee`, Mac `62276204`, Ubuntu `fed3f617`.
  Freeze/distribute one candidate without resetting or switching user checkouts.
- Native installed build correspondence and provider health remain unverified.
  Provider setting presence is not successful provider operation. Android camera
  and microphone permissions are currently not granted; preserve user choices.

Safe preflight artifacts are in ignored `.tmp/audit-readiness/`. No builds,
installs, migrations, app/simulator lifecycle changes or production access ran.
Confirm supported targets and exact build identities before executing each lane.
Missing targets remain **unverified**, not implicit passes. A dev build supports
attribution, not a release-performance claim.

### Initial product inventory

The table groups related controls, not final test cases. Enumerate each supported
entry, mode, action and representation, then assign the approved qualification
depth: complete Desktop/Mobile rows, declared extension scope and targeted Web
safety cases with explicit exclusions.

| Feature / surface            | Scenarios and independent dependencies                                                                                                                                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Navigation                   | Home hubs, Continue, recent activity, cover previews, resume/deep-link entry, return navigation; current local progress versus saved server projection                                                                            |
| Library                      | Books/collections/details, Audiobooks and Comics shelves; cover variants, local search, filters/sort, deep pagination, open targets, removal/organization, partial versus empty sets                                              |
| Reading                      | EPUB and plain text, managed/operator sources, chapter directory/TOC, next/previous/jump/resume, inline images, highlights, notes and lookup; exact document and bookmark                                                         |
| Podcast                      | Feed/episode library/details/history, artwork/fallbacks, normal and intensive listening, subtitle availability, speed/seek/sentence hotkeys, playlists/channel order, Live CC, discovery/search/subscription                      |
| Podcast lists                | Favorites/playlists, create/rename/membership/reorder/delete, offline projections, conflicting edits and replay; distinct from audio download                                                                                     |
| Audio content                | Podcast downloads; Audiobook managed/operator/RSS catalogs, chapters/transcripts, casual/timeline modes, resume, local files and streaming, pause/background/restart, partial/interrupted downloads                               |
| Visual reading               | Comic CBZ/ZIP/CBR/RAR/image-page EPUB where supported; PDF raster and interactive modes; manifests, covers/pages, adjacent pages, OCR completion, backward resume; PDF.js binary/Range and WebView HTML separately                |
| Saved results                | Dictionary sources and structured results; contextual initial explanation, simplification and completed OCR/text; source/prompt/explanation-locale identity versus live follow-up conversations                                   |
| Vocabulary                   | Wordbooks, highlights, mastery, unfamiliar items, search/paging; offline edits, complete revisions and Unicode identity                                                                                                           |
| Content notes                | Read/create/edit/delete/reopen, conflict preservation and version/tombstone ingestion; explicitly identify clients without a Notes UI                                                                                             |
| PDF annotations              | Real selection/geometry, create/delete/history, revision conflict, native host bridge, pending indicators, cold reopen and exact replay                                                                                           |
| Learning                     | Sentence Study and Sentence/Reading/whole-episode Review, hub/prepared queues/material, CLEAR/unclear/assistance/undo/completion, session resume and evidence; server scheduling remains authoritative                            |
| Podcast Clips                | New/due selection, complete ordered sessions, exact short-audio readiness, answers/restart/replay, preparation and pinned-byte limits; separate FSRS owner                                                                        |
| Learning activity            | Reading/Study/audio intervals, completion/activity projection, offline journal, receipt/inclusion, native versus JS timing; no double counting                                                                                    |
| Statistics                   | All time windows/charts/feed ranks/weak points, local contributions, partial/as-of presentation, midnight/timezone/DST and reconnect inclusion                                                                                    |
| Voice practice               | Saved final history versus live recording, recognition, scoring, speech and conversation; microphone denial/zero input, cancelled streams and reconnect                                                                           |
| Preferences/settings         | Locale/RTL/theme/learning options, runtime/server settings, offline saves/reopen/replay, cache controls; clear preserves business records/downloads                                                                               |
| Content imports              | Normal chooser/upload/import, owned originals and resumable sessions, partial/interrupted queue, restart/reselection, indexing status, destination removal; processing remains backend-owned                                      |
| Account capabilities         | Sign-in versus verified retained access, profile/avatar, saved accounts, credential expiry, A→B→A, logout/removal/revocation, deployment/profile changes                                                                          |
| Additional provider surfaces | Scenario roleplay, contextual follow-ups, generated images, OCR/ASR initiation, remote subscriptions/discovery, billing/admin, Video/YouTube if exposed; explicit online-only contracts and retained/recovery UX                  |
| Extension integration        | Highlights/wordbooks/mastery/lookup caches and queues, dynamic pages/captions/YouTube activity, activation/revocation, worker lifecycle and cross-client consumption; extension-owned protocol, not assumed app-journal semantics |
| Shell and lifecycle          | Cold launch/deep link, route chunks/fonts/icons/locale bundles, app/SW/native updates, focus/resume/multiple tabs/windows and version skew; not covered merely by feature registration                                            |

Include relevant identity dimensions: account/backend/profile, source/format,
content revision, thumbnail/large/original, locale versus explanation language,
query/filter/page, playback mode and downloaded/prepared availability. Never
silently substitute a different document, version, account or content source.

“All scenarios” means an accountable finite inventory of supported journeys and
applicable states—not a claim to test every possible hardware failure or an
excuse to sample a few convenient pages. Equivalent low-level mechanisms may
share a contract test; every consumer/client still needs its own applicable
journey evidence. Record any deliberate reduction and its uncovered cells.

## 2. Agree expected behavior before declaring failures

For each row specify one of these contracts:

- **Retained local:** previously acquired eligible records/bytes restore under the
  correct admission/revision, without waiting for remote validation.
- **Prepared/downloaded only:** only verified prepared material or owned available
  files work offline. Unvisited/untransferred content is not promised.
- **Online-only action with local continuity:** generation/discovery/processing
  cannot succeed offline, but saved data stays visible, work remains safe and an
  honest direct recovery action is available.
- **Intentionally transient:** e.g. private no-store avatar bytes. Same-runtime
  continuity does not imply disk retention; a safe cold fallback may be correct.

Specify quota/eviction and temporary-age policy separately from revision-retained
content. Do not promise an unlimited whole-library download. Browser admission
and native retained admission have different contracts. Do not extend auth leases,
ignore no-store, fabricate future validation times or grant remote permissions.

The current reports do **not** establish a universal browser/PWA offline-shell
SLA. The user excluded the comprehensive standalone PWA cold-offline campaign
from this audit; do not imply that targeted browser checks establish that SLA.
Packaged Desktop and native shell/hosted-PDF dependencies retain their applicable
checks. Full interactive offline PDF support must not be inferred from retained
raster pages or annotations.

## 3. Passive tracing: explain each dependency

Reuse existing owners and harnesses. Add only missing opt-in observation points;
no new cache owner, analytics database or polling-based warmer.

### Observation points

| Boundary                     | What to observe                                                                                                                                                                    |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User action / route          | Action start, normal entry path, selected scenario/client, focus/lifecycle and actual readiness                                                                                    |
| Local-data runtime           | Query result/coverage, commit start and actual completion, recipe selection/candidate/skip/result, snapshot publication, sync/replay state                                         |
| Content/media owner          | Warm/disk/network/transient source, cache-only versus ordinary read, file reopen/miss, publication completion, retention eligibility, lease/decode failure and eviction/withdrawal |
| Identity/candidate selection | Candidate field and variant; version-present and equality/mismatch flags; preparation/display correspondence, not raw descriptors or signed URLs                                   |
| API transport                | Attempt/start/settlement, initiating owner, classified route/method, timeout/cancellation/retry, status, body/transfer byte definition and request correlation                     |
| Actual network               | Backend/edge/provider/native-media request ledger, including requests bypassing JS fetch and Service Worker traffic; attempted versus actually received separated                  |
| Rendering/media              | Metadata actionable, image decoded/displayed, actual page rendered, valid audio advancing/seeked, transcript present and controls responsive—each separate milestone               |
| Local mutation/replay        | Durable acceptance, pending operation, timeout/late completion, remote receipt and newer-edit/conflict handling; a UI success flag alone is insufficient                           |

Starting seams are `LocalDataRuntime`, `MediaReadCache`, the shared API request
observer, existing backend request IDs, and `enablePersistenceTrace()` /
`persistenceSnapshot()`. The current 256-event ring primarily describes JSON
persistence; it does not already trace the entire application. The API observer
currently provides pathname-level completion data, not a complete sanitized,
correlated native/edge request ledger.

For the cover pilot, join the normal UI action and actual visible/decode milestone
to candidate selection → admission → memory/durable read or miss → remote
acquisition → publication → later reopen → decode/display. Observe only stages
that actually occur; unknown attribution stays unknown. Compare Continue and
shelf usage by exact item/revision and selected variant, not title alone or assumed
cache-key equality. List/large cover selection and Podcast artwork admission can
differ. A working control is useful but does not qualify another owner. Add only
the missing opt-in events, using run-local aliases and finite result categories;
never export account IDs, paths, credentials, signed URLs or content payloads.

Distinguish four independent signals: OS connectivity, app/Query online/focus
state, selected backend reachability and actual request outcome. A device can be
online while its backend is down; a Local-Only loopback server can work without
public internet. `navigator.onLine` or a mobile connectivity flag is not proof.

### Safe correlated output

Use run-local opaque action/resource/request/operation aliases, fixed enums,
numeric durations/counts and explicit stage results. Illustrative output:

```text
A12 library.open
  R3 metadata: local query -> complete -> actionable
  R4 cover: candidate=flat-thumbnail -> disk miss
  R4 cover: preparation/display identity equal=false
  Q8 image request: backend -> deadline -> unavailable
  R4 display: fallback shown; metadata remains usable
```

This is a proposed format, not a recorded execution result. Correlate producer
and consumer without exporting real account IDs, cache keys, content paths,
capabilities, URLs, tokens, cookies, learning text, provider payloads or raw errors.
Redact/classify before writing artifacts, not after saving a raw authenticated
HAR/netlog. Observe only fixed safe response-policy/header categories.

Tracing is bounded, opt-in and off in normal builds. Report dropped events and
capture windows; incomplete attribution cannot establish “no requests.” Export
sanitized per-scenario artifacts explicitly, without uploads. Never read/poll
storage to create the state being measured. Inspect retained files/read-only
storage only in a separate diagnostic phase or after the measured process stops.

## 4. Online/offline scenario-state matrix

Apply every required transition to Desktop/Mobile manifest rows and the declared
extension scope. For standalone Web, execute the targeted safety cases defined
above, rather than every screen×T01–T15 combination. Record user-approved deep
Web exclusions as out of scope, genuine non-applicability as N/A, and missing
required evidence as unverified; do not leave unexplained empty cells.

| Case                                | Setup and transition                                                                          | Main assertions                                                                                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| T01 Empty online                    | Fresh owned scope, ordinary UI login/entry                                                    | Real acquisition and owner attribution; metadata and assets independent; no implicit unlimited downloads                                             |
| T02 Natural warm return             | Normal use, leave/return/focus same process                                                   | Record memory versus durable versus transport hits; no duplicate request/decoding churn or unnecessary work                                          |
| T03 Backend unavailable             | Device remains online; selected API blackholes or returns 503                                 | Existing data remains usable; deadline cannot block local reads; bounded attempts, honest partial/missing states                                     |
| T04 Offline navigation              | Disconnect after natural use; navigate via Home/Library/deep link and neighbors               | Retained exact data/bytes/actions work; misses have safe recovery; no wrong source substitution                                                      |
| T05 Cold offline restart            | Stop whole client process, retain owned storage, relaunch without remote transport            | Distinguish shell startup from metadata, cover/page/audio/text and pending-state restoration; no Metro/remote renderer dependency credited           |
| T06 Early interruption              | Predeclared short foreground window, abrupt owned-process stop                                | Report actual optional persistence; committed required writes/intents survive atomically; no warming/waiting until a pass                            |
| T07 Stale/aged restart              | Declared physical aging, plus separately labeled deterministic clock fixtures                 | Respect marked revision content versus temporary expiry, admission and quota; refresh failure does not fabricate freshness or withdraw valid content |
| T08 Reconnect                       | Restore transport/focus after outage                                                          | Bounded refresh/replay, stable visible content, no flicker/lost local edits/duplicate effects, exact progress/inclusion and direct recovery          |
| T09 Failure during acquisition      | Hold/drop headers/body or one media dependency; interrupt a genuine transfer                  | Distinguish response start from validated bytes/local publication; preserve prior usable data; safe cancellation/partial downloads                   |
| T10 Failure during mutation         | Local edit, lost genuine reply after server commit, late/out-of-order ACK, restart/newer edit | Exact pending identity preserved; single server effect; old ACK cannot remove newer work; same entity ordering with unrelated progress               |
| T11 Terminal/access/version changes | Controlled 401/403/404/410/409, revision replacement, logout/removal/A→B→A                    | Correct domain-specific withdrawal/expiry handling; no automatic retry storm, old callback publication or cross-account reuse                        |
| T12 Storage/availability pressure   | Missing/corrupt owned file, quota/eviction, unavailable local store or failed required commit | Honest readiness/failure; business records and explicit downloads preserved; no false successful save or silent repair of required work              |
| T13 Large/partial catalog           | Deep pagination/search/filter, short batches, virtualized cell reuse, incomplete sync         | Correct counts/coverage, local continuity, correct image identity, bounded background preparation and explicit missing tail                          |
| T14 Lifecycle/identity variants     | Background/resume, tab/window/worker retirement, locale/RTL, profile/origin and app upgrade   | No source/locale/account mixing, abandoned leases/retries, stale bridges or dropped pending work                                                     |
| T15 Calendar/activity variants      | Midnight/timezone/DST and replay inclusion                                                    | Known-day/partial projections honest; progress/activity not double counted; exact milliseconds/inclusion before presentation rounding                |

For an online-only action, the offline pass criterion is safe refusal/recovery
and preservation—not a fabricated successful cloud result. Unacquired bytes may
legitimately be missing; incorrectly skipped preparation or an advertised retained
resource that cannot reopen is a different failure.

Use valid real image/audio/document formats. Synthetic bytes such as
`0123456789` can prove storage/Range mechanics, not decoded playback. Observe
native image display and real render/media evidence where callbacks alone cannot
prove the claim. Human speech accuracy/audibility remains a separate qualification,
not something a player-state flag proves.

## 5. Fault isolation and profiling method

### Controlled execution first

Use an isolated **real FastAPI/PostgreSQL backend, real local/dev accounts,
actual delivery protocol and normal UI actions**. Reuse the existing development
account for representative baseline journeys after confirming the intended
backend. Use additional real dev accounts, created/authenticated through normal
product APIs, or disjoint owned content for parallel mutation/isolation journeys.
This is real database-backed behavior, not fabricated auth, SQL business seeding
or mocked successful reads/ACKs.

Use the **Windows real dev backend** selected by the user, with a task-owned
listener on an unused port and the actual local PostgreSQL/dev account. Do not
replace the user's running5173 renderer or alter production bindings. Verify the
selected private LAN endpoint from Mac, Ubuntu and Android after startup; being
on the same network is not proof that Windows firewall/routing allows access.
Use scoped forwarding if needed rather than broadly changing firewall policy.

Preserve the existing dev database and account history. If candidate schema or
fault testing needs isolation, use an owned real database/content copy instead
of destructively changing the original. Record exact application/DB versions,
resource capacity and cleanup/persistence policy. JP remains unused. Local-Only
qualification still runs the actual packaged sidecar, not a remote replacement.

A fake successful response cannot qualify acquisition/save/replay. Unit/mock
fixtures remain supplemental negative/contract probes only. The user permits
bounded real-provider fixture calls through existing local/production secret
configuration. The app/host-local credential mechanism consumes secrets privately:
no direct secret-file inspection, plaintext credential tool arguments, environment
dumps, exports into model context or values in diagnostics. Normal authentication
must still occur through the product UI/API, not storage injection. Prefer local
configuration; do not reconfigure production or use its user data as a test fixture.
Unconfigured/unreachable providers remain unverified. Avoid large uploads, long
sessions and unbounded retries; real publisher downloads use the normal owner
and valid playable files.

Inject only declared negative faults or delays into real responses. Provide
separate switches for API, edge, provider, shell and individual asset families.
Model both transport stalls and immediate 5xx; an “offline” browser toggle alone
cannot reproduce a live-network server outage.

Verify blocking independently:

- Web/PWA: include Service Worker-originated traffic and browser transport cache.
- Desktop: include renderer, Electron main, native protocols/downloads and sidecar
  transport; preserve Chromium sandboxing. A routed page is not an entire client.
- Mobile: include native audio/Media3, Expo/native file transport, WebView and JS
  networking; check native/backend ledgers, not only a fetch wrapper.
- Extension: include content scripts, popup and background Service Worker
  requests/replay, with normal worker suspension rather than a permanent debugger.

No production restart, outage injection, destructive write or load test. A later
approved production read-only diagnostic can corroborate response policies/version
skew, but reading/listening itself may write progress; production workflows need
separate authorization and must not use the previously exposed pasted token.

### Causal checks before a fix

For each failing scenario record a falsifiable explanation and test one variable
at a time, preserving account, content revision, build, entry and cache profile.
Classify: unsupported guarantee, never-acquired/skipped preparation, wrong
identity/variant, no-store/retention policy, optional failed/late publication,
expiry/eviction, admission/denial, missing/corrupt bytes, transport/version skew,
decode/shell failure, local commit/replay ordering, or UI blocking/rerender churn.

The current cover leads are seeds, not the whole answer:

- Observe actual Comic response policy and whether durable publication occurs.
- Observe flat thumbnail/audiobook fields encountered versus skipped preparation.
- Compare preparation and visible-card identities and reopen the exact file.
- If those identities match and verified local bytes reopen for an affected miss,
  the identity hypothesis is falsified for that case; inspect decoding/ownership.

The trace should explain the failure and a control success. Do not replace a
missing explanation with increased deadlines, generic suppression or bigger TTLs.

### Profiling

Measure from the declared user action to each semantic milestone, then collect a
predeclared 2–5-second post-ready background window. Report request/byte costs,
queued storage time, UI/JS/native thread work, rerenders, CPU/RSS, file/lease counts
and audio responsiveness separately.

Use browser/Electron performance traces, React profiling, native JS/native
profilers and local backend request/DB/provider timing when attribution is needed.
Do not infer a memory leak from RSS growth or OS TCP acceptance from HTTPS success.
Avoid heap dumps of personal accounts; deep allocation work uses owned fixtures.

Run measured clients on an otherwise idle host, sequentially rather than alongside
builds/full gates. Compare instrumented attribution with minimally instrumented
acceptance to identify observer overhead. Record all raw runs and repeat counts;
three samples yield median/max, not a credible p95. Agree regression budgets before
turning observations into CI thresholds; do not change existing budgets to pass.

## 6. Execution phases and decision gates

1. **Contracts and inventory.** Produce complete scenario/client applicability,
   supported target/device list, expected local/transient/online-only guarantees,
   fixture ownership and environment-restoration checklist. Unresolved product
   promises and missing targets are visible blockers for their cells.
2. **Observability and approved pilot.** For the selected server-connected Desktop
   Home-page pilot, agree its precise journey and assertion boundaries. Present
   concrete real-UI automation, fault scopes, expected results, observers and
   ownership/closeout, then obtain execution approval. Observe the online baseline plus warm and normal cold
   behavior under the two separately proved fault conditions. Use a relevant
   natural working control where available, not a fabricated successful response.
   Add only missing passive hooks; report overhead, dropped events and unknowns.
   Pilot results are not full coverage. Diagnose/fix a demonstrated pilot defect
   using phases 4–6, but do not start breadth until the user accepts the method.
3. **Breadth audit after acceptance.** Once the user accepts the demonstrated pilot
   workflow and authorizes broader execution, automate full applicable journeys in
   bounded domain/client batches, Desktop first. Every row receives real evidence
   or an explicit fail/blocked/unverified result. Keep first failures; do not retry
   a measured journey into a pass or substitute suite totals for UI observations.
4. **Deep causal diagnosis.** Investigate observed failures and uncategorized
   requests, reconcile producer/consumer identity, durable publication/reopen and
   rendering, and verify each proposed cause against a control/refutation. Cluster
   only proven shared causes; a source hypothesis or log label is not causation.
5. **Scoped fix.** Record the concrete cause, affected consumers, expected change
   and regression boundaries before implementation. The user authorizes main to
   fix demonstrated defects without a separate per-fix question. Preserve the
   original failing evidence, freeze the changed candidate/patch identity, and
   change the correct owner while preserving privacy, revision/admission and write
   rules. Verification agents do not implement or commit application fixes.
6. **Verify → commit → notify.** Repeat the original real UI journey and affected
   client boundaries, then run reliable change-scoped static/regression checks.
   Use broader gates only where impact/coverage warrants them. For shared writes,
   exercise real writer → backend → independent reader. Repeat affected
   cold/outage/reconnect paths on matching artifacts; a Web pass is not native
   evidence. After successful verification and closeout, commit the logical part
   through normal hooks and notify the user with the actual outcome, commit,
   evidence and remaining limits. A blocked/unresolved repair is not completed;
   a notification does not authorize breadth, push or release.
7. **Coverage/restoration handoff.** Publish accountable coverage, causes,
   before/after evidence, limitations and exact build/device identities, and
   independently verify environment restoration. Push, merge, production
   deployment and release remain separate unauthorized decisions.

### Parallel execution: one pipeline per client lane

The user previously requested pipeline parallelism and verification subagents.
Retain that execution method after pilot acceptance and authorization of breadth,
with independent lanes on the supplied machines and at most three verification
children. The first pilot has one owned controller; the diagram below describes
later breadth, not permission to start every client during pilot design.

```text
Freeze candidate + real dev backend ready + fixture ownership
       |
       +-- Windows lane --> build --> ordinary population --> faults/restart
       |                                               --> recovery --> evidence
       +-- macOS lane ----> build --> ordinary population --> faults/restart
       |                                               --> recovery --> evidence
       +-- Linux lane ----> build --> ordinary population --> faults/restart
       |                                               --> recovery --> evidence
       +-- Android lane --> build --> ordinary population --> faults/restart
       |                                               --> recovery --> evidence
       +-- iOS lane ------> build --> ordinary population --> faults/restart
       |                                               --> recovery --> evidence
       +-- Extension lane > build --> ordinary population --> worker/outage
                                                       --> replay --> evidence

Each lane starts its next stage as soon as ITS prerequisites finish.
                         |
              Merge complete manifest / verify findings
                         |
                  Approve scoped fixes
                         |
             Repeat affected lanes + final full gates
```

Targeted standalone Web checks are scheduled within host lanes; do not instantiate
an exhaustive Web/PWA OS/engine/offline campaign. Windows, macOS and Linux Desktop
still qualify their shared Web-rendered UI completely. Each in-scope client/domain
item can flow independently through build/manifest → natural online acquisition
→ required faults/reopen → reconnect → artifact checks.
Use `pipeline`, rather than a global barrier between every conceptual phase.
Barriers are justified for common backend readiness, cross-client write/read
rendezvous, full-result deduplication and the final coverage synthesis. Report
failed/null stages as failed/blocked/unverified cells; never filter them out of
the denominator.

#### Ownership and contention rules

- **Candidate consistency:** read each remote checkout's own `AGENTS.md`, HEAD,
  dirty state and environment first. Do not pull/reset/switch branches over user
  changes. Transfer an exact hashed candidate into an owned build copy when
  existing checkouts differ; no worktrees without explicit permission. Freeze
  any owned patch set too, not just a commit while testing drifting JS/native code.
- **Separate profiles/accounts/artifacts:** every lane owns its browser/Electron
  profile, ports, real dev account or namespace, fault switch and artifact root.
  Authentication is through normal login. No agent sees another lane's secrets
  in prompts/logs, changes production learning records, or clears global storage.
- **Shared device locks:** one controller per physical ADB device, iOS simulator,
  application install, profile and port. Windows Desktop and Android can be
  independent agents, but not competing controllers of the same phone. iOS and
  macOS functional work can overlap only when they do not alter shared resources.
- **Host performance locks:** builds and unrelated profilers cannot run during a
  measured sample on the same host. Functional checks on different hosts can run
  concurrently; timing comparisons use a quiet host and a controlled backend.
  Either serialize timing-sensitive backend work or use equivalent isolated
  backend instances. Parallel-load observations are labeled, not treated as clean
  standalone performance numbers.
- **Independent failures:** use lane-local transport gates/forwarders for API,
  edge/provider/asset faults. Never stop the shared dev server mid-test in another
  lane. A real backend process-stop case has a dedicated instance or exclusive
  lease. Host-wide network changes cannot cut off the SSH coordinator; transport
  scopes and independently observed ledgers must prove exactly what was blocked.
- **Cross-client checks:** coordinate a real writer → backend commit → different
  client reader for notes/lists/preferences/mastery/progress/activity/review as
  applicable. Observe exact receipt/effect identity; do not manufacture successful
  responses. The extension's own replay guarantees are evaluated separately.
- **Code ownership:** verification agents inspect/build/run tests/profile and
  export evidence; they do not concurrently implement features or commit fixes.
  Main-agent synthesis determines shared causes and owns changes after approval.
- **Safe restoration:** preserve original accounts, installed native artifacts,
  radio/clock state, user checkouts and existing listeners. Any install/update must
  have an in-place/restore contract first; never uninstall/wipe to bypass a failure.
  Remote cleanup touches only identified task-owned processes/files/services.

Production has one real user—the owner. That makes accidental test mutations
**more**, not less, important to avoid. Use the real dev environment for failure,
write/replay, load and account-isolation campaigns. Reuse existing runners
pragmatically; do not build a general testing framework unless an observed gap
needs it.

## 7. Existing foundations and evidence limits

Reuse/extend these, after verifying their source/build correspondence:

- `packages/shared/src/localData/runtime.ts`
- `packages/shared/src/clientCache/media/mediaReadCache.ts`
- `packages/shared/src/clientCache/persistenceDiagnostics.ts`
- `packages/api/src/auth.ts` — `subscribeApiRequestObserver`
- `apps/web/e2e/client-media-home.spec.ts`
- `apps/web/e2e/cover-delivery-managed-live-backend.spec.ts`
- `apps/web/e2e/podcast-offline-audio.spec.ts` — storage/Range, not valid playback
- `apps/web/playwright.config.ts` — distinguish Vite fixtures from production PWA
- `apps/desktop/scripts/client-cache-first-paint.e2e.mjs`
- `apps/desktop/scripts/library-live-backend.e2e.mjs`
- `apps/desktop/scripts/route-performance-probe-lib.mjs`
- `apps/mobile/scripts/cache-first-paint.e2e.mjs`
- `scripts/testing/cache-natural-population.mjs`
- sibling extension `packages/test-harness/src/extension.ts`,
  `tests/e2e/offline-wordbook.spec.ts` and
  `docs/playbook/real-page-interaction-incident-diagnostics.md`

The [2026-10-06 functional qualification report](2026-10-06-local-first-final-qualification.md)
records genuine tested Android, iOS simulator and Windows/Linux Desktop journeys
and passing final gates. Do not reset that history to “not run,” or promote it to
universal route/client/physical-device/release/performance certification. Its
artifacts came from a different frozen checkout; establish correspondence before
reusing results against the current candidate. Earlier source-only reports and
failed runs remain historical evidence, not necessarily current blockers.

Prepared-cache fixtures, metadata tests with mocked images and same-process warm
returns remain useful contract evidence; none alone proves natural population and
cold offline image/media restoration. Source registration is not runtime coverage.

## 8. Deliverables and completion criteria

Keep raw/sanitized runtime artifacts in an ignored directory such as
`.local/local-first-runtime-audit/<run>/<client>/<scenario>/`; keep only safe plans
and summaries in tracked docs.

Deliver:

- scenario/client coverage manifest, with declared cache layers and guarantees;
- source/build/backend/Worker/device/version and artifact hash manifest;
- actual UI automation action ledger and visible/decode/readiness outcomes;
- sanitized, correlated request/storage/render/replay timelines and per-scenario
  counters, separating attempted requests, genuine receipts and local reopening;
- expected versus observed behavior, latency/cost samples, observer overhead,
  dropped-event counts and unexplained attribution;
- pilot workflow acceptance and broader-execution authorization checkpoints;
- verified cause list with affected consumers, evidence, rejected alternatives and
  proposed/final fixes; initial cover leads are not automatically confirmed runtime causes;
- before/after qualification and exact cross-client mutation receipts/effects;
- cleanup receipt, missing environments and remaining product decisions.

Use these outcomes: **PASS**, **FAIL**, **BLOCKED**, **UNVERIFIED**, **N/A with
reason**, and **OUT OF SCOPE with the approved reduction**. A correct online-only
limitation can pass its explicit recovery contract. Excluded standalone Web deep
campaigns are not passes; missing required targets cannot use this exclusion.
No empty/unknown cell becomes green.

Completion requires every approved in-scope inventory row accounted for, every
fix verified on its affected real clients, no lost/duplicated accepted writes or
account/revision leakage, honest missing-content UI, and restored environments.
Required-case qualification remains open while required targets are unverified.
Label the final claim **full Desktop/Mobile scenarios plus targeted Web checks**,
with the extension's own scope reported separately—not universal browser/PWA
offline qualification.
Physical power-loss, arbitrary hardware capacity and long-term soak are distinct
campaigns; do not claim those from process-kill or clock fixtures.

### References

- [Local data](../playbooks/local-data.md)
- [Client read cache](../playbooks/client-read-cache.md)
- [Application performance benchmarking](../playbooks/application-performance-benchmarking.md)
- [Desktop E2E automation](../playbooks/desktop-e2e-automation.md)
- [Mobile CDP/ADB debugging](../playbooks/mobile-cdp-adb-debugging.md)
- [Visual automation verification](../playbooks/visual-automation-verification.md)
- [Post-change verification](../playbooks/post-change-verification.md)
