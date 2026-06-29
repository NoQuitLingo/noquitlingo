 # Mobile Sources Swipe Tabs Design

## Goal

Add horizontal swipe navigation to the mobile Sources top shelf tabs so users can switch between Books, Comics, and Audio the same way they can switch review modes in the mobile Review hub.

## Scope

- Keep Sources as one mobile top-level tab.
- Keep the existing Books / Comics / Audio segmented control and click behavior.
- Add horizontal pan gestures to the shelf content area only.
- Do not change collection filtering, item opening, routing, or backend source loading.

## Design

Sources will reuse the Review hub interaction pattern: a `Gesture.Pan()` updates an animated horizontal strip while dragging, and a spring settles the strip on release. A committed swipe changes the active source by one adjacent shelf. Edge swipes use resistance and snap back when there is no previous or next shelf.

Button taps and swipes both update the same `activeSourceId`. Programmatic source changes move the strip to the matching pane. The active source switch continues to reset collection selection, selected item detail, and scroll offset as it does today.

Each source renders in its own pager pane. Only the active pane is interactive and visible to accessibility. The existing `SourceShelfGrid` remains the shelf renderer so pagination, scroll restoration, item selection, and detail overlay behavior stay unchanged.

## Testing

Add focused mobile behavior coverage that simulates a horizontal pan on the sources pager and verifies the active shelf changes from Books to Comics while the existing tab labels and shelf content remain in sync.
