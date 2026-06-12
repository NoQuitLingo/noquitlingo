# Discover Removal Design

## Context

Sources currently has two user-facing Discover experiences:

- A `Discover` tab inside the Web and Mobile Sources page.
- A no-history / empty-home Discover rail that suggests sources and lets users subscribe.

Both experiences depend on `GET /api/discover/sources`. Subscription creation also depends on lower-level source lookup behavior: given a known `source_id`, the backend can resolve source metadata and create or update a subscription.

The target product direction is to remove Discover as a user-facing business capability for now. The application should present a single Sources experience: Library.

## Decision

Use a backend half-cleanup approach:

- Remove user-facing Discover business code from Web and Mobile.
- Remove the backend discover list endpoint and startup prewarm because there is no longer a browse/discover surface.
- Preserve atomic source capabilities needed by existing flows, especially source metadata lookup by known `source_id` and `POST /api/subscriptions`.

This keeps the product surface simple without deleting useful primitives that may be reused by imports, subscriptions, admin tooling, or future source onboarding.

## Web Scope

`apps/web/src/views/SourceSubscriptionsView.tsx` should become Library-only.

- Remove `tab=discover` mode and the `Library / Discover` segmented control.
- Remove Discover state, query params, search, filters, loading state, card rendering, and subscribe/unsubscribe flows reachable only from Discover.
- Ignore or normalize stale `/sources?tab=discover...` URLs so users land on Library.
- Remove unused Discover-only modules under `apps/web/src/views/sourceSubscriptions/`:
  - `DiscoverDeck.tsx`
  - `useDiscoverDeckLoop.ts`
  - `useDiscoverSourceMetrics.ts`
  - related tests

Web home should stop showing source discovery rails.

- Remove `MarqueeDiscoverRail` usage and its discover source API load from `NavDashboard.tsx`.
- Remove the Discover branch from `NavNoHistoryTaskHero` or replace it with direct learning entry points.
- Update `navNoHistoryRouting` so quick actions no longer route to `/sources?tab=discover&source_type=...`.
- Delete Discover rail components/tests when no remaining references exist.

## Mobile Scope

`apps/mobile/src/features/sources/screens/SourcesScreen.tsx` should become Library-only.

- Remove Discover tab parsing and rendering.
- Remove `SourcesTabRail` or make it unnecessary when Sources is embedded as a tab.
- Remove Discover search/filter controls and Discover cards.
- Remove `useSourceDiscoverQuery` from the Sources screen path.
- Replace empty-library `Go to Discover` with a Library-oriented empty state or direct entry points to Reading, Podcast, and Audiobook.

Mobile home should stop showing Discover rail behavior.

- Remove `useMobileNavDiscoverRailQuery` usage from `NavScreen.tsx`.
- Remove `DiscoverRailSection` and `buildDiscoverMarqueeItems` usage when no longer referenced.
- Remove source subscription actions reachable only from the Discover rail.
- Update `NoHistoryTaskHero` so it no longer offers `Discover sources first`.

## Backend And API Scope

Remove Discover list as an externally visible product endpoint.

- Remove `GET /api/discover/sources` from `app/api/routers/content_interfaces/source_subscriptions.py`.
- Remove `prewarm_discover_sources_cache` startup registration from `app/app_factory.py`.
- Remove frontend API methods that call the list endpoint, especially `sourcesApi.discoverSources` and Web `getDiscoverSources`, once all callers are gone.

Preserve source lookup primitives.

- Keep source-id parsing/building for podcast sources.
- Keep source metadata resolution by known `source_id`, including remote discover JSON lookup if it is still needed by `upsert_subscription_from_source_id`.
- Keep `POST /api/subscriptions` working for known source IDs.
- Consider renaming internal helpers away from `discover` only if it reduces confusion without broad churn. A rename is optional and should not block removal.

`GET /api/discover/sources/{source_id}` is a transitional detail endpoint. If no client needs it after mobile podcast library detail is moved to a subscription/source-detail endpoint, remove it from the public API. If a client still needs it, keep it temporarily but treat it as an internal compatibility path, not a Discover feature.

## Data Flow After Removal

The Sources page loads only:

- subscriptions
- downloads
- active subscription shelf
- optional podcast source library detail

The home page loads only:

- continue items
- source summary
- practice summary
- collection/source data as needed

No home or Sources surface should call `GET /api/discover/sources`.

## Compatibility

Existing deep links such as `/sources?tab=discover` should not break the app. They should fall back to Library and can silently drop Discover query params.

Existing subscriptions remain unaffected because Library uses `GET /api/subscriptions`, shelf, downloads, and open-item APIs.

Known-source subscription creation remains supported through the preserved backend primitive.

## Testing

Web tests:

- Update Sources page tests to assert Library-only behavior.
- Remove DiscoverDeck, discover metrics, and discover loop tests with the deleted modules.
- Update home no-history tests to cover direct actions instead of Discover rail.
- Update routing tests for stale `/sources?tab=discover` handling.

Mobile tests:

- Update `SourcesScreen` and helper tests for Library-only loading and empty states.
- Remove Discover card/control/metrics tests when modules are deleted.
- Update nav home tests and builders to remove Discover rail expectations.
- Update route mapping tests for `/sources?tab=discover` fallback behavior if applicable.

Backend/API tests:

- Verify `POST /api/subscriptions` still works for known source IDs.
- Verify no frontend/mobile code calls `sourcesApi.discoverSources`.
- Regenerate API types after route changes and remove generated discover list schema entries.

## Risks

- `POST /api/subscriptions` currently resolves source metadata through discover-named helpers. Deleting too aggressively can break subscription creation.
- Mobile podcast Library detail currently uses `getDiscoverSourceDetail`; that path needs either a replacement endpoint or a temporary compatibility decision.
- Storybook stories and older tests contain Discover fixtures and should be cleaned with the code to avoid stale product surfaces.
