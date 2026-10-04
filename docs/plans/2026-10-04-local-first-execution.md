# Product local-first execution

Scope: [Phase 0–6 implementation](2026-10-04-lumoralingo-local-first-implementation-plan.md).

Current handoff: [implementation state, uncommitted drafts, integration gaps and next steps](2026-10-04-local-first-handoff.md).
The handoff records main HEAD `09fd8df40`, Worker HEAD `452bd92`, and the unfinished
statistics/activity changes after those commits. Resume in the existing worktrees;
the current draft is not contained in the committed branch alone.
Code is implemented on `feat/product-local-first` from `origin/dev`
`1fe497ba85ef90d6c3323719314886b1f36a03e6`. The original checkout's 27 subsequent
local commits belong to a separate session and are not imported into this PR.

The user explicitly deferred all verification execution: no tests, builds,
lint/typecheck, servers or devices are run in this implementation session.
Regression/contract test source can be added for the later validation session.
Implementation status must not be represented as qualified runtime behavior.

## Source ownership inventory

Each row covers existing routes in the three client runtimes. Desktop consumes
Web routes; its Local-Only domain owners remain separate from Electron client data.

| Domain | Client read/action owners | Existing durable owner / implementation seam |
| --- | --- | --- |
| Home / Continue | `hooks/useNavigationReadModel.ts`, Mobile `NavScreen.tsx`, Web navigation views | Catalog + Reading/page/audio progress projections |
| Source library / collections | `hooks/useSourceLibraryReadModel.ts`, `useLibraryCollectionsReadModel.ts`, API `sources.ts`, `libraryEntries.ts` | New library item/membership/open-target records |
| Reading | `useReadingContentReadModel.ts`, `useCachedArticleReader.ts`, `useReadingTracker.ts` | `readingBookmarkStore.ts`, `readingBookmarkController.ts`, `readingProgressOutbox.ts` |
| Podcast catalog / detail | `usePodcast.ts`, `usePodcastFeedReadModel.ts`, API `podcast.ts` | New feed/episode/membership records; existing metadata projections |
| Podcast playback | Mobile `AudioService.ts`, `PodcastSessionTracker.ts`; Web `PodcastContext.tsx` | Native progress snapshots, existing download/player owners |
| Audiobook | Existing platform playback/download services and unified content hooks | `AudiobookDownloadService.ts`, Web audiobook download manifests, Local-Only owners |
| PDF / Comic / OCR | `usePdfReadModel.ts`, `useComicReadModel.ts`, `useVisualDocumentReadModel.ts`, `useOcrReadRefresh.ts` | `pageProgressStore.ts`, native/IndexedDB page-progress storage; content/media owners |
| Dictionary / contextual lookup | Dictionary resource projections, contextual lookup session owners | Installed dictionary engine; existing explanation stores and eligible completed results |
| Vocabulary / mastery / wordbooks | `useVocabularyHighlight.ts`, `useWordInteraction.ts`; API `vocabulary.ts`, `lexical-mastery.ts`, `highlight-state.ts` | Mobile `activeWordbookSnapshot.ts`; new typed local edits where no owner exists |
| Notes / annotations | Backend `content_note_service.py`; Web `usePdfAnnotations.ts` | Notes UUID + expected-version/tombstone contract; PDF annotations stay distinct |
| Sentence Study | `useSentenceStudy.ts`, `useSentenceStudyReadModel.ts`, `useSentenceStudyCompletion.ts` | Existing Reading progress writer; explicit local learning/evidence replay |
| Sentence Review | `useReviewQueue.ts`, API `review.ts` | Server command/scheduling owners; typed local answer journal |
| Reading Review | Review hub + API `reading-review.ts` | Server Reading Session/Evidence/Signal owner; typed local session replay |
| Podcast Review | `usePodcastReview.ts`, `usePodcastClipPlan.ts`, API `content-review.ts` | Legacy content-review scheduling, existing clip upload queues |
| Statistics / activity | `usePerformanceStats.ts`, `useStatisticsCalendar.ts`, activity trackers | New daily/per-feed aggregate records and exact inclusion receipts |
| Preferences / profile | `useSyncedPreferences.ts`, `preferences/syncedPreferences.ts` | Existing scoped preference pending journal and settings store |
| Voice / scenario / completed AI | `useVoicePracticeSession.ts`, `useSentenceExplainer.ts`, contextual lookup conversation | Saved eligible results/drafts; new provider work remains online/capability-owned |
| Video / YouTube | No dedicated Mobile/Web route or shared video owner exists at this baseline | Browser-extension activity ingestion remains its existing domain; no new video downloader |
| Imports / uploads | `useContentUploadSelection.ts`, `contentUploadQueue.ts`, platform upload providers | Existing owned originals and upload state; server processing remains online |
| Downloads / playlists / favorites | Platform download services, API `podcast.ts`, podcast download store | Delegate physical transfers; persist eligible list commands separately |
| Search / discovery | Podcast discovery, source search hooks | Saved-record local search; temporary remote discovery with explicit ingestion |
| Auth / billing / administration / provider settings | AuthService, platform account routing and settings owners | Native verified retained binding; secrets/privileged actions stay online-owned |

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

## Catalog implementation checkpoint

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
Generated API schema output must be regenerated after all backend schema edits.

## Statistics/activity source checkpoint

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
generation follows the final Phase 5 backend contracts. Phase 5 implementation and
Phase 6 cleanup/publication remain open.

## Deferred qualification

Run the plan's shared/API, Web/Mobile, backend/PostgreSQL and Desktop gates after
implementation, followed by normal-population offline journeys on non-debuggable
Mobile and packaged Desktop Remote/Local-Only, plus browser interruption tests.
Cross-device replay, late receipts, account A→B→A, explicit logout/revocation,
missing/corrupt bytes, storage failure, multi-day retained access and Worker
200/304/renewal/fallback are required. Record exact build/commit identities.
