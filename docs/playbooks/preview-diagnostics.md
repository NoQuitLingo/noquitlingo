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

Android Preview records `live_assistant` for both the floating Assistant and Lab,
across models. A snapshot starts at `session.ready`. `audio.window` aggregates
roughly four seconds of native mic timestamps, JS delivery, local discards,
WebSocket send/receive, playback queue and native position/buffering updates.
Compare the windows with the backend's GPT-Live `assistant.live.activity` by
elapsed time; device and server wall clocks can differ. A successful `send`
means queued locally, not delivered. When the Android socket does not expose
`tx_buffer_bytes`, `tx_wire_bytes` counts mic payload bytes queued before
WebSocket framing. Compare with backend `mic_wire_bytes`, not the expanded
PCM count. Positive native position is not proof of audible playback. On Android continuous PCM, look for `max_queue_ms` and
`lead_ms` instead of WAV counts. Compare `played_ms` (native playback-head
advance, including queued pauses) with `dropped_voice_ms` (overflow trimming
of nonzero packets). Idle zeros need not play. `buffering_ms` includes the
intentional startup lead; `underruns` is Android's counter delta and can
include normal drains. Compare it with `ends`, progress gaps and reported
speech breaks, not just `queue_resets`. A bounded `audio.route` event
distinguishes a Bluetooth call device being available, being the selected
output, and actually supplying the microphone. An absent input reading is
unknown. The initial `socket.ready` records `preparation_held` when the call
has obtained a hold on automatic network preparation. Check overlapping HTTP
requests separately: already-started batches and foreground actions can finish.
No media, captions, wire IDs, device names or addresses belong in the events. Snapshot upload is
deferred until hang-up or background so it does not compete with call audio;
keep the Preview app online briefly after hang-up.

Android Preview records up to 16 `camera.state` events per call. The fixed
`phase` distinguishes the native and photo paths, clock fallback, initial
photo retry, fitting, capture/thumbnail/send failures and receipt timeout.
On Android GPT-Live, `network_hold` and `network_resumed` mark a camera
request blocked or allowed again by the incoming audio clock. `frame_reduced`
means the sample was downsized, not necessarily sent or received.
`first_accepted` means the first upload was acknowledged, not that the model
understood the image. Do not record images, paths, frame IDs or error strings.

Cache-backed Mobile queries have a Preview-only, read-only observer at the root
lifetime. A failure starts a `client_read_cache` snapshot with at most 16 preceding
query/invalidations states, fixed error categories, domain names and numeric query
sequence IDs. Recovery, query removal and scope changes close the snapshot; at
most three failure snapshots start per scope lifetime. Neither query keys nor
source/account identities, payloads or exception messages enter these events.
This observer does not retry requests, clear caches or change Query options.
Query metadata explicitly distinguishes single cache results, infinite cache
pages and live results. Cache recovery requires a retained result with no failed
pages, not merely Query `success` or an empty page list. Live-query recovery uses
successful, idle Query state with data other than `undefined` (`null` is valid),
without inspecting live payload fields. Hook-local denial/expiry state is outside
this observer; query recovery and invalidation events do not assert that a screen
is ready.
For obsolete reads, `trigger` admits only fixed failure stages (`cancelled`,
`runtime-fence`, `storage-fence`, `page-publish`); unclassified values become
`UNKNOWN`. These identify the failing boundary, not a unique cause or an HTTP
status. No arbitrary error properties or messages are uploaded.

Library's local-first reads have a separate failure-only `library_local_data`
observer. It keeps bounded in-memory context for local query readiness, refresh
status, and slow/failed native business-database operations. A committed, focused
Books error banner starts an upload; recovery, blur, account change, teardown, or
15 seconds ends it. At most three captures start per account/root lifetime. Reads
and refreshes are never retried by diagnostics. Query keys, resource/account IDs,
SQL, payloads and native exception messages are not uploaded. `storage-not-started`
means native work was not admitted; use its elapsed time and queued/running counts
to distinguish a queue wait from immediate rejection rather than assuming timeout.
Detailed Preview native observations also separate queue wait from admitted
execution and statement-await time. Slow/failed operations carry a fixed work
kind, statement count, largest result row count, payload character count, and the
slowest statement's fixed category/domain. A never-started read snapshots its
currently running blocker as `local.blocker`, including any in-flight statement.
`source_type` identifies native work kind; `trigger` is the current statement tag
and `outcome` the slowest tag. Tags are allowlisted categories, never SQL or bound
values. Statement-await time includes JS delivery/scheduling; it is not a native
SQLite engine CPU measurement. These observations do not change admission,
deadlines, transaction ownership, or recovery. This observer complements, not
replaces, the older cache-envelope observer.

The Preview root also runs one synthetic `client_cache_storage` contract probe
after an account cache scope is admitted. It opens only an independent OP-SQLite
connection with `location: ':memory:'` through `mobileSqliteDriver.ts`, never an
application cache database or OP's default on-disk location. It measures the
legacy leading-NUL binding collision and exercises the
current adapter's domain/account isolation and obsolete-writer rejection. Events
contain only fixed booleans, counters and outcomes, without SQL, keys or payloads.
The observer ends after 15 seconds or on scope change/unmount; late native work
cannot publish another result and closes its owned connection when it settles.
This probe neither changes real cache state nor blocks application startup.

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
