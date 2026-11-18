---
name: Unified Unfamiliar Highlights
description: Use when modifying unfamiliar word collection, cross-material highlight rendering, or Mark Known/review-queue interactions.
---

# Unified Unfamiliar Highlights

> **When to use**: when handling unfamiliar-word collection, global highlighting, and Mark Known reclamation across Reading / Sentence Study / Podcast / Audiobook.

> **Clean-cut contract (2026-08-08)**: Explicit Mastery, effective Review targets, and `enrollment_reasons` are the current runtime. The old `WordProficiency`, Sweep, and cross-domain physical-cleanup contracts are removed; do not reintroduce compatibility layers or old endpoints.

## Product Contract (Non-negotiable)

- All unfamiliar items are collected into one global pool across materials.
- All learning materials render highlights from that same pool by default (no user toggle).
- Source provenance must be preserved for each unfamiliar item.
- `Mark Known` / `mastered` removes the lexical target from global highlights and effective Review targets; sentence-level enrollment history may remain queue-eligible.

## Canonical Aggregation API

- Endpoint: `GET /api/vocabulary/unfamiliar-items`
- This is also the Weak Points dashboard source surface (`/weak-points`).
- Aggregates evidence from:
  - `SentenceLearningRecord.word_clicks` / `phrase_clicks`
  - `VocabLearningLog`
  - effective `SentenceReviewItem.highlighted_items`
- Filters the result through account-level `UserMasteredLexicalItem` overrides.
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

- `GET /api/learning/highlight-state` uses schema version 2 and a deterministic `v2:sha256:<digest>` revision.
- Reading (`/reading`) merges unfamiliar items into `studyWordSet` / `studyPhraseSet`.
- Sentence Study (`/study`) bootstraps global unfamiliar items into session difficult-word highlight set.
- Unified player (`/player/:sourceType/:contentId`) uses global unfamiliar items for subtitle highlights.
- Audiobook casual player (`/audiobook/:bookId`) also uses global unfamiliar items for subtitle highlights.
- Web, Mobile, and the browser extension may delete their v1 cache keys during migration, but must never parse or serve a v1 highlight snapshot.

## Source Provenance Contract

- Word lookup logging must include source metadata whenever available:
  - `source_type` (e.g., `epub`, `podcast`, `audiobook`)
  - `source_id` (stable content-scope identifier)
- This provenance is for downstream context display, cross-source analysis, and future recommendation logic.

## Explicit Mastery + Review Projection Contract

- `PUT /api/vocabulary/mastery` with `{ "text": ..., "mastered": true|false }` is the only explicit Mark Known / Keep Learning mutation.
- Canonical lexical identity uses NFKC normalization, straight apostrophes, collapsed Unicode whitespace, and Unicode `casefold()`; item type is derived as `word` or `phrase`.
- Mark Known never rewrites or deletes historical `SentenceReviewItem` rows. Queue, random-item, stats, content status, and unfamiliar projections filter mastered lexical targets at read time.
- A Review item remains queue-eligible when it has an effective target or a persistent reason (`sentence_unclear`, `explicit_sentence`, or `legacy`). A lookup-only item with no effective targets is hidden by projection.
- Every `POST /api/review/create` caller must explicitly send `enrollment_reason` (`lookup` or `explicit_sentence`). Mastered targets are filtered during upsert without deleting enrollment history.

## Local data owner

`localData/features/vocabulary.ts` retains paged highlight inputs, wordbooks and
explicit mastery intents. `useLocalHighlights` observes committed changes on Web;
Mobile's `activeWordbookSnapshot.ts` is an in-memory bridge to the same owner.
Neither bridge writes a competing durable highlight snapshot. Pending mastery
filters unfamiliar highlights immediately; fresh server scheduling stays separate.
`scripts/generate-lexical-casefold.py` generates the Unicode casefold exceptions
used by `lexicalIdentity.ts`. Its artifact records format, Python minor and Unicode
versions; generation requires the repository's `.python-version` before writing.
Regenerate when the backend Python Unicode version changes. The metadata records
provenance, not cross-runtime qualification: JavaScript/Hermes NFKC and fallback
lowercasing still require comparison against that Python Unicode version on the
supported builds. Lowercasing alone is not lexical canonicalization.

## Guardrails

- Do not re-introduce source-scoped-only highlighting as primary behavior.
- Do not hide global unfamiliar highlights behind settings toggle.
- Do not drop `source_type` / `source_id` when wiring new lookup entry points.
- Do not allow mastered tokens to remain in unfamiliar aggregation output or effective Review targets.
- Do not physically clean up Review history when mastery changes.
- Do not reintroduce Sweep / Mark Remaining UI or infer a bulk mastery mutation.

## Quick Verification

- Lookup a new word in any material -> it appears highlighted in other materials after refresh.
- Mark the word known -> highlight disappears globally.
- Run the real cross-client path at least once: mark known in Web/Mobile, refresh the browser extension highlight state, and confirm the item remains in `mastered` but not in effective/unfamiliar highlights.
- Before a mastery/highlight data migration, compare existing-user mastered/unfamiliar counts and representative identities before and after upgrading a recent production backup; a fresh database or mock backend cannot prove retention.
- Add-to-review flows preserve enrollment history but do not expose mastered-only lookup items in the effective queue.
- `GET /api/vocabulary/unfamiliar-items` output excludes mastered items and still includes source metadata.
