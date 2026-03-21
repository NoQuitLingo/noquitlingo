---
name: Unified Unfamiliar Highlights
description: Use when modifying unfamiliar word collection, cross-material highlight rendering, or Mark Known/review-queue interactions.
---

# Unified Unfamiliar Highlights

> **When to use**: 处理 Reading / Sentence Study / Podcast / Audiobook 的“不懂词收集、全局高亮、Mark Known 回收”时。

## Product Contract (Non-negotiable)

- All unfamiliar items are collected into one global pool across materials.
- All learning materials render highlights from that same pool by default (no user toggle).
- Source provenance must be preserved for each unfamiliar item.
- `Mark Known` / `mastered` removes the item from global highlights and keeps it out of review queue.

## Canonical Aggregation API

- Endpoint: `GET /api/vocabulary/unfamiliar-items`
- Aggregates from:
  - `SentenceLearningRecord.word_clicks` / `phrase_clicks`
  - `VocabLearningLog`
  - `ReviewItem.highlighted_items`
  - `WordProficiency`
- Response carries provenance-ready metadata:
  - `source_types`
  - `sample_contexts[]` with `source_type` and `source_id`

## Highlight Rendering Contract

- Reading (`/reading`) merges unfamiliar items into `studyWordSet` / `studyPhraseSet`.
- Sentence Study (`/study`) bootstraps global unfamiliar items into session difficult-word highlight set.
- Unified player (`/player/:sourceType/:contentId`) uses global unfamiliar items for subtitle highlights.
- Audiobook casual player (`/audiobook/:bookId`) also uses global unfamiliar items for subtitle highlights.

## Source Provenance Contract

- Word lookup logging must include source metadata whenever available:
  - `source_type` (e.g., `epub`, `podcast`, `audiobook`)
  - `source_id` (stable content-scope identifier)
- This provenance is for downstream context display, cross-source analysis, and future recommendation logic.

## Mark Known + Review Queue Contract

- Marking a word as known updates `WordProficiency.status = mastered`.
- On mark-known, review queue cleanup is required:
  - Remove the token from `ReviewItem.highlighted_items`.
  - If an item becomes empty, delete that `ReviewItem`.
- On review item creation (`POST /api/review/create`), mastered tokens must be filtered out to prevent re-insertion.

## Guardrails

- Do not re-introduce source-scoped-only highlighting as primary behavior.
- Do not hide global unfamiliar highlights behind settings toggle.
- Do not drop `source_type` / `source_id` when wiring new lookup entry points.
- Do not allow mastered tokens to remain in unfamiliar aggregation output.

## Quick Verification

- Lookup a new word in any material -> it appears highlighted in other materials after refresh.
- Mark the word known -> highlight disappears globally.
- Add-to-review flows do not create/retain entries containing only mastered tokens.
- `GET /api/vocabulary/unfamiliar-items` output excludes mastered items and still includes source metadata.
