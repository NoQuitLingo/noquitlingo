# Reading Mode and Sentence Study Integration Design

> Date: 2026-01-04
>
> Status: Implemented

## Problem Analysis

**Reading Mode** (`/reading`) and **Sentence Study** (`/sentence-study`) were originally independent pages with the following gaps:

| Problem                     | Impact                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| No cross-mode navigation    | Users could not move from reading into deeper study without selecting the article again  |
| Independent article lists   | Both modes shared article state, but displayed combined progress separately; fixed later |
| Interaction data not shared | Reading Mode vocabulary clicks did not contribute to the SM-2 review system              |
| Progress not shared         | A unified progress display has now been implemented                                      |

## Design Goals

1. **Seamless switching:** Move freely between the two modes without losing context.
2. **Unified progress:** Show combined article state such as read, studied, or in progress.
3. **Integrated data:** Let interactions from both modes contribute to review scheduling.
4. **Incremental delivery:** Make every phase independently valuable.

---

## Phase 1: Cross-Mode Navigation (P0 — Quick Win)

### 1.1 URL Parameters

Both modes support opening a specific article directly:

```text
/reading?source_id=epub:LumoraLingo-Book4:15
/sentence-study?source_id=epub:LumoraLingo-Book4:15
/sentence-study?source_id=epub:LumoraLingo-Book4:15&sentence=5  # Start at sentence 5
```

### 1.2 Cross-Mode Actions

#### Reading Mode -> Sentence Study

Add an action to the article header in `ReaderView.jsx`:

```text
┌─────────────────────────────────────────┐
│  Back       Chapter 15: The Universe    │
│─────────────────────────────────────────│
│  [ Deep Study ]   [ Toggle Highlights ] │
│─────────────────────────────────────────│
│  Article content...                     │
└─────────────────────────────────────────┘
```

Selecting Deep Study navigates to `/sentence-study?source_id=xxx`.

#### Sentence Study -> Reading Mode

Add an action to the `COMPLETED` view:

```text
┌─────────────────────────────────────────┐
│  Article Complete!                      │
│─────────────────────────────────────────│
│  [ Read Full Article ]  [ Back to List ]│
└─────────────────────────────────────────┘
```

Selecting Read Full Article navigates to `/reading?source_id=xxx`.

### Proposed Changes

#### [MODIFY] [SentenceStudy.jsx](file:///d:/Documents/GitHub/python/lumoralingo-practices/frontend/src/components/sentence-study/SentenceStudy.jsx)

1. Parse `source_id` and `sentence` from `window.location.search` when the component mounts.
2. When parameters exist, skip BookShelf and ArticleList and call `startStudying(sourceId)` directly.
3. Add a Read Full Article action to the `COMPLETED` view and navigate through `window.location.href`.

#### [MODIFY] [ReadingMode.jsx](file:///d:/Documents/GitHub/python/lumoralingo-practices/frontend/src/components/reading/ReadingMode.jsx)

1. Parse URL parameters when the component mounts.
2. When `source_id` exists, skip ArticleListView and call `loadArticle(sourceId)` directly.

#### [MODIFY] [ReaderView.jsx](file:///d:/Documents/GitHub/python/lumoralingo-practices/frontend/src/components/reading/ReaderView.jsx)

1. Add a Deep Study action to the toolbar.
2. Navigate to `/sentence-study?source_id=${article.id}` when selected.

---

## Phase 2: Unified Article Library (P1 — Medium Effort)

### 2.1 Article Status API

Add a Backend endpoint returning the combined article state:

```http
GET /api/content/units/epub/{item_id}/with-status
Response: {
  "units": [
    {
      "source_id": "epub:LumoraLingo-Book4:15",
      "title": "The Universe",
      "reading_sessions": 3,
      "study_progress": { "current_index": 10, "total": 25 },
      "has_review_items": true,
      "status": "in_progress"  // "new" | "read" | "in_progress" | "completed"
    }
  ]
}
```

> **Status:** Implemented in `app/api/routers/content.py`.

### 2.2 Unified Article Cards

`ArticleListView.jsx` has been updated to show combined state:

- **Completed:** green border, green badge, and check icon.
- **In Progress:** yellow border, yellow badge, and clock icon.
- **Read:** gray border, gray badge, and book icon.
- **New:** default styling.

> **Status:** Implemented in `ArticleListView.jsx`.

### Proposed Changes for Phase 2

#### [NEW] `frontend/src/components/shared/ArticleCard.jsx`

- Create one article-card component for combined state.
- Provide both Read and Study entry actions.

#### [NEW] endpoint in `app/api/routers/content.py`

- `GET /api/content/units/{source_type}/{item_id}/with-status`: return combined content-unit status.

---

## Phase 3: Deeper Data Integration (P2 — Future)

### 3.1 Reading Mode Vocabulary Tracking

When a user selects highlighted vocabulary in Reading Mode:

- record it in `word_proficiency`;
- automatically create a `ReviewItem` after the same word is selected at least twice.

### 3.2 Shared Learning History

Before Sentence Study starts, show:

- “You read this article 3 times (last: 2 days ago).”
- a recommended difficulty adjusted from reading history.

---

## Verification Plan

### Automated Tests

Existing regression tests:

```bash
uv run pytest tests/test_sentence_study_api.py -v
uv run pytest tests/test_api_content.py -v
uv run pytest tests/test_books_api.py -v
```

### Manual Browser Tests

#### Phase 1 Acceptance

1. **Sentence Study URL parameter**
   - Open `https://localhost:5173/sentence-study?source_id=epub:xxxxx:0` with a real source ID.
   - Verify that Overview or Studying opens directly and BookShelf is skipped.
2. **Reading Mode URL parameter**
   - Open `https://localhost:5173/reading?source_id=epub:xxxxx:0`.
   - Verify that the article opens directly and ArticleListView is skipped.
3. **Reading -> Study**
   - Open any article in Reading Mode.
   - Select Deep Study.
   - Verify navigation to the same article in Sentence Study.
4. **Study -> Reading**
   - Complete an article in Sentence Study.
   - Select Read Full Article in the `COMPLETED` view.
   - Verify navigation to the full article in Reading Mode.

---

## Implementation Priority

| Phase | Content                                | Effort | Value       |
| ----- | -------------------------------------- | ------ | ----------- |
| **1** | URL parameters and cross-mode actions  | 2-3 h  | High        |
| **2** | Unified article library and status API | 4-6 h  | Medium-high |
| **3** | Deeper data integration                | 8-12 h | Medium      |

> **Recommendation:** Implement Phase 1 first to provide immediate cross-mode navigation, then decide whether to proceed with Phases 2 and 3 based on usage feedback.
