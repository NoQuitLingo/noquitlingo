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

## Optional backend-only Sentry errors

`app/services/core/backend_sentry.py` is a separate, stricter external boundary.
It never forwards stdout/log-bridge records. Exception messages, arguments, notes,
SQL/provider details, source lines, locals, request/response bodies, headers,
cookies, URLs, IPs, content, audio and activity breadcrumbs are excluded. Reports
contain bounded exception types and repository-relative code locations, release,
environment, route templates, HTTP method and generated request IDs only.

The isolated SDK client has no default/automatic integrations or global scope.
Logging, tracing, profiling, metrics, sessions, trace propagation, attachments and
SDK client reports are off. `before_send` rebuilds the allowed payload rather than
trying to redact arbitrary SDK fields. The final transport rejects every non-error
item (including mixed envelopes); metrics/log callbacks discard before batching.
SDK 2.73 ignores `enable_metrics=False`, so that option is not a privacy gate.
`report_exception` at ERROR or higher and
an ASGI exception boundary share deduplication; expected HTTP 4xx, validation,
client disconnects and cancellation are not error events. Explicitly expected
`ApplicationError` outcomes (such as a disabled capability returning 503) stay
local; unexpected failures with the same HTTP status remain reportable. Bare
logging calls are not automatically uploaded. Owned background task exits and
unexpected cache-maintenance failures use the same reporting boundary; local
content-bearing diagnostic formatting is unchanged.

Reporting defaults off. To opt in on an ordinary development or hosted backend,
set backend-only `SENTRY_ENABLED=true`, an explicit HTTPS `SENTRY_DSN`,
`SENTRY_ENVIRONMENT=development|staging|production`, and exact `SENTRY_RELEASE`.
In self-host deployments, leave `SENTRY_RELEASE` blank to use the immutable
`RELEASE_VERSION` supplied by the active Compose Release, including after rollback;
this prevents an operator-maintained label from silently remaining on an old build.
The environment currently named `prd` is **staging**; no hostname/DEBUG inference
or infrastructure rename is performed. Use `production` only for the future real
production deployment. Self-host operators must explicitly configure their own
destination; no company DSN is shipped in source or images. Invalid/incomplete
configuration disables reporting without taking down the product.

An optional dedicated `SENTRY_PSEUDONYM_KEY` (at least 32 bytes) derives a stable
HMAC account code after successful authentication, scoped by environment and
canonical Sentry host/port/project path. Release changes and DSN key rotation do
not change that scope. No key means no account field.
Do not reuse the authentication secret or a future PostHog identity/key. The Sentry
purpose domain is independent of analytics; no user activity timeline is attached.

Any local database/profile marker, frozen executable, or
`LUMORALINGO_EMBEDDED_BACKEND=true` forces reporting off even with hosted settings.
The desktop sidecar writes that marker before importing the app. This is not a
client diagnostics SDK or a new app consent popup.

Focused offline checks use the real SDK with an in-memory transport, including the
serialized envelope; they never contact Sentry. Root pytest configuration clears
inherited reporting settings. In an existing developer environment, use
`uv sync --locked --inexact` to preserve optional installed tools, and
`uv run --no-sync pytest tests/test_backend_sentry.py tests/integration/test_backend_sentry_http.py tests/test_observability.py tests/integration/test_observability_http.py tests/test_desktop_sidecar_entrypoints.py -m "not external and not manual"`.

Live staging event ingestion, release labels and symbol/code usefulness require a
separately approved configuration/deployment and controlled test. There is no
public debug-error endpoint or automatic startup test event. Missing configuration
is not proof of working monitoring; transport/quota failures remain local failures
and must not be represented as zero backend errors in a future digest.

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

## Local mobile WordWise tracing

Set `EXPO_PUBLIC_WORDWISE_TRACE=true` when starting Metro or bundling an isolated
Android test build. The flag is off by default; an already-installed bundled
APK cannot pick it up from a Metro restart. Do not enable it in a distributed
release.

After capturing the reading position, reproduce with Quick Highlight on: tap
one word or phrase and wait for the hint or request timeout before the next tap.
On the test device, capture only the diagnostic tag, not the full logcat:

```bash
adb -s <serial> logcat -v threadtime -s ReactNativeJS:I | grep --line-buffered -F '[LumoraWordWise]'
```

Use `attempt` to join events for the tap. `lookup-confirmed` means the separate
lookup write returned a receipt. `waiting-for-*` explains why a hint request
has not started; `request-start` means the request was handed to the API client,
not that the server received it. `response-ready`, `response-unavailable`,
`response-item-error` and `response-invalid` describe the clicked item, not the
whole batch. For a ready response, `native-*` events separate known-word
filtering, span matching, token and gloss measurement, and label layout.
`native-label-layout` confirms a positive native frame, not visible pixels;
check the screen for clipping or overlap. `cached-ready` can reuse an existing
label without a new layout event.

`src/features/diagnostics/wordWiseTrace.ts` tracks placement for the latest tap
and emits at most 256 allowlisted local records per process, with the first
occurrence of each stage per tap. The records contain no book text, glosses,
account/lookup IDs, URLs, or credentials and are never uploaded. Normal app
errors continue to use `reportMobileActionFailure`.

## Frontend categories

| Category    | Description                                       | Color |
| ----------- | ------------------------------------------------- | ----- |
| `lifecycle` | Bridge initialization and bounded runtime defects | White |
| `general`   | Structured client action failures                 | White |

Use the diagnostic `operation`, `category`, `status`, and stable `code` fields to filter action failures. Never add a category that requires forwarding learning content or transport payloads.

Runtime census, event-loop lag, and cache pressure are backend stdout events.
Their field definitions and triage flow live in
`docs/playbooks/runtime-cache-diagnostics.md`.

## Private fleet health (not product analytics)

`app/services/core/operations_health.py` owns low-cardinality, unsampled SQL
minute counters for login and six-digit verification sends/redemption. It never
stores identity, content, request data, exception text or a user activity history.
Expected credential/code rejection, throttling and dedicated synthetics do not
enter failure-rate denominators. HTTP ownership includes account-dependency and
response failures without double-counting service observations. Initial signup
mail is counted even when registration preserves the account on failure;
already-verified no-ops do not count as attempts. Siteverify infrastructure failures
remain unexpected internally even when public anti-enumeration/backoff returns 429.

`GET /api/operations/health` requires a separate `X-Lumora-Operations-Key`, not an
ordinary user token, and is private/no-store. The key must have at least 32 characters;
`OPERATIONS_EXPECTED_PRODUCERS` must explicitly match every deployed web process.
Both are disabled by default. Activation requires hosted PostgreSQL; SQLite is
not an operational exporter because native connection initialization cannot
reliably cancel within this caller budget. Local-Only/profile/embedded/frozen
backends force export off even with inherited credentials. Apply the additive operations
migration before enabling it. The template belongs to runtime 2.1.14 or later.

Every process publishes a bounded 20-second heartbeat. Missing/stale/unexpected
producer counts, clock gaps, lost writes and warm-up make `complete=false`; missing
data is never a valid zero-failure rate. Closed five-minute windows have a
one-minute settling lag so fresh producers can publish lost-write markers. A
producer also attests a settled prefix that cannot advance past pending counter
writes, including driver cancellation cleanup. Initial coverage therefore needs
at least six minutes, with minute-boundary alignment.
The expected producer count is an operator assertion: update it with topology,
keep all replicas on the instrumented version/configuration, and never claim that
one process can discover an unconfigured replica elsewhere. Metrics writes are
bounded and cannot turn a successful login into a failed one. Counter SQL has a
250 ms deadline and a 300 ms caller wait; slow driver cancellation stays owned
within a four-job cap rather than holding the request. Coverage becomes unknown
on loss or overload. These jobs run without inherited request/identity contexts
and stop before application resource teardown. Existing auth SQL still closes
before bcrypt or provider I/O; observations write after business scopes unwind. There is no per-user event queue or sampled trace
count used as a denominator.

The top-level `release` identifies the responding process, not the counted
population. The additive `release_evidence` v1 block separates the active producer
releases from per-release login/send/redemption counts for the same settled
window. It is bounded to 16 releases; overflow, unknown releases or incomplete
coverage make that evidence incomplete without truncating the legacy fleet
totals. Quiet windows can have an empty per-release list and still be complete.
Consumers must reject mixed-release/gapped evidence for release comparisons and
must not sum overlapping five-minute snapshots into a denominator.

Set `OPERATIONS_ENVIRONMENT=development|staging|production` explicitly and use a
separate database for each deployment environment; this is an operator assertion,
not inference from a hostname, DEBUG, Sentry configuration or individual requests.
Missing/invalid environment labels leave release evidence incomplete. This
setting does not enable monitoring by itself.

Set `OPERATIONS_SYNTHETIC_USER_ID` and `OPERATIONS_SYNTHETIC_EMAIL` only for the
owned monitoring account; these are comparison inputs, not persisted metric
labels. The monitoring Worker exercises ordinary auth/admission and preprocessed
fixtures. Never globally bypass auth or infer synthetics from an email pattern.
Counts survive process restarts; a new producer warms up conservatively. Retention
targets seven days with bounded hourly pruning. Resend acceptance is not inbox
delivery. Current-stage email coverage is real send/unexpected-redemption error
monitoring plus a manual real-email check before staging sign-off and after
relevant auth/email changes. The owner deferred the automated inbox canary on
2026-11-06: no special account-reset endpoint, CAPTCHA exception or automated
inbox access belongs to this stage. Delivery/bounce signals require separate
provider support. No mail queue is asserted for the current direct-send implementation.

### LLM operational health

The same exporter now includes an additive `llm` v1 block for ordinary shared
Chat Completions calls (not explicit DashScope/native/live voice). Apply migration
`c862e9a3bd15` before starting the candidate. Each producer attests
`llm_version=1`; older producers retain zero, so a mixed fleet can keep valid
auth counters while `llm.complete=false`.

Final `requests = successes + failures` count one completed generation, including
stream exhaustion/validation. Provider `primary` / `fallback` attempts are separate:
a recovered primary failure is a successful final request. Admission-blocked and
cancelled calls have separate counters and are excluded from success-rate
denominators. If a real provider attempt failed before a later admission denial,
the final generation remains a failure. `fallback_requests` counts eligible
generations routed to the alternate; `fallback_successes` counts those recovered.
These are completion-minute counters, not arrival-rate or token throughput.
They describe the shared generation-call contract; later domain parsing or an
entire multi-call business workflow is not represented as one LLM request.

`latency_buckets` and `first_token_buckets` are disjoint eight-element histograms:
upper bounds 250, 1000, 3000, 10000, 30000, 60000, 120000 ms, then overflow.
Completion samples cover successful final calls; first-token samples cover
successful streams. Merge counts, never per-process percentiles. Dedicated
synthetic identities are excluded, including generation routes and owned jobs.

One bounded SQL batch records the attempt/final/histogram facts after each call.
Lost writes share the existing explicit coverage-gap machinery; no sampled logs
or error reports serve as denominators. The LLM router emits content-free
`llm.attempt.finished`, `llm.request.finished`, `llm.fallback.activated`,
`llm.circuit.opened` and `llm.circuit.recovered` events through `log_event`.
The emission seam can later feed an event/outbox consumer; no broker, paid
synthetic probe or automatic alert delivery is introduced.
