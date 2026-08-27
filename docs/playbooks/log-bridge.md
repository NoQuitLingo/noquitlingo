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
`log.record` or `exception.unclassified` fallback event, and `%` arguments are
not rendered because they may contain learning/provider data. Exceptions retain
types, cause chains, frame locations, message fingerprints, and safe numeric
diagnostics such as HTTP status, errno, or SQLSTATE; only `ApplicationError`
messages are explicitly safe to render. Console mode follows the same exception
redaction policy.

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
- Never add credentials, raw request or response bodies, prompts, transcripts,
  sentences, or learning content. Record safe metadata such as provider/model,
  status, length, count, finish reason, and a one-way fingerprint instead.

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

`logs/unified.log` exists only to collect frontend logs during development:

- Web initializes the bridge only under `import.meta.env.DEV`.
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

## Frontend categories

| Category        | Description                     | Color  |
| --------------- | ------------------------------- | ------ |
| `user_input`    | User speech/text and STT events | Blue   |
| `agent_output`  | AI responses and TTS            | Green  |
| `function_call` | Tool/function execution         | Violet |
| `audio`         | Audio processing                | Cyan   |
| `network`       | API, WebSocket, and latency     | Yellow |
| `lifecycle`     | Connect/disconnect/init         | White  |
| `general`       | Default                         | White  |

Runtime census, event-loop lag, and cache pressure are backend stdout events.
Their field definitions and triage flow live in
`docs/playbooks/runtime-cache-diagnostics.md`.
