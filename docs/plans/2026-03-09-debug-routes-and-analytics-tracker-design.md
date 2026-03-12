# Debug Routes and Analytics Tracker Design

## Goal

Add a dedicated web debug area under `/debug/*`, move existing web debug pages into that namespace, and introduce a frontend analytics tracker debug page for development troubleshooting.

## Scope

In scope:

- add a `/debug` route group for web debug tools
- move existing review schedule and memory curve debug pages under `/debug/*`
- keep old debug URLs as redirects for compatibility
- add a new analytics tracker debug page for frontend queue and flush inspection
- make debug entry points visible in development only

Out of scope:

- backend-only debug APIs that do not have web routes today
- production admin tooling or auth role changes
- deep persistence of tracker debug history across reloads

## Existing Debug Pages

- `ReviewDebug` currently lives at `/performance/debug`
- `MemoryCurveDebug` currently lives at `/performance/memory-debug`

These should become:

- `/debug/review-schedule`
- `/debug/memory-curve`

Legacy paths should remain as redirects so existing bookmarks and buttons do not break during transition.

## Routing Model

- `/debug` should act as a lightweight index page listing available debug tools
- `/debug/review-schedule` renders the existing review schedule debug page
- `/debug/memory-curve` renders the existing memory curve debug page
- `/debug/analytics-tracker` renders the new frontend analytics tracker debug page

Development-only discoverability:

- debug entry links should be shown only when `import.meta.env.DEV` is true
- routes themselves should remain registered so direct navigation still works when needed

## Analytics Tracker Debug Page

The new page should expose live frontend tracker state for debugging, not backend analytics summaries.

Recommended contents:

- tracker status card: initialized, queue length, in-flight flush state
- recent queue items preview
- recent flush attempts with timestamp, size, transport type, and success/failure
- quick actions: send sample event, flush now, clear debug state

This page is for developer diagnostics, so raw structured payload display is acceptable.

## Tracker Instrumentation

The tracker currently stores queue state inside module-local variables only. To support the debug page, add a lightweight debug state layer that:

- mirrors queue snapshots and flush events into a dev-friendly in-memory state object
- exposes `subscribe()` and `getSnapshot()` helpers for the debug page
- does not change the actual batching contract or payload schema

Keep this instrumentation minimal and safe:

- no changes to analytics API contract
- no dependency on React inside the tracker module
- acceptable to be active in all builds, but only surfaced through `/debug` UI in dev

## Verification

- add focused tests for tracker debug state helpers and routing redirects where practical
- run web typecheck and targeted vitest coverage for tracker/debug-route changes
