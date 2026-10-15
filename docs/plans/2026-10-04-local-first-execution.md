# Product local-first execution

Scope: [Phase 0–6 implementation](2026-10-04-lumoralingo-local-first-implementation-plan.md).

Current state: [final cross-platform qualification report](2026-10-06-local-first-final-qualification.md).
The historical [source delivery report](2026-10-04-local-first-final-report.md) records the earlier delivery boundary.
The user requested completing the remaining work, kept **source changes only**,
and chose **local commits**. Main source continues from `007d054ed` and Worker
source from `452bd92` in the existing task directories; the final report records
the delivery commit IDs. No push, PR, merge or deployment is authorized.

The source continuation closes the known PDF async assertions, adds explicit
retained native PDF admission, historical highlight compatibility and recovery UI,
separates local identity from expired credential fences, audits the guarded
Reading/Study callers, and adds the AST boundary/19-feature inventory plus CI
wiring. It also preserves and delivers the inherited Phase 5 journals/protocols,
Notes/cache/Worker/Unicode corrections and Reading/Clip material/locking sources.
Maintenance documentation is synchronized. Written source is not acceptance.

The branch is `feat/product-local-first` from application baseline
`1fe497ba85ef90d6c3323719314886b1f36a03e6`; Worker baseline is `84406b7`.
The original checkout's separate-session commits are not imported.

The user explicitly deferred all verification execution: no tests, builds,
lint/typecheck, servers or devices are run in this implementation session.
Regression/contract test source can be added for the later validation session.
Implementation status must not be represented as qualified runtime behavior.

## Source ownership inventory

Each row covers existing routes in the three client runtimes. Desktop consumes
Web routes; its Local-Only domain owners remain separate from Electron client data.

| Domain                                              | Client read/action owners                                                                                             | Existing durable owner / implementation seam                                                                                                                                                                                                                                     |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home / Continue                                     | `hooks/useNavigationReadModel.ts`, Mobile `NavScreen.tsx`, Web navigation views                                       | Catalog + Reading/page/audio progress projections                                                                                                                                                                                                                                |
| Source library / collections                        | `hooks/useSourceLibraryReadModel.ts`, `useLibraryCollectionsReadModel.ts`, API `sources.ts`, `libraryEntries.ts`      | New library item/membership/open-target records                                                                                                                                                                                                                                  |
| Reading                                             | `useReadingContentReadModel.ts`, `useCachedArticleReader.ts`, `useReadingTracker.ts`                                  | `readingBookmarkStore.ts`, `readingBookmarkController.ts`, `readingProgressOutbox.ts`                                                                                                                                                                                            |
| Podcast catalog / detail                            | `usePodcast.ts`, `usePodcastFeedReadModel.ts`, API `podcast.ts`                                                       | New feed/episode/membership records; existing metadata projections                                                                                                                                                                                                               |
| Podcast playback                                    | Mobile `AudioService.ts`, `PodcastSessionTracker.ts`; Web `PodcastContext.tsx`                                        | Native progress snapshots, existing download/player owners                                                                                                                                                                                                                       |
| Audiobook                                           | Existing platform playback/download services and unified content hooks                                                | `AudiobookDownloadService.ts`, Web audiobook download manifests, Local-Only owners                                                                                                                                                                                               |
| PDF / Comic / OCR                                   | `usePdfReadModel.ts`, `useComicReadModel.ts`, `useVisualDocumentReadModel.ts`, `useOcrReadRefresh.ts`                 | `pageProgressStore.ts`, native/IndexedDB page-progress storage; content/media owners                                                                                                                                                                                             |
| Dictionary / contextual lookup                      | Dictionary resource projections, contextual lookup session owners                                                     | Installed dictionary engine; existing explanation stores and eligible completed results                                                                                                                                                                                          |
| Vocabulary / mastery / wordbooks                    | `useVocabularyHighlight.ts`, `useWordInteraction.ts`; API `vocabulary.ts`, `lexical-mastery.ts`, `highlight-state.ts` | Mobile `activeWordbookSnapshot.ts`; new typed local edits where no owner exists                                                                                                                                                                                                  |
| Notes / annotations                                 | Backend `content_note_service.py`; Web `usePdfAnnotations.ts`                                                         | Notes UUID + expected-version/tombstone contract; PDF annotations stay distinct                                                                                                                                                                                                  |
| Sentence Study                                      | `useSentenceStudy.ts`, `useSentenceStudyReadModel.ts`, `useSentenceStudyCompletion.ts`                                | Existing Reading progress writer; explicit local learning/evidence replay                                                                                                                                                                                                        |
| Sentence Review                                     | `useReviewQueue.ts`, API `review.ts`                                                                                  | Server command/scheduling owners; typed local answer journal                                                                                                                                                                                                                     |
| Reading Review                                      | Review hub + API `reading-review.ts`                                                                                  | Server Reading Session/Evidence/Signal owner; typed local session replay                                                                                                                                                                                                         |
| Podcast episode Review                              | `PodcastEpisodeReviewView.tsx`, `PodcastReviewScreen.tsx`, API `content-review.ts`                                    | Legacy content-review scheduling; draft local evidence protocol                                                                                                                                                                                                                  |
| Podcast clip Review                                 | `usePodcastReview.ts`, `usePodcastClipPlan.ts`, API `podcast-review.ts` / `podcast-clip-local.ts`                     | Separate Clip/session/answer owner retains FSRS; draft exact-selection/answer replay and retained audio are wired through `features/podcastClips.ts` / `podcastClipAudio.ts`; final boundary review and all runtime qualification remain open; upload queues keep their own role |
| Statistics / activity                               | `usePerformanceStats.ts`, `useStatisticsCalendar.ts`, activity trackers                                               | New daily/per-feed aggregate records and exact inclusion receipts                                                                                                                                                                                                                |
| Preferences / profile                               | `useSyncedPreferences.ts`, `preferences/syncedPreferences.ts`                                                         | Existing scoped preference pending journal and settings store                                                                                                                                                                                                                    |
| Voice / scenario / completed AI                     | `useVoicePracticeSession.ts`, `useSentenceExplainer.ts`, contextual lookup conversation                               | Saved eligible results/drafts; new provider work remains online/capability-owned                                                                                                                                                                                                 |
| Video / YouTube                                     | No dedicated Mobile/Web route or shared video owner exists at this baseline                                           | Browser-extension activity ingestion remains its existing domain; no new video downloader                                                                                                                                                                                        |
| Imports / uploads                                   | `useContentUploadSelection.ts`, `contentUploadQueue.ts`, platform upload providers                                    | Existing owned originals and upload state; server processing remains online                                                                                                                                                                                                      |
| Downloads / playlists / favorites                   | Platform download services, API `podcast.ts`, podcast download store                                                  | Delegate physical transfers; persist eligible list commands separately                                                                                                                                                                                                           |
| Search / discovery                                  | Podcast discovery, source search hooks                                                                                | Saved-record local search; temporary remote discovery with explicit ingestion                                                                                                                                                                                                    |
| Auth / billing / administration / provider settings | AuthService, platform account routing and settings owners                                                             | Native verified retained binding; secrets/privileged actions stay online-owned                                                                                                                                                                                                   |

Debug/demo/setup routes are infrastructure, not offline product features. Video
is not counted as an implemented native screen merely because a backend category
exists. Notes backend capability likewise does not imply an existing Mobile UI.

## Execution decisions

- New native business data uses a separate `client-data.sqlite`, with explicit
  FULL durability. Existing cache roots, business MMKV and outboxes retain ownership.
- Browser uses a separate IndexedDB database; native storage absence cannot fall
  back silently to browser/memory persistence.
- Native retained account bindings are created only by verified authentication;
  they restore no admin role and are separate from network credentials.
- Content delivery must bind retainability to exact representation/validator on
  direct and negotiated responses, including 304. Envelopes/tickets remain no-store.
- The sibling Worker starts at `84406b7` on its own feature worktree and publishes
  to `AHGGG/lumoralingo-content-delivery`. Link its PR and exact commits from the
  application PR; coordinated release/qualification is deferred.

## Earlier catalog implementation checkpoint (historical source milestone)

Podcast subscription/feed windows, retained single-episode display, trusted library
open targets, Reading directory persistence, native preparation and Web/Desktop
bookmark ownership have been authored. Direct artwork retention and the React
Query retained-result admission path are included. The catalog contract tests
cover five acquired Podcast pages, failed refresh with local pagination, partial
record merging and revision-bound opening targets; these tests have not run.

Remaining integration continues through the statistics and remaining-domain tasks:
canonical daily aggregates and exact activity inclusion; remaining lists/results,
learning/review evidence, notes/vocabulary and final obsolete-path removal. Catalog
and native journeys still require the deferred ordinary-population qualification.
Both API schema declarations were generated in an earlier continuation;
regenerate them again if backend schema contracts change.

## Earlier statistics/activity checkpoint (historical source milestone)

Phase 4 source now includes transactional content receipts, immutable statistics
snapshots with bounded daily/feed/exact-inclusion publication, local Podcast session
identity and playback context, native Android timing handoff, and durable Review
activity. Review precision is retained as milliseconds through merge. Date rollover
reprojects known coverage and exposes the saved as-of time; stale snapshot artifacts
are collected separately from business contributions.

Reading, PDF, Comic and Sentence Study activity entry points share stable-ID buffered
writes. Native v3 progress is excluded from v2 timing catch-up. Regression source
covers lost responses, transaction rollback, more than 200 inclusions, interrupted
publication, account isolation, midnight/DST and Review rounding. None of these tests
has run; Android shell rebuild and platform qualification remain deferred. API schema
generation now includes the current Phase 4/5 backend contracts. Phase 5 implementation
and Phase 6 cleanup/publication remain open.

## Earlier Phase 5 checkpoint (historical source milestone)

Podcast favorites/playlists now use shared local list commands and transactional
receipts. Notes add account-wide UUID-keyset sync including tombstones and preserve
conflicting bodies. Wordbook entries publish only a complete revision-bound set;
mastery/highlight projections share backend Unicode identity. Web/Mobile settings
and highlight observations consume the shared owners. Preference pending keys now
hold exact per-field identities and frozen sending batches; backend replay receipts
prevent a lost response from repeating an older edit over a newer setting.

Regression source has been added for lost replies, note rollback/tombstones,
mastery restoration, acquisition/edit races and preference restart/concurrent edits.
These sources have not run. Audio/visual preparation now includes version-bound
manifest/page/OCR/player projections, Desktop PDF raster restoration, RSS chapter
snapshots and completed transcripts. Saved dictionary results, initial explanations,
sentence simplifications and final voice text have explicit owners and entry reads.
Learning/review replay now has draft source for an explicit version-1 envelope,
content-revision constraints, exact predecessor receipts and local session/answer
references. Main Web/Mobile entry points have been connected and backend plus
SQLite/IndexedDB regression source added. Protocol/caller integration, remaining
coverage (including the separate Podcast clip-review path) and final cleanup remain
open; see the current handoff for concrete next steps. API schemas are generated,
but caller contracts and regression source have not passed qualification. The Study
projection counts distinct sentence indexes using the latest observation while
retaining historical lookup highlights. Regression source for that behavior, partial
queues, cold-start candidate selection and persisted preparation backoff now exists.
The Clip path has additional source for offline session/answer replay, retained audio,
ordered server-session restoration, account/receipt races and playback retry. Current
limits are 100 prepared Clips per queue, at most three foreground audio acquisitions,
16 MiB per asset, and a 128 MiB / 256-file scoped audio budget. A server session requires
its entire pending selection; a new local session can select ready Clips. These are
source contracts, not device-qualified behavior. Inventory versus active-session
restoration, restricted-state retry, subscriptions and budget/lease interleavings now
have authored regression coverage, including offline audio, a full pending server
selection, persisted backoff and failed local commits. Platform file interruptions,
true whole-session capacity and native playback remain unqualified. No tests or
other qualification checks have run.

## Earlier Reading and Study continuation (preserved source)

`tests/integration/test_local_learning_postgres.py` adds opt-in independent-connection
regression source for Session-held new Evidence, Schedule-held ordinary queries and
session start, stale basis rejection, and online/local Complete in both orders. It
observes real `pg_blocking_pids` waits, uses a restricted test/rehearsal database and
an owned temporary schema, and checks a single Transition and exact receipts. The
preceding Item `FOR NO KEY UPDATE` change remains unexecuted on PostgreSQL.

`features/readingMaterial.ts` now owns one retained chapter representation plus at
most two image acquisitions per turn. Cache-only text must carry retention and the
expected revision; final image checks cannot download. Missing images and thrown
cache-only reads retain a repair cursor and backoff. Checkpoint writes are required
for acceptance. These are preparation observations, not permanent byte leases or
audio-readiness claims.

Reading uses `includeSentences: false` on both clients, while Study uses `true`.
Preparation now stores both identities. The active chapter and at most 20 recent
entries supply roots; their known previous/next-two directory positions are eligible,
including directories beyond the first local page. Sparse pages do not manufacture
neighbors and prepared material does not recursively expand the book. Material and
Study evidence both persist rotation so failed/large early candidates cannot starve
later ones across restart. Reading Review reuses the same block/image owner, wired
to Web/Desktop and Mobile image adapters. The 100-item Review window remains an
explicit limit.

`readingMaterial.test.ts` and `readingPreparation.test.ts` now contain regression
source against both SQLite and IndexedDB business adapters, using the real chapter
cache with memory content storage. They cover retention/revision rejection, partial
images, thrown final checks followed by repair, commit failure and retirement,
recent/sparse/paged directories, restart rotation, both representations and shared
Study/Review preparation. Additional image-owner cases assert that local-only checks
cannot start acquisition. Image responses are controlled at the owner interface;
these tests are not native-file or playback qualification. The main agent inspected
both complete files. All client and backend regression sources await the deferred
gates; none was executed.

## Final source integration checkpoint

- Notes acquisition/edit/replay failures share one edit checkpoint; conflicts keep
  bodies. Directory cleanup requires complete 2000-name keyset enumeration,
  never unavailable/truncated lists. Database schema 25/26 remains additive.
- `needsRevalidation` survives cache close/reopen and Desktop/PDF bridges. Refresh
  preserves verified revision rows/validators without refreshing timestamps;
  explicit clear, denial and repair retain their separate semantics.
- Backend response-start finalization and Worker exact Vary include
  `X-Lumora-Local-Profile-ID`; v3 signed header fixtures are paired. Control/error
  envelopes remain no-store. No Worker deployment occurred.
- The lexical artifact records Python 3.13 / Unicode 15.1.0, 297 casefold
  exceptions. Actual JS/Hermes normalization parity is still unqualified.
- PDF annotations have a separate UUID/numeric-ID/exact-revision journal,
  tombstones and atomic receipts/outbox. Historical read parsing is independent
  of strict new-create caps and preserves originals within retained budgets.
- Native PDF v2 retained admission has no fabricated expiry and needs no bearer
  for local ports. HTTP and preview acquisition retain separate authorization;
  cold WebView shell/PDF.js bytes are not newly guaranteed.
- Shared local owners and Reading/Study/Clip lifetimes use the local admission
  identity fence, not an expiring HTTP credential generation. Store/cache epochs,
  explicit retirement and exact-document checks remain enforced.
- Shared PDF observation rereads after committed mutations and suppresses late
  old-account/revision results. Existing UI gains fixed 15-locale status/recovery
  without a new offline-mode/download control. Real adapter close/reopen and
  completed text/voice regression source were added, not run.
- AST consumer/helper traversal, declared feature coverage, finite delegation and
  six exact legacy exceptions are authored in `scripts/local-data-*.mjs` and
  wired into CI/`pnpm test:ci`. These checks themselves are unexecuted. The report
  labels every runtime qualification `not-run`.

Only i18n static generation ran in this continuation: message keys and catalog
registry, both exit 0 (4477 keys, 15 locales, 17 namespaces). API declarations and
Unicode/ticket artifacts retain their earlier generation; no new schema generation
was needed for the latest client/guard changes. All source delivery and qualification
limits are enumerated in the final report; earlier “remaining” statements above
are historical, not the authoritative next-task list.

## Deferred qualification

Run the plan's shared/API, Web/Mobile, backend/PostgreSQL and Desktop gates after
implementation, followed by normal-population offline journeys on non-debuggable
Mobile and packaged Desktop Remote/Local-Only, plus browser interruption tests.
Cross-device replay, late receipts, account A→B→A, explicit logout/revocation,
missing/corrupt bytes, storage failure, multi-day retained access and Worker
200/304/renewal/fallback are required. Record exact build/commit identities.
