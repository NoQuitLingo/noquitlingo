# Mobile Visual Reading Phase 2 Design

Date: 2026-05-05

## Goal

Bring the Phase 1 Web Visual Reading loop to Mobile and tablet with a native image-page comic reader, shared backend progress, and memory-safe page loading.

Phase 2 should make Visual Reading feel natural on the devices where comics are most likely to be read. It should not introduce OCR, AI, new archive formats, or a WebView shortcut.

## Context

Phase 1 completed the Web loop:

- `Visual Reading` Collection.
- Comics-only Collection content.
- Web comic reader.
- Unified Continue Learning.
- Comic page progress.
- Reading time and pages-read stats.
- Invalid archive and empty states.

Current Mobile state:

- `apps/mobile/src/features/nav/navTypes.ts` still models `CollectionId = "reading" | "podcast" | "audiobook"` and `SourceType = "epub" | "podcast" | "audiobook"`.
- `apps/mobile/src/features/nav/navDashboardBuilders.ts` builds only Reading, Podcast, and Audiobook sources.
- `apps/mobile/src/features/nav/queries.ts` fetches `/api/content/continue`, subscriptions, EPUB catalog, and podcast feeds, but not comic catalog.
- `apps/mobile/src/navigation/routes.ts` has Reading, Podcast, Audiobook, and unified audio player helpers, but no comic routes.
- `apps/mobile/src/utils/mobileRouteMapper.ts` maps backend Web routes to Mobile routes for Reading, Sentence Study, Podcast, and Audiobook, but not `/comic`.
- No Mobile comic or Visual Reading files currently exist.

Relevant Mobile constraints:

- Use Expo Router routes under `apps/mobile/app/`.
- Keep route files thin; components and logic belong under `apps/mobile/src/`.
- Use native React Native views, not WebView.
- Use `expo-image` for page images.
- Use explicit `StyleSheet`/RN styles for critical surfaces and dark reader backgrounds.
- Avoid relying on NativeWind alpha classes for primary shells.
- Use `useWindowDimensions` for layout rather than `Dimensions.get()`.
- Use safe area handling explicitly.
- Keep image loading windowed; do not render or preload whole archives.

## Product Intent

Mobile Visual Reading should feel like a native comic reader that happens to live inside LumoraLingo, not a web page squeezed into a phone.

The product promise:

```text
Continue your visual reading on phone or tablet, exactly where you left off.
```

Phase 2 proves:

- Web and Mobile share the same comic progress.
- A local comic opened on Web can be resumed on Mobile.
- A page advanced on Mobile can be resumed on Web.
- Mobile page turning feels immediate and stable.
- Large images do not destabilize memory.

## Scope

Implement in Phase 2:

- Mobile Visual Reading Collection entry in Home/Nav.
- Mobile comic launcher/list for local ZIP/CBZ comics.
- Native Mobile comic reader.
- Backend progress sync with `source_type=comic` and `{ kind: "page", index }` anchors.
- Backend asset URL handling for comic page images.
- Adjacent page preload with a small memory window.
- Tap-zone page navigation.
- Basic gesture support when safe.
- Tablet-aware layout.
- Active reading time and pages-read tracking aligned with Phase 1 semantics.
- Route mapping for backend `/comic` paths.

Do not implement in Phase 2:

- OCR.
- AI explanation.
- Translation.
- Dictionary overlays.
- Manual word lookup.
- PDF/MOBI/RAR/7z.
- Remote comic sources.
- Offline download/cache management beyond normal image fetching.
- Panel-by-panel mode.
- Double-page spreads.
- Bookmarks or annotations.
- WebView-based reader.

## Information Architecture

Mobile should mirror the Web product model:

- `Visual Reading` is a Collection.
- Phase 2 content is Comics only.
- Empty Collection remains visible.
- Invalid archive cards remain visible as problem cards.
- Continue Learning cards route to the Mobile comic reader when the backend path is `/comic/{itemId}`.

Mobile Home/Nav updates should include:

- Extend `CollectionId` to include `visual-reading` or the same key chosen on Web.
- Extend `SourceType` to include `comic`.
- Add `Visual Reading` metadata with an image/story-oriented icon.
- Build Visual Reading source cards from `GET /api/content/catalog/comic`.
- Preserve existing Reading/Podcast/Audiobook behavior.

The Mobile Collection title should match Web exactly:

```text
Visual Reading
```

Card copy should be direct:

```text
Image-based stories and comics with saved page progress.
```

## Routes

Use native Expo Router routes:

```text
apps/mobile/app/comic/index.tsx
apps/mobile/app/comic/[itemId].tsx
```

Route responsibilities:

- `app/comic/index.tsx` exports a thin route component that renders a source component from `src/features/visual-reading/`.
- `app/comic/[itemId].tsx` exports a thin route component that renders the native reader from `src/features/visual-reading/`.

Route helpers should be added to `apps/mobile/src/navigation/routes.ts`:

```text
mobileRoutes.visualReadingLibrary() -> "/comic"
mobileRoutes.comicReader(itemId) -> "/comic/{itemId}"
```

Route mapping should be added to `apps/mobile/src/utils/mobileRouteMapper.ts`:

- `/comic` maps to `/comic`.
- `/comic/{itemId}` maps to `/comic/{itemId}`.
- Continue cards emitted by backend with Web paths can open the native Mobile reader.

Do not route comics through `/player/:sourceType/:contentId`; that route is audio-focused.

## Data Flow

Mobile should consume the same backend protocol as Web:

1. Launcher fetches `GET /api/content/catalog/comic`.
2. Reader derives `sourceId = comic:{itemId}:0`.
3. Reader fetches `GET /api/content/bundle?source_id={sourceId}`.
4. Reader reads `bundle.metadata.page_refs` as the primary page list.
5. Reader fetches progress from `GET /api/content/progress?source_type=comic&source_id={sourceId}`.
6. Reader renders page images through backend asset URLs.
7. Reader saves progress through `PUT /api/content/progress`.
8. Reader records active time and pages-read events using the same semantics as Web.

The page image URL must be built from:

```text
/api/content/asset?source_id={sourceId}&path={page.asset_path}
```

Mobile should use the existing account/backend-origin resolution pattern from `navHelpers.resolveAssetUrl` or a dedicated shared Mobile content asset helper. The helper must respect active account backend overrides and access-token fallback for `/api/content/asset`.

## Launcher Design

The Mobile launcher is a practical continuation of the Collection, not a complex library manager.

Readable cards show:

- Cover image.
- Title.
- Page count.
- Format badge.
- Resume label such as `Page 12/184` when known.
- Progress percent when known.

Invalid cards show:

- Title or filename.
- `Unreadable archive` status.
- Reason when available.
- No primary read action.

Empty state shows:

- ZIP/CBZ support statement.
- Local content instruction.
- No remote source promise.

List implementation should favor performance:

- Use a virtualized list for larger libraries.
- Keep card rendering cheap.
- Use `expo-image` for covers.
- Avoid loading all full-size page assets in the launcher.

## Reader Design

The reader is a dark native full-screen experience.

Layout principles:

- The image dominates the screen.
- Chrome is minimal and easy to hide mentally.
- Top safe area contains a compact back affordance and title/page context.
- Bottom safe area can contain subtle page count and optional fit control.
- Tap zones should be large and forgiving.

Default reader controls:

- Tap right side: next page.
- Tap left side: previous page.
- Tap center: toggle chrome visibility if practical.
- Hardware back: leave reader after flushing progress.

Gesture behavior:

- Phase 2 may include horizontal swipe if it does not compromise reliability.
- Pinch zoom is not required in Phase 2.
- Pan/zoom state is not required in Phase 2.

Fit behavior:

- Default to fit page on phone portrait if it avoids horizontal panning.
- Support fit width when useful for tall pages.
- Tablet may use larger centered page with dark side gutters.

Tablet behavior:

- Keep single-page reading by default.
- Do not add double-page spreads in Phase 2.
- Use the larger canvas for comfort, not extra features.

## Image Loading And Memory Window

Use a small page window:

- Current page.
- Previous page.
- Next page.
- Optionally one additional page ahead during steady forward reading.

Do not render the whole comic in a list.

Do not preload every page.

Do not store full page images in app state.

Recommended model:

- Keep `currentIndex` as small state.
- Derive visible/preload page refs from `currentIndex`.
- Render only the current page as the primary visible image.
- Preload adjacent images using `expo-image` prefetch or hidden lightweight image components only if memory remains stable.
- Release hidden image components as the index moves.

Failure handling:

- If current image fails, show a dark error panel with retry.
- Allow skipping to next/previous page.
- Include page index in the error context.

## Progress Sync

Progress should match Web semantics exactly.

On reader open:

- Fetch bundle and page count.
- Fetch progress.
- Clamp saved page index to available page range.
- Start at saved page, or page 0 if no progress exists.

On page change:

- Update `currentIndex` immediately.
- Save backend progress with debounce.
- Flush on unmount or app background when feasible.

Save payload:

```json
{
  "source_type": "comic",
  "source_id": "comic:{itemId}:0",
  "anchor": {
    "kind": "page",
    "index": 12
  }
}
```

When progress changes, notify existing app-level progress listeners so Mobile Nav Continue can refresh. Phase 1 Web fixed Continue behavior; Mobile should not require a full app reload to show updated comic progress.

## Active Time And Pages Read

Mobile should use the same product semantics as Web:

- Reading time counts through an interaction window.
- Page visibility alone is not active time.
- Page turns extend active time.
- Tap, gesture, and fit-control interaction extend active time.
- Long inactivity stops active time.

Pages read should avoid inflation:

- Track unique pages viewed per session when feasible.
- Do not count repeated back-and-forth as new pages-read progress.
- Keep backend resume independent from pages-read analytics.

If backend activity APIs already support comic visual reading, use them. If not, Phase 2 implementation should add the smallest backend-compatible mobile activity path rather than inventing local-only stats.

## Continue Learning

Mobile Continue Learning should consume the backend unified `/api/content/continue` items.

Required Mobile updates:

- Accept `source_type=comic` in Continue item types.
- Map comic mode or path to Visual Reading labels.
- Resolve cover images with active account/backend-origin helpers.
- Map backend `/comic/{itemId}` paths to Mobile `/comic/{itemId}`.
- Refresh Continue after comic progress saves.

Continue card behavior:

- Primary tap resumes the comic reader.
- Progress percent displays if provided.
- Subtitle/native label should preserve `Page x/y` when backend emits it.
- No secondary actions are required for comics in Phase 2.

## Error And Empty States

Launcher:

- Network/catalog failure: retry.
- Empty catalog: explain local ZIP/CBZ support.
- Invalid archive: problem card.

Reader:

- Missing catalog item: not found with back action.
- Bundle load failure: retry.
- Empty page list: unreadable state.
- Image load failure: retry page, move next/previous.
- Progress save failure: non-blocking warning only if repeated; do not interrupt reading.

The tone should stay calm and non-technical.

## Native UI And Styling Rules

- Use native React Native components.
- Use `expo-image` for page and cover images.
- Use explicit RN styles for the dark reader root.
- Keep opaque full-screen backgrounds; do not rely on NativeWind alpha backgrounds.
- Use safe-area-aware root containers.
- Use `useWindowDimensions` to adapt phone/tablet layout.
- Use virtualized lists for launcher grids/lists.
- Prefer transform/opacity for animations if added.
- Keep route files under `app/` thin and move logic to `src/features/visual-reading/`.

## Non-Goals

Do not implement in Phase 2:

- Web changes beyond route mapping or shared contract fixes.
- OCR.
- AI.
- Translation.
- Dictionary lookup.
- Manual word lookup.
- PDF/MOBI/RAR/7z.
- Remote comic sources.
- Offline archive download management.
- Double-page spread.
- Pinch/pan zoom as a required feature.
- Panel mode.
- Bookmarks or annotations.
- Full library search/sort/tagging.

## Acceptance Criteria

Phase 2 is complete when:

- Mobile Home/Nav shows `Visual Reading` as a Collection.
- Mobile can show local comic catalog items from backend.
- Empty Visual Reading state is visible and understandable.
- Invalid archives show as problem cards.
- A readable comic opens in a native Mobile reader.
- Reader starts at backend-saved progress or page 0.
- Page turning works with tap zones.
- Adjacent pages preload without rendering the whole archive.
- Progress saves to backend and survives app restart.
- Web progress can be resumed on Mobile.
- Mobile progress can be resumed on Web.
- Continue Learning on Mobile opens comics through the native route.
- Active time and pages-read behavior matches the Phase 1 product semantics.
- Reader remains stable on a large archive.
- Tablet layout is usable and does not merely stretch a phone layout.

## Suggested Verification

Automated verification should cover:

- Route helpers for `/comic` and `/comic/{itemId}`.
- Backend route mapper handling for Web comic paths.
- Continue item builder accepting `source_type=comic`.
- Visual Reading Collection metadata and source card construction.
- Reader state helpers for clamping page indexes and deriving preload windows.
- Progress save payload shape.
- Active-time helper behavior if extracted.

Manual verification should cover:

- iOS or Expo Go if dependencies allow.
- Android or Android emulator when practical.
- Phone-width layout.
- Tablet-width layout.
- Backend override/account-scoped asset URLs.
- Real local samples already used by backend acceptance.

## Open Implementation Questions

- Should Mobile Visual Reading use a dedicated top-level `/comic` route group or nest under `/reading`? This design recommends `/comic` for parity with Web.
- Should image prefetch use `expo-image` prefetch directly, hidden adjacent components, or both after measuring memory?
- Should gesture navigation use `react-native-gesture-handler` in Phase 2, or start with tap zones only and add swipes after stability?
- Should Visual Reading activity reuse existing content activity endpoints or require a small backend extension for `source_type=comic` activity writes?
- Should page-fit preference persist per device, per account, or remain session-local in Phase 2?

## Bottom Line

Phase 2 should make Visual Reading native on Mobile without expanding the product promise. The user should be able to start a comic on Web, continue on phone or tablet, flip pages smoothly, and trust that progress and reading time are part of the same LumoraLingo learning loop.

Everything that distracts from native reading quality waits.
