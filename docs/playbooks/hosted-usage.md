# Hosted usage limits

Hosted admission and accounting are implemented by `app/services/usage/`.
Clients use the existing business routes and present structured usage failures.
The current scope is backend metering, limits and settlement with minimal client
feedback; it does not include an allowance panel or a usage snapshot endpoint.
[The implementation plan](../plans/2026-10-30-hosted-usage-limits.md) records the
original broader scope; the client presentation contract below supersedes its
allowance-panel and capability-polling requirements.

## Operator configuration

[Usage configuration](../../config/usage/README.md) defines the tariff files,
feature inventory, billing units, workflow bounds and recovery commands. Public
files are unarmed examples. Keep live bundles and their backups in protected
operator storage; never copy them into a build context. PostgreSQL keeps the
immutable snapshots used by submitted attempts. The offline check command makes
no provider calls:

```powershell
.venv/Scripts/python.exe scripts/check_usage_config.py
.venv/Scripts/python.exe scripts/check_usage_config.py --config-dir config/usage --previous C:/path/to/previous/usage
```

For a hosted runtime, explicitly select `USAGE_ENFORCEMENT=on`, the configuration
paths, the server-owned provider account reference, the global paid-provider
switch and the intended feature switches. Existing provider settings remain
additional requirements. Each paid feature needs an exact provider binding, an
eligible tariff, valid FX, bounded work, product allowances, rate and capacity
limits, and all four USD budgets. An operator can select `fixed_estimate` for
supported text, publisher-URL transcription, Podcast Clip and Fun-ASR captions
without vendor invoice verification. This caps admission at internal prices,
not the vendor's final invoice. Omit `effective_until` on fixed estimates and
manually maintained FX rates to keep them in force until replaced. Explicit
end dates still apply; legacy `beta_estimate` captions still require one.
Reference prices and unset budgets do not authorize production traffic.
Non-text paid features start disabled. Static paths require a restart or recreate.
Versioned bundles can change in place as described below. Neither mode requires
a client-side usage preflight.

For hosted Podcast Clip, enable audio transcription and allowlist an exact
`aliyun` / `short_audio` / `fun-asr-flash-2026-06-15` binding. The separate
`podcast_clip` counter uses actions, one attempt per capture, voice capacity and
the same spending budgets. The input bounds are prepared PCM milliseconds
(`max_input_units`) and seconds (`max_duration_seconds`); `max_output_units`
counts UTF-8 transcript bytes. Do not equate the playback window with submitted
audio. Retries carry the frozen capture ID. A proven pre-dispatch refusal
releases the action but not the rate-limit start; an ambiguous provider
outcome keeps its holds. Reviewing a saved clip requires no submission.

New company-funded work also requires an active account with a verified email.
The eligibility check is implemented independently of email delivery. Account
settings and the mandatory pre-learning gate can verify the current account with
a Resend-delivered code; see
[account email configuration](environment-configuration.md#account-email-verification-resend).
When that deployment policy is enabled, unverified sessions cannot access ordinary
learning either; disabling generation or reaching an AI budget does not impose a
new restriction on an already-verified user's ordinary learning.
Sender configuration and real inbox delivery acceptance remain deployment gates;
never mark existing accounts verified as a usage rollout shortcut. Confirmation
changes eligibility only, not usage history, budgets or feature switches.

`self_hosted` preserves operator-funded installations. Desktop Local-Only and
device/browser pronunciation keep their existing runtime boundaries. Authorized
cached explanations, images, transcripts and OCR results remain readable when
new generation is unavailable.

## Versioned activation

This mode is opt-in. Provision a dedicated local directory, shared read-only by
all participating App instances, at the absolute `USAGE_BUNDLE_ROOT`. Mount the
**directory**, not the individual files. Use the same loader version everywhere.
Before enabling the mode, install a known-good initial bundle:

```text
active
versions/<revision>/provider-prices.json
versions/<revision>/usage-fx.json
versions/<revision>/usage-free-v1.json
```

`<revision>` is the full lowercase `load_configuration(directory).content_hash`
from `app.services.usage.configuration`, not the checker's abbreviated display
or a hash of file bytes. `active` contains that revision and one LF. Keep each
version immutable. Missing or invalid initial configuration blocks new paid work
without falling back to static files. Environment flags, credentials, endpoint
settings and the mount itself still require the normal runtime lifecycle.

Use the existing authenticated deployment controller from inside each managed
App. These commands are not public API routes. With exclusive lifecycle ownership
and a stable set of serving processes:

1. Verify the routed instance identities and their `usage-status` against the
   current marker. Stage a complete new directory under `versions/` by rename.
2. Prepare the revision on **every** instance. Check each reply reports the same
   prior active revision and the intended prepared revision. Do not switch on a
   missing acknowledgment, invalid tariff, expired FX or changed instance.
3. Atomically replace `active` on the same filesystem. Activate on each instance
   and verify status, marker and serving set again. An outdated worker cannot
   submit new work. There is no watcher or scheduled configuration refresh.
4. On failure restore the prior marker, activate the retained prior revision and
   verify every identity and status again. If rollback or delivery is uncertain,
   stop for operator inspection rather than retrying. Retain the old bundle and
   never reset the usage ledger during rollback.

```bash
python -m app.services.core.deployment_control usage-status --instance-id "$INSTANCE"
python -m app.services.core.deployment_control usage-prepare --instance-id "$INSTANCE" --revision "$REVISION"
python -m app.services.core.deployment_control usage-activate --instance-id "$INSTANCE" --revision "$REVISION"
```

A prepared worker may use that revision once the marker changes, before the
activation acknowledgment. The ledger checks the marker for admission, not for
settlement or cancellation. A request pinned to an older policy must not reuse
its unsubmitted holds on a new revision. A submitted attempt keeps its own
snapshot of fixed meter rates, FX and allowance windows. Settlement uses
reported quantities, not the response time or the vendor's discount calendar.
Upgrade all readers before activating open-ended FX or fixed caption prices.
A policy rollback needs a still-valid bundle; keep the compatible reader to
settle existing snapshots.

## Request and accounting contracts

Clients create an `Idempotency-Key` for each intentional generation action and
reuse it for transport retries. A replay resolves the saved operation without
another provider submission. The authenticated operation endpoints enforce
account ownership; another account cannot inspect or cancel that operation.
Cancellation releases only work proven not submitted. It does not make unknown
remote work free or imply that a vendor task stopped.

Admission atomically checks every applicable product, monetary and capacity
window before applying any hold. A multi-call workflow reserves its full bounded
envelope before the first call. Library organization checks its named policy
before reading the shelf, then reserves two category calls (including a repair)
and two assignment passes over the actual batches of up to 80 items. Pending
previews count only the pending items. Each selected route funds the whole plan
independently; a legacy single route must also cover in-place retries. Each
attempt uses the workflow input ceiling and its own requested output bound.
One preview consumes one text action on first submission, not one per batch.
Test both preview paths and the maximum plan against the projected bundle;
valid text generation alone does not establish library availability.

Renewals and retries require funded bounded attempts. Submitted attempts retain
their original account, endpoint, model, prices, FX and windows. Configuration
edits and policy rollbacks do not reset usage or rewrite those attempts.

Actual receipts settle known usage. Unknown remote outcomes retain money and
execution capacity until termination is proven. Recovery polls a durable saved
vendor job reference without resubmitting work, including after process restart
or feature disablement. A confirmed failed vendor task can release capacity
while a possible charge remains reserved. Follow the receipt procedure in the
configuration guide for independently verified final bills and corrections.
An uncertain attempt needs explicit termination and non-estimated evidence.
Resolving it never releases a sibling attempt's holds or capacity; connection
closure alone is insufficient evidence.

The authenticated operation inspection/cancellation routes retain account
ownership checks and `private, no-store` responses. There is no `GET /api/usage`:
policy/configuration versions, eligibility, counters, internal budgets and
server time stay on the backend. Structured HTTP, SSE and WebSocket errors carry
stable `usage.*` codes and only the parameters needed for that request.

A user-initiated failure receives one non-blocking notice or existing inline
feedback. Long-running tasks and interrupted live features retain their existing
status surface. Optional background work pauses further automatic requests
within its existing source/session owner after a usage denial. Hidden prefetch
stays silent. Reading WordWise reports the first denial once in a brief,
non-blocking top notice, retains successful meanings, and removes denied or
unstarted annotations without retry labels or permanent loading placeholders.
An explicit reveal can request that target again without resuming automatic work.
Automatic pronunciation and review read-aloud also pause within their mounted
owner; manual playback remains available.

Failures belong to feedback state, never explanation Markdown. Keep completed
and partial results visible, identify interrupted streams, and advance learning
stages only on successful completion. Starting a generation or regeneration that
is denied must not replace an existing usable transcript or OCR result with a
failed task. Preserve real accepted-task status and ordinary status reads. Check
structured usage codes before treating an OCR HTTP status as document access or
revision failure. Ordinary failures use no blocking acknowledgement dialogs.

Cached content remains readable; a new explicit action can reach the backend
again. Do not add capability polling, quota panels, purchasing actions or
client-side admission state.

Use a generic insufficient-allowance message unless the rejection explicitly
identifies a daily/monthly personal limit. A supplied `reset_at` is the end of
the latest relevant blocked window, using UTC calendar days, weeks or months. Present it
in the user's timezone as a quota reset, not guaranteed service recovery.
Shared/global exhaustion and submitted or uncertain remote work omit this time.
Do not direct users to an allowance page.

## Isolated process acceptance

The acceptance fixture starts real FastAPI/Uvicorn backend and fake-vendor
processes and exercises product HTTP, SSE and authenticated WebSocket routes.
PostgreSQL uses a unique `usage_process_<12 hex digits>` schema and a one-slot
backend connection pool. Vendor transport is rewritten to loopback at the
network boundary while the admitted logical endpoint remains unchanged; unknown
external destinations fail closed. Provider SDK parsing, auth, SQL accounting,
media decoding and durable recovery remain real. OCR source resolution uses a
bounded synthetic image so the fixture needs no private content library.

The checked launcher replaces the child environment and disables dotenv and
secret-file settings sources before importing the app. It does not copy operator
credentials or require an existing application account. Tokens in the artifact
folder belong only to the synthetic database fixture.

On Windows, provide an isolated PostgreSQL 17 database at
`127.0.0.1:55439/noquitlingo_usage_test`, user `postgres`. For a dedicated local test
container, the following command binds only loopback and uses synthetic trust
authentication:

```powershell
docker run --name noquitlingo-usage-test-20261030 -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=noquitlingo_usage_test -p 127.0.0.1:55439:5432 -d postgres:17-alpine
.venv/Scripts/python.exe scripts/run_usage_acceptance.py --artifacts F:/Temp/operator/usage-process-acceptance
```

Use an unused artifact directory for each run. Do not start another container
with the same name or port when one is already owned by the current acceptance
session. The runner terminates its children and drops only its exact validated
schema in `finally`. A forcibly killed runner can require cleanup of its recorded
schema; do not drop unrelated databases or schemas. Remove the dedicated
container after the acceptance session only if the session created it.

The test covers verified-account eligibility; absence of the snapshot endpoint;
text HTTP/SSE and cache replay; HTTP speech and idempotency; OCR and cache
reuse; transcription from actual decoded WAV frames; caption, conversation
and interactive-speech sockets; concurrent operation admission; pending
remote liability; recovery in a fresh
interpreter; feature disablement; account-binding mismatch; a race for the final
USD allowance; and the self-hosted path. Independent assertions verify receipt
quantities and exact costs, zero duplicate submissions, settled attempts and
released capacity. Caption acceptance waits for `session.completed`, since a
`transcript.final` segment alone does not end the provider session. Conversation
and interactive speech wait for `session.closed`; each finished session must then
release all account capacity before the next one starts. A final
`acceptance-evidence.json` is written only after all assertions pass. Per-phase
backend and upstream logs remain available on failure.

The speech checks boot fresh backends with flat `ASR_<NAME>_<FIELD>` settings
against the same account and database. The synthetic upstream checks the logical
host, credentials, request body and actual submission count. Cases include
an authenticated worker, a separate file host, two workspaces, changing only
Clip to Deepgram, revocation during dictation, and unassigned credentials.
A lost POST response must not trigger a resubmission. After a malformed
replacement and a restart, the player must still return the saved text and
times. These checks do not confirm live model access, recognition quality or
vendor billing.

## Web and Electron acceptance

Run the actual Web application and Electron main/preload/shared renderer against
the same isolated backend and fake vendor using an explicit installed Node path:

```powershell
.venv/Scripts/python.exe scripts/run_usage_acceptance.py --clients --node "D:/Program Files/nodejs/node.exe" --artifacts F:/Temp/operator/usage-client-acceptance
```

The driver uses a fresh Chromium context at 1440 × 1000 with `en-US`, a task-owned
Vite cache, and a fresh Electron profile. Vite settings files are disabled and its
working directory matches `apps/web` so PostCSS/Tailwind load the real styles.
Desktop uses the real preload with backend mode off and cloud settings; automatic
updates, tray and protocol registration are disabled for the fixture. External
browser requests are blocked. Each enabled, disabled and self-hosted phase records
`ui-evidence.json`, page errors, and account/voice screenshots for both clients.

Assertions cover account settings without an allowance panel or snapshot
requests, the enabled speech request with an idempotency header, disabled
requests receiving business-error feedback, and preserved self-hosted service
choices.
Synthetic speech bytes test response handling and Replay availability; they do
not establish audible playback quality. The driver does not exercise Android.

A process acceptance pass proves the server and provider protocol boundaries.
Actual browser, Electron and native-device UI observations must be recorded
separately with their runtime, viewport/device, screenshots and limitations,
following [visual automation verification](visual-automation-verification.md).
Unit, DOM and Jest tests do not constitute native-device evidence.
