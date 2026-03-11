# Nav Empty State Marquee Design

Date: 2026-03-11

## Overview

When a brand-new account lands on `/nav`, the page can be visually empty. This design introduces a multi-row, right-to-left marquee of discoverable subscription sources so users can quickly subscribe and start learning. The marquee pauses on hover, expands the focused card, and supports tap interaction on mobile.

## Goals

- Replace the “all empty” home state with a dynamic, scrollable discover surface.
- Use mixed discovery sources: reading/audiobook from discover index, podcast from iTunes trending.
- Allow subscription directly from the marquee.
- Keep visuals consistent with current Nav dashboard styling.

## Non-Goals

- Do not replace the standard Nav dashboard when the user already has any sources or continue items.
- Do not introduce a full discover/search experience on the Nav page.

## Trigger Conditions

Show the marquee only when:

- `continueItems.length === 0`, and
- reading, podcast, and audiobook source counts are all 0.

If any of the above are non-empty, fall back to existing Nav content.

## Data Sources

Mixed inputs to power the marquee:

- Reading/Audiobook: `/api/discover/sources` filtered by `source_type`.
- Podcast: iTunes Trending via existing `podcastApi.getTrendingPodcasts`.

## Component Design

Introduce a reusable component:

`MarqueeDiscoverRail`

Inputs:

- `readingSources` (discover items)
- `audiobookSources` (discover items)
- `podcastSources` (trending items)
- `onSubscribe` callback (dispatches to the correct API by source type)

Behavior:

- Multi-row right-to-left marquee with different row speeds.
- Hovering a card pauses that row, enlarges the card, and reveals details + subscribe CTA.
- Neighboring cards shift away slightly to emphasize the focused card.
- Mobile: tap toggles focus/expanded state (no hover available).
- Respect `prefers-reduced-motion` by disabling animation and providing a static scrollable list.

## Interaction Details

- Hover on desktop pauses the active row only.
- Focused card scales up; adjacent cards shift using translate to avoid overlap.
- Subscribe button updates to “Subscribed” and disables.
- Clicking outside or tapping the card again collapses the detail layer on mobile.

## Visual Treatment

- Maintain Nav dashboard gradients, borders, and type styles.
- Card sizes tuned to fill the viewport with 4–6 rows on desktop.
- Podcast cards can be square; reading/audiobook cards use 2:3 ratio.
- Reduce card size and row count for mobile to preserve legibility.

## Error Handling

- If a source API fails, show a light inline message but keep marquee layout intact.
- Partial data should still render; missing sections can be omitted without failing the entire marquee.

## Reuse Plan

- The component is designed for reuse in other entry points (e.g., `/sources?tab=discover`).
- Nav uses it only in the fully-empty state.

## Success Criteria

- New users immediately see discoverable sources and can subscribe without leaving `/nav`.
- Interaction feels responsive: hover pauses and highlights, mobile tap behaves similarly.
- The empty state is visually rich and uses existing design language.
