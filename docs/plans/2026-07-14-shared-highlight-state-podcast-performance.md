# Shared Highlight State And Podcast Startup Performance

Status: implementation plan

## Problem

Web and Mobile Podcast Intensive Listening request
`/api/vocabulary/unfamiliar-items?limit=500` when the player mounts. A cold request
scans several learning-history sources, builds the full detailed unfamiliar-item
model, sorts it, and only then applies the page limit. On production data this can
occupy the backend long enough to delay the player's resume-position request.

The clients also load Active Wordbook entries separately, and Mobile does not
consistently suppress Wordbook highlights after an entry is marked mastered.

## Product Contract

The backend exposes one account-level highlight snapshot:

```text
GET /api/learning/highlight-state

wordbook candidates   = entries from all Active Wordbooks
unfamiliar candidates = canonical entries supported by learning history
mastered              = canonical entries with proficiency status mastered
effective highlights  = (wordbook union unfamiliar) minus mastered
```

Words and phrases remain separate. Clients retain source groups so unfamiliar
styling wins when an entry is present in both unfamiliar and Wordbook sets.

The existing `/api/vocabulary/unfamiliar-items` endpoint remains the detailed,
paginated Weak Points/list UI contract. The player must not use it.

## Backend Design

### Response

The response contains `schema_version`, `revision`, `generated_at`, and three
groups (`wordbook`, `unfamiliar`, `mastered`), each with deterministic `words`
and `phrases` arrays.

### Complete Candidate Collection

- Reuse the shared Wordbook canonicalization function.
- Read Active Wordbook entries with the existing distinct query.
- Read all candidate values from sentence-learning clicks, vocabulary logs,
  review highlighted items, and word proficiency in bounded keyset batches.
- Do not apply the unfamiliar list endpoint's 500 response cap or 3000-row scan
  window.
- Do not build contexts, counts, source metadata, or detailed Pydantic items.
- Run only set insertion and final deterministic sorting in Python.

### Cache And ETag

- Cache one serialized snapshot per `(user_id, highlight_version)` for five
  minutes; query parameters are not part of the cache key.
- Derive `revision` and weak ETag from the deterministic semantic payload.
- Return `304` for a matching `If-None-Match`.
- Use `Cache-Control: private, no-cache` and
  `Vary: Authorization, Accept-Encoding`.

### Unified Invalidation

All mutations that can change candidates or mastery bump the same highlight
version:

- vocabulary log create/delete;
- sentence-learning and review mutations;
- Mark Known / Mark Learning;
- Wordbook import, activation, deactivation, and deletion.

The existing domain cache versions remain intact.

## Client Design

### Shared API Contract

`@lumoralingo/api` owns the typed ETag-aware request. A shared pure utility builds
canonical sets and applies mastery/source precedence.

### Web

- Replace the player-specific unfamiliar-items request with the shared snapshot.
- Reuse the account-scoped cached snapshot immediately and revalidate in the
  background.
- Keep player content/resume readiness independent from highlight-state readiness.
- Render unfamiliar as study highlights and Wordbook-only entries as Wordbook
  highlights; mastered suppresses both.

### Mobile

- Evolve the account-scoped Active Wordbook snapshot into the shared highlight
  snapshot while preserving MMKV fallback, account isolation, and ETag refresh.
- Remove the player-specific unfamiliar-items request.
- Apply mastered suppression to unfamiliar and Wordbook entries.
- Build a Wordbook matcher once per snapshot and avoid rebuilding it for every
  transcript segment; only rich/mounted transcript rows perform detailed token
  decoration.

## Commit Plan

1. `feat(learning): add shared highlight state endpoint`
   - schemas, complete collector, cache/ETag, invalidation, backend tests, API
     package contract.
2. `perf(web): load podcast highlight state off the critical path`
   - account-scoped Web snapshot, player integration, request/render tests.
3. `perf(mobile): share podcast highlight snapshot`
   - Mobile snapshot migration, mastered suppression, matcher reuse, tests.

This plan file remains uncommitted by request.

## Verification

- Focused backend service/router/cache invalidation tests.
- `@lumoralingo/api` endpoint tests.
- Focused Web player and context tests plus Web typecheck.
- Focused Mobile player/snapshot/matcher tests plus Mobile typecheck.
- Final `pnpm test:ci` and backend fast gate if time and environment permit.
- Confirm each commit contains only its intended files and the plan remains
  untracked.
