# Web And Mobile Nav Collection Renderer Design

> **Superseded for Home collection/detail routing:** `2026-09-21-library-information-architecture.md` removes these nested Home products in favor of domain-owned Library category hubs. Renderer separation below remains historical guidance for code that has not yet been removed.

## Problem

The web and mobile nav collection views currently share too much presentation code. `Reading Sources`, `Audiobook Sources`, `Visual Reading`, and `Podcast Sources` each have different content models, but they all flow through shared grid, card, detail, and loading skeleton components. This lets one collection's UI semantics leak into another, such as audiobook, podcast, or visual reading showing a reading/book-style loading skeleton.

There was also a route-state timing issue: `/nav?collection=...` was mirrored into component state via an effect. During navigation, a render could temporarily use the old home view while the URL had already moved to a collection route.

Mobile has the same renderer-coupling issue even though it does not use the web URL route contract. `apps/mobile/src/features/nav/screens/NavScreen.tsx` keeps `view`, `activeCollectionId`, and `activeSourceId` in component state, while `NavHomeSkeleton.tsx` exports one ambiguous `NavSourcesLoadingSkeleton`. That one skeleton is used for home `Explore Collections`, collection loading, and source-detail loading. `NavSourceGrid.tsx` and the shared mobile `CoverCard` also render reading, audiobook, podcast, and visual reading sources through one book-like card model.

## Decision

Use renderer-level separation, not separate top-level pages.

Keep `/nav?collection=<id>&source=<id>` as the web route contract. Derive the active web view and collection directly from URL search params during render. Keep shared navigation shell behavior in `NavDashboard`, but make collection presentation explicit through collection-specific renderers.

On mobile, keep the current in-screen state model unless a separate routing task is approved. The fix should still use collection-specific presentation renderers so `NavScreen` does not hard-code one generic source loading/card/detail surface for all collections.

## Architecture

Web `NavDashboard` remains the route shell and owns:

- Top nav integration.
- Home dashboard bootstrap.
- URL-derived route state.
- Collection panel selection.

Each collection panel owns its data loading and passes a renderer/presentation variant into shared lower-level components.

`CollectionSourceGrid` should become a generic layout shell, not the source of visual identity. It should accept collection-specific presentation pieces:

- Loading skeleton.
- Source card renderer or card variant.
- Empty state.
- Optional detail panel renderer.

Mobile `NavScreen` remains the tab-home collection shell and owns:

- Account-scoped query orchestration.
- Home dashboard state.
- In-screen collection/source navigation state.
- Native list sizing and virtualized list selection.

Mobile collection presentation should move behind a native renderer contract. `NavSourceGrid` should stay virtualized for non-empty source lists, but it should accept collection-specific card rendering. `NavHomeSkeleton.tsx` should stop exporting one generic source skeleton and instead expose explicit home, reading, audiobook, visual reading, and podcast transition/loading surfaces.

## Collection Variants

Reading:

- EPUB/book cover skeleton.
- Book/source grid cards.
- Reading/EPUB-specific detail behavior, including chapter status loading.
- On mobile, keep the two-column source grid and EPUB problem badge behavior, but label/loading should be `Loading reading sources` and should not be reused by other collections.

Audiobook:

- Audiobook cover/audio-oriented skeleton.
- Audiobook-specific source card copy and visual treatment.
- Detail modes appropriate to narrated books.
- On mobile, avoid EPUB/book labels and use audio/narrated-book treatment in loading and source cards.

Visual Reading:

- Comic/page-oriented skeleton.
- ZIP/CBZ-specific empty and problem states.
- Visual reading detail cards that do not look like EPUB books by default.
- On mobile, keep native comic catalog loading isolated from reading/audiobook source loading and preserve ZIP/CBZ empty/problem copy.

Podcast:

- Should not use book/source skeletons.
- Since podcast routing opens the Podcast Hub, show either the existing podcast opening overlay or a podcast-hub transition state.
- Avoid rendering a generic source-card grid while navigation is already leaving `/nav`.
- On mobile, `openCollection("podcast")` already routes to `PODCAST_SOURCE_ENTRY_PATH`; keep that behavior and do not show a reading/audiobook/visual source skeleton during the transition.

## Non-Goals

- Do not split into separate route files unless the renderer split still leaves strong coupling.
- Do not change backend APIs.
- Do not redesign the whole nav page or home IA.
- Do not add backward compatibility layers for old internal component names.
- Do not replace mobile `FlatList` virtualization with eager rendering for large source lists.
- Do not migrate mobile from in-screen state to route params as part of this task.

## Testing

Add behavior tests for:

- Clicking each home collection card shows that collection's own loading state.
- Direct `/nav?collection=reading`, `/nav?collection=audiobook`, and `/nav?collection=visual-reading` load collection-specific skeletons.
- Podcast collection click does not show reading/audiobook/visual source skeletons.
- Home `Explore Collections` still uses the home collection loading skeleton.

Add mobile tests for:

- Pressing Reading, Audiobook, and Visual Reading collection cards shows collection-specific loading labels.
- Mobile home `Explore Collections` keeps a home collection loading skeleton distinct from collection source loading.
- Mobile source detail loading uses the active collection's loading surface.
- Podcast collection press routes to the Podcast Hub transition/path and does not show source-card skeletons.
- `NavSourceGrid` keeps virtualization props while accepting collection-specific card rendering.

Keep component tests for skeleton identity so future reuse mistakes are caught by accessible labels and layout class expectations. Mobile behavior tests should use React Native Testing Library through `apps/mobile/src/test/` helpers rather than direct `react-test-renderer` tree assertions.

## Rollout

Implement in small steps:

- Derive nav route state from URL only.
- Introduce explicit collection renderer variants.
- Convert Reading first, then Audiobook, Visual Reading, and Podcast.
- Remove ambiguous shared names such as `NavSourcesLoadingSkeleton`.
- Mirror the renderer split on mobile with native components and keep list virtualization intact.
- Run targeted web/mobile behavior tests, typecheck, lint, and mobile style guardrails.
