# Reading Mobile Web Parity Design

**Date:** 2026-04-21

## Goal

Bring mobile Reading mode back into behavioral and visual parity with the current web Reading experience while preserving a mobile-native layout.

## Current Context

- Web Reading mode is implemented as a native React view tree in `apps/web/src/components/reading/ReadingMode.tsx` and the shared text renderer stack under `apps/web/src/components/content/`.
- Mobile Reading mode still renders article content through a separate `WebView` HTML generator in `apps/mobile/src/utils/htmlGenerator.ts` and coordinates the screen in `apps/mobile/app/reading/[id].tsx`.
- Both surfaces consume the same backend content bundle contract through `useArticleReader`, but they do not share the same rendering path.
- Web is the current product source of truth for reading highlights, lookup history, reading-mode hierarchy, and image presentation.

## Problem Summary

The reported issues are not four unrelated bugs. They are symptoms of parity drift between the web renderer and the older mobile-only `WebView` renderer.

Observed drift:

1. Images do not render correctly on mobile.
2. Highlight styles do not match the current Reading design language.
3. Mobile has no equivalent of the web lookup sidebar.
4. The reading-mode identity and top controls are visually misaligned.

## Root Cause Summary

### 1. Image rendering

- Mobile image URLs are assembled in `apps/mobile/src/utils/htmlGenerator.ts`.
- The current implementation builds `/api/content/asset` URLs from `article.id`, even though the bundle contract uses canonical `source_id` semantics for content assets.
- The mobile HTML path also lacks the token-query fallback behavior already used elsewhere for protected `/api/content/asset` resources.

### 2. Highlight styling

- Web highlight semantics now live in `apps/web/src/components/content/shared/SentenceBlock.tsx` and `apps/web/src/index.css`.
- Mobile still uses older classes such as `.highlight-studying`, `.highlight-new`, and `.highlight-collocation` with outdated colors and emphasis rules.
- Because the mobile renderer is separate, highlight visuals have drifted from the current web design.

### 3. Missing sidebar

- Web Reading tracks lookup history and renders it in desktop and mobile web side panels in `apps/web/src/components/reading/ReadingMode.tsx`.
- Mobile Reading does not load article-scoped lookup logs and has no native surface for reviewing or jumping back to collected lookups.

### 4. Top alignment

- Mobile currently duplicates Reading identity inside the `WebView` through the old `.header-badge` block.
- Web uses the main header and content intro hierarchy instead of a floating in-article badge.
- This leaves the mobile header actions and article intro visually disconnected.

## Design Decision

Keep the existing mobile `WebView` architecture for now, but realign it to the current web Reading contracts instead of patching each symptom in isolation.

### Why this approach

- It fixes the reported issues without a full native renderer rewrite.
- It targets the real source of drift: mobile's separate rendering rules.
- It keeps mobile-native layout freedom while aligning capabilities and visual language with web.
- It is the smallest durable change set that addresses images, highlights, lookup history, and header alignment together.

## Parity Standard

For this task, parity means:

- Mobile keeps a native shell and controls.
- Mobile exposes the same core Reading capabilities as web where practical.
- Highlight meaning and visual hierarchy match the current web Reading design.
- Protected reading images resolve through the same canonical content-asset contract.
- Lookup history exists on mobile and supports jump-back behavior.
- The top of the experience feels like one coherent Reading screen instead of a native header plus unrelated in-page badge.

Acceptable differences:

- Mobile may use a bottom sheet or drawer instead of a persistent sidebar.
- Mobile may keep touch-first header spacing and modal patterns.

## Source Of Truth Mapping

### Reading highlights and sentence styling

- Web source of truth: `apps/web/src/components/content/shared/SentenceBlock.tsx`
- Supporting styles: `apps/web/src/index.css`

Mobile should mirror the same semantic hierarchy:

- studied words and phrases use the warm study-highlight treatment
- wordbook or imported-vocabulary highlights use the faint accent background plus dotted underline treatment
- collocations keep the current phrase emphasis rather than the older warning-heavy dashed style

### Reading lookup history

- Web source of truth: `apps/web/src/components/reading/ReadingMode.tsx`
- Mapping helper: `apps/web/src/components/reading/lookupItems.ts`

Mobile should port the lookup-log mapping semantics, including deduplication by text, source, and sentence index, oldest-first ordering, and delete-safe item identity.

### Reading image contract

- Web source of truth: `apps/web/src/utils/mediaUrl.ts`
- Backend contract: `/api/content/asset?source_id=...&path=...`

Mobile should resolve reading images from canonical `source_id` and use token fallback for protected content assets before injecting HTML into the `WebView`.

## Mobile Architecture Changes

### 1. Add focused Reading helpers under a mobile feature boundary

Introduce a small Reading feature folder for pure mobile helpers:

- `apps/mobile/src/features/reading/lookupItems.ts`
- `apps/mobile/src/features/reading/readingAssetUrl.ts`

These helpers keep parity-sensitive logic out of the large screen file and make focused regression tests possible.

### 2. Keep `apps/mobile/app/reading/[id].tsx` as the screen coordinator

The screen should continue to own:

- article loading via `useArticleReader`
- collocation loading
- word and sentence inspection
- settings modal and lightbox lifecycle

The screen should gain:

- lookup history loading from `/api/vocabulary/logs?source_id=...`
- a native lookup drawer or bottom sheet
- sentence jump-back integration into the `WebView`
- header action balancing for `Study`, `Lookups`, and `Settings`

### 3. Keep `apps/mobile/src/utils/htmlGenerator.ts`, but treat web as the design spec

The HTML generator remains the mobile article renderer for now, but it should stop inventing its own Reading visual system.

Required changes:

- use protected asset URLs built from canonical `source_id`
- replace the old highlight palette and class rules with web-aligned semantics
- remove the legacy in-page `Reading Mode` badge
- render a cleaner article intro that matches the web hierarchy
- expose `window.jumpToSentence(index)` for native jump-back behavior

## Interaction Design

### Header and top alignment

- Keep the native top bar as the primary chrome.
- Keep the article title in the native header.
- Add a `Lookups` header action so the top controls feel deliberate and balanced.
- Move Reading identity and article meta into the in-page intro instead of the old badge.

### Lookup drawer

- Mobile uses a bottom sheet or slide-up modal instead of a persistent sidebar.
- Each lookup row shows the looked-up word or phrase, short sentence context, and count.
- Tapping a row closes the sheet and jumps the article body to that sentence.
- Deleting a row removes it optimistically, then calls the delete endpoint used by web.

### Sentence jump behavior

- The HTML bridge should expose a safe `jumpToSentence(index)` function.
- It should scroll to the indexed sentence if present.
- It should retry briefly if the target is not ready yet, then stop cleanly.

## Error Handling

- If lookup history fails to load, mobile Reading still opens normally and the drawer shows an empty state.
- If deleting a lookup fails, restore the removed item and keep highlights stable.
- If an image still fails after URL and auth fixes, the article should keep rendering without broken layout chrome.
- If a jump target is missing, the bridge should no-op after bounded retries.

## Testing Strategy

### Unit and helper coverage

- add tests for lookup-log mapping parity in `apps/mobile/src/features/reading/lookupItems.test.ts`
- add tests for protected reading asset URL generation in `apps/mobile/src/features/reading/readingAssetUrl.test.ts`
- add regression tests for `generateArticleHTML` in `apps/mobile/src/utils/htmlGenerator.test.ts`

### Manual verification

Verify on a real mobile runtime or simulator:

1. reading images load in article bodies
2. highlight styles match the current web Reading treatment
3. mobile exposes a lookup history surface
4. tapping a lookup jumps to the correct sentence
5. top controls and article intro feel visually aligned

## Non-Goals

- Replacing the mobile `WebView` with a full native block renderer
- Changing backend content bundle contracts
- Changing dictionary or inspector behavior outside the Reading parity scope

## Success Criteria

This work is complete when:

- mobile Reading images resolve from canonical protected content-asset URLs
- mobile highlight visuals no longer use the stale pre-parity palette
- mobile has a lookup history drawer with delete and jump behavior
- the old in-page `Reading Mode` badge is removed
- the mobile Reading screen feels consistent with the current web Reading experience while staying mobile-native
