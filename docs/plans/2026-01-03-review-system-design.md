# Review System Design

> Date: 2026-01-03
>
> Status: Historical design baseline; the target rating model, initial due date, and scheduling direction were partially superseded on 2026-08-09.

> **Supersession notice (2026-08-09):** “One sentence per item, original context retained, and three primary actions” remains valid. SM-2, numeric quality values, rating again after Forgot, and initial-due behavior are superseded by `docs/plans/2026-08-09-mode-owned-context-review-design.md`. This document remains useful for explaining the origin of the existing implementation.

## Overview

Design a spaced-repetition review system, originally based on SM-2, for reinforcing material learned in Sentence Study.

## Core Design Decisions

| Decision             | Choice                                  | Rationale                         |
| -------------------- | --------------------------------------- | --------------------------------- |
| Target user          | Everyday learners first, exam prep also | Covers the primary use cases      |
| Review unit          | Sentence with context                   | Vocabulary should retain context  |
| Interaction          | Passive recall by flipping a card       | Minimizes user burden             |
| Rating choices       | Three buttons                           | Balances simplicity and precision |
| Historical algorithm | SM-2                                    | Mature and well understood        |

---

## 1. Review Items

### Eligibility for the Review Queue

| Learning behavior                                | Add to review? |
| ------------------------------------------------ | -------------- |
| Selected Unclear                                 | Yes            |
| Selected Clear after looking up a word or phrase | Yes            |
| Selected Clear without any interaction           | No             |

### Content Shown During Review

- The original sentence.
- Words or phrases previously looked up by the user, highlighted in context.
- A compact source-article and difficulty-type label.

---

## 2. Historical SM-2 Scheduling Algorithm

### Core Parameters

| Parameter            | Meaning                        | Initial value |
| -------------------- | ------------------------------ | ------------- |
| Easiness Factor (EF) | Difficulty factor              | 2.5           |
| Interval             | Review interval in days        | 1             |
| Repetition           | Consecutive successful recalls | 0             |

### Rating Mapping

| User action | Quality |
| ----------- | ------- |
| Forgot      | 1       |
| Remembered  | 3       |
| Too Easy    | 5       |

### Interval Calculation

**Failure (`Q < 3`):**

- `Repetition = 0`
- `Interval = 1 day`

**Success (`Q >= 3`):**

- First success: `Interval = 1 day`
- Second success: `Interval = 6 days`
- Later successes: `Interval = previous interval * EF`

### EF Adjustment

```text
new EF = EF + (0.1 - (5 - Q) * (0.08 + (5 - Q) * 0.02))
new EF = max(1.3, new EF)
```

---

## 3. Memory Curve

### Curve Comparison

**Standard Ebbinghaus curve:**

```text
R(t) = e^(-t/S)   // S is the stability constant, default 10
```

**Observed user curve:**

- Aggregate measurements at 1, 3, 7, 14, and 30 days.
- Retention rate = successful recalls / total reviews.
- Remembered and Too Easy count as successful recalls.

### Visualization

- X axis: the review interval in days assigned by SM-2.
- Y axis: retention rate from 0% to 100%.
- Blue line: theoretical Ebbinghaus reference curve.
- Green line: the user's observed success rate at each interval.

> The X axis represents the SM-2 interval, not elapsed days since first learning. For users practicing spaced repetition, the scheduled interval is more actionable.

---

## 4. Data Model

### `ReviewItem`

| Field               | Type     | Meaning                                |
| ------------------- | -------- | -------------------------------------- |
| `id`                | int      | Primary key                            |
| `user_id`           | string   | User identity                          |
| `source_id`         | string   | Source article                         |
| `sentence_index`    | int      | Sentence index                         |
| `sentence_text`     | string   | Original sentence                      |
| `highlighted_items` | json     | Words and phrases previously looked up |
| `difficulty_type`   | string   | Difficulty category                    |
| `easiness_factor`   | float    | Current EF                             |
| `interval_days`     | float    | Current interval                       |
| `repetition`        | int      | Consecutive successful recalls         |
| `next_review_at`    | datetime | Next due time                          |
| `last_reviewed_at`  | datetime | Previous review time                   |
| `created_at`        | datetime | Initial learning time                  |

### `ReviewLog`

| Field                | Type     | Meaning                      |
| -------------------- | -------- | ---------------------------- |
| `id`                 | int      | Primary key                  |
| `review_item_id`     | int      | Related review item          |
| `quality`            | int      | Historical score: 1, 3, or 5 |
| `interval_at_review` | float    | Interval at review time      |
| `reviewed_at`        | datetime | Review time                  |

---

## 5. API Design

### Retrieve the Review Queue

```http
GET /api/review/queue
Response: { items: ReviewItem[], count: int }
```

### Submit a Review Result

```http
POST /api/review/complete
Body: { item_id: int, quality: int }
Response: { next_review_at, new_interval, new_ef }
```

### Create a Review Item

```http
POST /api/review/create
Body: { source_id, sentence_index, sentence_text, highlighted_items, difficulty_type }
```

### Retrieve the Memory Curve

```http
GET /api/review/memory-curve
Response: { theoretical: [...], actual: [...] }
```

---

## 6. Frontend UI

### Review Page

```text
┌─────────────────────────────────────┐
│  Review Queue                       │
├─────────────────────────────────────┤
│  Climate Today · vocab              │
│                                     │
│  "The unprecedented surge in        │
│   climate awareness has led to      │
│   significant policy changes."      │
│                                     │
├─────────────────────────────────────┤
│  [ Forgot ] [ Remembered ] [ Easy ] │
└─────────────────────────────────────┘
```

### Empty State

```text
┌─────────────────────────────────────┐
│                 Done                │
│       Nothing is due for review     │
│                                     │
│        Continue learning new        │
│              material               │
└─────────────────────────────────────┘
```

---

## Implementation Priority

1. **P0:** Data model and review-item creation.
2. **P0:** Review queue API and SM-2 algorithm.
3. **P1:** Review page UI.
4. **P2:** Memory-curve statistics and visualization.
