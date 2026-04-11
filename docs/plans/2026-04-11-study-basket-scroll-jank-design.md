# Study Basket Scroll Jank Design

## Problem

On Electron, the right-side `Study Basket` drawer scrolls smoothly when first opened, but starts feeling sticky after the user clicks a basket item. The left transcript jump is not the direct complaint; the issue is the drawer's own internal scroll after item interaction.

## Observed Constraints

- Clicking a basket item should still jump to the target sentence.
- If playback was already running, it should keep running.
- If playback was paused, clicking should not force playback.
- No jump animation is required.

## Root-Cause Hypothesis

The drawer likely becomes expensive after interaction because it remains coupled to the main player tree and continues paying for state churn, hover/focus repaint, and layout work while the player updates. The fix should target the drawer itself rather than transcript UX changes.

## Chosen Direction

1. Localize right-drawer rendering as much as possible.
2. Reduce repaint work while the user is actively scrolling inside the drawer.
3. Add visibility containment to drawer sections/items so off-screen content stays cheap.

## Design

### 1. Local Drawer State

Keep drawer-specific interaction state in `PlayerPanels.tsx` instead of pushing it upward into the full player tree. The drawer should react only to basket data changes and its own UI state, not to unrelated player ticks.

### 2. Scroll Mode Degradation

When the desktop drawer is actively scrolling, temporarily disable non-essential hover/transition polish for cards and action buttons. Restore them shortly after scrolling stops.

### 3. Visibility and Paint Isolation

Add strong containment on the drawer scroll region and section bodies, and use `content-visibility: auto` where safe so Chromium can skip paint/layout for off-screen basket content.

## Testing

- Add targeted tests for the drawer scroll-mode behavior and render isolation helpers.
- Run the existing `PlayerPanels` tests.
- Run web typecheck.

## Non-Goals

- Reworking transcript scrolling behavior.
- Changing playback semantics after basket item clicks.
- Introducing virtualization unless the lighter isolation work is insufficient.
