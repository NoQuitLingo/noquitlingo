# Code Refactoring Design: Sentence Study Module

Refactor the Sentence Study module from a 1,344-line frontend file and a 1,423-line Backend file into a modular structure.

## Problem

- `SentenceStudy.jsx` combines five views, API calls, and state management, making it difficult to maintain.
- `sentence_study.py` mixes route definitions with business logic, making it difficult to test and reuse.
- API usage is inconsistent, mixing inline `fetch` calls with the Axios client.

## Solution

Use a deliberately moderate refactor: split files, standardize API calls, and extract shared logic.

---

## Phase 1: Frontend Refactoring

### Target Structure

```text
frontend/src/components/sentence-study/
├── index.js                    # Public exports
├── SentenceStudy.jsx           # Main container (~200 lines)
├── api.js                      # [NEW] Unified API calls
├── constants.js                # [NEW] VIEW_STATES, DIFFICULTY_CHOICES
├── views/
│   ├── BookShelfView.jsx       # [EXTRACT]
│   ├── ArticleListView.jsx     # [EXTRACT]
│   ├── OverviewView.jsx        # [EXTRACT]
│   ├── StudyingView.jsx        # [EXTRACT]
│   └── CompletedView.jsx       # [EXTRACT]
└── hooks/
    └── useSentenceStudy.js     # [NEW] Core state logic
```

### Key Changes

| File                  | Action                                               |
| --------------------- | ---------------------------------------------------- |
| `api.js`              | Create one module for every API call                 |
| `constants.js`        | Create `VIEW_STATES` and `DIFFICULTY_CHOICES`        |
| `views/*.jsx`         | Extract the existing `renderXxx` methods             |
| `useSentenceStudy.js` | Extract state-management logic                       |
| `SentenceStudy.jsx`   | Reduce the main container to approximately 200 lines |

---

## Phase 2: Backend Refactoring

### Target Structure

```text
app/
├── api/routers/
│   └── sentence_study.py          # [SLIM] Routes only (~300 lines)
└── services/
    └── sentence_study_service.py  # [NEW] Business logic (~800 lines)
```

### Responsibility Split

**Router layer** (`sentence_study.py`):

- Pydantic models;
- endpoint definitions;
- delegation to the service.

**Service layer** (`sentence_study_service.py`):

- LLM streaming logic;
- cache management, both in-memory and database-backed;
- collocation detection;
- review-item creation.

### Functions to Extract

| Original logic                      | Service method               |
| ----------------------------------- | ---------------------------- |
| `simplify_sentence()` LLM logic     | `stream_simplification()`    |
| `generate_overview()` cache and LLM | `get_or_generate_overview()` |
| `explain_word_in_context()`         | `stream_word_explanation()`  |
| `detect_collocations()`             | `detect_collocations()`      |

---

## Verification Plan

| Phase    | Verification                                                        |
| -------- | ------------------------------------------------------------------- |
| Frontend | Browser flow: BookShelf -> Article -> Overview -> Study -> Complete |
| Backend  | `uv run pytest tests/test_sentence_study_api.py -v`                 |
| Full     | E2E regression suite plus a manual spot check                       |

## Estimated Effort

- Frontend: approximately 30 minutes.
- Backend: approximately 20 minutes.
- Verification: approximately 10 minutes.
