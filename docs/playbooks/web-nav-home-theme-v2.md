---
name: Web Nav Home Theme V2
description: Use when changing /nav information architecture, no-history onboarding, top navigation behavior, or performance page token and contribution graph contracts.
---

# Web Nav Home & Theme V2

> **When to use:** Changing `/nav` information architecture, no-history guidance, top navigation, or performance-chart token rules.

## Home IA

- `/nav` is a preview-and-resume surface implemented in `apps/web/src/views/NavDashboard.tsx`; it does not own nested category or item-detail products.
- Home preview data comes from `/api/content/source-summary`. Category headers open the domain-owned Library hubs: Books `/library`, Audiobooks `/audiobook`, Podcasts `/podcast`, and Comics `/comic`.
- Continue cards use mode-aware resume payload from `/api/content/continue`.
- Web Home's Continue and collection sections use a short opacity/vertical entrance on mount, respecting system reduced motion. Mobile Home instead renders both sections at their resting position and full opacity on initial entry and tab return: focus-triggered fade/translate resets cause a visible flash and upward jump. Keep cached rails and images mounted across tab switches; data refreshes and app foreground restoration must not introduce section entrance motion. Other Mobile surfaces that use entrance wrappers must retain a visible native initial/resting style and settle on app lifecycle changes and focus cleanup. Never park retained content at opacity zero on blur: Android resume can expose that stale native style without another navigation-focus event.
- Home preview rails keep rotating batches, but sampling uses a stable per-visit seed and canonical source-ID order. Cache restoration, equivalent validation results, locale/metadata updates, and Desktop audiobook overlay publications must not reshuffle unchanged collections. Foreground refresh may replace a genuinely changed backend batch, not randomly reorder the existing batch first. Each navigation back to Home has one rotation owner. Each stable visual slot stages its next card behind the current one until the replacement cover loads (Web) or displays (Mobile). Crossfade the whole card over 240 ms only after readiness, respecting system reduced motion. Keep the loaded keyed image mounted when promoting it, and switch title/action together. Pending layers are inaccessible and non-interactive; pause activation during the brief fade. Finish an in-progress fade before staging the latest requested batch (at most two mounted layers); failed replacements keep the old usable card. Scope changes retire previous-account cards immediately. `useStagedPreview` owns the small cross-platform handoff state; cache/auth ownership stays unchanged.
- Cached navigation projections are domain-owned in shared `clientCache/resources/navigation`.
  Source summaries use the navigation policy. Continue keeps the user-state-preview
  identity and five-second freshness, but may restore its last-known cards for its
  full one-day retention; the fifteen-minute display limit still applies to other
  user-state previews. Resume shortcuts are not live progress authority, and neither
  disk hits nor Query remounts renew validation or authentication leases.
  Cache raw backend summaries before Desktop's local audiobook merge so local
  overlays never masquerade as a server ETag entity. An admitted publication must
  end its own section's initial skeleton while refresh is pending, not another
  section's. A restored source summary cannot turn a missing or expired Continue
  projection into a resolved empty Home. Reserve Continue's card geometry until
  its read settles; a silent retry without admitted Continue is loading too. Cold cover
  restoration should retain a cover skeleton until local bytes decode, with a
  usable fallback on failure rather than an indefinitely hidden card. A Desktop
  remount of the same already-displayed native cover lease can skip that skeleton;
  an eviction, denial, or account change also discards this display proof.
  Cache age controls eligibility for a new restoration, not the lifetime of the
  mounted Home. Keep admitted Continue cards, summaries, valid empty results, and
  current Desktop overlays through age and transient refresh failure. Do not
  renew validation timestamps, poll every five seconds, or display cache notices.
  Real denial, account/admission retirement, and authoritative clear still
  withdraw the affected data; foreign-scope maintenance must not affect Home.
  Never persist resolved token-bearing media URLs or raw index error details.
  Mobile Continue entry treats an in-flight foreground refresh with no eligible
  data as loading, even when `isLoading` is false and a prior error state exists.
  Show cold-load recovery only after the replacement request settles; keep other
  Home source rails mounted. A requested missing next page may offer Retry; an
  automatic refresh failure beside an already usable list must stay quiet.
  See `client-read-cache.md` for the shared non-interference contract.

## No-History State Rules

- Web and Desktop share one Home onboarding flow and empty-library orbit. Do not render a separate inline checklist or server-folder instructions. Hide empty collection rails on no-history Home. There is no `/sources` compatibility route.
- Fresh Desktop setup offers Cloud and self-hosted server choices before authentication. This does not change startup or recovery for existing Local-Only profiles. Web and Desktop start the tour on a confirmed empty first Home, including after signup and any required verification. Signup itself must not force a tour over existing content. The welcome tour ends with Dictionary, followed by individually skippable book, podcast, and learning example steps. Do not add a global defer action. Use the real Reading file picker in a full-width, two-row panel and keep podcast discovery in the guide. The subscribed checkmark is sufficient confirmation in setup; keep failure notices, not a duplicate success toast.
- **More ways to learn** in Web, Desktop and Mobile setup offers five local examples. Use the feature components with bundled content and local responses. Never open a microphone, invoke a provider, or write a permission in a lesson. Finish and Skip for now only complete setup.
- Only an explicit feature action may request approval. After a successful save, continue the initiating action if its account, session and content are still current. Not now makes no change. A withdrawn choice directs the learner to Settings. Never replay queued opt-ins. A local withdrawal blocks use immediately and syncs when online. Keep system microphone access separate.
- In AI permissions, Desktop shows the sharing terms next to each one-click switch. Mobile expands details on demand and confirms enabling in a native dialog. Neither client asks for confirmation when switching off.
- Web and Desktop setup progress is device-local and scoped to the admitted backend/account or Local-Only profile. Preserve existing checklist dismissals; failed or missing inventory is not proof of an empty Home, and removing content must not restart onboarding. Fully empty Home centers its borderless Setup guide heading/action and the uncropped showcase in a 38.2:61.8 split. Populated Home starts with collections when there is nothing to resume; do not add a redundant Home heading.
- Web and Desktop Welcome use the same offline WebP screenshots as Mobile. Welcome and empty Home previews float gently up and down without lateral movement or changing their tilt. Stagger the Welcome pair so the screenshots don't move in lockstep. The orbit markers move on fixed rings. The previews are not controls, and reduced motion leaves the artwork static.
- Mobile hero should avoid nested card stacks and extra chips; keep direct start actions primary.
- `/nav` no-history desktop formulas that use `100dvh` (for example `min-h` guards) must subtract `var(--noquitlingo-titlebar-height, 0px)` to avoid frameless desktop ghost scrolling.

## Podcast Entry from Home

- The Podcasts Home category header opens `/podcast` directly; Home does not render a podcast collection or source-detail route.
- Podcast workspace navigation should rely on the global `AppTopNav` and shared Library category navigation; do not preserve Home-origin query parameters across podcast tabs.
- `/nav` podcast counts should use `/api/podcast/feeds` (real subscribed channels), not `/api/subscriptions` source entries.
- Mobile Home keeps Downloads inside its unavailable-sources recovery state,
  including known device disconnection before pending requests finish. Ordinary
  loading must not inject a Downloads shortcut above Home. Explicit downloads
  outlive temporary-cache clearing; recovery access to `/podcast?tab=downloads`
  must not depend on a successful Home request. Use the existing connectivity
  owner (device connectivity, not public Internet reachability).

## Resume and Progress Contracts

- `/api/content/continue` returns mode-aware entries: `reading`, `sentence_study`, `podcast_normal`, `podcast_intensive`, `audiobook_casual`, `audiobook_timeline`.
- Continue items should use canonical `content_progress_cursors` (`last_mode` is entry hint; do not fork progress timelines by mode). Normal Audiobook Continue and Home previews start the app-lived player at the saved chapter and cursor, without opening book details; Intensive opens its transcript player.
- EPUB mode entry, including a Home EPUB preview, routes by `book_id` (`/reading?book_id=...`, `/sentence-study?book_id=...`) to the selected book's chapter list; only explicit resume uses a `source_id` deep link.
- Reading chapter cards should show cursor-driven progress from `content_progress_cursors` and EPUB bundle should provide `metadata.resume_sentence_index` for chapter-level resume scroll.

## Navigation and Session Lifecycle

- Secondary pages should use `navigateBackOr` from `apps/web/src/utils/navigation.ts` (history back with `/nav` fallback), not hardcoded `navigate("/nav")`.
- Domain detail and recovery views use `BackIconButton` in the nearest heading composition. Cover-led details place the icon at the page content's top-left before the cover/detail grid, so artwork never appears above navigation.
- Preserve a destination-specific accessible name and do not add a standalone text-style `Back to ...` pill row. This compact rule does not override route-specific contracts such as `ReviewQueue` or full-screen reader controls.
- Reading/Sentence Study async flows must use per-session stale guards and explicit cleanup on unmount/back-navigation (tracker end, abort controllers, interval teardown).

## Top Navigation Contracts

- Global top nav is centralized in `apps/web/src/components/layout/AppTopNav.tsx`.
- Desktop tabs use the same background for hover and press so releasing a navigation click does not flash a second gray. Transition only text color: route-owned headers remount under a stationary pointer, so animating their backgrounds also replays a transparent-to-gray fade. Keep keyboard focus intact; other shared buttons retain distinct pressed feedback.
- `/nav`, `/library`, `/audiobook`, `/podcast`, `/comic`, `/review-queue`, `/performance`, and `/settings` should reuse `AppTopNav`. `/sources` is absent and must not redirect.
- `AppTopNav` must include `Review` tab to `/review-queue`.
- `ReviewQueue` should keep `AppTopNav` primary and use subtle secondary back action (not prominent icon-only back).
- Account area should be dropdown menu with direct `Log out`, loading/disabled state, outside-click dismiss, and `Escape` close.
- Global top nav places `Podcasts` immediately after `Library`. Library points directly to `/library`; Podcasts points to `/podcast`. Library hubs show a persistent `LibraryCategoryNav` row with Books `/library`, Audiobooks `/audiobook`, and Comics `/comic`, not a hover submenu. Match the Podcasts subnavigation's responsive spacing, small icons, semibold labels, active underline, and muted hover feedback rather than filled pills. Every domain keeps its own routes and data models.

## Feature Release Status

- `@noquitlingo/shared/feature-release` owns `hidden / beta / public` and the single
  availability predicate. Comics starts as Beta. Web/Desktop uses the device-local
  `GlobalContext.betaFeaturesEnabled` preference, default false in every build;
  the Preferences setting opts into all Beta features and does not sync to the server.
- Filter Library categories and Home display data (including restored cache,
  Continue, previews, counts, and setup actions). Preserve the raw cache contract.
  `/comic` and `/comic/:itemId` use `FeatureRoute` before page mount and replace to
  Books when unavailable. Disabling Comics retires client comic OCR polls and
  late observations while preserving PDF OCR, stored results, and server jobs.
- The Home collection key `visual-reading` represents Comics. PDF belongs to Books;
  filter Continue by `source_type=\"comic\"`, never by the shared `visual_reading` mode.
  Beta category labels are localized; public features need no Beta label.
- See [Feature release status](../plans/2026-09-24-feature-release-status.md).

## Library Hub Chrome

- `/library`, `/audiobook`, and `/comic` are peer Library category roots. They do not render a local Back action; history-dependent Back belongs only to item/detail, recovery, or immersive descendant states. `/podcast` is a separate top-level root and follows the same no-Back rule.
- The active `LibraryCategoryNav` entry is the visible category title on Web/Desktop and mobile browsers. Root hubs retain exactly one screen-reader `h1`. Do not repeat `Books`, `Audiobooks`, or `Comics` as a hero heading, and do not restore the `Visual Reading` / `Local comics` hero on the Comics root.
- `LibraryHubShell` owns shared App/Library chrome and the Web/Desktop viewport. `LibraryHubContent` owns the `max-w-7xl` rail and responsive gutters; `LibraryHubToolbar` owns summary, optional search, and action placement. Domain queries, caches, mutations, cards, and empty-state copy stay in their owning views.
- Confirmed, unfiltered empty shelves use the centered `LibraryHubEmptyState` instead of the toolbar and collection filters. Show supported formats and one Add action when acquisition is available. Loading, catalog failure, and no-match states remain distinct.
- Toolbar acquisition uses `libraryHubPrimaryActionClass` for consistent dimensions and focus treatment. Use the localized visible label `Add` with a plus icon and an accessible name such as `Add files` or `Add audiobook`. Comic acquisition uses the Comic destination of the shared upload picker and is omitted if the upload owner is unavailable. Refresh/import/export maintenance actions use compact secondary controls.
- Category roots default to one uninterrupted collection grid. In particular, Comics must not split the catalog into Recently read, New, Completed, or Problem files sections. Keep progress as concise card metadata (`Page x/y` is sufficient; do not duplicate it with a progress bar or Start/Resume label), reserve consistent title/position/last-read rows so wrapped titles do not shift metadata baselines, and place translated, known file problems on the affected cover; never expose raw provider or backend errors.
- Books, Audiobooks, and Comics reuse `LibraryHubSearchInput` and `LibraryCollectionFilter` for the same search/collection hierarchy. Audiobook and Comic views keep their domain-owned catalog read models and consume only account-scoped collection metadata; subscribed RSS audiobooks remain discoverable in All/search and do not appear in local collection chips.
- Podcasts owns a top-level shell with `AppTopNav activeTab="podcast"` and no `LibraryCategoryNav`. It keeps its Library/Search/Downloads/Favorites/Playlists subnavigation because those are real domain subareas. Subtab labels use localized title/sentence case with normal tracking, not forced uppercase display. Its rail and gutters still align with the Library hubs.
- Podcast Library owns both subscriptions and `podcastRecentResource` reads. Start them in parallel; on cold entry, resolve Continue Listening's presence before revealing the collection so its empty/populated height cannot move already painted subscription cards. Return visits restore both account-scoped previews, including empty recent results, and refresh in place. Continue Listening is a settled presentation, not a second settings-triggered fetch owner. Resume resolves current playback metadata/progress through `resolvePodcastReadAction`; cached preview URLs and positions are not playback authority. Test the subscription cards' vertical position through late recent responses as well as the subtab rail.
- Podcast's page scroller reserves a stable scrollbar gutter in both page and contained modes, so short loading/empty pages and virtualized Favorites cannot shift the centered subnavigation. Initial data-loading feedback uses `useDelayedLoading` (200 ms), including Continue Listening; retain the pending branch until data settles, then show content immediately. Do not flash an empty state during that delay or delay request completion. Settled lists/results and empty/recovery states reuse Home's `navigation-content-entrance` animation: start when the content is ready, keep already usable lists mounted during refresh, respect reduced motion, and never animate the global or subtab navigation. Cover classic scrollbars, intermediate navigation frames, and late data arrival in browser tests, not only final screenshots.

## Theme and Performance Contracts

- Web color tokens live in `apps/web/src/index.css` and `apps/web/tailwind.config.js`, split into `bg`, `semantic`, and `chart` roles.
- Cards should prefer `bg-surface`/`bg-elevated` layering over pure white canvas.
- Performance charts should use `chart-*` tokens, not semantic status colors.
- The lightweight `views/PerformanceReport.tsx` route stays eager in `App.tsx` and owns the lazy chart-module boundary. Its fallback must retain `AppTopNav` and the Stats skeleton; cold module loading must not fall through to the whole-app spinner or remove desktop titlebar chrome. Keep chart/calendar implementation imports inside the lazy boundary.
- `/performance` contribution graph (`apps/web/src/components/performance/widgets/StudyContributionGraph.tsx`) uses fixed ~1-year geometry from a dedicated 365-day `GET /api/performance/study-time` fetch. Level `0` is always zero study; levels `1-4` use shared, per-user quartiles of non-zero daily minutes from the displayed year. Keep percentile cutoffs internal: the legend says the intensity is compared with the user's active days and uses the familiar `Less` to `More` scale; exact minutes belong in per-day hover/tap details. Web and Mobile consume the shared scale contract from `packages/shared/src/utils/learningActivityScale.ts`.
- Keep the contribution calendar's detailed tooltip lazy and shared through `ContributionCalendarDetails`: enabling the library's per-day `tooltips` creates 365 positioning/interaction controllers on route entry. Hover/focus should format only the inspected day and must not rebuild the year's SVG. Preserve one roving day tab stop, physical arrow navigation, Home/End, Escape/outside dismissal, hoverable details, and live locale/data updates. Guard this with the real-calendar work-bound tests in `StudyContributionGraph.behavior.test.tsx`, not millisecond CI thresholds or a stub calendar.
- Contribution graph mobile layout pitfall: do not wrap the calendar with `flex ... justify-center` inside a horizontal scroller; it causes centered clipping and incorrect scroll range. Use a width-preserving wrapper (`w-max min-w-full`) so `scrollWidth` reflects the true content width.
- Contribution graph mobile auto-align pitfall: avoid one-time guard refs that skip follow-up effects under React StrictMode. Initial alignment must tolerate late layout by using delayed retries plus resize/mutation re-alignment. Stop those retries after explicit pointer, wheel, or keyboard interaction; observe size-affecting attributes only so tooltip descriptions and roving focus never scroll the user back to today.

## Media URL Resolution

- All web media/resource URL resolution must be centralized in `apps/web/src/utils/mediaUrl.ts`. For browser-native URL sinks (`img/src`, `audio/src`, `sendBeacon`, etc.) use `resolveBackendResourceUrl` / `buildContentAssetUrl` / `resolveCoverImageUrl`. Avoid ad-hoc `resolveApiUrl(...)` or relative `/api/...` string assembly in views/components.
- Nav cover/thumbnail URLs from backend payloads (especially relative `/api/content/asset?...`) must be resolved with backend-origin helpers so desktop/web backend override does not fall back to local dev origin and trigger `404`.
- For cross-origin desktop override over plain HTTP IP origins, nav cover asset URLs should include access-token query fallback (`token=...`) because refresh-token cookies may be unavailable on subresource requests; otherwise `/api/content/asset` can fail with `401`.
- Content asset token-query fallback policy is centralized: `mediaUrl` uses `accessTokenFallback: auto` for `/api/content/asset` and `never` for non-asset endpoints (e.g. podcast session beacon/audio playback URLs).
- Guardrail via `apps/web/scripts/check-content-asset-url.mjs` (`pnpm --filter @noquitlingo/web run lint:asset-url`) blocks new hardcoded `/api/content/asset?...` usage outside `mediaUrl.ts`.
