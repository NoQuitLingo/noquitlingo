# Reading Preview Diagnostics

This is a temporary, authenticated diagnostic channel for internal Preview APKs. It exists so Reading startup, restore, rendering, and request problems can be inspected without screenshots or device access.

## Scope and privacy boundary

- Only builds with `EXPO_PUBLIC_READING_PREVIEW_DIAGNOSTICS=true` upload.
- Production/store profiles do not set that flag.
- The backend accepts uploads only while `READING_PREVIEW_DIAGNOSTICS_ENABLED=true`; keep the window bounded and turn it off after acceptance.
- The client uploads hashed source identity, app/device/viewport metadata, allowlisted request route templates, timings, counters, restore phases, and content-free renderer layout deltas. Home-to-Reading opens also include approximate JS-runtime-to-navigation and navigation-to-session timings, without route parameters or source identifiers.
- Collocation bootstrap is finalized ON for eligible normal EPUB Reading. The Preview panel observes this policy but no longer offers an OFF switch; Reading Review remains outside this bootstrap phase.
- It never uploads article text, titles, lookup terms, sentences, request/response bodies, auth headers, tokens, device identifiers, or device names.
- The backend schema rejects unknown string dimensions and paths containing query strings.

## API

All routes require a valid access token.

- `POST /api/diagnostics/reading-preview/sessions` stores or updates one session snapshot.
- `GET /api/diagnostics/reading-preview/sessions?limit=20` lists the caller's sessions.
- Admins may add `all_users=true` or `user_id=<id>`.
- `GET /api/diagnostics/reading-preview/sessions/{session_id}` returns one full snapshot. Users can read their own; admins can inspect any session.

Snapshots live under `USER_HOME/diagnostics/reading-preview-v1`. Storage is bounded to 128 KiB per snapshot, 200 events per session, 30 sessions per user, 200 sessions globally, 14 days of retention, and 30 uploads per user per minute. The mobile client keeps at most three sanitized snapshots in account-scoped local storage for retry.

## Removal checklist

Remove the feature as one isolated slice:

1. Remove the Preview environment flag from `apps/mobile/eas.json`.
2. Remove `READING_PREVIEW_DIAGNOSTICS_ENABLED` from backend settings and the Self-host environment template.
3. Remove `apps/mobile/src/features/reading/previewDiagnostics.ts`, its sanitizer, and their Reading/platform initialization call sites.
4. Remove the API observer only if no other feature has adopted it.
5. Remove the diagnostics endpoint export, backend router include, router, schemas, service, tests, and this playbook.
6. Bump the Self-host Runtime version after removing the environment template entry.
7. Delete `USER_HOME/diagnostics/reading-preview-v1` during an explicitly approved maintenance window if retained snapshots are no longer needed.

No database downgrade or migration is required.
