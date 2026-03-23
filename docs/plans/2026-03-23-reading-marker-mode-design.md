## Reading Marker Mode Design

Date: 2026-03-23
Status: Approved

### Goal

Add a marker mode in Reading so users can click words and collocations to record lookup history without opening the WordInspector popup, preserving reading flow.

### User Decision

- Chosen behavior: write lookup logs but do not open popup.

### Scope

- Web reading mode only (`apps/web/src/components/reading`).
- Applies to word and collocation click interactions in article content.
- Keep existing lookup sidebar updates and sentence jump behavior.

### Non-Goals

- No backend API changes.
- No changes to sentence-study, unified player, or audiobook click behavior.

### Approaches Considered

1. Local reading-level marker mode toggle (recommended)
   - Pros: isolated risk, minimal surface area, preserves existing lookup and review flow.
   - Cons: requires a small local silent-lookup helper path.
2. Add shared hook silent mode in `useWordExplainer`
   - Pros: code reuse.
   - Cons: wider behavior impact across pages.
3. Introduce backend mark-only event
   - Pros: explicit event model.
   - Cons: over-engineered for current need.

### Selected Design

1. Add a `markerModeEnabled` boolean state in `ReadingMode`.
2. Add a toolbar toggle button in `ReaderView` next to existing controls.
3. Branch click behavior in `ReadingMode.handleWordClick`:
   - If marker mode is off: keep current behavior (optional auto-pronounce + `useWordExplainer`).
   - If marker mode is on: write lookup directly via `/api/vocabulary/log`, update local `lookupItems`, and merge into `studyWordSet` / `studyPhraseSet` without opening inspector.
4. Keep all existing source metadata and sentence index resolution logic so lookups remain source-aware and jumpable.

### Data Flow

1. User clicks word/collocation in reader.
2. `ReaderView` delegates click to `ReadingMode.onWordClick`.
3. Marker mode on:
   - Post lookup payload (`word`, `context_sentence`, `source_type=epub`, `source_id`).
   - On success or failure, update local lookup card list optimistically using available metadata.
   - Update study highlight sets for immediate visual feedback.
4. Marker mode off: unchanged existing explainer flow.

### Error Handling

- If log API fails, keep UI responsive and show a warning toast.
- Do not open popup on failure when marker mode is enabled.

### Testing Plan

- Manual:
  - Toggle marker mode on: clicking words creates lookup cards and highlights, no popup.
  - Toggle marker mode off: popup behavior unchanged.
  - Verify sentence jump from lookup card still works.
  - Verify mark-known and delete lookup still function.
- Optional automated follow-up: add focused component behavior test for click branch.
