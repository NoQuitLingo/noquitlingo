# Review Helper: Multi-Stage Explanations After Forgetting

> **Supersession notice (2026-08-09):** This document is a historical implementation baseline. The target contract now uses four progressive-help stages. Selecting Forgot records Again immediately; selecting “I understand now” after remediation only ends remediation and no longer produces `quality=2` or Hard. See `docs/plans/2026-08-09-mode-owned-context-review-design.md` for the current contract.

## Background

In the original review system, selecting Forgot immediately advanced to the next review item without offering help. A user could therefore finish a review while still not understanding the content.

**Goal:** When the user reports forgetting, provide progressive explanatory help so they can recall or understand the content during the review.

## Design Decisions

### Interaction Model: One-Step Recall Assistance

- Selecting Forgot expands an inline recall panel rather than opening a modal.
- Stage 1 appears immediately without another action.
- The user may then choose:
  - **I remember now**: record the result and continue;
  - **Still unclear**: show Stage 2;
  - **Skip**: advance directly to the next item.

### Explanation Strategy

| Condition                 | Explanation target                             | API call       |
| ------------------------- | ---------------------------------------------- | -------------- |
| `highlighted_items` exist | Explain those words or phrases in the sentence | `explain-word` |
| No `highlighted_items`    | Explain the complete sentence                  | `simplify`     |

### Historical Quality Mapping

| Scenario                               | SM-2 quality |
| -------------------------------------- | ------------ |
| Select Remembered directly             | 3            |
| Select Too Easy directly               | 5            |
| Forgot -> recalled during Stage 1 or 2 | 2            |
| Forgot -> Stage 3 or Skip              | 1            |

## Technical Implementation

### Frontend (`ReviewQueue.jsx`)

**New state:**

```javascript
const [showHelpPanel, setShowHelpPanel] = useState(false);
const [helpStage, setHelpStage] = useState(1);
const [helpContent, setHelpContent] = useState("");
const [isLoadingHelp, setIsLoadingHelp] = useState(false);
```

**New functions:**

- `handleForgot()`: expand the panel and request the Stage 1 explanation.
- `handleHelpResponse(remembered)`: process the user's response.
- `streamExplanation(stage)`: retrieve the explanation over SSE.

### Backend Reuse

No new API is required. Reuse:

- `POST /api/sentence-study/explain-word`: word or phrase explanation.
- `POST /api/sentence-study/simplify`: full-sentence explanation.

## UI Design

```text
┌─────────────────────────────────────────────────┐
│  Book Name                       word            │
├─────────────────────────────────────────────────┤
│    "The sentence with [highlighted] word."      │
├─────────────────────────────────────────────────┤
│  STAGE 1                                        │
│  ─────────────────────────────────────────────  │
│  The streamed explanation appears here...      │
├─────────────────────────────────────────────────┤
│  [ I remember now ]    [ Still unclear -> ]     │
│  [             Skip to next ->             ]    │
└─────────────────────────────────────────────────┘
```

## Verification Plan

1. **Functional test:** Complete all three historical help stages.
2. **Boundary test:** Verify fallback to a whole-sentence explanation when `highlighted_items` is empty.
3. **UI test:** Verify that streamed text renders correctly.
