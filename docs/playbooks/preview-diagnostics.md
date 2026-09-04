# Preview Diagnostics

This is the single authenticated diagnostic channel for internal Preview builds. Feature modules use it to capture bounded, content-free state transitions when an agent cannot access the physical device.

## Scope and privacy boundary

- Only builds with `EXPO_PUBLIC_PREVIEW_DIAGNOSTICS=true` upload. Production/store profiles do not set this client flag.
- The backend accepts uploads only while `PREVIEW_DIAGNOSTICS_ENABLED=true`. The legacy `READING_PREVIEW_DIAGNOSTICS_ENABLED` environment name remains an input alias only for existing Self-host installations.
- Every snapshot declares a low-cardinality `module`, a hashed subject identity, and a subject type. Reading and `voice_dictation` currently share this protocol and storage.
- The client may upload app/device/viewport metadata, allowlisted request route templates, state names, timings, counters, audio frame sizes/counts, and error categories.
- It never uploads article text, titles, lookup terms, sentences, transcription text, audio bytes, request/response bodies, auth headers, tokens, secrets, stable device identifiers, or device names.
- The backend schema rejects unknown string dimensions, raw dynamic paths, and query strings.

Mobile callers use `beginPreviewDiagnostics(...)` from `apps/mobile/src/features/diagnostics/previewDiagnostics.ts`. That deep module owns hashing, sanitization, account-scoped retry, app/device context, upload timing, and persistence. Feature wrappers should only record domain state and counters.

## API

All routes require a valid access token.

- `POST /api/diagnostics/preview/sessions` stores or updates one session snapshot.
- `GET /api/diagnostics/preview/sessions?limit=20` lists the caller's sessions.
- Add `module=voice_dictation` (or another module) to filter results.
- Admins may add `all_users=true` or `user_id=<id>`.
- `GET /api/diagnostics/preview/sessions/{session_id}` returns one full snapshot. Users can read their own; admins can inspect any session.

Snapshots live under `USER_HOME/diagnostics/preview-v1`. Storage is bounded to 128 KiB per snapshot, 200 events per session, 30 sessions per user, 200 sessions globally, 14 days of retention, and 30 uploads per user per minute. The mobile client keeps at most three sanitized snapshots in account-scoped local storage for retry.

For voice triage, inspect the sequence from `permission.*` through `socket.state`, `capture.started`, and `capture.first_audio`. Missing `capture.first_audio` isolates native capture; audio without transcript events isolates the server/provider leg. No transcript content is needed for either diagnosis.

## Removal checklist

Remove the feature as one isolated slice:

1. Remove the Preview environment flag from `apps/mobile/eas.json`.
2. Remove `PREVIEW_DIAGNOSTICS_ENABLED` and its legacy alias from backend settings and the Self-host environment template.
3. Remove the generic mobile diagnostics module, its sanitizer, and feature call sites.
4. Remove the API request observer only if no other feature uses it.
5. Remove the diagnostics endpoint export, backend router include, router, schemas, service, tests, and this playbook.
6. Bump the Self-host Runtime version after removing the environment template entry.
7. Delete `USER_HOME/diagnostics/preview-v1` during an explicitly approved maintenance window if retained snapshots are no longer needed.

No database downgrade or migration is required.
