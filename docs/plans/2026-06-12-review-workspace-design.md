# Review Workspace Redesign

**Date:** 2026-06-12

**Status:** Historical workspace baseline; clauses that preserve legacy Sentence and Reading scheduling behavior were superseded on 2026-08-09

> The segmented Review Workspace and mode navigation remain useful context. Sentence Forgot/Rating and Reading enrollment/session-completion semantics now follow `docs/plans/2026-08-09-mode-owned-context-review-design.md`; this document must not be used to preserve the old SM-2 quality or content-stage behavior.

## Goal

Refactor `/review` from a card-based landing hub into a unified review workspace for Sentence, Article, and Podcast review while preserving the existing learning logic behind each mode.

The first implementation target is Web. Mobile should follow the same product and interaction rules later, so this document also records the mobile reference behavior.

## Current Context

- `/review` currently renders `apps/web/src/views/ReviewHub.tsx`.
- Sentence review runs at `/review/sentences` through `ReviewQueue.tsx` and `ReviewQueueSurface.tsx`.
- Article review currently enters Reading through `/reading?source_id=...&review_item_id=...&review_mode=content_review`.
- Podcast review currently runs at `/review/podcast/:itemId` through the existing podcast review view.
- Sentence review uses `/api/review/*` and sentence-level SM-2 scheduling.
- Article and Podcast review use `/api/content-review/*` and content-level review sessions.
- Weak points use `/api/vocabulary/unfamiliar-items` and are not part of this workspace redesign.

## Design Decision

Use `/review` as a unified workspace shell with a segmented mode navigator:

- Sentence
- Article
- Podcast

The workspace should coordinate queue discovery, active mode selection, and cross-mode navigation. It should not rewrite each mode's core review behavior in the first pass.

### Why this approach

- It moves the product toward one coherent review destination.
- It avoids risky rewrites of mature Sentence, Reading, and Podcast review flows.
- It keeps backend contracts unchanged.
- It gives Web and Mobile a shared interaction model without forcing identical UI components.

## User Journey

### Entry

When the user opens `/review`, the workspace chooses the active mode by this priority:

1. URL tab, for example `/review?tab=reading` or `/review?tab=podcast`.
2. Recently used review mode, if available locally.
3. The first mode with due content, in this order: Sentence, Article, Podcast.
4. If all queues are empty, show the unified empty-state panel.

The workspace loads these queue summaries:

- `GET /api/review/queue?limit=4` for Sentence.
- `GET /api/content-review/reading/queue?limit=20` for Article.
- `GET /api/content-review/podcast/queue?limit=20` for Podcast.

### Sentence Mode

The user enters a sentence review session from the workspace.

Product rules:

- Keep the current Sentence review button set and behavior unchanged.
- Keep the current Forgot/help flow unchanged.
- Keep the current SM-2 quality mapping unchanged.
- Keep existing audio, context, undo, redo, random-mode, and completion behavior unless a later implementation plan explicitly changes it.

The workspace may update the surrounding shell and mode navigator, but it must not reinterpret Sentence review actions.

### Article Mode

The user opens the due Article review item in Reading review mode.

Product rules:

- The Article body should keep the current Reading style and rendering behavior.
- Underline color and highlight logic must stay consistent with Reading.
- The workspace must not introduce a separate article renderer just to match the design mock.
- The workspace must not add current-paragraph or selected-sentence audio, because that product model does not exist today.
- Clicking an unclear word or phrase should add it to the current content-review session sidebar.
- The same click should open the existing Reading lookup popup (`WordInspector`).
- The lookup must not be written to the global unfamiliar/vocabulary log during Article review.
- Only the current content-review session signals should be recorded for the Article review result.

Article review ends when the user explicitly completes or abandons the session.

### Podcast Mode

The user opens the due Podcast review item through the existing Podcast review flow.

Product rules:

- Keep Podcast review logic unchanged.
- Do not add new rating actions, new TTS behavior, new transcript behavior, or new completion logic in this redesign.
- The workspace may provide a consistent top-level mode navigator, but the Podcast review interaction remains owned by the existing Podcast review view.

### Completion And Empty State

After completing a mode:

- Refresh that mode's queue summary.
- Stay in the relevant mode if more due content remains.
- If the mode is empty, suggest switching to another mode with due content.
- If all modes are empty, show one unified explanation panel.

The all-empty state must not include a Random review button in this redesign.

## Interaction Design

### Workspace Shell

The Web workspace should keep the existing app navigation and place a review mode navigator below it.

The navigator should show:

- mode order: Sentence, Article, Podcast
- active mode
- due count per mode
- enough state to tell whether a mode has work available

The current mode uses the strongest visual treatment. Inactive modes remain visible and clickable.

Queue counters should be honest to current API data. Do not fake a unified `12 of 20` progress model until the backend exposes enough data to support it consistently.

### Mode Switching

Mode switching should update the URL query, for example:

- `/review?tab=sentence`
- `/review?tab=reading`
- `/review?tab=podcast`

If the current Article review session has collected signals and the user attempts to switch modes, the implementation should protect against accidental loss. The exact guard can be lightweight in v1, but the behavior must be explicit in the implementation plan.

Podcast should follow its existing session lifecycle and safeguards.

### Article Sidebar

Replace the current floating Article review panel with a review sidebar for Article mode.

Desktop behavior:

- Fixed or sticky right-side panel aligned with the Reading viewport.
- Shows current review session state.
- Shows the list of unclear words and phrases collected in this session.
- Lets the user jump back to the source sentence when possible.
- Lets the user remove one collected item.
- Lets the user clear all collected items.
- Contains the primary `Complete Review` action.
- Contains the secondary `Abandon` action.

Mobile reference behavior:

- Use a bottom sheet rather than a permanent right sidebar.
- Keep the same content model as desktop.
- Keep `Complete Review` sticky inside the sheet.

### Article Completion Placement

Place `Complete Review` in the Article review sidebar.

Rationale:

- The user is submitting the collected unclear words and phrases, so the action belongs next to that collection.
- Putting completion only at the article bottom would be worse for long articles.
- Putting completion only at the top separates the action from the review evidence.
- The current product already uses a floating review panel with completion controls, so a sidebar is a natural evolution instead of a behavior change.

The top area may show a lightweight status such as the number of collected unclear items, but it should not be the only completion location.

### Article Lookup Behavior

Article review clicks should do two things:

1. Add or preserve a `reading_review_token` signal for the current content-review session.
2. Open the same lookup popup used by Reading.

Article review clicks should not do this:

- POST to `/api/vocabulary/log`.
- Add the token to the global unfamiliar-items source of truth.
- Change the Reading renderer's underline or highlight rules.

Implementation note: the shared word explainer currently logs lookups by default. Article review needs an explicit no-log mode or equivalent injection so review lookups can still fetch dictionary/explanation data without writing global vocabulary logs.

### Sentence Interaction

Sentence review interaction remains functionally unchanged.

The redesign may improve surrounding layout, but it must preserve:

- current button labels and count
- current Forgot/help behavior
- current quality values sent to `/api/review/complete`
- current skip/random behavior
- current undo/redo behavior

### Podcast Interaction

Podcast review interaction remains functionally unchanged.

The redesign must not introduce new Podcast product logic. Visual shell integration is allowed only if it does not alter the existing playback, reveal, progress-save, completion, or abandon behavior.

### Unified Empty State

If Sentence, Article, and Podcast all have no due items, show one unified explanation panel.

The panel should explain that there is nothing due right now. It should not offer Random review in this redesign.

## Web Implementation Scope

### In Scope

- Replace `ReviewHub` with a workspace-style `/review` experience.
- Add a segmented review mode navigator.
- Support URL tab selection and fallback active-mode selection.
- Preserve existing Sentence review behavior.
- Preserve existing Podcast review behavior.
- Keep Article review in the existing Reading experience.
- Replace the Article content-review floating panel with a sidebar on Web desktop.
- Add the Article review no-global-log lookup behavior.
- Add a unified empty state for all queues empty.
- Add or update tests for mode selection, queue summary rendering, Article no-log behavior, and empty state.

### Out Of Scope For Web V1

- Backend schema changes.
- New global review statistics.
- A mixed universal review queue.
- Weak-points integration.
- Random review entry in the all-empty state.
- New Article paragraph or selected-sentence audio.
- New Podcast review behavior.
- Replacing the Reading renderer.

## Mobile Reference Scope

Mobile should follow the same product rules after Web stabilizes.

Expected mobile adaptations:

- Same active-mode selection rules.
- Same three modes.
- Same no-global-log rule for Article review lookups.
- Same Article completion model, using a bottom sheet instead of a right sidebar.
- Same all-empty explanation panel without Random review.
- Platform-native presentation may differ, but data semantics and user decisions should match Web.

Mobile implementation is not part of the first Web change, but this document should be treated as the reference for the later Mobile pass.

## API And Data Contracts

No backend contract changes are required for the first pass.

The workspace should rely on existing endpoints:

- `/api/review/queue`
- `/api/review/complete`
- `/api/review/undo`
- `/api/review/context/{item_id}`
- `/api/content-review/reading/queue`
- `/api/content-review/podcast/queue`
- `/api/content-review/items/{item_id}/sessions`
- `/api/content-review/items/{item_id}/complete`
- `/api/content-review/items/{item_id}/abandon`

Type aliases should prefer generated API schema types from `@lumoralingo/api` where practical.

## Risks

- `ReviewHub` currently ignores `/review?tab=reading|podcast`; the new workspace must preserve and formalize this URL behavior.
- Article review currently uses shared lookup code that logs vocabulary lookups; no-global-log review lookup needs a deliberate code path.
- Sentence review has limited direct interaction test coverage, so visual shell changes should avoid unnecessary behavior edits.
- Article sidebar and existing Reading lookup sidebar may compete for right-side space if both are active; the implementation plan must define which panel owns the desktop side area during content review.
- Web and Mobile should share behavior, but not necessarily component structure.

## Non-Goals

- Do not merge sentence-level SM-2 review with content-level review storage.
- Do not change content-review scheduling rules.
- Do not make Article review look like a separate article mock if that conflicts with current Reading style.
- Do not add Random review to the all-empty state.
- Do not add new Podcast review logic.
- Do not record Article review lookups into the global unfamiliar-items pipeline.

## Verification Targets

Suggested Web checks after implementation:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/ReviewHub.test.tsx src/components/reading/bootstrap.test.ts src/components/reading/reviewState.test.ts src/views/podcast/PodcastEpisodeReviewView.test.tsx
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint
```

If shared lookup behavior changes, add targeted tests around `useWordExplainer` or the Reading review click path to prove Article review can open the lookup popup without posting `/api/vocabulary/log`.
