---
name: Review Debugging
description: Use when debugging Sentence Review enrollment, FSRS scheduling, queue eligibility, or answer correction.
---

# Sentence Review Debugging

Use this playbook when a sentence is missing from review, appears at the wrong time,
or receives an unexpected next due date.

## Ownership

- `SentenceReviewItem` owns sentence identity, source locator, enrollment evidence,
  and highlighted lexical targets.
- `ReviewSchedule` owns `due_at`, status, and current FSRS state.
- `ReviewTransition` records the factual rating, answer time, mapper version,
  scheduler version, and optional correction time.
- `review_command_service.py` maps product actions and owns Sentence Review commands.
- `review_scheduling_service.py` owns the global FSRS policy, locking, scheduling,
  correction, and history replay.
- `review_projection_service.py` removes mastered targets and decides whether an
  item is currently useful to show.

Do not put Sentence identity or product evidence into the scheduling service.
Do not calculate FSRS state in routers or clients.

## Product Actions

The public API accepts semantic actions and maps them at the command boundary:

- `forgot` -> `Again`
- `remembered` -> `Good`
- `easy` -> `Easy`

Answer-revealing help must record `forgot` before it opens. A user may correct the
current answer in the client before advancing; `/api/review/correct` rewrites and
replays that same latest transition. This is not a persistent undo feature.

## Diagnostic Order

1. Verify the item exists and belongs to the expected user.
2. Verify it has exactly one schedule and that the schedule is active.
3. Compare `due_at` with server UTC time; `/queue` only returns due items, while
   `/random` may return active non-due items without changing scheduling.
4. Check projection eligibility: an item with no remaining unfamiliar target is
   deliberately hidden even when its schedule is due.
5. Inspect transitions ordered by `(answered_at, id)` and confirm mapper and
   scheduler versions before questioning the FSRS result.

Use server time in tests. Never infer a due-date defect from a client-local date.

## Tests

- `tests/test_review_scheduling_service_unit.py`: global FSRS scheduling rules.
- `tests/test_sentence_review_service_unit.py`: enrollment, semantic mapping,
  help gate, and correction rules.
- `tests/integration/test_review_api_flow.py`: API workflow.
- `tests/integration/test_sentence_review_postgres.py`: PostgreSQL row locking and
  concurrent-answer behavior; opt in with a guarded rehearsal database URL.

For a production migration, follow `docs/playbooks/database-management.md`:
rehearse every revision on the latest production backup, record before/after
invariants, test downgrade, re-upgrade, and the real review workflow.

## Context And Mobile Presentation

- Sentence context resolves the exact active EPUB unit to its indexed filename and
  active artifact key. Never send a bare book ID directly to the provider: a cold
  identity lookup can scan the library, and omitting the active key bypasses
  indexed artifact reads. Missing/inactive units must not fall back to a different
  parser generation or chapter by ordinal.
- `review_context_service.py` owns the short database snapshot and closes it before
  loading chapter content. Context extraction verifies sentence identity before
  selecting neighbors; provider failures remain retryable rather than cached as
  empty success.
- Shared review context reads have a deadline, cancel on card/session change or
  unmount, and ignore obsolete results. The mobile card offers direct retry and
  keeps source labels without fetching decorative cover artwork.
- Mobile review word/phrase decorations reuse the native Reading token styles.
  Keep tokens as standalone text hosts with word boundaries so native borders
  render and long highlighted phrases can wrap; only highlights open lookup.

## Removed Interfaces

The SM-2 debug/memory-curve routes and persistent `/undo` endpoint no longer
exist. Do not add compatibility wrappers; use versioned transition history for a
future global algorithm migration.
