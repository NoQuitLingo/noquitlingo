# ESLint warning triage — 2026-09-12

## Baseline and scope

Baseline: `32b835df`, installed ESLint 10.10.0 / Hooks 7.1.1. An uncached scan of
877 Web files reports **zero errors and 113 warnings**:

- **50 Hooks:** 32 missing-dependency diagnostics, 13 unnecessary-dependency
  diagnostics, five cleanup-ref diagnostics.
- **42 Fast Refresh:** mixed runtime exports in 16 files.
- **21 explicit `any`:** six production diagnostics and 15 test diagnostics.

This is an investigation and follow-up plan, not a warning-removal commit.
Production code, lint rules, dependency versions and maintained tests are unchanged.
No warning is suppressed, quarantined, or described as fixed. Static risks below
are not confirmed user incidents unless explicitly characterized.

Reproduce the inventory from the repository root:

```sh
node node_modules/eslint/bin/eslint.js apps/web --no-cache --format json --output-file .local/eslint-warning-triage/lint.json
```

## Follow-up correction

The implementation investigation corrected the callback-identity assumption in
finding 1 below: installed `react-i18next` 17.0.13 returns a language-scoped i18n
wrapper. Therefore our adapter's `t` and `formatMessage` **do change** on a locale
switch. The original H6/H7/H8 rationale below is historical, not the current
runtime contract. Real-provider tests found Favorites formatting already updates,
while ReviewQueue automatically replays audio on a language switch even after
removing the explicit `locale` dependency. See
[`eslint-warning-fixes`](2026-09-12-eslint-warning-fixes.md) for the corrected
findings, fixes, regression evidence and remaining work.

## Important findings (original triage)

### 1. Do not blindly delete locale dependencies

`packages/i18n/src/react/I18nProvider.tsx` keeps `t` stable with `[i18n]`, not
`[locale]`; it reads the current language when called. `formatMessage` also remains
stable for that runtime, while `formatter` changes with locale.

Consequences:

- Five H7 memos use `locale` to invalidate already-computed text. Removing it
  because ESLint calls it unnecessary can freeze translated titles, activity
  metadata or fallback conversation text. Preserve this behavior or re-express
  the memo with explicitly localized inputs; do not merely suppress the warning.
- H6 event callbacks missing `t` generally still translate into the current
  language within the same i18n runtime. Their missing dependencies are not, by
  themselves, proof of stale translations. Provider replacement still deserves
  correct callback dependencies.
- WordInspector's H8 memo already depends on the locale-specific `formatter`;
  its separate `locale` dependency is redundant under the current provider.
- ReviewQueue's H8 `playAudio` callback includes `locale` and is itself a
  dependency of auto-pronunciation. A locale change can therefore trigger another
  automatic playback. Verify the play count before removing that dependency;
  the activity-contribution memo's separate locale dependency must remain effective.

### 2. Settings dispatch has a reproducible narrow dependency gap

`GlobalContext.tsx:564` memoizes the context value on `[settings]`, while the
captured `updateSetting` also uses `syncedPreferences.actions.updatePreference`.
The shared action can capture storage keys and a flush owner.

A temporary characterization using the actual GlobalProvider and its existing
mocked synced-preference seam established two different outcomes:

1. Replace only the action object while keeping settings/account unchanged:
   the first update invokes the old dispatcher; after settings change, the next
   update uses the replacement dispatcher.
2. Switch the mocked account as well: existing account/wordbook updates refresh
   the context and the new dispatcher is used. **This did not reproduce a
   cross-account write bug.** End-to-end account routing was not tested here.

Recommended correction: destructure the update action, give `updateSetting` an
explicit stable callback dependency list, and include it in the context memo.
Preserve both action-replacement freshness and account-switch behavior in tests.
Do not add the entire newly allocated `syncedPreferences` object as a dependency.

The two characterization cases passed. They record observed behavior, not the
future desired-state regression. Local reproduction:

```sh
node .local/eslint-warning-triage/run-characterization.mjs
```

The runner creates one exclusive temporary test file, runs it, and removes it in
`finally`; fixture and logs remain ignored. The final repository has no scratch
source files. Convert this into a maintained desired-state test in the fix commit.

### 3. Prioritize asynchronous ownership over dependency-array mechanics

- **Settings import lifecycle (H1):** callbacks are recreated during render;
  adding them directly to effects can restart requests after every state update.
  Stabilize callbacks, define capability/job poll ownership, and test slow reads,
  same-count job replacement, capability withdrawal and unmount. The 1.5-second
  interval lacks an in-flight guard in this component; this is an adjacent
  overlap risk, not something adding a dependency alone solves.
- **Feed initialization/resume (H1):** preserve `capturePageGuard`, play-intent
  dedupe and the one-shot resume marker when stabilizing `loadFavoriteIds` and
  `playResolvedEpisode`. Test account/feed retirement, same-ID runtime changes,
  paginated resume and exactly one playback start.
- **RecentlyPlayed / Playlist detail (H5):** loading closures also own async
  results and playlist pruning. Avoid adding unstable functions or locale inputs
  in a way that starts duplicate reads/prunes. Test response order and retirement.
- **Analytics debug (H5):** filters are draft inputs with an explicit Apply action.
  Adding a callback dependency tied to draft filters would fetch on every keypress.
  Keep draft versus applied filters distinct and verify pagination after Apply.

### 4. Freshness and reader initialization need specific regression cases

- **WordInspector (H2):** the history-fetch effect reads whether inspector data
  exists, but omits that input. Test `null -> data` while `isInspecting` and lookup
  identity remain unchanged. Depend on the readiness predicate rather than the
  whole streaming result object, so partial updates do not repeatedly cancel work.
- **Favorites cards (H2):** the memoized renderer captures `formatter` and
  `buildMetaText` without dependencies. Test locale changes with unchanged list
  data, especially dates, percentages and counts. Stabilize the metadata helper
  and list renderer together.
- **PageReadingRenderer (H4):** the effect initializes the dense page index from
  `imageBlocks`. Adding that array wholesale can reset navigation when adjacent
  sections append/prepend. Distinguish a new article's seed from same-document
  directory growth; test delayed images and both continuation directions.
- **ReaderView (H4):** the fallback scroll listener reads `isPageReader` but only
  depends on article ID and virtualization. Verify mode changes where
  `useVirtualRenderer` stays false, including listener teardown/back-to-top state.

### 5. Several warnings are dependency precision, not demonstrated failures

- H3 wrappers already list the individual method they call. Destructure that
  method instead of adding a fresh whole `actions` object. The shared audio
  hook's `seekToSegment` already changes with `segments`; its dependency currently
  refreshes the external-seek callback indirectly. Still make the full subtitle
  array dependency explicit and test same-length transcript replacement.
- NavDashboard's H3 helper captures `formatter`; the surrounding memo's `locale`
  already refreshes it on language changes. Stabilize the helper rather than
  removing the semantic locale invalidation.
- H9's direct feed `renderGeneration` entries are redundant with
  `capturePageGuard`, whose dependencies already include generation. Preserve
  that guard and its A-to-B-to-A behavior when removing redundant entries.
- The three H10 TTS refs are not reassigned in these components; capture the
  owned session in effect setup for explicit cleanup. These warnings alone do
  not establish a leak. The dashboard counter/timer refs are different: cleanup
  intentionally invalidates the **current** generation and clears current timers.
  Copying the counter value and incrementing the copy would break cancellation.

## Suggested implementation order

1. **One small settings-dispatch commit:** fix GlobalContext's narrow gap and add
   action-replacement/account-switch counterchecks in `GlobalContext.test.tsx`.
2. **Freshness fixes:** WordInspector delayed-data scheduling and Favorites
   formatter replacement; extend their existing behavior tests.
3. **Async ownership batch(es):** Settings import polling, Feed resume/favorites,
   then RecentlyPlayed/Playlist detail. Keep each domain's request and mutation
   tests separate; include stale-response and bounded-request assertions.
4. **Reader and locale semantics:** continuation/mode tests before H4 changes;
   test live locale changes before removing/re-expressing H7/H8 dependencies.
5. **Low-risk cleanup:** H3/H6/H9/H10, then extract Fast Refresh helpers/constants
   into domain-local modules while retaining public/test imports.
6. **Types:** narrow test fixtures and the dictionary result predicate first;
   change the five API generic defaults only with a typed caller audit.

Owner routing follows the source modules: Web settings/preferences, dictionary,
Podcast, Reading, and Web tooling. No individual owner or completion date is
invented; these are follow-up items, not test quarantines.

For implementation commits, run focused behavior tests, the full matching
frontend gate, and relevant browser/Desktop workflows. This docs-only triage
uses an uncached warning inventory and the two targeted characterization cases;
it does not claim that baseline tests prove every flagged scenario safe.

## Complete inventory

Paths and line numbers refer to baseline `32b835df`; each diagnostic is counted
once, even when it names several dependencies. Priorities rank follow-up work,
not confirmed production incidents.

### Hooks: 50 warnings

| Group | Follow-up class                                 | Priority            | Warnings |
| ----- | ----------------------------------------------- | ------------------- | -------: |
| H1    | Callback/request ownership                      | First               |        6 |
| H2    | Data/formatter freshness                        | First               |        2 |
| H3    | Method/member dependency precision              | Next                |        5 |
| H4    | Reader initialization vs updates                | Next                |        2 |
| H5    | Async loads / explicit Apply behavior           | Next                |        3 |
| H6    | Translation callbacks / provider replacement    | Later               |       14 |
| H7    | Intentional locale memo invalidation            | Preserve/re-express |        5 |
| H8    | Redundant locale dependency / audio side effect | Next                |        2 |
| H9    | Redundant non-locale dependencies               | Later               |        6 |
| H10   | Cleanup resource ownership                      | Later               |        5 |

| Location                                                        | Group | Diagnostic                                                                             |
| --------------------------------------------------------------- | ----- | -------------------------------------------------------------------------------------- |
| `apps/web/src/components/podcast/PlaylistPickerDialog.tsx:76`   | H6    | a missing dependency: 't'                                                              |
| `apps/web/src/components/podcast/RecentlyPlayed.tsx:93`         | H5    | a missing dependency: 'loadRecentlyPlayed'                                             |
| `apps/web/src/components/reading/PageReadingRenderer.tsx:429`   | H4    | a missing dependency: 'imageBlocks'                                                    |
| `apps/web/src/components/reading/ReaderView.tsx:776`            | H4    | a missing dependency: 'isPageReader'                                                   |
| `apps/web/src/components/reading/WordInspector.tsx:290`         | H8    | an unnecessary dependency: 'locale'                                                    |
| `apps/web/src/components/reading/WordInspector.tsx:521`         | H2    | a missing dependency: 'typedInspectorData'                                             |
| `apps/web/src/components/sentence-study/SentenceStudy.tsx:1639` | H9    | unnecessary dependencies: 'settings.explanationLocale' and 'settings.learningLanguage' |
| `apps/web/src/context/GlobalContext.tsx:564`                    | H1    | a missing dependency: 'updateSetting'                                                  |
| `apps/web/src/hooks/useWordExplainer.ts:131`                    | H3    | a missing dependency: 'explainer'                                                      |
| `apps/web/src/views/NavDashboard.tsx:206`                       | H7    | an unnecessary dependency: 'locale'                                                    |
| `apps/web/src/views/NavDashboard.tsx:257`                       | H3    | a missing dependency: 'describeSourceAvailability'                                     |
| `apps/web/src/views/NavDashboard.tsx:572`                       | H10   | Cleanup reads a ref                                                                    |
| `apps/web/src/views/NavDashboard.tsx:574`                       | H10   | Cleanup reads a ref                                                                    |
| `apps/web/src/views/ReviewQueue.tsx:234`                        | H8    | an unnecessary dependency: 'locale'                                                    |
| `apps/web/src/views/ReviewQueue.tsx:250`                        | H10   | Cleanup reads a ref                                                                    |
| `apps/web/src/views/ReviewQueue.tsx:366`                        | H7    | an unnecessary dependency: 'locale'                                                    |
| `apps/web/src/views/SettingsPage.tsx:1687`                      | H1    | a missing dependency: 'refreshDictionaryImportCapabilities'                            |
| `apps/web/src/views/SettingsPage.tsx:1697`                      | H1    | a missing dependency: 'refreshDictionaryImportJobs'                                    |
| `apps/web/src/views/SettingsPage.tsx:1709`                      | H1    | missing dependencies: 'dictionaryImportAvailable' and 'refreshDictionaryImportJobs'    |
| `apps/web/src/views/SourceLibraryView.tsx:1171`                 | H3    | a missing dependency: 'shelf.actions'                                                  |
| `apps/web/src/views/audiobook/AudiobookPlayerView.tsx:517`      | H10   | Cleanup reads a ref                                                                    |
| `apps/web/src/views/comic/ComicReaderView.tsx:961`              | H10   | Cleanup reads a ref                                                                    |
| `apps/web/src/views/debug/AnalyticsTrackerDebugView.tsx:69`     | H5    | a missing dependency: 'loadServerEvents'                                               |
| `apps/web/src/views/navDashboard/PodcastCollectionPanel.tsx:43` | H7    | an unnecessary dependency: 'locale'                                                    |
| `apps/web/src/views/player/UnifiedPlayerView.tsx:1830`          | H3    | a missing dependency: 'audioActions'                                                   |
| `apps/web/src/views/player/UnifiedPlayerView.tsx:1873`          | H3    | missing dependencies: 'audioActions' and 'subtitleSyncedSegments'                      |
| `apps/web/src/views/podcast/PodcastDownloadsView.tsx:890`       | H6    | a missing dependency: 't'                                                              |
| `apps/web/src/views/podcast/PodcastDownloadsView.tsx:963`       | H6    | a missing dependency: 't'                                                              |
| `apps/web/src/views/podcast/PodcastDownloadsView.tsx:1025`      | H6    | a missing dependency: 't'                                                              |
| `apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx:1020`  | H6    | missing dependencies: 'formatMessage' and 't'                                          |
| `apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx:1070`  | H6    | missing dependencies: 'formatMessage' and 't'                                          |
| `apps/web/src/views/podcast/PodcastFavoritesView.tsx:587`       | H6    | a missing dependency: 't'                                                              |
| `apps/web/src/views/podcast/PodcastFavoritesView.tsx:622`       | H6    | a missing dependency: 't'                                                              |
| `apps/web/src/views/podcast/PodcastFavoritesView.tsx:674`       | H6    | a missing dependency: 't'                                                              |
| `apps/web/src/views/podcast/PodcastFavoritesView.tsx:828`       | H6    | a missing dependency: 't'                                                              |
| `apps/web/src/views/podcast/PodcastFavoritesView.tsx:900`       | H6    | a missing dependency: 't'                                                              |
| `apps/web/src/views/podcast/PodcastFavoritesView.tsx:937`       | H6    | missing dependencies: 'formatMessage' and 't'                                          |
| `apps/web/src/views/podcast/PodcastFavoritesView.tsx:1002`      | H6    | a missing dependency: 't'                                                              |
| `apps/web/src/views/podcast/PodcastFavoritesView.tsx:1239`      | H2    | missing dependencies: 'buildMetaText', 'formatMessage', 'formatter', and 't'           |
| `apps/web/src/views/podcast/PodcastFeedDetailView.tsx:327`      | H7    | an unnecessary dependency: 'locale'                                                    |
| `apps/web/src/views/podcast/PodcastFeedDetailView.tsx:464`      | H1    | a missing dependency: 'loadFavoriteIds'                                                |
| `apps/web/src/views/podcast/PodcastFeedDetailView.tsx:584`      | H1    | missing dependencies: 'feedModel.actions' and 'playResolvedEpisode'                    |
| `apps/web/src/views/podcast/PodcastFeedDetailView.tsx:1115`     | H9    | an unnecessary dependency: 'renderGeneration'                                          |
| `apps/web/src/views/podcast/PodcastFeedDetailView.tsx:1195`     | H9    | unnecessary dependencies: 'renderGeneration' and 'resolveCurrentEpisode'               |
| `apps/web/src/views/podcast/PodcastFeedDetailView.tsx:1268`     | H6    | a missing dependency: 't'                                                              |
| `apps/web/src/views/podcast/PodcastFeedDetailView.tsx:1357`     | H9    | unnecessary dependencies: 'cache', 'cacheScope', and 'renderGeneration'                |
| `apps/web/src/views/podcast/PodcastPlaylistDetailView.tsx:283`  | H9    | an unnecessary dependency: 'addToast'                                                  |
| `apps/web/src/views/podcast/PodcastPlaylistDetailView.tsx:354`  | H5    | missing dependencies: 'formatter' and 't'                                              |
| `apps/web/src/views/podcast/PodcastPlaylistsView.tsx:97`        | H9    | an unnecessary dependency: 'addToast'                                                  |
| `apps/web/src/views/practice/PracticeStepper.tsx:156`           | H7    | an unnecessary dependency: 'locale'                                                    |

### Fast Refresh: 42 warnings

33 helper-function exports, five primitive/style constants, two provider hooks,
and two component-in-utility/test-module cases. These are HMR boundary concerns,
not evidence of production rendering failures. Keep exported contracts and test
imports intact when extracting helpers; do not change the rule to hide them.

| File                                                             | Warnings | Lines                                                 |
| ---------------------------------------------------------------- | -------: | ----------------------------------------------------- |
| `apps/web/src/components/reading/PageReadingRenderer.tsx`        |        2 | 188, 235                                              |
| `apps/web/src/components/reading/ReaderView.tsx`                 |        1 | 67                                                    |
| `apps/web/src/components/reading/ReadingMode.tsx`                |        1 | 251                                                   |
| `apps/web/src/components/reading/ReadingTocPanel.tsx`            |        1 | 52                                                    |
| `apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx` |        2 | 95, 153                                               |
| `apps/web/src/components/ui/Dialog.tsx`                          |        1 | 8                                                     |
| `apps/web/src/context/DesktopRuntimeContext.tsx`                 |        2 | 318, 328                                              |
| `apps/web/src/views/audiobook/AudiobookPlayerView.tsx`           |        2 | 83, 101                                               |
| `apps/web/src/views/navDashboard/collectionRenderers.tsx`        |        1 | 38                                                    |
| `apps/web/src/views/navDashboard/coverCard.tsx`                  |        4 | 44, 54, 64, 67                                        |
| `apps/web/src/views/pdf/PdfJsPage.tsx`                           |        5 | 81, 82, 93, 108, 220                                  |
| `apps/web/src/views/pdf/pdfReaderTestHarness.tsx`                |        1 | 11                                                    |
| `apps/web/src/views/player/PlayerPanels.tsx`                     |       11 | 152, 232, 272, 284, 311, 320, 330, 394, 408, 417, 428 |
| `apps/web/src/views/player/UnifiedPlayerView.tsx`                |        6 | 158, 165, 223, 235, 242, 258                          |
| `apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx`        |        2 | 152, 207                                              |

### Explicit `any`: 21 warnings

Six production diagnostics: five generic defaults in `api/auth.ts`, one dictionary
result predicate in Sentence Study. Fifteen occur in tests. A generic `any` is
not proof of an auth vulnerability; replacing it with `unknown` needs a caller
audit and typed endpoint returns rather than widespread casts. Test bridge/DOM
fixtures should use narrow interfaces or explicit malformed-input boundaries.

| File                                                                  | Warnings | Lines                           |
| --------------------------------------------------------------------- | -------: | ------------------------------- |
| `apps/web/e2e/client-cache-native-pdf.spec.ts`                        |        7 | 88, 90, 223, 247, 248, 320, 321 |
| `apps/web/src/api/auth.ts`                                            |        5 | 500, 507, 519, 531, 538         |
| `apps/web/src/components/reading/ReadingVirtualizedRenderer.test.tsx` |        1 | 5                               |
| `apps/web/src/components/sentence-study/api.ts`                       |        1 | 231                             |
| `apps/web/src/components/shared/articleMetricLabel.test.ts`           |        2 | 74, 83                          |
| `apps/web/src/context/PodcastContext.behavior.test.tsx`               |        1 | 24                              |
| `apps/web/src/utils/analyticsTracker.test.ts`                         |        1 | 25                              |
| `apps/web/src/utils/localProgress.test.ts`                            |        1 | 142                             |
| `apps/web/src/views/pdf/pdfTextLayer.behavior.test.ts`                |        2 | 5, 6                            |
