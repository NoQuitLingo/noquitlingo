---
name: Mobile Architecture
description: Use when developing mobile reading/sentence-study/podcast/player flows, keeping web-mobile contract parity, or updating shared mobile content and settings integration.
---

# Mobile Architecture

> **When to use:** Developing or changing Mobile architecture, content flows, or cross-platform contract alignment.

## Scope

- Rebuildable client JSON uses OP-SQLite through `src/lib/mobileClientCache.ts`.
  `mobileCacheDatabase.ts` places reusable cache databases under the private
  document root's `client-content/` directory so OS cache purges do not remove
  them. Shared resource owners define keys, policies and invalidation; the native
  driver provides leased connections and a serialized transaction queue across
  JS owners. Preserve directory, filename and schema compatibility when changing
  bindings. See [Client Read Cache](client-read-cache.md).
- Durable business records use the separate
  `client-data/client-data.sqlite`, opened by `src/lib/mobileLocalData.ts` with
  DELETE/FULL durability. Business records, pending operations and checkpoints
  have no TTL and remain outside cache clearing/repair. Highlights have one
  durable client-data owner; `activeWordbookSnapshot.ts` observes it in memory.
  Settings, bookmarks, downloads and delegated outboxes retain their existing
  owners. Native storage dependency/binding changes require a new native build;
  neither store requires a Python/background daemon. See [Local data](local-data.md).

- AuthService owns backend/account-scoped session admission. Startup may restore
  an eligible verified display lease or the native retained-local binding for a
  previously verified account; the old unscoped Zustand user snapshot is retired.
  Retained-local access grants local identity, not remote request authority.
  Bind the runtime before an account transition, clear protected query state
  synchronously on identity changes, and do not block the first admitted paint
  on `/auth/me`. Temporary verification failure does not become logout. Lease or
  credential expiry does not revoke eligible retained-local access; explicit
  logout/removal or confirmed account revocation retires that admission. Follow
  [API Session Admission](api-client.md#session-admission) and
  [Local data](local-data.md) for the separate authority and data-retention rules.
  Derived persistence scopes follow cache admission identity, not `User` object
  identity or route segments: same-account verification and ordinary navigation
  must not publish a transient `null` scope or replace loaded content with loading.
  Reopened hooks synchronously reuse a persistence scope verified against the exact
  cache-admission object; never reuse it across runtime epochs (including A→B→A).
  Podcast Library may render its empty state only after an admitted subscription
  result exists, not merely because a disabled/pending query says `isLoading=false`.
  `queryLifecycle.ts` owns app foreground/connectivity events. Re-read native
  connectivity on foreground and explicit query recovery: a missed reconnect
  callback must not leave live queries paused until process restart. Fence older
  reads behind newer reads/events and keep native failures from inventing offline
  state. Public Internet reachability is not a requirement for a reachable
  local/self-host server. Podcast discovery/favorites distinguish paused requests
  and pending account admission from successful empty responses.
- Cache-backed queries use shared `useClientReadQuery`, which publishes disk data
  before refresh, preserves validation age and admitted mounted results, and prevents
  denied-result retry loops. Only these disk-backed reads use `networkMode: always`
  so native offline state cannot prevent local restoration. Other queries retain
  their normal network semantics; no whole-query persistence is installed.

- Mobile stack is React Native + Expo + NativeWind.
- Expo SDK 57's native shell pins `react-native-worklets@0.10.1`; keep the JS
  dependency aligned unless the SDK/native shell upgrades together.
- With Expo SDK 57, import navigation hooks such as `useIsFocused` from
  `expo-router` (or the matching supported `expo-router/*` entry), not directly
  from `@react-navigation/*`. Do not add the retired direct dependency to repair
  a Metro import error.
- Core concerns include audio background tasks, native Reading rendering, voice PTT, Zustand persistence, and SSE streaming.
- Voice setup and HTTPS/device troubleshooting live in [Mobile Voice Debugging](mobile-voice-debugging.md).
- For performance changes, use [Mobile React Profiler](mobile-react-profiler.md) for evidence and [Performance Regression Contracts](frontend-mobile-testing.md#performance-regression-contracts) for deterministic work bounds. Keep scenario-specific numbers in reports, not architecture budgets.

## Startup Handoff

- Root bootstrap may wait for locale, fonts and authentication initialization, but
  native splash dismissal belongs to the ready shell's `onLayout`, not the
  bootstrap-ready effect or its spinner. Request dismissal once. Do not hold it
  for Home sections, artwork, persistence, or optional services. Feature owners
  continue publishing admitted content progressively. See the local startup
  attribution workflow in [Application Performance Benchmarking](application-performance-benchmarking.md).

## Dashboard Rendering Boundaries

- Home/Library token refreshes belong to `NavCoverAuthBoundary`, not dashboard
  state or list props. Only the `NavCoverImage` leaves subscribe; protected cover
  URLs stay token-free, with fresh headers for live fallback. `CachedCoverImage`
  still owns scoped admission and file leases. Fence late token reads and token
  notifications by runtime generation, including A→B→A, and never defer security
  withdrawal to screen focus. Keep unchanged Continue card bodies memoized while
  allowing content, theme, locale and handoff activity to update normally.
- Foreground and screen-unlock image validation must retain an already-admitted
  remote fallback as well as a held local cover. A remote fallback has no file
  lease after cache failure; that is not a reason to publish a null image source
  while retrying. Identity changes, denials and hard clears still withdraw it.

- Home is a preview/resume surface only. Category headers and end-of-rail actions
  navigate directly to the Books, Audiobooks, Podcasts, or Comics domain hub;
  Home must not retain or render nested category/detail products. Cache-admission
  epoch changes (including batched A→B→A) still remount Home so old-account
  previews and decoded covers cannot survive identity withdrawal.
- Continue's completed-to-next reveal runs once per mounted chapter-pair identity,
  not on every focus. Finish an interrupted reveal while hidden, defer unseen
  reveals until active, and allow a genuinely new chapter pair to animate.

## Shared List and Content Contract

- `apps/mobile/src/components/UnifiedArticleListMobile.tsx` is shared by the Books-to-Reading entry flow and Sentence Study (`apps/mobile/app/sentence-study.tsx`), mirroring web `UnifiedArticleListView`.
- Mobile loaders must accept catalog payload as `items` (legacy `books`) and units payload as `units` (legacy `articles`) for `/api/content/catalog/epub` and `/api/content/units/epub/{item_id}/with-status` compatibility.

## Mobile Library Contract

- The bottom navigation places **Podcasts** immediately after **Library**.
  `Library` at `/(tabs)/library` opens **Books**; the `/podcast` root is hosted by
  the Podcast tab. The former `/(tabs)/sources`, `/sources`, and route aliases
  are removed without redirects.
- The Library pager defines **Books**, **Audiobooks**, and **Comics**, filtered by
  `@noquitlingo/shared/feature-release`. Comics is Beta and hidden until the
  account-synced `betaFeaturesEnabled` setting is enabled (default false in all
  builds). `/(tabs)/library` mounts only available domain roots in its native
  horizontal pager, so tab presses and left/right swipes preserve each shelf, scroll
  position, and loading state. Only the active pane is interactive or visible to
  accessibility services. The `category` route parameter is an entry/deep-link
  command only; in-hub presses and swipes stay local instead of round-tripping
  through route params, and a parameter must never conditionally replace or
  remount the active domain root. Library and Podcast share
  `MobileTopTabPager`, including icon/text metrics, native-scroll highlight, and
  underline behavior. Audiobook listening and Comic reader routes remain
  domain-owned; shared chrome does not merge queries, caches, mutations, or item
  schemas. Library uses the pager's lazy selected/adjacent-page mounting and
  retains visited pages; do not eagerly mount distant category lists on Books
  entry. Books estimates row height from its two-column, 2:3-cover geometry and
  keeps roughly one extra row of render distance rather than several screens
  of offscreen cards competing for React work and image requests.
- Feature changes remove unavailable pages before mount and normalize an unavailable
  category to Books. The pager realigns physical indices when its category set changes,
  including RTL, without remounting retained shelves. Comic file routes use `FeatureRoute`;
  Beta routes wait for local settings hydration before redirecting. Home filters restored
  and live data at the display layer before grouping/counts/empty states. Disabling
  Comics retires only comic OCR observation, including late completions; PDF continues
  through Books and its independent route. See [Feature release status](../plans/2026-09-24-feature-release-status.md).
- Books is fixed to `builtin:reading:local` and owns search, pagination, indexing,
  Reading/Sentence Study entry, upload, and book collection organization. It does
  not expose the former Audio/Comics source selector.
- Home uses source-summary counts and previews. Category headers route to the
  canonical hubs. An EPUB cover opens the selected book's chapter list for
  ordinary Reading. An audiobook cover starts normal playback.
- Audiobook and Comic hubs use the shared client read cache. Their domain-specific
  projections retain audiobook author/track/subtitle metadata and comic page
  counts/availability. Both hubs may project metadata-only account-scoped local
  collection chips over those catalogs and apply client-side metadata search;
  RSS audiobooks remain in All/search but outside local collection membership.
  Comic progress remains a separate short-lived preview from the already-batched
  catalog response, never a reader resume/save authority. Expired detached
  previews cannot supply New/progress claims; admitted metadata survives transient
  refresh failures but scope changes and denials withdraw it. Covers use
  `CachedCoverImage`; explicit refresh failures use a brief notice.
- Mobile Books, Audiobooks, and Comics share compact root chrome: no root Back
  action or repeated visible hero title, one row containing a flexible search
  field followed by Add (where supported) and Refresh on the same 16-point
  content rail as Podcast, optional collection chips, and aligned two-column
  cover shelves. Item counts belong only in collection chips; do not add a
  separate total/summary row or a loading placeholder for that removed label. Cold Books and Audiobooks loads use
  the same cover-card skeleton geometry. Comics uses one neutral busy indicator
  before the first shelf result, without implying an item count. Comic cards are
  virtualized by item identity so inserting an upload does not remount neighboring
  covers when they move to a different row. Switching a retained pane must not
  replace admitted content with placeholders. Books and Audiobooks use the
  same icon-plus-`Add` action. Toolbar actions match Podcast's neutral, shadow-free
  36-point controls with 14-point icons and 4-point hit slop (44-point touch
  targets). Search uses the same 36-point height, neutral fill, pill border, and
  shadow-free shell. Collection rails use Gesture Handler's horizontal ScrollView
  with interruption blocking so horizontal drags within the rail, including its
  edges, cannot become Library page swipes. Do not activate the native handler
  on touch-down: that cancels the RN chip presses before a drag starts. Do not replace it
  with a plain nested RN ScrollView; `nestedScrollEnabled` alone does not establish
  gesture ownership. Comics has
  no Add action until comic upload is supported. Comic cards put safe status/problem copy on the cover and show page
  position as text without a redundant progress bar or Start/Resume action.

## Collocation Contract (Mobile)

- `apps/mobile/app/reading/[id].tsx` loads collocations via shared `useCollocationLoader`.
- Native Reading rendering lives under `apps/mobile/src/features/reading/native/`; `NativeSentence` and related token renderers handle word and phrase highlights, filtered by global `collocationDisplayLevel`.
- Single source of truth for collocation filtering/normalization: `packages/shared/src/utils/collocationHighlight.ts` (`filterCollocationsByLevel`, `normalizeStudyHighlights`, `normalizePhrase`).
- The only user-facing Basic/Core/Full selector lives in Mobile Learning Settings (`apps/mobile/src/features/settings/SettingsScreens.tsx`). Learning-mode toolbars and player session controls read the global preference but must not expose their own level selectors.
- Mobile Reading highlight rendering uses a semantic token tree for steady-state/interactive paragraph rows: `FlatList` decides mounted/unmounted, tokenized rows keep stable word/space/punctuation spans, and ordinary Reading word tokens stay lookup-capable. During active scrolling, newly mounted non-critical rows may render a temporary plain lightweight form to avoid JS/render spikes, then hydrate after scroll idle. Do not reintroduce scroll- or hydration-window gates for clickability; see the Reading highlight performance section in `docs/playbooks/mobile-dev-pitfalls.md`.
- Collocation/study data is decoration only in ordinary Reading. It may change underline/background/lookup target, but it must not merge highlighted phrases or change token keys/count. The narrow Article Review exception is `interactiveLookupScope="highlighted"`: a sentence with no visible lookup highlight may use the inline plain-text renderer, then hydrate once to the stable per-token renderer when a review target or filtered collocation becomes visible. A hydrated review sentence must not downgrade during paragraph-level lightweight passes because the two renderers can wrap differently and oscillate FlatList geometry. Highlighted phrases still preserve word boundaries.
- Prose Reading uses conservative FlatList settings with clipping disabled because paragraph cells have dynamic measured heights; stale recycled/clipped measurements can briefly overlap adjacent paragraphs or create large temporary gaps. Image/page reading may keep LegendList recycling separately.

## Mobile Reading Load and Render Contract

- Mobile Reading is native-first under `apps/mobile/src/features/reading/native/`;
  do not reintroduce the retired WebView Reading path. The isolated PDF WebView
  is a separate renderer, not a prose Reading fallback.

- Initial Reading publication waits for eligible content and the selected durable
  bookmark. `ReadingEntryState` shows ordinary loading or actionable position
  conflict/recovery, never a temporary text renderer or cache-status banner.
  Sentence Study still waits for live preparation, using the same entry surface.

- `apps/mobile/app/reading/[id].tsx` owns article/bootstrap readiness, restore critical range, item-range lookahead, and foreground-versus-prefetch collocation scheduling. Collocation loading must be deterministic after article/focus/bootstrap readiness and must not depend on sentence-level visible tracking.
- Normal EPUB prose Reading may request `include_collocation_bootstrap=true` on the content bundle. The backend may attach only already-cached collocations around the local/server resume anchor; it must never invoke LLM generation from the bundle path. Mobile seeds those entries synchronously into the article-scoped `useCollocationLoader` store before the native renderer's first commit, while cache misses continue through the existing foreground/background loader. Article Review and non-EPUB content remain outside this phase-one bootstrap path unless their separate product contracts are updated.
- Foreground collocation work should prioritize the current screen, restore critical range, and near-window lookahead. Far lookahead should use `prefetchCollocations` so distant pending work does not delay highlights the user is about to see.
- `NativeReadingRenderer` owns real paragraph cell geometry through `FlatList` `CellRendererComponent`; it must forward `onLayout` back to the list while recording cell `y/height`. Estimated offsets are fallback only, not the primary source for loading or restored-position decisions.
- Ordinary prose and Article Review routes use `NativeReadingRenderer`, not the diagnostic pinned renderer. Review session opening and Previous/Next navigation must materialize an unmounted target owner with `preferItemIndex`; coarse offset fallback must include retained measured-height corrections before sentence layout performs final alignment.
- Imperative jumps into unmounted pinned chunks must remain pending until chunk, item, and sentence layouts compose into an absolute `y` and the native `ScrollView` content extent contains the target. Child `onLayout` coordinates are local, and a newly mounted child can precede `onContentSizeChange`; never publish local geometry as global or settle a jump while native scrolling would still clamp it to the old bottom.
- Prose `FlatList` batch settings are intentionally tiny (`initialNumToRender=1`, `maxToRenderPerBatch=1`, `updateCellsBatchingPeriod=100`, `windowSize=5`) because tokenized paragraph mount cost, not `onScroll`, is the observed jank source on real devices. Raise these only after real-device verification shows no load-boundary jank regression.
- Rendering no longer has a persistent scroll-owned clickability window. Hydrated paragraph rows subscribe to their own sentence decoration snapshot; ordinary Reading `NativeSentence` may resolve a late collocation at press time only while the rendered target is still a base word. An explicit study-word, study-phrase, wordbook-phrase, or collocation target is authoritative so the visible highlight and lookup sheet cannot disagree. Temporary lightweight rows are only a scroll-time mount-cost guard and must hydrate after idle. Article Review separately uses the product-owned highlighted-only scope: sentences without any visible lookup highlight stay in the plain inline renderer, while target/collocation sentences use the stable token renderer.
- Collocation notification policy may still be region-aware for visual refresh cost, but lookup must never depend on decoration notification timing. Keep `FlatList extraData` limited to settings and structural row state; collocation data updates should refresh through paragraph-level subscriptions.
- Image-page and prose continuation are navigation boundaries, not infinite-scroll data boundaries. Do not fetch or append an adjacent article into the current renderer; the bottom continuation must call the same source-id route replacement used by the TOC so progress, lookup indexes, and renderer memory remain scoped to one article.
- Detect the deliberate extra upward pull with a simultaneous pan gesture because Android emits no further scroll offset at the true bottom. Animate pull progress and release readiness, support articles that do not fill the viewport, and keep a labeled press action as the accessibility and retry fallback.
- Image-page prefetch may warm adjacent images inside the current article only. Do not prefetch an adjacent article payload merely for bottom continuation.
- The pinned prose renderer should expose its continuation footer only when the current article's actual final chunk is mounted; navigating onward must not mutate or extend its chunk plan.

## Native Reading Chrome and Lookup Sheet

- EPUB prose, pinned, and image-page renderers forward scroll offset, viewport height, and drag/momentum ownership to the shared `useReaderChrome` owner. Programmatic restore/layout scrolls update the baseline only. Downward travel folds the toolbar; reverse travel reveals it. Slide the mounted toolbar as an overlay with a native-driven transform; never toggle its layout height or resize the list mid-scroll. Keep a fixed measured top inset inside scrollable content so the initial article clears the toolbar. Hidden controls are non-interactive and excluded from accessibility. Reset on source changes and keep TOC actions visible while open. Do not put scroll-frame state in the route or change progress/virtualization ownership.

- Mobile Reading chrome should mirror web `ReaderView`: the fixed toolbar is for navigation/actions only and must not contain a persistent article title. The article title belongs inside the scrollable article header, and duplicate leading title headings should be suppressed before rendering.
- The Reading Lookups entry is a side affordance, not a toolbar item. Keep it as a right-middle floating trigger that opens the lookup bottom sheet, aligned with the web `right-0 top-1/2` lookup trigger pattern.
- Bottom-sheet drag affordances need a touch target larger than the visible gray grip. Bind the gesture responder to the whole handle area, not only the small visual bar.
- Drag-to-dismiss should provide direct manipulation feedback by translating the sheet while the finger moves. Do not rely on `Modal animationType="slide"` for sheet motion because it animates the entire modal layer, including the backdrop.
- Backdrop lifecycle should be independent from sheet motion: when a drag close is committed, hide/disable the backdrop immediately, let the sheet finish its own downward animation, then unmount the modal. Use `Modal animationType="none"` when custom sheet/backdrop timing is required.
- Tests for mobile Reading chrome should assert behavior contracts that are easy to regress visually: lookup trigger position, modal animation type, drag responder coverage, and immediate backdrop hiding during drag close.
- Lookup history must remain virtualized with bounded initial/batch mounts and memoized rows. Mount fresh sheet content per open instead of resetting backdrop state in an opening effect that refreshes the loaded history. Keep jump/delete callbacks stable, retain explicit pagination, and verify cached/reopened histories as well as first loading opens.

## Settings Contract Parity

- Removing an inactive saved account is a local operation: clear only its tokens,
  verified session and rebuildable cache, then publish the returned registry.
  Do not rebind the active runtime, detach its wordbook snapshot or refresh its
  server. The active backend may be unreachable; that must not turn successful
  local removal into a connection-error alert. Removing the active account still
  retires its runtime and protected display before routing back to sign-in.
- Change Password keeps its account route but opens as a native,
  content-height form sheet over Account. Size it from the scrollable form
  rather than giving it a fill-height screen container.
- Account preferences refresh at startup, after sign-in/account activation, and when the app returns to the foreground. The foreground refresh has one app-lifetime owner in `platform-init.ts`, independent of screen/shared-hook visibility subscriptions, and shares the account-scoped in-flight request. A failed read must be retryable on the next foreground event. Apply remote values without echoing them as user edits, and retain queued local edits over an older server snapshot.
- Keep `packages/store/src/modules/settings` aligned with web `GlobalSettings` for `podcastSpeed` and `transcriptionRemote*` keys.
- Keep self-hosted and Aliyun keys separate:
  - `transcriptionRemoteApiKey` (self-hosted)
  - `transcriptionRemoteAliyunApiKey` (Aliyun official)
- Mobile podcast intensive transcription should call backend-owned `podcastApi.startMobileTranscriptionJob` with the downloaded audio file; mobile must not hold transcription provider keys or call workers/providers directly.
- Provider-specific transcription routing belongs to backend configuration (`TRANSCRIPTION_REMOTE_URL`, `TRANSCRIPTION_REMOTE_PROVIDER`, `TRANSCRIPTION_REMOTE_MODEL`, API keys) and the podcast transcription service.
- Mobile Podcast Intensive Listening follows the Web single-flow model: there is no separate Focus/Intensive mode switch. The transcript defaults to `Mask`; one action-labelled toggle displays `Show` while masked and `Mask` while visible.

## Mobile Podcast and Player Routes

- Local podcast playlists:
  - `apps/mobile/app/podcast/playlists.tsx`
  - `apps/mobile/app/podcast/playlist/[playlistId].tsx`
  - storage util: `apps/mobile/src/utils/podcastPlaylists.ts`
  - The hub and standalone list share a two-column virtualized cover grid.
    `PodcastPlaylistCard` shows up to three distinct square covers in a fan;
    cover/title presses open details, while a separate always-visible control
    starts playback from the top. Empty playlists remain openable. A long press
    on the cover/title reveals a trash action only on that card; a second tap
    on the card, playback, list scrolling, or a tap in blank list/card space
    dismisses it. The list surface owns blank-space presses without capturing
    child controls or grouping their accessibility targets. The cover grid uses
    Gesture Handler's FlatList with interruption blocking so the surrounding
    horizontal pager cannot steal a vertical drag with sideways drift. Keep
    `shouldActivateOnStart={false}` so card taps and long presses still work;
    verify diagonal up/down drags and deliberate horizontal paging on a device.
    Expose the same action to screen readers. Deletion still requires the native
    scope-specific confirmation; renaming stays in details. The Add to Playlist chooser uses
    the same cover stack in compact rows. Each playlist is a membership toggle:
    selecting adds the episode, selecting again removes it. Keep chooser rows
    flat like Favorites, with a subtle bottom divider and no card/selection
    outline. All entry points apply the returned playlist immediately so checks,
    counts, and artwork follow confirmed membership. Clear the new playlist name
    only after Create and Add succeeds; preserve the draft on failure. Saving
    temporarily disables selection and shows a spinner only in the changed row's trailing status;
    never dim the rows, text, or covers for a membership update.
    The Podcast hub owns one cover projection for its chooser and playlist tab,
    so mounting/sliding to the tab reuses loaded artwork. Revalidate playlists
    on screen focus, not every subtab selection; reconcile by ID while preserving
    existing order and unchanged item references. Append new playlists and apply
    mutation responses directly, fencing older refreshes so they cannot roll
    back confirmed changes or rebuild the grid during a swipe.
    Keep native themed styles, 44-point action targets around compact glyphs,
    and room for rotated artwork so list clipping cannot cut off the fan.
- OPML tools: `apps/mobile/app/podcast/opml.tsx`.
- Unified deep-link route parity: `apps/mobile/app/player/[sourceType]/[contentId].tsx` for `/player/[sourceType]/[contentId]`.
- Podcast Intensive Listening should use `/player/podcast/{episodeId}` as the canonical mobile route; old `/podcast/intensive` should not be a visible product route.
- The Podcast Intensive Listening header shows the episode title, cover, and Session Tools without a separate Podcast label. Only titles wider than their slot scroll; Reduce Motion keeps them still, and tapping a long title expands it without motion. Place the single `Show`/`Mask` toggle in the lower trailing corner of the transcript viewport, directly above Back to playing sentence when available; do not add a Transcript heading or toolbar.
- In `Mask`, blur hidden sentence text and row timestamps (use the invisible paint fallback on platforms without native blur), hide the decorative playback dot without removing its space, and hide obscured content from accessibility. Manual and final-replay reveals expose both text and timestamps; revealed words/collocations remain lookup-capable even outside the playing row. A hidden row tap reveals it without seeking, and manual reveals survive time and sentence navigation until the visibility toggle or content identity changes. Retain mounted word tokens and wrapper geometry across Show/Mask/reveals; visibility changes must not re-center the list. `Mark` records the current sentence and optionally replays it according to `unclearMarkAutoReplayCount`, where the value means total plays. Optional final-play context remains bounded to segments overlapping the latest replay window.
- Manual Podcast transcript browsing pauses playback auto-follow. The Back to playing sentence button stays fixed at the lower trailing corner of the transcript viewport, above Mark/Save/Clip. In both Show and Mask, it scrolls to the current playback row and resumes following at the current audio position. Pending index-failure retries must not override manual browsing. Only a real user drag starts browsing; momentum events from animated `scrollToIndex` must not pause following. Intensive progress uses the shared native `PlaybackSeekBar` for tap/drag preview and a single seek on release.
- Intensive player primary controls (Mark, Play/Pause, and playback busy indicator) must pair `colors.action.primaryBg` with `colors.action.primaryFg` through the mobile theme scope. Never pin glyphs to `colors.overlay.white`; the dark theme uses a light primary-action background. Keep critical button paint in themed RN styles.
- Normal podcast playback remains in `apps/mobile/app/podcast/player.tsx`; native mobile `Live CC` belongs there and can replace the large artwork/title stage with live captions while active.
- Live CC uses a transparent inline action-row control, not a settings sheet. Tapping the folded control always expands it and also enables captions when off. The expanded center shows a filled-square stop icon and turns captions off; the folded icon indicates whether captions are enabled. Its border matches the other player action buttons without adding a background fill. Speed and Live CC share one expanded-control owner and auto-fold after five seconds without interaction, with each adjustment restarting that timer. Timing changes retain the existing 0.5-second steps and re-anchor behavior; auto-folding must not stop captions or reset settings.
- Normal player entry must never return an empty screen when episode data is absent. The initial Resume action can wait for a fresh progress request even with cached metadata (`isFetching` without `isLoading`); after that first fresh decision, later revalidation keeps the loaded player mounted. Show initial loading with a safe exit. Failed or offline-paused requests need persistent localized recovery with Retry/Back. Keep matching active episodes and scoped downloads playable rather than replacing them with metadata errors. Cover these states at the route component with a real QueryClient, not only the episode-selection helper.
- Podcast detail filter/search changes retain only the already-admitted same-feed presentation while the new keyed result loads. Keep the list/header mounted, show filter-local loading/retry, and disable retained-row actions until the new result arrives. Do not write previous rows into the new filter cache or retain them across account epochs, denials, hard clears, feed changes, or locale changes. Header artwork uses `PodcastArtworkImage`, not a direct network image.
- Podcast hub tabs use `PodcastTabPager`: a native horizontal paging scroll view linked to a measured, auto-scrolling tab strip. Route params are entry commands only; in-hub selection must not round-trip through `router.setParams`. Label color, icon highlight, underline, and strip centering follow native scroll position, not the later React momentum-end selection; centering uses a Reanimated UI-thread offset reaction. Library and Podcast retain native `pagingEnabled` distance/velocity qualification, with deceleration between the platform's fast and normal rates (`0.975` Android, `0.996` iOS) to ease deliberate short swipes. Do not add direction-only `snapToInterval` paging: it commits tiny horizontal flings and makes ordinary touches too sensitive. Selection acknowledgments are never scroll commands: only taps, explicit navigation requests, resize, and changes to available category keys may command the pager. Compare settled pages with the last native/commanded index, not the committed React tab, so queued A→B→A gestures cannot lose the final A. Tap/external commands own their target and ignore older/duplicate completions. Wait for both tab geometry and native content size before centering the selected label. Keep mounted lists and scroll positions, bounded initial/batch/window sizes, and inaccessible offscreen panes. Memoize each pane by its own data/actions (including stable shared mutation wrappers); selection-only renders and tab measurements must not rebuild offscreen lists. Rich Downloads/Favorites rows mount in small batches, without truncating their data. Rotation, reduced motion, and logical RTL order must agree. This follows Animeko's CollectionPage pager/tab-row and per-tab state pattern, without importing its Compose implementation.
- Podcast hub Continue Listening uses the scoped `podcast-recent-v1` user-state preview cache, not screen-local fetch state. Restore its rail before revalidation; it is display-only and the player still resolves authoritative resume progress. Home and the hub share the subscription query identity so warm navigation does not remount a loading catalog. Retain scoped access-count sorting across hub visits, and reserve rail space only during a genuinely cold restore. Continue Listening and subscriptions share one cold-entry loading indicator; show already-restored sections independently without adding a second spinner.
- Home opens the canonical Podcast tab directly. Do not carry a `from=nav`/collection compatibility state, add a `Back to Podcast Source` row, or render Library category chrome inside Podcast; the bottom navigation owns the top-level destination.
- Transcript-backed player lists are JS-thread sensitive. Keep row render callbacks and mounted word tokens stable; limit rich collocation previews to the current/small-nearby window and explicitly revealed rows. Suppress auto-follow while the user browses, and prioritize selected-row visual feedback before seek/preload work. Lookup/seek handlers use `useEventCallback` to read the latest committed playback scene at invocation without invalidating every transcript row on clock ticks. Do not use this event-only helper for render callbacks: segment, selection, visibility, decoration, theme and locale changes must still render. See the transcript large-list performance section in `docs/playbooks/mobile-dev-pitfalls.md`.
- Shared `PlaybackSeekBar` must restore native fill/thumb styles on background/inactive → active even when paused position and duration do not change. The pinned Reanimated native props registry can evict idle updates while JS is suspended before its settled-style handoff to React. Rebind only the animated leaves from their current shared values on foreground; retain the measured track, drag/seek state, and audio owner. Regression coverage must model native style loss, not just assert the unchanged progress prop.
- Podcast artwork fallback failures are scoped to the primary artwork identity, not the entire candidate list. Secondary metadata updates during resume must not retry a failed large image and clear a working thumbnail. A primary-artwork change starts a new generation; late failures from the previous generation must not reset the new image.
- The current podcast list must remain virtualized with bounded initial/batch mounts and memoized rows. The request's upcoming limit is not a bound on the complete source `items` array. Preserve source order, current-row accessibility, and dismissal before deferred audio startup; a selected episode must still restore its saved progress.
- Mobile audio playback and recording should use `expo-audio`; do not reintroduce `expo-av`. The guardrail is `apps/mobile/src/utils/noExpoAvDependency.test.ts`.
- Current non-Android native `Live CC` uses the existing `expo-audio` player, `AudioService.startLiveCaptionSampleStream`, and `mobileLiveCaptionController.ts` to stream playback samples to the backend realtime-caption WebSocket proxy; keep it gated to a playable audio URI plus native sampling support. Android must not use `expo-audio` sampling because it is Visualizer-backed waveform data rather than decoded PCM; Android Live CC uses the `apps/mobile/modules/noquitlingo-media3-audio` Media3 PCM tap and mirrors playback pause/resume/seek/rate changes from the normal Podcast player.
- Live CC is not an Intensive Listening mode and should not be shown inside the transcript-backed player.

## Mobile Audiobook Playback and Offline Contract

- Normal audiobook listening is app-lived in `AudiobookPlaybackService`.
  A Home cover opens Now Playing and resumes the saved chapter and position.
  Books without progress start at the first playable chapter in display order.
  Use the stable chapter ID for saved progress and the legacy track index for
  older local-library cursors that only store an index. Chapter selection belongs
  to the player sheet. Playback remains active when Now Playing closes.
- `MobileAudioOwnership` arbitrates Podcast normal, audiobook normal, and
  Intensive playback with monotonic generations. Publish the replacement before
  stopping the displaced owner. A stale release cannot clear the replacement,
  and same-physical-owner replacement rotates generation without stopping audio.
- Android audiobook queues use the existing Media3 foreground service with
  `mediaKind="audiobook_chapter"`, opaque `track_id`, book identity, exact media
  revision, clipping offsets, metadata, and an account-scoped cache key. Keep
  Podcast v2 cache/session identity unchanged. The native queue owns screen-off
  auto-next and persists progress facts while JS is suspended.
- Native audiobook facts are acknowledged only after
  `AudiobookProgressService` has staged them durably in the matching account's
  progress outbox. Never acknowledge another account's fact or make native
  snapshots a second progress authority.
- iOS and non-Media3 fallback use app-lived `expo-audio`, background audio mode,
  lock-screen metadata, chapter clipping, and queue callbacks. Expo reports the
  absolute physical-file position for a clipped shared file; subtract
  `startTimeSeconds` before publishing chapter-relative state. Physical-device
  unattended iOS background auto-next remains a release qualification item.
- `AudiobookDownloadService` downloads publisher audio directly and stores
  retained metadata/cover/source-matching transcripts in account-hashed document
  directories. `audiobookFileTransfer` uses the installed Expo fetch/file APIs:
  credentials omitted, manually validated publisher redirects, bounded streamed
  writes, cancellation, and at most two admitted download operations through
  cleanup. Backend relay is a single opt-in network fallback, never a response
  to cancellation, storage errors, invalid files, or genuinely removed content.
  Device OS DNS resolution is not backend DNS pinning; IPv6 literals fail closed
  while ordinary publisher hostnames may resolve over IPv6. These JS-driven
  transfers do not promise completion while JS is continuously suspended.
  Unknown response length is supported; empty/oversized/incomplete files and
  supplied-length mismatches fail before readiness. Completed bytes are hashed
  locally before atomic publication; index failure deletes the new payload.
  `progress-v1.json` and `learning-v1.json` remain separate from removable audio.
- A verified explicit-download binding can expose only that owner's retained
  audiobook while server auth is unavailable. It is not login. Explicit logout
  or account switch withdraws UI, Media3/cache, playback, and task admission
  synchronously before old-scope async cleanup completes.
- Books metadata and safe listening actions render from admitted JSON immediately;
  only the cover region waits for native artwork display/settlement. Keep the
  identity-keyed cover child for reused virtualized cells. Directory/collection
  controls may arrive after an explicitly selected page; pending directory state
  must not reset a saved collection selection.
- Mobile Audiobook Library uses the Books cover-shelf pattern. Cover and
  metadata presses start normal listening and open Now Playing; neutral cover
  overlays own track count/play state, and subscribed RSS covers expose
  unsubscribe with an explicit confirmation. Shelf metadata flows directly below
  the title: omit absent/blank author and metadata rows, and do not reserve fixed
  title or metadata heights. Keep the metadata action at least 44 points tall;
  the two-column list aligns rows without empty text placeholders.
  Durable list/player covers
  use the shared source-cover resolvers and `CachedCoverImage`. Known artwork
  keeps a neutral shared cover skeleton until native display or terminal
  settlement, then fades in place with reduced-motion support; never show a
  generated fallback while the real cover is still loading. Missing/unavailable
  artwork uses the shared book-style `GeneratedCover` with `kind="audio"`, not a
  separate headphones/title tile. Key cover readiness by item/artwork identity
  so late callbacks cannot reveal a replacement cover. Temporary RSS previews
  remain direct, short-lived capabilities. Add opens a compact bottom-sheet
  chooser with RSS, Add file (when supported), and a Cancel icon in the header,
  leaving Library visible. RSS URL entry stays compact; expand the same sheet only after a feed
  preview is available. This input-heavy flow uses a transparent RN Modal with
  one keyboard-avoidance owner (`KeyboardAvoidingView` padding on both platforms),
  rather than hosting RN TextInput inside Expo UI's native sheet. Use an explicit
  edge-to-edge modal so keyboard screen coordinates and the avoidance root agree;
  do not rely on Android `adjustResize` alone to lift this transparent modal.
  Full-window modals above the Library tab (the audiobook chooser and book mode
  chooser) use the root window bottom inset. The nearest iOS native tab inset
  can include the bar even inside an over-full-screen modal, adding an empty
  footer below the actions. Keep the system gesture area, not the hidden bar.
  Cap the sheet against the modal's available height so the keyboard shrinks the scroll region instead of
  pushing a fixed-height form above the viewport. Back dismisses the keyboard
  and returns to the compact chooser. Keep choices scrollable on small screens or large text, the
  Cancel action reachable, and dismissal blocked during preview/subscription.
  Successful subscription refreshes the shelf without auto-opening or
  auto-playing the new book.
- Library owns subscription. The normal player's Chapters button opens the
  chapter picker over the player; the picker owns per-item/bulk download status,
  cancellation, retry, and removal. It uses the admitted active book (not the bounded native lookahead
  queue), checkpoints before switching, and keeps playback on the same screen.
  RSS chapter rows expose Download, scoped progress/cancellation, Retry, and a
  Downloaded checkmark. Use the existing download service and its published task
  snapshot, so closing/reopening the picker neither cancels nor duplicates work.
  Unsubscribe remains available from the Library cover menu.
  Normal listening uses the Podcast-derived now-playing surface, and
  Podcast/Audiobook share `PlayerBarView` as the one collapsed global bar.
  There is no separate audiobook Downloads route. Intensive remains
  transcript-backed and does not gain Podcast Live CC or Clip Plans.

Native contract changes must be compiled/tested through the Media3 module gate.
Do not run Expo prebuild, reinstall a client, clear app data, or regenerate
native projects merely to run the focused native unit suite. Device automation
and screenshots follow the permissions in
[Mobile Podcast Android Media3 Automation](mobile-podcast-android-media3-automation.md).

## Activity Snapshot Preparation

- Shared Reading, Sentence Study/Review, and media activity builders prepare normalized text and first-match index lookup once per immutable input array. Replace the array when text, indices or segment timings change; do not mutate an entry in place.
- Memoize Mobile media-to-activity segment projection by the transcript array, independently of playback ticks and selected rows. A fresh full-transcript `map` inside the activity update defeats snapshot reuse.
- Builders return independent bounded copies. Preserve blank filtering, sparse/duplicate explicit indices, positional fallback, timing normalization and window sizes; caching must not leak mutable entries between published snapshots.
- Podcast playback context is an observable immutable snapshot: publication copies/freezes the outer context and queue array; reads return the same reference until publication/reset. Episode entries remain owner-managed immutable values, not deep copies. Memoize activity source/queue projection separately from position ticks and queue-index lookup by episode ID. Context-only changes must notify the bridge even when playback is paused.
- Cache by the immutable inputs that actually determine preparation; do not add progress/selection dependencies or recreate those inputs on each tick. Weak keys allow unused snapshots to be collected; they do not eliminate cold preparation cost. Keep domain-specific normalization separate; see [Native Rendering Performance Contracts](content-renderer.md#native-rendering-performance-contracts).
- Publication and owner cleanup have different lifetimes. An effect cleanup runs on dependency changes, not only on unmount: progress updates must not clear caption metadata or cancel a pending pause confirmation. Keep owner teardown separate from publication, while retaining explicit cancellation for episode changes, playback restart and completion.

## Stats Query Ownership

- Keep performance totals, Sentence profile, range-specific study details and annual heatmap details in independent query entries. Range changes must not re-request the unchanged profile/year or launch a second details request through a focus callback.
- Include range/granularity/timezone in detail keys and pass the query cancellation signal to the API. Late responses from an inactive range must never replace the displayed range. Account switches clear the root query client.
- Explicit refresh and returning focus still refresh all four resources; reuse pending requests rather than cancel/restart them. Keep loaded data during refresh, reserve trend space for a genuinely new range, and retain safe retry feedback.
- Annual heatmap selection must not reformat and refresh all 365 day targets. Prepare calendar/accessible labels by data and locale, keep unchanged week columns memoized, and retain a selected-day summary plus individually accessible day buttons. Theme/locale/data changes must still invalidate the affected presentation.
- After the first Stats load, scope range loading to the changing KPI/trend sections; never replace the annual grid with the full-screen skeleton. Hide pending KPI values visually and from accessibility, retain annual selection/scroll, and expose safe retry on totals failure rather than false zeroes.
- Bound annual heatmap mounting by horizontal week columns rather than mounting every day offscreen. Preserve the fixed 14-pixel week stride, weekday gutter, right-end inset, and default latest-date alignment. All dates must remain reachable by scrolling, with labels prepared only for mounted weeks. Verify older-date scrolling and initial end positioning on a device, not just list prop tests.
- The heatmap's direct `VirtualizedList` is a measured local exception: the current RN `FlatList` item-render wrapper invalidated unchanged mounted cells on selection. Preserve stable render/item references and re-profile this boundary after RN upgrades; do not treat it as a reason to replace every `FlatList`. Optimize mounting and selection separately.

## Background Status Ownership

Treat three bounds separately: **one cycle per owner**, **one recurring authority
per job**, and **bounded request fan-out**. Satisfying one does not imply the others.

- Interval-based status reconciliation must retain one `createPollingGate` per owner across effect restarts. Hold it through status reads and dependent refreshes; skip overlapping ticks without queueing catch-up work. Keep stale-result/focus cleanup and transient-error handling in the domain owner. The helper lives in `apps/mobile/src/utils/pollingGate.ts`.
- `comicApi` owns recurring item OCR status polling. Nav and Comic Library share `useComicOcrItemJobs` and subscribe to owner updates; never poll every catalog item because one job is active. Retain timer ownership through awaits so an overlapping UI read cannot create a second loop.
- Initial OCR discovery uses four workers **per consumer**, not a global job limit. Stop queued discovery on unmount/abort, but let accepted jobs retain their background owner. Keep cards usable while statuses arrive progressively; bounded discovery may take longer to finish the whole catalog. A missing/unchanged job should not clone an empty state map for each source.
- Coalesce only default page/item reads. Explicit request options keep independent cancellation/header semantics, and page keys include the document revision. Clearing an in-flight entry in `finally` must check request identity so an older completion cannot delete a replacement request.
- Root account/backend reset clears OCR timers, in-flight identities and subscriber state. Check the runtime generation before publication or timer rescheduling so late results cannot contaminate the new account. Resetting this local owner is not cancellation of an already dispatched provider command.
- When investigating remaining background cost, inventory every owner and per-task fan-out, including root activity bridges and screen hooks. Do not describe a per-owner gate or per-consumer worker count as an app-wide concurrency guarantee.

## Mobile Style Guardrails

- [Design Tokens Single Source](design-tokens-best-practices.md#mobile-contract)
  owns current theme/token consumption. Product UI selects generated theme maps
  through `src/theme/`; theme-dependent module styles use `createThemedStyles`
  and `useThemedStyles`. Historical snippets in the pitfalls document must not
  restore retired static token aliases or app-local palettes.
- Retain the pinned `react-native-css-interop` patch's read-only inherited-variable
  fast path. Styled leaves without local variables reuse the inherited object;
  local overrides still merge into a new object and Map normalization is unchanged.
  Copying the full generated theme at every styled node can stall startup and make
  async SQLite waits appear slow. Do not trim the token catalog or change cache
  deadlines to mask this rendering cost. Re-profile this boundary on NativeWind upgrades.
- NativeWind's current Pressable interop drops function-valued `style` props before the native view, including when no `className` is set. Use `StyledPressable` from `src/components/ui/StyledPressable.tsx` for pressed-state style callbacks; it resolves them to ordinary style values before the NativeWind boundary. Plain RN `Pressable` remains fine for static styles. Test this boundary with real `cssInterop(Pressable, { className: "style" })` registration: NativeWind intentionally skips automatic native registration in Jest, so bare RN tests alone miss this failure. Keep the callback-style source guard green.
- Mobile chrome shares the canonical Neutral palette with Web/Desktop in both themes; learning/status/category/chart colors remain domain-owned. Use paired action foregrounds on filled controls. Native tab selection must not add an opacity pulse or Android ripple; regular actions use explicit pressed colors. Keep touch targets at least 44 points including hit slop, and keep collection-chip borders visible in selected and unselected states.
- Mobile parity card shells (Library/Discover/Review/Stats/Settings) must keep critical visuals in RN `StyleSheet` (`rgba` background, radius, border, optional shadow/elevation); avoid relying on NativeWind alpha slash classes for these shells.
- Review's Reading and Podcasts categories use `MobileTopTabPager`, the same
  UI-thread drag, spring, and tab indicator as the Podcast hub. The vertical
  Review list waits for horizontal intent to fail, and a gesture that starts on
  the alphabet rail belongs to the rail. The adjacent category reads committed
  local data while synchronization follows the active category. Keep the
  departing list painted through the spring, then reset its browse state so the
  next visit opens the category overview. Mocked animation and text-presence
  tests do not establish native clipping or touch accessibility.
- Review covers pass stable token-free resource URLs to `CachedCoverImage`.
  That scoped owner authenticates network reads and admits retained local files;
  an extra screen-level fresh-token gate incorrectly hides offline cached covers.
- Mobile full-screen/page backgrounds must have explicit RN `style` fallbacks (`surfaces.page` / `surfaces.pageBackground`, selected through `useMobileTheme()`) in addition to their NativeWind classes; do not rely on NativeWind alone for opaque roots, and do not place fixed-height backdrop wash bands behind scroll views because they create visible white/gray split lines during Home scrolling.
- Mobile foundation alpha backgrounds (`bg-bg-base/xx`, `bg-bg-surface/xx`, `bg-bg-elevated/xx`) are banned in source; use `StyleSheet`/`nativeWindFallbacks` with explicit `rgba(...)` and keep `apps/mobile/src/styles/mobilePageBackground.test.ts` green.
- Mobile podcast detail styling must reuse `apps/mobile/src/components/podcast/podcastStyles.ts` (web-aligned accent/border/tint constants) and `apps/mobile/src/components/podcast/transcriptStatus.ts`; avoid `border-*/xx` alpha token classes on podcast detail/search/header surfaces because NativeWind fallback can render black borders on real devices.
- Mobile style guardrail command: `pnpm --filter @noquitlingo/mobile run lint:styles` (`apps/mobile/scripts/style-audit.mjs`): strict-fails reintroducing `border-*/xx` classes in podcast detail/tab surfaces and reports app-wide hotspot files for incremental visual unification.

## Debug Route Parity

- Mobile keeps the analytics tracker at
  `apps/mobile/app/performance/analytics-debug.tsx`, linked from the Stats page.
- The former SM-2 schedule and memory-curve debug pages are removed. Diagnose
  Sentence Review through its Item, Schedule, and Transition records by following
  `docs/playbooks/review-debugging.md`.
