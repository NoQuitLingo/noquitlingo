---
name: PDF Runtime
description: Current contracts for indexed PDF identity, PDF.js worker loading, verified page-tree optimization, page assets, thumbnails, and reader verification.
---

# PDF Runtime

Use this playbook before changing PDF indexing, bundles/assets, PDF.js, Web/Desktop
PDF UI, or the Mobile PDF WebView.

## Ownership Map

| Concern                                                     | Owner                                                           |
| ----------------------------------------------------------- | --------------------------------------------------------------- |
| PDF metadata, page rendering, and bundle page refs          | `app/services/content_providers/pdf/provider.py`                |
| PDF source identity compatibility API                       | `app/services/content_providers/pdf/source_identity.py`         |
| Shared immutable source snapshots (legacy mutable PDF/EPUB) | `app/services/content/core/source_snapshot.py`                  |
| Managed PDF directory and file-only jobs                    | `app/services/content/reading/managed_pdf_read.py`              |
| Managed whole/Range/HEAD byte delivery                      | `app/services/content/core/managed_byte_response.py`            |
| Optional delivery authority and negotiation                 | `app/services/content/core/content_delivery.py`                 |
| Per-document optional delivery transport                    | `packages/shared/src/utils/pdfDelivery.ts`                      |
| Flat/hierarchical page-tree attestation                     | `app/services/content_providers/pdf/page_tree_policy.py`        |
| Serialized/bounded PDFium work                              | `app/services/content_providers/pdf/runtime.py`                 |
| Authenticated bundle and asset HTTP boundary                | `app/api/routers/content_interfaces/content_bundle.py`          |
| PDF.js worker and document options                          | `apps/web/src/views/pdf/pdfDocumentLoader.ts`                   |
| PDF.js compatibility worker entry                           | `apps/web/src/views/pdf/pdfWorkerCompat.mjs`                    |
| NoQuitLingo PDF.js patch                                    | `patches/pdfjs-dist@*.patch`                                    |
| Worker/patch release contract                               | `apps/web/scripts/check-pdf-worker-bundle.mjs`                  |
| Desktop/Web reader                                          | `apps/web/src/views/pdf/PdfReaderView.tsx`                      |
| Native reading-time owner                                   | `apps/mobile/src/features/pdf-webview/usePdfReadingActivity.ts` |
| Mobile WebView reader                                       | `apps/web/src/views/pdf/MobilePdfReaderView.tsx`                |

## Reader Boundaries

The two reader entries share content contracts but not the same UI or request
shape:

```text
Web / Electron
  /pdf/:itemId
    └─ desktop reader, including a bounded page-thumbnail sidebar

Mobile native app
  native PDF screen
    └─ WebView with the packaged PDF reader shell
         └─ PDF.js pages from the selected account's API

Older mobile builds still load /mobile-pdf/:itemId on the website.
```

Web/Desktop PDF and native-hosted Mobile PDF fold top chrome on downward scroll and reveal it on reverse travel. EPUB uses the same focused `@noquitlingo/shared/reader-chrome` direction owner, including native prose/image-page renderers and the native PDF visual fallback. Chrome is a translated overlay over a stable reader viewport, not an animated grid row/height. Reserve its measured height once in scrollable content (never toggle that inset on collapse), so folding cannot resize, rescale, or reposition pages. Only user wheel/touch/keyboard/scrollbar input owns folding; programmatic resume and page jumps must not hide the header. Open tools remain visible, and Web Tab/Escape reveals controls for keyboard access. Fold chrome without unmounting the reader, changing page identity, or writing progress.

Long Mobile PDF header titles use the same measured `OverflowMarquee` as Desktop Podcast titles: constrain the title viewport to the available width, loop only on overflow, remeasure after title/viewport changes, and preserve keyboard-focus/manual scrolling plus reduced-motion behavior. Hover pause applies only to real hover devices, not sticky touch hover. Keep title/page-count geometry stable while metadata and resume resolve; viewport observers must compare all currently visible pages, not just one callback's changed entries.

Do not infer Mobile behavior from `/pdf`, or Desktop behavior from `/mobile-pdf`.
A benchmark must use the supported entry and verify the native action, WebView
target when applicable, and final route.

### Native-hosted reader session

`WebViewPdfReaderScreen` creates a new immutable session for each native reader
lifetime: full account/backend scope, source ID and random session ID. Version 1
is explicitly leased with a finite `displayUntil`; version 2 is explicitly
`admission: "retained-local"` with `displayUntil: null`, issued only by the native
auth owner for a verified retained binding. A saved profile alone cannot issue it.
Use `isPdfReaderSessionAdmitted` and `pdfReaderSessionDeadline`, never a fabricated
future expiry or a numeric comparison with null. A batched A→B→A still replaces
the WebView, including re-admission to the same scope.
Android WebView also reports same-document history updates through `onLoadStart`.
Ignore callbacks with `loading: false`: they do not replace the JavaScript document
or reset bridge request IDs. An actual subsequent document load still retires and
recreates the native session and its business ports. Treating every history callback
as a reload can repeatedly replace the reader before its first canvas paints.
Scope retirement immediately rejects old callbacks, sends a scoped `RETIRE`,
and stops the old view. React StrictMode cleanup alone must not stop a view that
the matching setup will reuse. Explicit reload creates a new session; revision
conflicts offer a direct reload instead of an automatic retry loop.

A retained version-2 bootstrap can omit the bearer; its manifest/bookmark/annotation
ports remain admitted without an expiry timer. Missing/cleared credentials defer
HTTP, not local reads. Leased version 1 still requires its bearer and deadline.
Every bridge operation retains finite deadlines, bounds, session/source checks and
native epoch fences; explicit RETIRE/pagehide/logout/revocation still retire all
ports. Raster restoration is cache-only. Speculative preview acquisition needs a
current native token and synchronizable runtime; retained admission alone cannot
start it. Admission and a packaged shell alone do not make PDF.js bytes available
offline. Use the [automatic page cache](#automatic-pdf-page-cache) for offline reading instead.

Metro runs `apps/mobile/scripts/prepare-native-pdf-reader.cjs` to build a
self-contained reader from `NativePdfReaderApp`, including its worker, CSS,
translations, decoders, fonts, CMaps and licenses. The native loader verifies the
packaged size and SHA-256 before admitting the HTML. The profile's backend origin
sets the WebView's logical same-origin base, not the source of the HTML.
Navigation outside the initial shell is denied. Only this document's scoped API calls use the profile's backend;
never fetch the shell from that backend or fall back to the website. Keep the
website's `/mobile-pdf` route for older binaries.

Test a packaged build with the website unavailable, then block the API separately
to distinguish retained metadata/preview from missing document bytes. Suppress
WebView's built-in diagnostic error page; the native overlay owns Retry, visual
fallback and Back without exposing native domains, URLs or descriptions.
PDF.js text spans must opt back into pointer events inside the inert text-layer
root. Each page wrapper is `select-none`, with the text layer explicitly
`select-text`: this creates a page-local selectable island for WebKit long-press
instead of allowing the native range to start in reader chrome or another page.
In the backend structured text layer, position visual lines and keep their words
in inline flow at the extracted boxes. With independent absolutely positioned
words, WebKit can start a long-press range on an earlier line before the app
receives it. Do not shorten the reported range or clear a live native range
on `touchstart` before WebKit can move its selection handle: those adjustments
may intentionally span more than one line. Verify the first native selection, then
save and reopen both single-word and cross-line highlights. A synthetic browser
Range alone does not verify WebKit's initial hit or selection.

Bootstrap credentials are injected into an ephemeral JS object and consumed into
in-memory token storage, never into the browser account registry or legacy token
keys. `AuthService` host-owned mode sends bearer requests without cookies. The embedded
runtime delegates a 401 to a bounded, coalesced native credential request and retries
the original HTTP request once; it never renews credentials itself. Credential
replies are correlated to that request and do not restart the WebView. Native PDF.js
HTTP(S) reads use the same `AuthService` through the pinned display build's
`noQuitLingoFetch` callback: initial and Range requests omit cookies and a 401 retries
that exact request once, without replacing the PDF.js document or moving its
viewport. `withCredentials: false` alone is insufficient: stock Fetch still sends
same-origin cookies, which can mask an expired bearer. Seed a same-origin cookie
when testing omission and inspect Playwright `allHeaders()` or CDP extra-info
headers; the abbreviated header view is not evidence of cookie absence. Keep the
callback bound to this document/session and retain cancellation and retirement fences. Terminal
byte failures must not start a second UI-level credential/reload loop. Final denial
still withdraws protected content. Do not invent
an expiry or extend cached admission when a token changes. The configured backend
is immutable for this lifetime, including on a Vite dev port; a bridge command
cannot replace it. All commands and replies carry the session/scope/source
envelope; native message delivery additionally checks either the full reader URL
or the origin-only URL reported by Android's modern WebMessageListener. Keep this
message predicate separate from the strict full-path navigation/credential guard;
accepting a message origin must never permit navigation to another same-origin
page or bypass the session/scope/source envelope.

The native bootstrap uses `NativePdfReaderApp`, not the ordinary browser
AuthProvider/background-job tree. Keep browser-only renderer registration, analytics,
and desktop/activity initialization behind the lazy `browserRuntime` module: bind
browser auth before importing app modules, and finish browser initialization before
React mounts. Native PDF must not fetch that module just to open a document.
Decorative browser fonts and PWA registration belong to `browserAssets` through
that browser-only runtime. Do not put external font stylesheets or an automatically
injected service-worker registration script in the shared HTML: slow font CSS can
block module evaluation, while installation downloads unrelated offline-app assets
alongside the first PDF. Native/invalid entries use existing system-font fallbacks;
PDF-embedded fonts still load through PDF.js. Do not unregister an existing worker
or delete user stores to optimize startup. Existing installations may still serve
an older shell until their ordinary worker update activates. Verify this boundary
with the production-build PWA suite, not only the development server.
Android's before-content credential injection can lag a fast cached HTML/module
load. Bootstrap waits only while a native bridge exists and its bootstrap value is
absent, with a finite deadline and pagehide cancellation. Present credentials take
the immediate path; malformed/expired admission still fails closed. Do not replace
this rendezvous with a fixed startup sleep, browser-account fallback or relaxed
session validation. Exercise a deliberately delayed injection against built Web
assets; development module latency can hide the race.
Bind the native session before importing its reader modules; module loading and
locale initialization may then overlap, but React must wait for both. Browser
bootstrap still resolves locale and binds account routing before importing App.
Native PDF document loads yield once before allocating a worker and recheck the
captured session/signal; a same-turn retirement (including the development
StrictMode probe) must not start a disposable PDF.js worker.
Exact native assets use the same scoped/cookie-free HTTP owner for a HEAD capability
probe before Range reads. The display patch opts in only with streaming disabled:
large range-capable responses send no competing full-file body. Small files, missing
Range support, or HEAD 405/501 fall back once to stock GET; denial, cancellation and
network failures are not fallback signals. Preserve HEAD URL/revision authorization.
Fetch can expose a non-null stream object for a bodyless HEAD response. Validate
its PDF metadata, cancel that unused stream without reading/allocating document
bytes, and return a canonical null-body response to PDF.js. Drain cancellation
before releasing the serialized response owner; stream-object presence alone is
not evidence of an invalid HEAD or a reason to retry/fallback.
Mobile backend text-window selection waits for the resolved resume and first current
canvas. Do not extract page zero while the local bookmark is still resolving; release
normal text selection, bounded windows and their actionable failures after paint.
Canvas rendering is keyed only by document, page, and scale. Late backend/OCR text
and study-highlight updates must not clear or restart that canvas; the text layer
waits for the matching canvas and cancels independently when its inputs change.
Desktop/Web keeps a loading status over the active page until that canvas paints,
without unmounting the pending canvas. Canvas failure releases to the revision-bound
raster path; text-layer failure alone does not replace a rendered canvas.
Keep the eager bootstrap and PDF reader import graph off the shared root barrel:
use the focused `@noquitlingo/shared/accounts`, `/feedback`, `/page-progress`,
`/pdf-reader`, and existing `/client-cache` entry points. These re-export the same
owners, not parallel implementations. Vite serves every runtime barrel export in
development, even when the caller uses only one helper; unrelated feature hooks
can otherwise add hundreds of module requests to every new native WebView.
`pdfBootstrapImports.test.ts` checks the transitive runtime imports, not just the
reader's direct imports. Keep native development/Vite timings separate from
built-Web and Preview/Release measurements.
On initial document paint, prioritize the current page's canvas before mounting
adjacent-page renderers. Keep page-slot geometry and navigation intact; release
normal nearby-page rendering as soon as the current document paints, and fence
late render callbacks from replaced documents. UI tests must await the target
canvas itself: observing a bookmark/progress write does not mean that page's async
canvas has mounted or painted yet.
Its initial and live theme use the native resolved
theme through the real Web `data-theme` token selector, never WebView preferences.
Native owns PDF reading-time reporting to `/api/content/activity`: start only after
a page renders, accrue while focused/foreground within the interaction idle window,
and flush on blur/background/exit. Use `update_resume: false` with the indexed
document revision; PDF time contributes to Reading, not the Comic-oriented Visual
bucket. Activity never writes a resume anchor; bookmarks retain their own owner. The WebView sends only scoped rendered-page
and throttled interaction signals, not caller-selected durations. An ordinary browser at `/mobile-pdf` still uses
normal authenticated routing. The reader uses the shared manifest/local-bookmark
model: directory first, durable same-revision resume without HTTP, no zero-page
save on failed remote reads, and no late resume jump after user navigation. Same-version validation must not reload PDF.js merely
because a load-policy object was deserialized again. Programmatic scrolling keeps
its target until the matching viewport observation; intermediate page-zero
observations cannot become new progress. Annotation reads remain independent.

Embedded PDF manifest caching must use the existing native Expo SQLite owner, not a
second WebView IndexedDB database. Its session-bound cache bridge exposes this
document's projected manifest and read-only, bounded parts of admitted page
images: no SQL, paths, other resources/accounts, or caller-selected quotas.
Native validates keys and payloads and owns timestamps and limits. Bridge
requests are bounded, expire, and fail back to online reads when
storage is unavailable; retirement rejects pending replies. Native cache clears
notify the embedded cache after durable invalidation, while denial retires its
display immediately. Final native artifact verification remains on the delivery
checklist; browser mocks do not prove Expo SQLite or ADB behavior.

The native loading surface may show an existing full-page raster from the shared
page-image cache while PDF.js starts. This is explicitly a loading preview, not
interactive-reader readiness. Restore only after admitted manifest restoration and
a durable exact-revision bookmark read; a missing/corrupt/expired cache entry must
not issue image HTTP or delay the ordinary reader. No thumbnail substitution,
base64 bridge snapshot, new image store or WebView pool is needed. Withdraw the
preview on identity/revision changes, denial, expiry, clear, navigation, errors or
the matching real canvas. It never records reading activity or progress. After
that canvas, use [automatic page caching](#automatic-pdf-page-cache).
Measure preview decode and real canvas separately; a cache miss keeps the
normal loading path.

Durable page bookmarks use a separate, bounded `PDF_PROGRESS_REQUEST` bridge to
native business MMKV. It permits only read/CAS/list for this account and PDF;
there is no delete/clear operation, browser fallback, or arbitrary native storage
access. Cache clearing must not erase local bookmarks or pending synchronization.

PDF highlights use `features/annotations.ts` and the separate version-1
`/api/content/annotations/local[/replay]` protocol: exact source/revision,
stable client UUID, numeric historical IDs, immutable geometry, tombstones and
atomic operation/effect/receipt/Local-Only outbox. The native
`PDF_ANNOTATIONS_REQUEST` port owns business SQLite; the embedded reader must not
create an IndexedDB journal or fall back to HTTP mutations. The list carries
`complete` plus optional `conflict|restricted` admission, including empty lists.

The saved account-profile UUID partitions local storage; it is not the backend
annotation `user_id`. `AuthService.getVerifiedLocalSubject(scope, signal)` supplies
only the verified server subject under captured local admission, without HTTP or
credential/profile access in the annotation owner. Native retained authority has
no token-age prerequisite; ordinary browsers still need their verified, valid
session. Never derive this subject from an annotation reply or decode a token in
the feature. Replay and sweeps validate server ownership against that subject.
Historical pending rows keep their original UUID/geometry even if an older client
wrote the profile UUID into the local owner field; an ACK must not overwrite a
newer deletion or trigger repeated replay of an already accepted operation.

New creates retain 4096-character/256-geometry-element limits. Historical reads
preserve original text and all geometry within the 1 MiB business-record and
20,000-element bounds; an oversized record/512 KiB bridge packet yields fixed
`capacity`, never truncated highlights or an advanced sweep checkpoint. Only the
normalized search index is capped. Deletes keep UUID/numeric tombstones. Old
unversioned rows are not silently rebound to the current PDF.

`usePdfAnnotationState` observes committed local state. Successful action replies
trigger a local reread rather than replacing the list; late reads/writes from an
old account/revision cannot erase or resurrect newer state. Existing highlight
cards show pending/conflict/restriction copy; ordinary pending saves never add a
banner. Persistent recovery remains accessible without a selection: explicit
refresh for read/restriction failures, document reload for revision conflict, and
fixed capacity copy preserving originals. All 15 authored locales share these
keys. Refreshing highlights does not reload PDF.js or move the viewport.

Require SQLite/IndexedDB close/reopen and account/bridge interleaving regressions.
Actual native bridge behavior, populated schema upgrades, and packaged/native PDF
shell/document delivery need separate artifact-bound qualification; passing shared
storage tests cannot establish those runtime guarantees.

Backend native-text fallback is a separate, volatile window owner, not another
manifest snapshot. A window covers at most three pages of one exact PDF revision.
Keep at most two live requests, 24 checked pages and 4 MiB of projected text;
one page is capped at 512 KiB. Empty checked pages consume the page-count budget
too. Excess navigation cancels the oldest request; returning to a still-live
window reuses it. Each request has a 15-second whole-operation deadline and a
4 MiB response-body limit. Validate source, revision, page count and requested
page range before publishing. Failures are not successful empty windows and do
not auto-loop; explicit retry may re-read them. Scope retirement synchronously
cancels all windows. These are initial engineering bounds, not device benchmark
claims.

An HTTP-200 text response can contain `status: unavailable` with
`pdf_text_extraction_failed` for a page. Preserve this as a retryable window
failure, never as a successful empty-page check. Keep denial and revision handling
independent of UI. Show the window retry only when the current page finished
rendering without selectable text: a failed request does not mean the PDF.js
text layer is empty. Annotation reads have their own 15-second deadlines and
are aborted on scope/source retirement.

The embedded runtime forwards only successful scoped PDF progress and OCR
mutations via a fixed `PDF_CONTENT_CHANGED` operation. No request body, query,
backend diagnostic or credential crosses this event. Native progress changes use
`notifyContentProgressChanged`; OCR changes reuse the shared mutation-domain map.
Viewport movement alone cannot invalidate native learning previews as a saved
write. Retired sessions and foreign source IDs cannot publish these changes.

## Exact Document Identity

PDF optimization and derived assets are valid only for the indexed bytes they
describe:

- `document_revision` is the immutable SHA-256 asset identity exposed to clients.
- Bundle and asset requests resolve the accessible indexed PDF first and require
  the requested revision to match the current indexed resource.
- Legacy mutable-path work uses a verified snapshot so replacement cannot mix old
  metadata with new bytes. Managed publications instead bind immutable receipts
  validated during import; ordinary byte reads do not rehash/copy the whole PDF.
- The bundle's `page_count`, `pdf_load_policy`, page refs, and asset revision must
  come from the same source identity.
- Backend origin, account scope, source ID, and revision must agree; never combine
  metadata from one backend with asset bytes from another.

`GET /api/content/asset?...&path=document` is the authenticated PDF byte source
and supports Range requests. Cross-origin native WebViews (for example Vite
`:5173` calling backend `:8000`) first send an authenticated `HEAD` capability
probe. CORS must allow both `HEAD` and `GET`, authorization/range request headers,
and expose the length/range response headers. An allowed origin alone is not
enough: a missing `HEAD` method rejects the preflight before document loading.
Keep the explicit origin allowlist; do not bypass this failure with wildcard CORS
or a full-file download fallback. The PDF.js worker is not loaded from this
endpoint; it is part of the Web application bundle.

### Managed import candidate and publication

`reading/pdf_import.py` is the targeted managed-import owner. It inspects one
accepted worker input through `PdfProvider.inspect_input`, retaining existing
PDFium admission, page-count and geometry limits. It validates source identity
before/after preparation and runs the actual flat/hierarchical tree inspector;
an unqualified tree keeps ordinary PDF.js behavior, never a fabricated proof.
The resulting versioned `PdfDeliveryManifest` is bounded directory/geometry/policy
metadata, not a raster set or another PDF copy. Fresh-worker IPC returns a small
identity/count/digest summary.

Managed publication retains one source PDF, its directory and optional small
`cover-thumb`/`cover-large` WebP derivatives—not a raster for every page. The
native import worker rasterizes page zero at bounded cover dimensions before
pixel allocation, unless an explicitly selected standalone cover is provided.
That cover's exact bytes are published once with `cover-source` and `cover`
aliases and remain the input to receipt-only rebuilds. The common cover recipe
records dimensions/digests; all
prepared cover receipts precede shelf activation. An unavailable raster can omit
optional covers, but disk/publication failures cannot activate dangling aliases.
Receipts must match preparation; no snapshot/cache directory is a readiness
condition. `activate_managed_pdf_index` checks the locked item's stable identity,
source revision and expected prior index fingerprint, then writes its single
existing `pdf:{item_id}:0` unit. Commit with typed publication activation and
current intake inclusion. A failed transaction leaves the previous index/access
intact. This path removes obsolete mutable stat hints only from its own managed
index; the remaining legacy path still needs snapshot verification.

`content/core/file_preparation.py` owns shared EPUB/PDF component intent lifetimes,
receipt checks and cancellation-safe release. App-owned Reading intake now uses
that path with a shared-budget native workspace. Managed items route through the
existing bundle and asset endpoints, not a second public API:

- A bundle reads only its bounded imported directory and uses the existing PDF
  projection. Actual page-tree attestation comes from import, not a request-time
  source inspection. Warm directory bytes remain below live authorization.
- Document GET uses one exact whole/range stream with known length and bounded
  chunks. HEAD/conditional responses use SQL receipt metadata without a provider
  body. Managed responses remain private and may explicitly authorize scoped local
  retention. Conditional and new Range requests still perform live membership and
  revision admission.
- Explicit text windows and page/thumbnail raster jobs acquire a managed
  materialization lease, retain existing PDFium limits, and release it after work
  drains. Immutable local objects need no second snapshot/hash; S3 file-only work
  may download the complete original once into the shared bounded cache. This
  cost is separate from ordinary PDF.js byte delivery.
- Desktop thumbnail visibility is demand eligibility, not permission to start an
  unbounded image burst. Wait for document/resume readiness, admit at most two
  unresolved thumbnail images per account/source/revision, and release slots on
  load or error. Keep successful images visible; failed images leave a numbered
  page target, not a broken image or a retry loop. Ignore retired callbacks.
  Thumbnail work must not consume all managed reader
  leases and prevent the primary PDF ticket/byte request from starting.
- Existing `local-book` cover aliases use freshly admitted small cover objects.
  Their HEAD/304 reads no provider body; GET requires no PDF materialization,
  rasterization or local cover-cache file. The `cover` alias shares the large
  derivative by default, or the exact selected standalone original, without
  another physical copy.
- Missing publication/runtime/receipt never falls back to a mutable file or
  another revision. Legacy paths retain their old source verification.

SQLite/PostgreSQL × local/deterministic-S3 HTTP tests cover upload, metadata,
HEAD/Range/conditional bytes, warm-cache revocation, text windows and thumbnails.
The App-owned OCR service also uses that explicit managed page-raster path, with
fresh admission after queue waits and the existing final revision/membership lock.
Deterministic OCR tests cover the materialization boundary without another source
snapshot. Migration, remaining file-only consumers, actual PDF.js/native terminal-event
qualification, CF and live providers remain gates in the
[managed-storage plan](../plans/2026-09-27-s3-product-storage-implementation.md).
These synthetic HTTP tests are not native or live-provider acceptance.

## Offline Retained PDF Relocation

`scripts/migrate_retained_books.py` accepts an explicitly reviewed PDF entry in
its version-1 inventory:

```json
{ "kind": "pdf", "item_id": 42, "original": "originals/retained.pdf" }
```

Use the same explicit account, approved source root, stopped-App assertion,
private dry-run journal, fingerprint, resume and rollback commands as
[retained EPUB relocation](content-protocol-epub.md#offline-retained-epub-relocation).
The only required PDF input is `original`; an optional `cover` preserves the
selected standalone JPEG/PNG/WebP (up to 16 MiB). Both inputs are fingerprint-bound.
EPUB render/canonical paths are invalid here.
The preflight requires an already indexed exact revision and a matching single
page unit. In the admitted native worker, PDFium inspects the selected original,
checks its page count against that existing unit and prepares the bounded
managed directory, real page-tree attestation and optional covers. It does not
invoke index activation or rewrite old unit-model versions, titles, timestamps,
page/annotation/learning identities, inactive history or the original file.
No per-page raster set or second retained PDF is created.

Only complete verified receipts and unchanged reviewed SQL/input controls allow
physical-reference activation. An inactive item remains inactive with a prepared
publication and no new access grant. A completed cutover whose final journal
write was lost resumes its exact receipts without another native inspection or
PUT. Fenced rollback restores this run's physical mode/grant only. This is not a
schema downgrade, latest-backup rehearsal, or live-provider qualification.

## Optional Uncached PDF Delivery

A managed manifest may include `document_delivery_url`: a canonical token-free
logical route pinned to the exact revision. Shared manifest projection rejects
noncanonical/foreign hints and keeps the existing asset path when absent. The
loader captures account/runtime identity before awaiting credentials and passes
this hint through both Desktop/Web and native-hosted HTML. A changed hint retires
the old document just like a changed source/revision; it never changes page-tree
attestation or creates a second PDF cache.

`PdfDeliverySession` negotiates only GET using `X-NoQuitLingo-Accept-Delivery: v3`.
HEAD remains an independently authenticated backend metadata read. A validated
64 KiB-bounded descriptor (with a capability of at most 32 KiB) permits
credential-free, no-referrer, no-redirect edge
Fetch; backend access/refresh tokens never accompany the capability. Controls and
bytes require exact revision, validators, lengths, ranges and MIME. Controls remain
private/no-store; byte replies may instead carry validated local-retention headers
bound to the PDF selection and revision. This permission does not create a client
PDF document cache. Header/control transitions serialize within this document, but bodies remain
parallel demand streams. One renewal and one allowlisted server fallback are
shared across its ranges, not repeated per request. A fallback pins the remaining
document to server delivery. Integrity/denial/cancellation and any failure after
body exposure cannot retry, splice or reload it invisibly. Abort and scope retirement
retain native reader cleanup. Native credential renewal and HEAD-first behavior
continue through the same host-owned authenticated Fetch seam.

The sibling Worker implements uncached `whole-pdf-v1` with one signed source stream,
local signed-ticket validation and expiry fences, true known-length
`FixedLengthStream`, backpressure
and EOF/teardown checks. There is no PDF block/whole-file cache or per-range hash.
Its current total request deadline also bounds body streaming (10 seconds default,
15 maximum), so local tests do not establish large full-download or slow-client
qualification. Server delivery remains the default; do not enable edge based only
on package tests. See the [storage authority contract](s3-storage-foundation.md#images-and-pdf).

Full client tests/builds and SQLite/PostgreSQL product-route integration cover
negotiation and exact bytes. The real local-backend browser test is
`tests/e2e/test_managed_pdf_browser.py`; it owns its backend, import and accounts,
not route mocks. Native OS, Electron, live provider/CF and downstream terminal-event
qualification remain separate acceptance gates.

## Client Directory Cache And Resume

The Web/Desktop and embedded Mobile HTML readers use `pdfManifestResource`
through `usePdfReadModel`.
Its account-scoped `visual-content` entry contains exact `document_revision`,
directory/page refs and a validated load policy. Optional native text supplied
with that same document is projected to fixed text/token/geometry fields; raw
metadata, annotations, progress and provider/job state are excluded. An unknown
page-tree policy never enables the patched fast path.

For retained raster responses, the content key binds source, page path and document
revision; the response revision identifies the raster bytes themselves. Do not equate
that raster digest with the parent PDF's revision or treat a thumbnail as a full page.

The manifest can appear before both its background validation and the independent
live `/content/progress` read finish. The separate durable bookmark attests the
same backend/account/source/exact revision and enables immediate local resume and
navigation saves. A failed remote read is unknown, never a fabricated page-zero
cursor. `POST /api/content/progress/sync` conditionally applies pending changes
using an opaque progress version, not the file revision as a concurrency token.
Apply the local resume immediately. A distinct, clean server position can correct
it in either direction only while the reader is untouched. A conflict, explicit
page request or user interaction stops automatic moves. Initial and corrected
scroll alignment must not emit page writes. Normal sync is quiet; local save failure
and an entry-time choice between independently changed positions are actionable.
See [Local-first page progress](../plans/2026-09-13-local-first-page-progress.md).

PDF.js document objects are also fenced by account scope/source/revision; old
objects are immediately hidden when that identity changes and asynchronously
destroyed by their loader. Permission denial or confirmed PDF revision replacement
on the manifest, progress read or document bytes withdraws the directory through
the cache owner. A progress write conflict alone is not a revision change.
Transient metadata/progress failures retain eligible content quietly. If the
first position lookup fails without a local bookmark, reveal the painted page
without inventing a resume position. Ordinary directory caching does not
download the document.

## Automatic PDF Page Cache

- No download action, dedicated document store or offline mode. Keep the
  admitted directory, page bookmarks and existing full-page image cache as
  separate owners. PDF.js still reads the original online; do not assume that
  a partial set of byte ranges can reconstruct a page after restart.
- After a displayed page settles for 500 ms, warm its exact-revision
  `pages/{index}` image. Only on confirmed Wi-Fi, read **up to the next two**
  pages in order. Unknown or cellular means the current page only. Stop on
  navigation, loss of Wi-Fi during look-ahead, cancellation, a failed or
  transient read, or the end of the document. The general visual preparation
  job must not issue PDF image requests. Never block painting, scan the book,
  substitute thumbnails or extend storage/retention limits.
- On a connection failure, keep normal navigation and show available pages
  from the account/backend/source/revision-scoped image cache. Native owns
  the files; the WebView requests at most 192 KiB of page bytes per packet.
  Check the projected directory, exact revision, page bounds, session and
  retention before serving parts. A loading preview alone is not a read.
  Do not promise selectable text or OCR on offline images.
- At a miss, let the reader go back or retry; reconnect should recover in
  place. Reacquire missing credentials through the same admitted native host,
  not cookies. Respect newer navigation while recovering. Save only a selected
  page that actually painted; a missing page never replaces the last readable
  bookmark. Denial, retirement and revision changes are not offline permission.
- Verify by reopening in a new reader lifetime without content HTTP, checking
  real image pixels, a cache miss, progress and reconnection. Separately test
  packaged cold starts from the shelf; cache eviction can remove any page.

## PDF.js Worker Contract

The worker must be emitted as a local Vite asset and referenced by a resolvable
relative bundle URL:

```text
pdfDocumentLoader.ts
  └─ pdfWorkerCompat.mjs?worker&url
       └─ bundled pdf.worker asset
```

Do not leave the browser to resolve the bare runtime specifier
`pdfjs-dist/build/pdf.worker.mjs`, and do not add a CDN worker fallback. Such a
specifier can pass development resolution but fail in an Android WebView or
packaged build as `Setting up fake worker failed`.

`pnpm --filter @noquitlingo/web build` runs
`apps/web/scripts/check-pdf-worker-bundle.mjs`. The gate verifies that:

- the compatibility worker imports a bundled relative worker asset;
- no emitted module retains the unresolved bare worker specifier;
- the installed PDF.js display build retains the caller-owned HTTP fetch seam,
  including the full read and subsequent Range reads;
- the installed PDF.js worker retains flat and hierarchical lookup, and the emitted
  worker retains hierarchical lookup;
- synthetic flat and scattered hierarchical trees load within bounded Range
  budgets, with first/middle/last page references, inherited geometry, text and
  drawing operators identical to stock traversal;
- stale refs, wrong ancestry/counts, cyclic/duplicate and over-budget proofs fall
  back safely. `verify-pdf-hierarchical-page-tree-patch.mjs` owns the nested fixture.

After any patch edit, including context-only changes, regenerate the lockfile
with pinned pnpm and `--no-optimistic-repeat-install`; see the
[lockfile restore procedure](local-environment-troubleshooting.md#pnpm-reports-up-to-date-after-a-lockfile-only-restore).
Verify `pnpm install --frozen-lockfile` in a clean checkout. Keep the PDF.js patch
LF-normalized through `.gitattributes` so Windows checkout does not change applied
vendor bytes. Installed-artifact checks alone do not validate the committed patch
checksum. Restart a dev server after installed dependency/patch changes: Vite
can keep serving an older optimized `pdfjs-dist.js?v=...` even when its unversioned
URL and the production build contain the new patch. Verify the exact module URL
from the failing trace. Run browser gates with a fresh owned server, for example
`NOQUITLINGO_WEB_E2E_PORT=5191 pnpm --filter @noquitlingo/web test:e2e`, instead of
reusing or stopping a user's stale dev server; keep HEAD/Range assertions intact.

A `pdfjs-dist` upgrade is not complete until the repository patch applies to the
new version and this build gate passes. Upgrading the package alone can silently
remove the custom fast path or break worker emission.

## Verified Flat Page-Tree Fast Path

PDF.js stock traversal intentionally tolerates malformed or hierarchical page
trees. A large one-level `/Pages` tree can therefore fan out across many page
objects. NoQuitLingo uses a narrow opt-in optimization:

```text
index exact PDF snapshot
  └─ strict backend attestation
       └─ persist pdf_load_policy = verified_flat_direct
            └─ bundle exact revision + policy
                 └─ PDF.js directly selects root Kids[pageIndex]
                      ├─ selected page passes runtime checks → use it
                      └─ mismatch → reject fast path and use stock traversal
```

The backend emits the existing version-1 `verified_flat_direct` only when all of these are true:

- the document is readable, strict-parseable, and not encrypted;
- catalog `/Pages` is an indirect `/Pages` dictionary;
- `/Count` equals the indexed positive page count;
- root `/Kids` length equals that count;
- every child is a unique indirect direct `/Page` without `/Kids`;
- every child's `/Parent` is the verified root `/Pages` object.

Any unsupported, ambiguous, stale, or malformed structure fails closed by
omitting the policy. A client enables the fast path only when it has both a valid
SHA-256 `document_revision` and a matching versioned policy. The patched worker
rechecks root count/Kids and the selected page's type and parent before caching
it; a mismatch permanently rejects the fast path for that document instance and
continues through stock PDF.js traversal.

### Verified hierarchical page trees

Version-2 `verified_tree_direct` carries a bounded tree of `{ref: [object, generation],
count, kids?}` nodes. Leaves have count one and no kids; branches have nonempty kids
whose leaf counts sum exactly to their count. The proof describes only PDF structure,
never content, credentials, progress, or arbitrary object-access requests.

Indexing strictly verifies every node's type, unique indirect identity, parent link,
child list, and subtree count against one verified immutable snapshot. Root `/Parent`,
encryption, ambiguity, cycles, duplicate refs, and unsupported structures fail closed.
The proof is limited to 4,096 nodes, depth 16 (root depth zero), and 256 KiB of canonical
JSON. Unknown or invalid policies are omitted; they never make the PDF unreadable.

The worker validates the proof's bounds/counts/identities once, then follows only the
selected path. It checks each selected ancestor's ref/type/count/parent and complete
Kids reference list, and the selected leaf's type/parent before caching its index.
Any mismatch disables that fast path for the document and uses stock traversal.
First- and last-page validation remain enabled. A nested tree must never be relabeled
as `verified_flat_direct`, and `/Count` alone is not an attestation.

`PDF_UNIT_MODEL_VERSION = 4` rebuilds older PDF unit metadata on the normal source
index refresh. Serving old units remains valid with stock/v1 behavior until refresh;
no read-time parsing, schema migration, original-PDF rewrite, or bookmark reset is
needed. Proofs belong to the same existing source/unit and exact document revision.
The client must preserve policy value identity across same-revision refreshes; a
new object containing the same tree must not restart PDF.js.

Keep these options semantically separate:

```text
disableAutoFetch / disableStream
  = network fetching policy

verified_flat_direct / verified_tree_direct
  = backend-attested document structure
```

Do not use `disableAutoFetch` as evidence that a page tree is trustworthy. The
16 KiB Range chunk is currently limited to Mobile WebView plus a verified flat
tree. Other PDFs keep the normal PDF.js chunk policy. Re-benchmark chunk size if
the direct-lookup behavior or visible-page workload changes.

## Backend Directory Geometry

Directory preparation uses PDFium's indexed `PdfDocument.get_page_size` API,
not `document[index]` plus `PdfPage.get_size` for every page. Loading a page also
parses its content/resources, which is unnecessary for a dimensions-only manifest.
Keep the same verified snapshot, bounded serialized PDFium owner, page-count and
finite-dimension limits, ceil rounding, and physical-index failure placeholders.
Text extraction and raster rendering still load only their requested pages. Verify
rotated, cropped and inherited geometry against loaded-page dimensions; do not
substitute raw MediaBox values or introduce a new cache to hide page parsing.

## Page And Thumbnail Asset Contract

| Asset path                   | Purpose                                          | Current representation                            |
| ---------------------------- | ------------------------------------------------ | ------------------------------------------------- |
| `document`                   | PDF.js document loading                          | Original PDF bytes with Range support             |
| `pages/{index}`              | Full page image for reading/OCR-compatible flows | High-resolution PNG                               |
| `page-thumbnails/v1/{index}` | Web/Desktop navigation thumbnail                 | Aspect-preserving WebP within 192×256, quality 78 |

The bundle exposes full and thumbnail paths separately under
`metadata.page_refs[*]`. Clients should prefer `thumbnail_asset_path` for compact
navigation UI and may fall back to `asset_path` only for compatibility with an
older backend. Never use `pages/{index}` as the steady-state thumbnail source;
mounting several full page PNGs can multiply route bandwidth even when first
paint is locally fast.

`192×256` is a maximum box, not a forced aspect ratio. Do not stretch pages to
that exact size. The `v1` path is part of cache identity: changing dimensions,
format, encoder behavior, or visual semantics requires a new versioned path so
immutable old derivatives cannot survive under the same URL.

Page assets requested with the exact `document_revision` may use long-lived
private immutable browser caching. A request without the exact revision remains
revalidating/non-immutable. Keep derivative URLs revision-addressed and preserve
the source revision as their ETag identity.

Thumbnail rendering is currently on-demand, serialized through the bounded
PDFium runtime, and constrained by pixel/output limits. Browser immutable caching
handles repeat visits on the same client. Add import-time generation or a
persistent server cache only after production CPU, queue wait, and cross-user
cold-hit data demonstrate that on-demand rendering is a bottleneck; do not add a
second cache by assumption.

## Performance Guardrails

- Mount current/visible pages and a bounded navigation window rather than every
  page in a long document.
- Treat first usable page latency and post-ready request/byte fan-out as separate
  budgets.
- Measure first-, middle-, restored-, and last-page access; a first-page-only test
  does not exercise page-tree lookup.
- Test cold and warm browser/cache profiles on the real Desktop and Mobile entry
  paths. Development-client timing is diagnostic, not a Preview/Release claim.
- Use [Application Performance Benchmarking](application-performance-benchmarking.md)
  for readiness, cache, sampling, and reporting semantics.

## Change Checklist

When changing PDF.js, loading policy, or assets:

1. Preserve stock PDF.js behavior for unverified documents and test malformed or
   stale policy fallback.
2. Preserve exact revision checks across bundle, document Range, page images, and
   thumbnails.
3. Run provider/router tests for media type, dimensions, output bounds, and cache
   headers.
4. Run Web and Mobile PDF behavior tests, including cancellation and route/source
   replacement.
5. Run the Web production build so the worker and patch contract executes.
6. Benchmark real user entries with request counts/bytes before and after first
   rendered Canvas, including a middle-page restore.
7. Rebuild the APK only when Mobile/native/config dependencies changed; a backend
   or Desktop-only thumbnail change does not by itself require a new APK.
