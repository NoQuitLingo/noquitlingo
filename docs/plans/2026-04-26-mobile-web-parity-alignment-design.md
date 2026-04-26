# Mobile Web Parity Alignment Design

**Goal:** Bring the mobile app back in line with the Web/Desktop product surface through six focused, independently committable changes.

**Context:** Web/Desktop has recently advanced around content review, podcast review, source-first navigation, and the Monochrome Library visual system. Mobile has many of the core learning flows, but several newer systems are missing, hidden, or implemented with divergent styling and list patterns.

## Approach

Use incremental parity work instead of a broad mobile rewrite. Each task must be independently shippable, verified, and committed before the next one starts.

## Task Boundaries

1. **Mobile Review Hub**
   - Replace the direct sentence-review tab experience with a mobile hub for Sentence, Reading, and Podcast review.
   - Reuse existing sentence review as the Sentence entry.
   - Read content-review reading and podcast queues from the existing backend APIs.

2. **Mobile Podcast Review**
   - Add the mobile equivalent of the Web podcast content-review flow.
   - Support queued episode review, session start/resume, signal reveal, complete, and abandon behavior.
   - Enqueue podcast review from intensive listening unclear marks instead of only creating sentence-review items.

3. **Mobile Entry IA**
   - Surface hidden or hard-to-discover routes from Home/Review/Sources where they make sense.
   - Prioritize Voice, Podcast, Audiobook, Weak Points, and Dictionary discoverability.
   - Preserve the existing five-tab mobile shell.

4. **Mobile Token Alignment**
   - Centralize mobile semantic colors around the current Monochrome Library palette.
   - Replace the most visible hard-coded shell colors first: tabs, common surfaces, status text, and shared token constants.
   - Avoid a full design-token build-system rewrite in this pass.

5. **Mobile Surface And Safe-Area Primitives**
   - Add small shared primitives for cards, safe screens, and bottom action bars.
   - Replace high-impact duplicated styles in Review, player, and source surfaces.
   - Reduce NativeWind alpha usage where it affects real-device rendering.

6. **Mobile List Virtualization Hotspots**
   - Virtualize transcript/subtitle and large collection hotspots.
   - Prioritize the unified player transcript, audiobook subtitles, and source/podcast list areas.
   - Keep behavior unchanged while improving render stability.

## Non-Goals

- Do not redesign the whole mobile app.
- Do not change backend content-review contracts.
- Do not remove existing mobile routes unless a replacement route is already wired.
- Do not attempt full Web/Desktop desktop-only settings parity.

## Verification

Each task should run the narrowest relevant automated checks available, plus `pnpm --filter @lumoralingo/mobile run lint:styles` when styling is touched. A final verification pass should run the mobile style audit and any targeted tests introduced during implementation.
