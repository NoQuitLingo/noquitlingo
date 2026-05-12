---
name: Review Debugging
description: Use when debugging SM-2 scheduling behavior, review timeline calculations, memory curve outputs, or undo semantics for review items.
---

# Review Algorithm Debugging

Use this playbook when investigating SM-2 behavior or review scheduling outputs.

## Debug Route Namespace

Web debug tools live under `/debug/*`.

Current routes:

- `/debug/review-schedule`
- `/debug/memory-curve`
- `/debug/analytics-tracker`

Legacy compatibility redirects remain:

- `/performance/debug`
- `/performance/memory-debug`

## API Endpoints

- `GET /api/review/debug/schedule` - logic trace for upcoming 14 days
- `GET /api/review/debug/memory-curve` - interval histograms and bucket stats

## Service Boundary

- SM-2 math and debug aggregation live in `app/services/learning/review_service.py`.
- HTTP mapping lives in `app/api/routers/learning/review.py`.

## Tests

- `tests/test_sm2_core.py` verifies mathematical correctness.

## Undo Contract

- `/undo` reverts the last review's SM-2 state changes.
