---
name: Web Nav Home Theme V2
description: Use when changing /nav information architecture, no-history onboarding, discover rail interactions, top navigation behavior, or performance page token and contribution graph contracts.
---

# Web Nav Home & Theme V2

> **When to use**: 调整 `/nav` 首页信息架构、无历史引导、Discover 走廊交互、顶栏导航规则、性能页图表 token 约束时。

## Home IA

- `/nav` is implemented as `Continue Learning -> Collections -> Source Grid -> Study Modes` in `apps/web/src/views/NavDashboard.tsx`.
- Source-grid data comes from subscription+shelf APIs (`/api/subscriptions` + `/api/subscriptions/{id}/shelf`).
- Continue cards use mode-aware resume payload from `/api/content/continue`.

## No-History State Rules

- When `/nav` has no continue items but is not fully empty, render task-first hero via `apps/web/src/components/nav/NavNoHistoryTaskHero.tsx`.
- Mobile hero should avoid nested card stacks and extra chips; keep start actions primary and discover entry compact.
- No-history discover entry should be a single non-technical action (for example `Find something to learn`).
- Entering discover in no-history state should switch continue area to full-width marquee discover rail (same as fully-empty `/nav`).
- Discover rail state must provide explicit return action (for example `Back to quick start`) without page refresh.
- Empty-home subscribe actions on marquee rail should stay in rail state in-session; only manual refresh collapses to subscribed-content home.
- `/nav` no-history desktop formulas that use `100dvh` (for example `min-h` guards) must subtract `var(--lumoralingo-titlebar-height, 0px)` to avoid frameless desktop ghost scrolling.

## Marquee Discover Rail Interaction

- `apps/web/src/components/nav/MarqueeDiscoverRail.tsx` row drag must ignore subscribe button interactions using `data-stop-row-drag="true"`.
- Marquee row track should disable text selection (`select-none`) and call `event.preventDefault()` during active pointer-drag movement.

## Podcast Collection Entry from Nav

- `/nav?collection=podcast` should show dedicated `Podcast Hub` source card.
- Entering podcast collection/source-detail should auto-route to `/podcast`.
- When entering podcast workspace from `/nav`, preserve `?from=nav&collection=podcast` on podcast tabs and provide `Back to Podcast Source` action.
- `/nav` podcast counts should use `/api/podcast/feeds` (real subscribed channels), not `/api/subscriptions` source entries.

## Resume and Progress Contracts

- `/api/content/continue` returns mode-aware entries: `reading`, `sentence_study`, `podcast_normal`, `podcast_intensive`, `audiobook_casual`, `audiobook_timeline`.
- Continue items should use canonical `content_progress_cursors` (`last_mode` is entry hint; do not fork progress timelines by mode).
- EPUB mode entry should route by `book_id` (`/reading?book_id=...`, `/sentence-study?book_id=...`); only explicit resume uses `source_id` deep link.
- Reading chapter cards should show cursor-driven progress from `content_progress_cursors` and EPUB bundle should provide `metadata.resume_sentence_index` for chapter-level resume scroll.

## Navigation and Session Lifecycle

- Secondary pages should use `navigateBackOr` from `apps/web/src/utils/navigation.ts` (history back with `/nav` fallback), not hardcoded `navigate("/nav")`.
- Reading/Sentence Study async flows must use per-session stale guards and explicit cleanup on unmount/back-navigation (tracker end, abort controllers, interval teardown).

## Top Navigation Contracts

- Global top nav is centralized in `apps/web/src/components/layout/AppTopNav.tsx`.
- `/nav`, `/sources`, `/podcast`, `/review-queue`, `/performance`, `/settings` should reuse `AppTopNav`.
- `AppTopNav` must include `Review` tab to `/review-queue`.
- `ReviewQueue` should keep `AppTopNav` primary and use subtle secondary back action (not prominent icon-only back).
- Account area should be dropdown menu with direct `Log out`, loading/disabled state, outside-click dismiss, and `Escape` close.
- Global top nav uses a single `Sources` entry (`/sources?tab=library`); Library/Discover switching is handled inside the `/sources` page.

## Theme and Performance Contracts

- Web color tokens live in `apps/web/src/index.css` and `apps/web/tailwind.config.js`, split into `bg`, `semantic`, and `chart` roles.
- Cards should prefer `bg-surface`/`bg-elevated` layering over pure white canvas.
- Performance charts should use `chart-*` tokens, not semantic status colors.
- `/performance` contribution graph (`apps/web/src/components/performance/widgets/StudyContributionGraph.tsx`) uses fixed ~1-year geometry with absolute minute thresholds (`0`, `1-14`, `15-44`, `45-89`, `>=90`) from dedicated 365-day `GET /api/performance/study-time` fetch.
- Contribution graph mobile layout pitfall: do not wrap the calendar with `flex ... justify-center` inside a horizontal scroller; it causes centered clipping and incorrect scroll range. Use a width-preserving wrapper (`w-max min-w-full`) so `scrollWidth` reflects the true content width.
- Contribution graph mobile auto-align pitfall: avoid one-time guard refs that skip follow-up effects under React StrictMode. Initial alignment must tolerate late layout by using delayed retries plus resize/mutation re-alignment.

## Media URL Resolution

- All web media/resource URL resolution must be centralized in `apps/web/src/utils/mediaUrl.ts`. For browser-native URL sinks (`img/src`, `audio/src`, `sendBeacon`, etc.) use `resolveBackendResourceUrl` / `buildContentAssetUrl` / `resolveCoverImageUrl`. Avoid ad-hoc `resolveApiUrl(...)` or relative `/api/...` string assembly in views/components.
- Nav cover/thumbnail URLs from backend payloads (especially relative `/api/content/asset?...`) must be resolved with backend-origin helpers so desktop/web backend override does not fall back to local dev origin and trigger `404`.
- For cross-origin desktop override over plain HTTP IP origins, nav cover asset URLs should include access-token query fallback (`token=...`) because refresh-token cookies may be unavailable on subresource requests; otherwise `/api/content/asset` can fail with `401`.
- Content asset token-query fallback policy is centralized: `mediaUrl` uses `accessTokenFallback: auto` for `/api/content/asset` and `never` for non-asset endpoints (e.g. podcast session beacon/audio playback URLs).
- Guardrail via `apps/web/scripts/check-content-asset-url.mjs` (`pnpm --filter @lumoralingo/web run lint:asset-url`) blocks new hardcoded `/api/content/asset?...` usage outside `mediaUrl.ts`.
