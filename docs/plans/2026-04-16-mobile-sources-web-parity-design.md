# Mobile Sources Web Parity Design

**Date:** 2026-04-16

## Goal

Make the mobile `Sources` workspace a close native replica of the web `Sources` page so that Discover, Library, and podcast-source flows follow the same information architecture, content density, behavior rules, and state semantics.

## Current Context

- Web `Sources` is orchestrated by `apps/web/src/views/SourceSubscriptionsView.tsx`.
- Mobile `Sources` lives in `apps/mobile/app/sources.tsx`, but it is a separate implementation with drift in card content, subscription visibility rules, cache scoping, cover resolution, and podcast-source behavior.
- The subscription contracts remain shared and stable through `packages/api/src/endpoints/sources.ts` and the backend `source_subscriptions` routes.
- Existing repo memory already treats `/sources` as the unified source-management workspace; this change is about feature and UX parity, not route topology.

## Problem Summary

The current mobile page is not missing only styling polish. It diverges from web in three structural ways:

- Discover cards are less informative and do not use the web metrics enrichment path.
- Library visibility and shelf orchestration do not follow the same filtering and cache rules.
- Podcast sources in Library do not use the web's richer channel discovery experience and instead fall back to a simplified action card.

Because of these divergences, mobile and web can show different visible subscriptions, different cover behavior, different empty states, and different source-detail affordances for the same account.

## Design Decision

Adopt the web `Sources` page as the product spec and rebuild the mobile `Sources` workspace around matching subcomponents and rules, while allowing only platform-native differences in page chrome and gesture mechanics.

### Why this approach

- The user requirement is replication, not approximation.
- Web already contains the most complete implementation of the source-management model.
- Aligning to web removes ongoing drift and gives the team one behavioral source of truth.
- The API layer is already shared, so the remaining work is mostly mobile orchestration and UI parity.

## Parity Standard

"Web parity" for this task means:

- Same internal page states: `discover` and `library`.
- Same filters, counts, badges, summaries, and action labels for discover cards.
- Same subscription visibility rules in Library.
- Same source-selection semantics.
- Same shelf capability ordering and download-state behavior.
- Same podcast-source information architecture inside Library.
- Same backend-driven data contracts and route opening semantics.

The only acceptable differences are those required by React Native surface constraints, such as replacing DOM drag/wheel interactions with native scroll or press interactions.

## Source Of Truth Mapping

### Discover

- Web orchestration: `apps/web/src/views/SourceSubscriptionsView.tsx`
- Web card spec: `apps/web/src/views/sourceSubscriptions/DiscoverDeck.tsx`
- Web discover enrichment: `apps/web/src/views/sourceSubscriptions/useDiscoverSourceMetrics.ts`

Mobile should render discover cards using the same content model as `DiscoverDeck`:

- source-type badge
- item-count badge
- title and summary block
- mode icons and labels
- subscribe or subscribed action
- preview cover stack with the same fallback monogram concept

### Library

- Web selector spec: `apps/web/src/views/sourceSubscriptions/ActiveSourceSelector.tsx`
- Web shelf card spec: `apps/web/src/views/sourceSubscriptions/ShelfItemsGrid.tsx`
- Web visibility rules: `apps/web/src/views/sourceSubscriptions/localSourceVisibility.ts`
- Web cache scope rules: `apps/web/src/views/sourceSubscriptions/cacheScope.ts`

Mobile should align its selector, visible-subscription filtering, and shelf-item action ordering with those files.

### Podcast source in Library

- Web source detail component: `apps/web/src/components/podcast/PodcastChannelDiscovery.tsx`
- Web page contract: `docs/playbooks/content-source-subscriptions-v1.md`

When the active source is a subscribed podcast source, mobile should no longer show the simplified actions-only card. It should present a native equivalent of the web podcast-source discovery/detail experience.

## Mobile Architecture Changes

### 1. Break `apps/mobile/app/sources.tsx` into feature components

`apps/mobile/app/sources.tsx` is currently too large and mixes orchestration with presentation. To make parity maintainable, mobile should split the screen into web-aligned building blocks under a dedicated feature folder.

Recommended structure:

- `apps/mobile/src/features/sources/SourcesScreen.tsx`
- `apps/mobile/src/features/sources/DiscoverSection.tsx`
- `apps/mobile/src/features/sources/DiscoverSourceCard.tsx`
- `apps/mobile/src/features/sources/SourceSelector.tsx`
- `apps/mobile/src/features/sources/ShelfItemsGrid.tsx`
- `apps/mobile/src/features/sources/PodcastSourceLibraryPanel.tsx`
- `apps/mobile/src/features/sources/useDiscoverSourceMetrics.ts`
- `apps/mobile/src/features/sources/sourceLibraryVisibility.ts`
- `apps/mobile/src/features/sources/sourceLibraryCacheScope.ts`

The goal is not a generic abstraction layer. The goal is one mobile feature boundary whose internal pieces each map to a known web source of truth.

### 2. Preserve route and open-item semantics

- Keep `/(tabs)/sources` and `app/sources.tsx` as the mobile route entry.
- Keep `mapBackendRouteToMobile` for converting backend open routes to mobile routes.
- Do not change backend APIs or source-id contracts.

## Discover Design

### Data model

Mobile Discover should adopt the same enrichment strategy as web:

- base discover list from `sourcesApi.discoverSources(...)`
- if subscribed, derive item count and preview covers from `sourcesApi.getShelf(...)`
- for non-podcast discover items without enough metadata, fetch `sourcesApi.getDiscoverSourceDetail(...)`
- if `detail_json.items_url` exists, fetch the remote payload and derive item counts and candidate covers

This logic should be ported from the web `useDiscoverSourceMetrics` hook instead of re-invented in-line.

### Visual parity

Each discover card should include:

- source type pill at the top-left
- item count pill at the top-right
- centered title and summary
- up to three mode labels with matching icon semantics
- full-width subscribe button with subscribed state
- stacked cover strip at the bottom with matching fallback monogram behavior

### Interaction parity

- Search input and source-type filters remain above the discover cards.
- Filter counts should use the full discover result set, matching web behavior.
- Subscribe and unsubscribe pending states should use the same labels and disabled semantics.
- Native scroll is acceptable instead of DOM drag-loop behavior, but the visual card model and state behavior must match web.

## Library Design

### Visibility rules

Mobile must adopt the same inclusion logic as web for built-in local sources:

- non-built-in sources are always visible
- built-in local sources stay visible when their shelf count is unknown or non-zero
- built-in local sources remain visible for the desktop override edge case defined by web logic

This logic should move into a dedicated mobile helper ported from `localSourceVisibility.ts` so the page does not drift again.

### Cache scope and invalidation

Mobile should derive a source-library cache scope token from:

- active account id
- active backend base URL
- backend override state and origin

When the scope changes, mobile should clear discover metrics and library-local caches the same way web does. This avoids cross-account or cross-backend stale data.

### Source selector parity

The mobile source selector should mirror the web selector's information hierarchy:

- active title as primary line
- summary as secondary line
- dropdown list with source-type badge per row
- active row highlighting

The implementation remains native, but the structure and semantics should match `ActiveSourceSelector.tsx`.

### Shelf card parity

Shelf items should follow the web `ShelfItemsGrid` rules for:

- sorting `mode_capabilities` by capability rank, then by mode label
- deriving actionable modes from non-`unsupported` capabilities
- determining primary downloadable native mode
- download button states for queued, downloading, completed, failed, missing, and deleted
- more-actions menu entries and ordering
- file timestamp display source order

The mobile card shell may remain tailored to RN, but field ordering, controls, and state mapping should line up with web.

## Podcast Source Design

### Behavior change

When `library` is active and the selected source type is `podcast`, mobile should render a dedicated source panel equivalent to the web `PodcastChannelDiscovery` experience rather than the current simplified action card.

### Required parity points

- same source summary framing
- same browse and search intent for channel content
- same subscription-oriented workflow language
- same preview and entry actions where the platform supports them
- same empty and loading states relative to the source context

This does not require literal DOM reuse. It requires a native component that follows the same information architecture and user flow.

## Cover And Asset Resolution

Mobile currently drops non-absolute covers in `apps/mobile/app/sources.tsx`. This is weaker than web and causes visible drift.

Design change:

- stop using the local `getRenderableCoverUrl` gate
- route all source and shelf covers through a mobile-safe resolver built on `apps/mobile/src/utils/navHelpers.ts`
- support relative backend asset paths consistently so mobile and web resolve the same cover payloads

If protected content assets need special handling later, that handling should happen in one shared mobile helper rather than in individual Sources cards.

## Error Handling

- Discover metrics fetch failures must degrade to `null` counts and empty preview covers without breaking card rendering.
- Missing or invalid cover URLs must fall back to the same monogram-style placeholder behavior.
- If a source subscription disappears while selected, mobile should fall back to the first visible subscription just like web.
- If shelf requests race, stale responses should not override the latest active subscription state.
- Podcast-source panels should preserve the page shell and show local loading or empty states instead of collapsing the Library pane.

## Testing Strategy

### Unit and logic coverage

- add tests for mobile source-library visibility rules
- add tests for mobile cache-scope token generation
- add tests for mobile discover metrics parsing and enrichment fallbacks
- extend mobile route-mapper tests only if route output changes indirectly

### UI behavior coverage

- add focused mobile component tests for discover card subscribed state, item-count rendering, and source-type filter counts
- add focused tests for shelf capability ordering and download-state display
- add focused tests for podcast-source library panel branching

### Verification commands

- `pnpm --filter @lumoralingo/mobile test -- sources`
- `pnpm --filter @lumoralingo/mobile run lint:styles`
- `pnpm --filter @lumoralingo/mobile exec tsc --noEmit`

## Out Of Scope

- changing backend discover, subscription, shelf, or download API contracts
- changing the top-level mobile route topology for `Sources`
- pixel-perfect duplication of DOM-only drag or wheel behavior from web
- re-designing Sources away from the existing web information architecture

## Success Criteria

- Mobile `Sources` shows the same major information and actions as web for Discover and Library.
- Discover cards expose the same count, cover-stack, mode, and subscribe semantics as web.
- Library uses the same subscription visibility and shelf capability rules as web.
- Podcast sources in Library no longer degrade to a simplified actions-only card.
- Mobile and web render the same source data with the same behavioral rules for a given account and backend scope.
