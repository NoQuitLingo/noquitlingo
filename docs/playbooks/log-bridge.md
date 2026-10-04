---
name: Log Bridge
description: Use when debugging frontend-backend interactions, tracing failures by request ID, or inspecting development frontend logs.
---

# Backend Observability And Development Log Bridge

Backend observability and the frontend log bridge are deliberately separate.

## Production backend logs

The backend writes to stdout through `app/services/core/observability.py`.
Self-host production sets `LOG_FORMAT=json`; each record includes a timestamp,
level, logger, event, source location, and—inside an HTTP request—the request ID,
method, and path. The response exposes the same identifier in `X-Request-ID` and
in structured error bodies.

Uvicorn records are routed through the same formatter. Legacy logger calls get a
`log.record` or `exception.unclassified` fallback event and render their normal
`%` arguments. Exceptions retain their messages, standard chained traceback,
message fingerprints, and numeric diagnostics such as HTTP status, errno, or
SQLSTATE. Console and JSON modes apply the same credential redaction.

Use stable event names and structured diagnostic fields:

- Call `log_event(...)` for state transitions and expected operational events.
- Call `report_exception(...)` for caught failures so the traceback and chained
  cause survive, especially when the request continues or work runs in the
  background.
- Warning/error records emitted while an exception is actively being handled
  automatically capture its traceback. Prefer `report_exception(...)` when you
  also need a stable event name or safe diagnostic fields.
- Raise `ApplicationError` for expected API failures that need a stable error
  code and a safe client message. Chain it with `raise ... from exc`.
- Credentials are always redacted when their field or assignment uses a
  recognized key such as `api_key`, `token`, `password`, `Authorization`,
  `cookie`, `secret`, or `credential`; Bearer values and credentials embedded in
  URLs are also redacted.
- Operational values and exception messages remain visible. Avoid logging large
  request/response bodies, binary/audio payloads, or repeated content when a
  provider/model/status/length/count/fingerprint is sufficient.

Startup database readiness/schema failures are a narrow privacy exception:
they are expected degraded-state events emitted with `log_event`, a sanitized
database target and exception type, without implicit traceback capture. SQLite
filenames and driver messages must not escape through these startup diagnostics.

Managed image generation and member-byte reads also use finite failure facts via
`storage_diagnostics.py` and `log_event`: operation phase, bounded exception-type
chain, known storage code and numeric OS/SQL diagnostics. Provider messages,
SQL parameters, object locations and learning content are intentionally omitted.
Existing request IDs correlate these records; no additional tracing service or
persistent diagnostic store is needed. Generation and abandonment failures are
separate events so cleanup cannot erase the primary failure evidence.

Self-host Compose rotates stdout independently for every container. Defaults are
`20m` times 10 files per service and can be changed with
`CONTAINER_LOG_MAX_SIZE` and `CONTAINER_LOG_MAX_FILES`.

`GET /api/verify/health` also exposes a bounded, memory-only summary of recent
backend warnings/errors. It is a health signal, not a second log store: entries
contain only event/logger/request-ID/exception-type metadata, while traceback
details remain on stdout.

Trace one production request:

```bash
lumora compose logs --since 30m app | grep '<request-id>'
```

Search by stable event or error code when the request ID is not yet known:

```bash
lumora compose logs --since 30m app | grep 'COLLOCATION_PROVIDER_OUTPUT_INVALID'
```

## Development frontend bridge

`logs/unified.log` exists only to collect bounded frontend diagnostics during development:

- Web initializes the bridge only under `import.meta.env.DEV`.
- The bridge forwards structured `client.action_failure` records and bounded lifecycle defects only. Arbitrary console text is not persisted.
- Frontend bridge records never include exception messages, stack traces, URLs, paths, request bodies, transcripts, provider payloads, or function arguments/results.
- Electron development uses the same bounded payload when writing renderer diagnostics to local desktop logs.
- The backend registers `POST /api/logs` only when `DEBUG=true`.
- `app/services/core/log_collector.py` accepts frontend entries only.
- The file is cleared when a development backend session starts.
- Never commit `logs/unified.log`.

With `DEBUG=false`, the route is absent, the collector performs no filesystem
write, and Self-host does not mount `/app/logs`. Backend Python logs are never
copied into `unified.log` in any environment.

Read recent development frontend entries:

```powershell
Get-Content logs/unified.log -Tail 50
```

## Local mobile startup benchmark

`src/features/diagnostics/startupTimeline.ts` is a narrowly allowed local console
sink for builds explicitly setting `EXPO_PUBLIC_STARTUP_TIMELINE=true`. It emits
at most 64 fixed phase/numeric timing records, with no content or identifiers,
network uploads, database, or log-bridge integration. It must stay dependency-free
to observe application JS entry before bootstrap imports. Its tests enforce opt-in,
allowlisting and bounds; the operational console guard permits only this file, not
the diagnostics directory. Ordinary operational failures still use
`reportMobileActionFailure`. See [startup attribution](application-performance-benchmarking.md#local-android-startup-attribution).

## Frontend categories

| Category    | Description                                       | Color |
| ----------- | ------------------------------------------------- | ----- |
| `lifecycle` | Bridge initialization and bounded runtime defects | White |
| `general`   | Structured client action failures                 | White |

Use the diagnostic `operation`, `category`, `status`, and stable `code` fields to filter action failures. Never add a category that requires forwarding learning content or transport payloads.

Runtime census, event-loop lag, and cache pressure are backend stdout events.
Their field definitions and triage flow live in
`docs/playbooks/runtime-cache-diagnostics.md`.
