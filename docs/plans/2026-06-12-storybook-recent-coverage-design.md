# Recent Storybook Coverage Design

## Scope

Add focused Storybook states for recent UI changes without changing runtime behavior.

## Coverage

- Web and Mobile learning trend charts should show the new legend-toggle behavior through an interactive story and a pre-hidden example where feasible.
- Podcast favorites should expose grouped and collapsed channel states through fixture-friendly surfaces, not full route screens with API/provider coupling.
- Cover overlay actions should have small visual examples for closed, open, busy, completed, retry, and unavailable states, using the same production style constants/components where practical.
- Mobile comic zoom remains a device/gesture verification gap; document it instead of forcing a Storybook story around full-screen native gesture behavior.

## Verification

Use targeted Storybook build/check commands if time permits. Mobile generated requires is dynamic in this repo state, so new mobile stories do not require a generated story list update unless the generator output changes.
