# Unified Word Explanation Feature

Unify word-explanation behavior across Reading Mode and Sentence Study.

## Problem

- **Sentence Study:** Clicking a word shows dictionary results plus an LLM explanation grounded in context.
- **Reading Mode:** Clicking a word shows only dictionary results, without a contextual explanation.
- The two implementations duplicate substantial logic.

## Solution

Create a shared `useWordExplainer` hook that owns:

- dictionary lookup;
- streaming contextual explanations;
- phrase detection;
- progressive explanation styles (`default` -> `simple` -> `chinese_deep`).

## Proposed Changes

### Frontend

---

#### [NEW] [useWordExplainer.js](file:///d:/Documents/GitHub/python/lumoralingo-practices/frontend/src/hooks/useWordExplainer.js)

Create a custom hook encapsulating:

- State: `selectedWord`, `contextExplanation`, `isExplaining`, `explainStyle`, `isPhrase`, `inspectorData`, `isInspecting`.
- Effects: dictionary lookup and streaming explanation.
- Actions: `handleWordClick`, `setExplainStyle`, and `closeInspector`.

---

#### [MODIFY] [ReadingMode.jsx](file:///d:/Documents/GitHub/python/lumoralingo-practices/frontend/src/components/reading/ReadingMode.jsx)

- Remove the existing word-inspection state and logic.
- Adopt the `useWordExplainer` hook.
- Pass the new props to `WordInspector`.

---

#### [MODIFY] [SentenceStudy.jsx](file:///d:/Documents/GitHub/python/lumoralingo-practices/frontend/src/components/sentence-study/SentenceStudy.jsx)

- Remove duplicate dictionary lookup and streaming-explanation logic.
- Adopt the `useWordExplainer` hook.
- Retain Sentence Study-specific behavior such as `wordClicks` and `phraseClicks` tracking.

## API

Reuse the existing APIs; no Backend changes are required:

- `GET /api/dictionary/ldoce/{word}`: dictionary lookup.
- `POST /api/sentence-study/explain-word`: streaming contextual explanation.

## Verification Plan

### Manual Verification

1. In Reading Mode, click a word and verify that dictionary results and a streaming explanation both appear.
2. In Reading Mode, click a phrase and verify that only the contextual explanation appears.
3. In Reading Mode, test the “Simpler please” and “Chinese Deep Dive” actions.
4. Verify that Sentence Study behavior is unchanged.
