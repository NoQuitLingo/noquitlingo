# Local-first EPUB and plain-text Reading

## Scope and delivery boundary

Available content and an admitted account should permit local resume and
navigation saves without HTTP. Normal Mobile Reading uses this owner; the
Web/Desktop reader and imperative tracker integration remain incomplete.
Do not describe cross-platform local-first Reading as fully delivered.

Sentence Study/Review retain their own live preparation. This design neither
extends offline authentication leases nor promises downloaded books.

## Ownership and safety

- Reading core caches own disposable text/structure, never bookmarks. Retain an
  exact-core account/backend/source bookmark after successful sync. Its desired
  anchor, write ID, completion and observed server version are durable business
  data; clocks and highest-index ordering are not conflict authority.
- Reuse the Reading pending outbox and `/progress/resolve` + `/progress/replay`.
  Freeze an in-flight intent while newer navigation updates the bookmark. ACK
  the precise intent and advance only its dependent bookmark basis; never rewrite
  an in-flight or legacy receipt to send a newer page.
- `content_version` is anchor-bound, not a stable document token. New navigation
  compares the prior `progress_version` after exact-document checks and stages
  its newly resolved content token. Frozen receipts retain both original tokens.
- EPUB artifact changes and plain-text replacements cannot reinterpret ordinal
  anchors. Historical aliases remain owned by backend migration logic.
- Local persistence precedes HTTP. Restoration/layout is not new navigation.
  Independent mounted readers retain alternatives by write ID; a controller's
  own queued writes form one causal sequence. Accepted local writes can finish
  under their frozen identity after retirement, but retired callbacks cannot
  send HTTP.
- A late response cannot move an active reader. Entry gives sync a bounded
  opportunity, then falls back to the retained device bookmark offline. Reconcile
  independent/unknown positions to the freshly read server position automatically;
  only intentional local navigation with an unchanged server basis may overwrite
  it. Persist the result before retiring captured receipts. There is no position
  chooser. Local storage failure gets direct retry; normal sync stays quiet.
- Home and Reading prefer `content_progress` for server resume. Cursor-only legacy
  records remain a fallback; furthest-read tracking never overrides a later
  intentional backward navigation.
- Statistics-only activity uses `update_resume: false` and the indexed document
  revision. Count words/time without creating a cursor, changing its anchor, or
  rotating its comparison token. Legacy/Study activity remains compatible.
- Keep speculative live Query keys stable when local-first core loading finishes;
  changing them can discard a fast denial before its fence latches.
- Web keeps its synchronous Reading business journal. Web Locks, or a short
  IndexedDB transaction on unsupported origins, coordinate journal operations.
  Expiry fences late callbacks; confirmation-before-delete provides recovery.
  This is distinct from Comic/PDF's separate IndexedDB bookmark store.

## Acceptance contract

Cover offline navigation/restart/reconnect, retained ACKs, lost ACK followed by
newer navigation, backward navigation, sticky completion, unknown remote basis,
competing positions, exact-core changes, aliases/legacy receipts, account ABA,
cache clearing, local failures, and suppression of layout-driven writes.

Use the actual platform storage and reader, not only a shared-controller harness.
PostgreSQL conditional-write races do not qualify concurrent publication/reindex
continuity. Physical Android development-client evidence does not qualify a
packaged APK or iOS. Native choice/revision/quota and mixed legacy-receipt cases
need their own persisted-state acceptance.

## Open Web/Desktop acceptance blockers

Owner: Web Reading bootstrap/tracker and local-bookmark integration.

- Plain-text deep links are rejected by `apps/web/src/components/reading/bootstrap.ts`
  and open the EPUB list instead of the requested reader.
- Exact Electron EPUB placement still needs broader qualification. The
  layout-driven bookmark overwrite was fixed in the local candidate during
  [fresh S3/server lifecycle acceptance](2026-09-27-s3-product-storage-implementation.md#fresh-s3server-lifecycle-checkpoint--local-candidate-2026-10-03):
  a centered restore no longer saves an earlier visible sentence without
  intentional navigation. Actual Chromium/Electron retained sentence 7 through
  exit, removal and reimport; this does not complete local-first integration.
- Closing/reopening Electron can lose the position saved by a genuine wheel
  gesture despite an available SQLite content cache.
- Backend-disconnected Electron restart blocks interactive local-first resume
  even when cached text is available.

Acceptance requires the actual reader to restore the exact saved position without
layout writes, retain genuine navigation across process restart, open plain text,
and remain interactive after an admitted offline restart. The opt-in plain-text
UI test remains enabled, not skipped or marked expected-failure. Standard green
package/Desktop smoke gates do not close these failures.

## Reproduce the live-backend contract

Prepare an isolated account and the indexed corpus required by
`apps/web/e2e/reading-progress-live-backend.spec.ts`, then run:

```bash
VITE_API_TARGET=http://127.0.0.1:8000 \
LUMORALINGO_READING_LIVE_BACKEND=1 \
LUMORALINGO_WEB_E2E_PORT=5187 \
pnpm --filter @lumoralingo/web test:e2e reading-progress-live-backend.spec.ts --workers=1 --retries=0
```

The suite creates a dedicated account by default. Optional
`LUMORALINGO_READING_LIVE_SESSION` may point to an ignored test-account credentials
file for reuse; personal accounts are rejected. Keep traces/videos disabled where
credentials could be captured. Preserve raw diagnostic evidence privately rather
than publishing session files or machine-specific run logs.
