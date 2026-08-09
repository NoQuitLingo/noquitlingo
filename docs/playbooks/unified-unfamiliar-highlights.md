---
name: Unified Unfamiliar Highlights
description: Use when modifying unfamiliar word collection, cross-material highlight rendering, or Mark Known/review-queue interactions.
---

# Unified Unfamiliar Highlights

> **When to use**: 处理 Reading / Sentence Study / Podcast / Audiobook 的“不懂词收集、全局高亮、Mark Known 回收”时。

> **Transition notice (2026-08-08)**: `docs/plans/2026-08-08-lexical-mastery-clean-cut-design.md` 已批准删除 `WordProficiency` 和跨领域物理清理，改用 Explicit Mastery、effective Review targets 与 `enrollment_reasons`。当前代码仍处于旧合同，所以下文暂时记录现行 runtime；不要新增对旧 proficiency/Sweep/Review 删除语义的依赖。实施 clean cut 时，必须把本 playbook 与代码在同一变更中切换到新合同。

## Product Contract (Non-negotiable)

- All unfamiliar items are collected into one global pool across materials.
- All learning materials render highlights from that same pool by default (no user toggle).
- Source provenance must be preserved for each unfamiliar item.
- `Mark Known` / `mastered` removes the item from global highlights and keeps it out of review queue.

## Canonical Aggregation API

- Endpoint: `GET /api/vocabulary/unfamiliar-items`
- This is also the Weak Points dashboard source surface (`/weak-points`).
- Aggregates from:
  - `SentenceLearningRecord.word_clicks` / `phrase_clicks`
  - `VocabLearningLog`
  - `ReviewItem.highlighted_items`
  - `WordProficiency`
- Response carries provenance-ready metadata:
  - `source_types`
  - `sample_contexts[]` with `source_type` and `source_id`

## Vocabulary Context And Examples

- Explicit lookup history endpoint: `GET /api/vocabulary/contexts?word=...`.
- Context history comes from `VocabLearningLog` only; do not silently mix in inferred usage aggregation.
- Include `source_title` / `source_label` so WordInspector can render source-aware context history.
- Usage exploration stays centralized in `app/services/learning/vocabulary_service.py` through `GET /api/vocabulary/usages?...`.
- Multi-example navigation for negotiation/word exploration is owned by `app/services/content/content_feeder.py`; callers should use `get_all_examples(word)` and preserve `WordExampleSet`-structured responses.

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
