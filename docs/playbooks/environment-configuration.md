---
name: Environment Configuration
description: Use when setting up local environment variables, bootstrapping a new development environment, or checking which root .env values are required for core app features.
---

# Environment Configuration

Create a `.env` file in the project root. Use `.env.example` for the full option set.

## Minimum Local Setup

```env
# Optional text AI: one OpenAI-compatible endpoint (DeepSeek example)
LLM_PRIMARY_BASE_URL=https://api.deepseek.com/v1
LLM_PRIMARY_API_KEY='your_key'
LLM_PRIMARY_MODEL=deepseek-v4-flash
LLM_PRIMARY_PROVIDER=deepseek

# Required for Gemini Voice Practice
GEMINI_API_KEY=your_key

# Database
DATABASE_URL=postgresql+asyncpg://postgres:postgres@localhost:5432/noquitlingo_practice

# Authentication (Generate with: openssl rand -hex 32)
SECRET_KEY=your-32-byte-hex-secret-key
ALLOW_REGISTRATION=true
```

## Notes

- Keep runtime app settings in the project root `.env`.
- Self-host operators start from `deploy/self-host/.env.example`; the installed
  user-owned configuration lives at `/opt/noquitlingo/shared/.env`.
- For dictionary remote mode in local development, also verify the dictionary runtime env described in `docs/playbooks/dictionary-runtime.md`.

## Optional Backend Error Reporting

Backend-only Sentry is **off by default**, including in the self-host template.
Explicit opt-in requires `SENTRY_ENABLED=true`, a private backend `SENTRY_DSN`
(HTTPS), `SENTRY_ENVIRONMENT=development|staging|production`, and exact
`SENTRY_RELEASE`. Choose the label for the service being monitored. Hostnames,
deployment aliases and debug settings do not determine the environment.
An optional separate `SENTRY_PSEUDONYM_KEY` (at least 32 bytes) enables Sentry-only
account codes; do not reuse an auth or analytics secret. Local-Only and embedded
backends remain hard-off regardless of these values. Do not expose these settings
through client build variables or public config endpoints.

See [Log Bridge — optional backend-only Sentry errors](log-bridge.md#optional-backend-only-sentry-errors)
for the payload allowlist, disabled SDK features, local checks and separately
approved live verification. Ordinary logs still use the existing local policy.

## Google and Apple sign-in

See [Google and Apple sign-in](provider-sign-in.md) for backend variables, provider-console callback URLs, native build requirements, and the staging checklist. Both providers are off by default.

## Chrome extension pairing

For self-hosted installations, copy the ID from your browser’s extensions page.
Replace the example below with that exact ID (32 lowercase letters, `a`–`p`).
The default `{}` disables pairing. Use the exact client ID shown by the
installed extension. A fresh NoQuitLingo build uses `noquitlingo-extension`.
Pairing, refresh and revocation require the same registered client ID;
a session issued to another client cannot be reused.

```dotenv
AUTH_EXTENSION_PAIRING_CLIENTS='{"noquitlingo-extension":["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]}'
```

Use the same server in the extension and the mobile app. On your phone, open
**Settings → Account → Connected extensions → Connect extension**. Scan the
QR code or enter the eight letters within two minutes. Check that the codes
match before approving. Confirm the email in the extension to start syncing.

Only confirmed connections appear in **Connected extensions**. Revoke access
there without signing out of the app. Removing an extension ID from the list
also blocks its existing sessions.

## Public Signup Bot Protection

Enable Turnstile on the hosted service with backend-owned configuration:

```dotenv
AUTH_TURNSTILE_REQUIRED=true
TURNSTILE_SITE_KEY='your-public-site-key'
TURNSTILE_SECRET_KEY='your-private-widget-secret'
TURNSTILE_ALLOWED_HOSTNAMES='["app.noquitlingo.com"]'
AUTH_CHALLENGE_PAGE_URL='https://app.noquitlingo.com/auth/bot-check'
```

Use the actual hostnames configured on that environment's existing widget. Keep
the secret backend-only; do not compile it into Web, Mobile, or Desktop.
`GET /api/auth/registration-status` publishes only the public requirements.
`ALLOW_REGISTRATION=false` closes public signup. Only the separate, explicit
[invite-only signup](user-administration.md#invite-only-signup) policy
can enable invited signup with that setting off. Missing or unsafe required
configuration closes email signup without blocking existing accounts' login.
With `DEBUG=false`, local hostnames and Cloudflare dummy keys cannot enable
signup. Self-host may explicitly leave `AUTH_TURNSTILE_REQUIRED=false`;
Desktop Local-Only does not use public signup.

Web and Mobile load the configured HTTPS challenge document; the shared Web UI
also serves Desktop online signup. The standalone `/auth/bot-check` route must
be served by the matching Web release, without an authenticated-route redirect
or native-PDF/account bootstrap. Gateway permits framing only this public,
credential-free document, with `no-store` and `no-referrer`; ordinary pages retain
`SAMEORIGIN`. Preserve this exception if adding edge security headers.
Only public widget configuration enters its URL fragment, never passwords.
The bridge is scoped to the intended document and current challenge instance.
Android origin-only message URLs are accepted with the current instance ID;
this does not relax the full-document navigation guard.
A new widget document replaces the previous one after every completed signup
attempt or explicit retry; expired proofs are discarded. Server changes retire
pending challenge state. Registration-status failures are not permission to
register.

The existing FastAPI registration handler calls Cloudflare Siteverify with a
10-second timeout before account creation, requiring literal success, the
`registration` action, and an allowed hostname. Tokens are single-use; there is
no automatic replay or provider-failure bypass. This is bot protection only:
email verification and email delivery are separate features.

Keep signup closed while deploying the backend and compatible Web/Mobile
clients. Qualify real-token success followed by replay rejection before opening
it. Production must not allow `localhost`/`127.0.0.1` or dummy keys. Preserve
the widget's existing pre-clearance setting. For installed Self-host, edit
`/opt/noquitlingo/shared/.env` and recreate App using the reload command below;
a container restart alone does not reload configuration.

Focused checks:

```bash
uv run pytest tests/test_registration_challenge.py tests/test_core_auth_router.py tests/integration/test_auth_api_flow.py -m "not external and not manual"
pnpm --filter @noquitlingo/api test src/auth.registration.test.ts
pnpm --filter @noquitlingo/web test:ui src/main.bootstrap.behavior.test.tsx src/views/auth/RegistrationChallenge.behavior.test.tsx src/views/auth/TurnstileChallengePage.behavior.test.tsx
pnpm --filter @noquitlingo/mobile test:jest --runTestsByPath src/components/auth/RegistrationChallenge.jest.test.tsx
```

## Optional business policies

With `POLICY_PLUGIN_PATH` and `POLICY_REQUIRED_OPERATIONS` unset, registration
uses the built-in signup checks and Wordbook imports use the configured public
limits (`WORD_BOOK_MAX_BOOKS_PER_USER`, `WORD_BOOK_MAX_ENTRIES_PER_BOOK`,
`WORD_BOOK_MAX_ENTRIES_PER_USER`). Content uploads retain the existing server
limits without a monthly cap. No plugin or external policy service is required.

`POLICY_PLUGIN_PATH` must name an absolute, trusted Python file. Mount its
operator-owned directory read-only in **every** serving slot; do not put code,
rules or secrets in the application tree. The file executes with backend
privileges, not in a sandbox. Workers open it once at startup.

The [typed contract](../../app/services/policy/contract.py) requires `API_VERSION = 2`:
`open_policy()` is an async context manager yielding `Policies`. Each override is
optional. A registration `admit` decision runs inside the pending account
transaction, with the resolved peer, signup method, provider, invite use and
normalized email domain. Never commit or roll back in the plugin. Wordbook
`limits` is synchronous and returns `WordbookLimits` for the authenticated actor
and learning language. The service still locks, counts and deduplicates; file
and entry-size safeguards are not allowances.

The optional `uploads` operation resolves synchronous
`upload_limits(*, actor_id, content_kind)` from local policy state. Return
`UploadLimits(max_per_month=..., max_bytes=...)`: omit either restriction with
`None`, use zero monthly slots to disable new intake, and express positive
sizes in bytes. The [upload service](content-upload.md#configuration) owns
admission, duplicate handling, recovery and successful-inclusion accounting.

A missing override keeps its public default. A broken override fails its operation
with 503; a configured file that cannot load blocks protected writes, not
returning sign-ins or existing library reads. For managed workers, list mandatory
overrides in `POLICY_REQUIRED_OPERATIONS` (comma-separated `registration`,
`wordbook`, `uploads`). Unknown,
missing or invalid required overrides prevent startup. Keep storage setup
and access grants separate from worker startup and public Alembic revisions.

## Account Email Verification (Resend)

When enabled, email verification is mandatory before onboarding or any learning.
New and existing unverified accounts receive verification-only sessions: profile
inspection, email verification, credential renewal, password change and account
deletion remain available, but HTTP learning, protected assets and WebSockets are
blocked. Configure working mail before enabling this policy for existing users;
never bulk-verify accounts to bypass it. Hosted company-funded AI independently
continues to require the durable `users.is_verified` flag.

```dotenv
AUTH_EMAIL_VERIFICATION_ENABLED=true
RESEND_API_KEY='your-domain-restricted-sending-key'
AUTH_EMAIL_FROM='NoQuitLingo <no-reply@auth.noquitlingo.com>'
AUTH_EMAIL_IP_SENDS_PER_HOUR=30
AUTH_EMAIL_GLOBAL_SENDS_PER_HOUR=1000
```

Keep these settings backend-only. The sender's exact domain must be verified
in Resend; a CLI login does not configure the App. Use a Sending-access key
restricted to the auth domain, and disable open/click tracking there. The
`updates` domain is independent and is not required. Local-Only and self-host
installations need no mail credentials and leave the feature disabled by default.
A non-default production `SECRET_KEY` is required for keyed challenge digests.

Protected email/password signup creates the account only after the required bot
check, then sends its initial code once. Delivery failure does not undo committed
creation or invite an automatic signup replay. Login can establish a restricted
session to finish verification; already-verified logins never send another code.
Missing required mail configuration closes new signup without blocking existing
accounts' verification/recovery operations.

Web/Desktop and Mobile reuse their inline verification controls, including on the
mandatory access gate. `UserResponse.email_verification_required` publishes the
deployment policy; it is not verification proof. The backend remains authoritative.
Google/Apple sign-in is not implemented: no placeholder buttons, trusted email
strings or implicit email-based account linking are accepted.

Use `GET /api/auth/email-verification/status`,
`POST /api/auth/email-verification/send`, and
`POST /api/auth/email-verification/confirm`. Codes have six digits, expire after
**10 minutes**, and allow **3 guesses per issued code**. After the first failed
check, the user can **retry immediately**. Each subsequent failure requires a
**60-second** wait.
Resends use a separate **60 → 120 → 300 second** schedule, capped at 300 seconds.
A new code replaces the old one and has three guesses, but does not clear the
account's outstanding verification wait or broader failure history. Expired or
malformed codes consume no wrong-code guess. The initial attempt has no artificial
wait. An already-verified confirmation/send is an idempotent no-op.

Keep code entry usable during resend waits; disable confirmation only for its own
retry wait. Display separate countdowns and remaining guesses, preserve entered
codes on errors, and offer an explicit new-code action after exhaustion. No timer,
refresh or view change automatically sends mail. A valid arriving code remains
redeemable even when new sending is unavailable.

Sending also has a **10 sends/account/hour** cap, an IP-aware cap (default 30/hour)
and a global cap (default 1000/hour). Configure positive budgets for the deployment.
The later applicable deadline wins: an hourly cap is never shortened to 300 seconds.
Account limits/digests persist on User and are scrubbed during permanent deletion.
HMAC-keyed anonymous IP/global buckets contain no raw addresses; inactive buckets
are pruned after 24 hours. Persisted counters survive app restarts; database row
locks serialize reservations. No plaintext code is stored or logged. Only confirmation marks the email verified;
delivery events never do so.

Every explicit resend needs a fresh Turnstile proof when bot protection is enabled.
The initial signup mail belongs to the already-protected registration operation,
not a replay of its proof at another endpoint. The existing widget action remains
`registration`. `GET /api/auth/security-retry` restores security waits;
`POST /api/auth/security-retry` accepts a JSON widget-failure report and can only
add a wait, never grant proof or account access. Signup and security failures use
the same schedule as resends. Reports during an existing wait do not extend it.
An explicit self-host bot-check opt-out ignores these security waits.

A failed or uncertain delivery still consumes the send limit. A code that arrives
following a timeout may still be confirmed; otherwise request another after the
cooldown. Authentication-email delivery uses a bounded asynchronous request with
no database connection held across the provider wait. A successful API send is
not proof of inbox delivery. Qualify a controlled real inbox and all client UIs
before production rollout. Apply the additive database migration first; then
recreate App using the reload command below to load the mail configuration.

Runtime owners: `app/services/core/email_verification.py` and
`app/services/core/auth_retry.py`. Apply additive Alembic revision `d82e6f0ab234`
(after `c71d5e9fa123`) / Desktop SQLite revision 31 before running this backend.
The migration preserves existing verification and learning/usage state. Client
runtime E2E, real widget-token acceptance/replay and inbox delivery remain separate
rollout gates. Focused coverage lives in
`tests/test_email_verification.py`, `tests/integration/test_email_verification.py`,
and the email-verification node of `tests/e2e/test_managed_audiobook_browser.py`.
The browser fixture controls Resend HTTP only and does not prove real delivery.

## Content Storage Root

For a backend started directly from the repository, an empty or absent
`CONTENT_ROOT` resolves to `<USER_HOME>/content`. An empty or absent `USER_HOME`
resolves to the platform user's `~/.noquitlingo` directory. The application
creates the resolved directories when they are first used.

A drive-qualified path is never selected as an application default. It comes
from an explicit source such as the root `.env`, the process environment, or
the Desktop content-download setting. To restore the direct local default,
remove or empty `CONTENT_ROOT` in `.env` and restart the backend. Desktop's
managed sidecar injects its selected content directory; Self-host Compose uses
`/var/lib/lumoralingo/content` explicitly.

```env
# Optional direct-local overrides
USER_HOME=
CONTENT_ROOT=
```

## Standalone S3 Foundation

The optional `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_BUCKET_NAME`,
`AWS_ENDPOINT_URL`, and `AWS_REGION` settings configure a standalone S3 module.
They do **not** select a product storage backend or change current filesystem
uploads/reads. Credentials remain backend-only; Backblaze requires a non-master
application key. Use `AWS_REGION` (not `AWS_DEFAULT_REGION`): when empty, the
module infers Backblaze regions from the endpoint and otherwise uses `us-east-1`.
For Tencent COS in Chengdu, use its HTTPS COS endpoint and optionally set
`AWS_REGION=ap-chengdu`; its default-region behavior also passes module checks.
No `AWS_S3_PROVIDER` selector is required. See [S3 Storage Foundation](s3-storage-foundation.md)
for the interface, live diagnostics, and deferred integration requirements.

## Managed Learning-Content Uploads

Authenticated Reading and audiobook imports are enabled by default. Reading
accepts EPUB/PDF/MOBI/AZW/AZW3; MOBI-family imports require Calibre
`ebook-convert`. Audiobook sessions accept MP3, AAC-in-M4A/M4B, compatible PCM
WAV, and ZIP/folder package manifests. These controls bound one-shot Reading
intake, resumable audiobook intake, playback URLs, and staging cleanup:

```env
CONTENT_UPLOADS_ENABLED=true
CONTENT_UPLOAD_MAX_BYTES=268435456
CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES=2147483648
CONTENT_UPLOAD_SESSION_TTL_SECONDS=43200
CONTENT_UPLOAD_MAX_ACTIVE_PER_USER=1
CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL=2
CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR=10
CONTENT_UPLOAD_MIN_FREE_BYTES=2147483648
CONTENT_UPLOAD_STALE_PART_SECONDS=86400
AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES=720
```

Admission and hourly counters are process-local and assume the supported
single-App runtime. Revisit them before adding App replicas. The free-space
reserve applies to the filesystem containing `CONTENT_ROOT`; lowering it shifts
capacity risk to the operator. Final uploads are durable content, not cache.
Session expiry is measured from the last committed chunk. Playback URLs are
live credentials and must not be persisted. See
`docs/playbooks/content-upload.md` for lifecycle, recovery, privacy, and
coordinated backup requirements.

For installed Self-host, edit `/opt/noquitlingo/shared/.env` and recreate App;
`docker restart` does not apply changed limits.

## Unified LLM Endpoints and Fallback

All ordinary text, JSON, tool and streaming generation continues through the
shared `llm_service`. Configure any qualified OpenAI-compatible **Chat
Completions** base URL (not a full `/chat/completions` URL):

```env
LLM_PRIMARY_BASE_URL=https://provider-a.example/v1
LLM_PRIMARY_API_KEY='<secret>'
LLM_PRIMARY_MODEL=model-a

# Optional: omit all three fields to disable fallback.
LLM_FALLBACK_BASE_URL=https://provider-b.example/v1
LLM_FALLBACK_API_KEY='<different-secret>'
LLM_FALLBACK_MODEL=model-b

# Whole-attempt and whole-call budgets, including stream consumption.
LLM_ATTEMPT_TIMEOUT_SECONDS=60
LLM_TOTAL_TIMEOUT_SECONDS=120
```

Leave both endpoints blank to disable text AI. Each configured endpoint requires
a base URL, API key and model. A partial endpoint or a fallback without a primary
stops startup without printing credentials. Keep keys backend-only. After edits,
restart the backend or [recreate App on Self-host](#self-host-quoting-and-reload-semantics).

Desktop Local-Only never enables the fallback. It uses a complete primary from
the launch environment only when the selected service address matches, or when
a remote service selected by name matches the explicit provider ID. Desktop
settings cannot redirect the key to a different address.

Feature-level outer deadlines still apply: choose a shorter attempt budget when
both providers must fit inside a particular caller's deadline.

`LLM_PRIMARY_PROVIDER` and `LLM_FALLBACK_PROVIDER` default to `openai`.
Other example IDs include `deepseek`, `qwen`, `openrouter`, `groq`, and `mistral`.
You can use your own ID (1–32 lowercase letters, digits, dots, underscores or
hyphens). The ID controls hosted pricing bindings and provider-specific request
defaults where available. It does not supply a URL, key or model.

The shared [Chat Completions options](../../app/services/core/llm_options.py)
are resolved for the selected endpoint and model on every attempt. They apply
to ordinary text, JSON, tools and streams, not just Reading:

- Native DeepSeek V4 and `deepseek-flash` default to `{"thinking":{"type":"disabled"}}`.
- Supported Alibaba Cloud Model Studio DeepSeek and Qwen models use
  `{"enable_thinking":false}` on the `/compatible-mode/v1` endpoint, even with a
  custom provider ID. Only documented hybrid models receive this switch;
  [some snapshots require thinking](https://help.aliyun.com/zh/model-studio/deep-thinking).
- `minimax` retains `reasoning_split` and its minimum temperature adjustment.
  A familiar model name alone does not add options to an unknown provider.

Set `LLM_PRIMARY_EXTRA_BODY` and `LLM_FALLBACK_EXTRA_BODY` independently as JSON
objects. Each top-level key overrides the corresponding built-in default. `{}`
keeps the defaults. For example, a self-hosted operator can opt a supported
Model Studio primary into thinking with `LLM_PRIMARY_EXTRA_BODY='{"enable_thinking":true}'`.
Leave enough output tokens for both reasoning and the answer. A primary-only
request override takes precedence for that call; neither primary options nor
model overrides are copied to fallback, even when fallback is selected first.
Hosted usage policy still validates the merged options before submission.

When changing endpoints, remove options from the previous API. For example,
`thinking` and `enable_thinking` are different JSON keys, not aliases; leaving a
native DeepSeek override on a Model Studio route can send both. Verify complete
answers under the actual output limits, tools, JSON, streaming and usage
receipts, not just an HTTP 200 response.

Each shared generation call makes at most one alternate submission for an eligible network error,
timeout, provider 429/5xx, or unusable provider response. Local quota/admission,
invalid requests, credentials, cancellation and safety refusals do not trigger a
switch. Streaming may switch only before emitting content, reasoning, refusal or
tool-call deltas. Provider circuits are process-local: three eligible failures
open a circuit for 30 seconds, followed by one recovery trial. SDK retries stay
disabled. Explicit DashScope and native/live voice paths are configured separately.

Hosted installations must approve each selected provider/endpoint/model/account
binding in a [usage bundle](../../config/usage/README.md), fund each
submission and allow sufficient attempts. With explicit `text_routes`, only the
selected roles may submit. The alternate is eligible only for transient upstream
transport failures, selected server errors or a positively identified rate limit,
not a vendor quota denial, invalid output, missing receipt or accounting failure.
Selection does not change consent disclosures. An uncertain primary charge stays
reserved. Prefer one failover owner rather than multiplying hidden retries.

`USAGE_BUNDLE_ROOT` opts hosted deployments into [versioned activation](hosted-usage.md#versioned-activation)
instead of static paths. It is independent of executable business policy plugins.
A policy switch cannot enable a process-level feature switch or install new
credentials or endpoints.

## LLM Request-Body Logging

`LLM_REQUEST_BODY_LOGGING_ENABLED` defaults to `false`. Provider, model, latency,
outcome, and token/cost metadata remain available without recording full prompts
or user text. Enable request bodies only for a bounded diagnostic window, then
disable the setting again.

For an installed Self-host environment, edit
`/opt/noquitlingo/shared/.env` and recreate only App so Compose reloads it:

```bash
sudo noquitlingo compose up -d --no-build --no-deps --force-recreate app
sudo noquitlingo status
```

## Collocation Admission

Collocation detection uses a finite process-local provider queue. Initial
single-instance defaults are four active detections, eight queued detections, a
five-second queue deadline, and `Retry-After: 5` on overload:

```env
COLLOCATION_MAX_CONCURRENT_DETECTIONS=4
COLLOCATION_MAX_QUEUED_DETECTIONS=8
COLLOCATION_QUEUE_WAIT_TIMEOUT_SECONDS=5
COLLOCATION_RETRY_AFTER_SECONDS=5
COLLOCATION_PREFETCH_MAX_CONCURRENT=1
```

These caps apply per App process. With usage enforcement enabled, the
[optional Reading controls](../../config/usage/README.md#optional-policy-controls)
can replace the shared waiting and prefetch caps independently with per-account
limits within that process. Active detection slots and the queue deadline remain
shared settings. Re-evaluate aggregate provider concurrency before adding
replicas; do not treat larger pool or queue values as the database
connection-lifecycle fix.

## Speech Synthesis

Provider selection belongs to the backend. Web, Mobile, and Desktop all use
the authenticated `POST /api/speech-synthesis`, so clients do not need their
own TTS keys or model paths.

Edge needs internet access but no API key and is the application default when
`SPEECH_SYNTHESIS_PROVIDER` is absent. The standard Desktop local-only sidecar
and Self-host template use the same default. There is no automatic provider
fallback; set the variable only to select a different behavior.

Other choices are opt-in:

| Provider   | Required values                                              | Notes                                            |
| ---------- | ------------------------------------------------------------ | ------------------------------------------------ |
| `disabled` | only `SPEECH_SYNTHESIS_PROVIDER=disabled`                    | Requests return a stable unavailable error.      |
| `edge`     | nothing (or explicitly set `SPEECH_SYNTHESIS_PROVIDER=edge`) | Default; no key, internet required.              |
| `deepgram` | provider plus `DEEPGRAM_API_KEY`                             | Hosted paid provider.                            |
| `kitten`   | provider plus `KITTEN_TTS_API_KEY`                           | Hosted Kitten TTS 2 Nano; Eleanor by default.    |
| `worker`   | provider, worker URL, worker key, expected engine ID         | Uses an explicitly started local/LAN GPU worker. |

To offer Kitten in Learning Settings without changing the backend default,
append `kitten` to `SPEECH_SYNTHESIS_ENABLED_PROVIDERS` (for example,
`edge,deepgram,kitten`) and supply a server-only KittenML key with `tts:generate`
permission. Update the clients before enabling this provider; older clients
reject discovery responses with unknown IDs. Reload the backend configuration
after editing it. See [Voice Integrations](voice-integrations.md#product-speech-synthesis)
for the additional hosted usage-policy requirement.

To use a prepared protocol-compatible worker, the product needs only its
connection metadata:

```env
SPEECH_SYNTHESIS_PROVIDER=worker
SPEECH_SYNTHESIS_WORKER_URL=http://127.0.0.1:8021
SPEECH_SYNTHESIS_WORKER_API_KEY=<one locally generated secret>
SPEECH_SYNTHESIS_EXPECTED_ENGINE_ID=cosyvoice3
```

The worker operator owns model downloads, GPU dependencies, and storage. None
of those paths belong in the product root `.env`. Maintainers of the bundled
reference workers use the separate
`apps/services/speech-synthesis/.env.example`; full model preparation,
verification, start, and stop commands remain in the Worker README.

### Realtime conversation

The provider-neutral conversation route is
`/api/voice/conversation/ws`. It uses backend-owned Gemini credentials and the
fixed `gemini-conversation-default` profile; clients cannot submit provider IDs,
models, endpoints, or keys. Web, Desktop, and Mobile use this V1 route directly;
there is no pre-V1 WebSocket, recorded-container/Base64 conversation bridge, or
token-bootstrap route.

```env
GEMINI_API_KEY='<secret>'
GEMINI_VOICE_MODEL_NAME=gemini-4-live
GEMINI_AUDIO_UNDERSTANDING_MODEL_NAME=gemini-3.7-flash
GEMINI_CONVERSATION_VOICE_NAME=Puck
```

The low-latency Live model defaults to `gemini-4-live` when
`GEMINI_VOICE_MODEL_NAME` is unset. Explicit backend model pins remain in effect.
`GEMINI_AUDIO_UNDERSTANDING_MODEL_NAME` is separate because the diagnostic
Voice Lab STT request is a discrete audio-understanding call, not a Live
session. The V1 client sends PCM16 little-endian, 16 kHz mono microphone frames
and receives PCM16 little-endian, 24 kHz mono response frames. Provider errors
never fall back to another provider.

### Live Assistant Beta v2

On a self-hosted backend, the model allowlist controls Live Assistant calls. This does not
change Voice Practice v1, Voice Lab transcription, pronunciation, or the primary
and fallback chat models.

```env
# Empty or unset disables all live calls. The local Lab fixture still supports manual checks.
LIVE_ASSISTANT_ENABLED_MODELS=gemini-4-live,gpt-realtime-2.1-mini,gpt-live-1.1,gpt-live-1.2
# Keep just the models you want and set the matching backend keys.
OPENAI_API_KEY='<your-openai-api-key>'
GEMINI_API_KEY='<your-gemini-api-key>'
OPENAI_LIVE_BACKEND_MODEL=gpt-6-luna
```

List approved public model IDs (CSV or JSON array). Order selects neither a
preferred model nor a fallback. Each session names one model and needs its
matching provider grant, even when two providers share a key.

- `gemini-4-live` requires the Gemini key, voice and matching voice model above.
- `gemini-live-duplex-1` requires `GEMINI_API_KEY` and access to Google's
  [Live Interactions API](https://aistudio.google.com/docs/live-api/live-interactions).
  Add it to the allowlist, **not** `GEMINI_VOICE_MODEL_NAME`. For both models,
  set `LIVE_ASSISTANT_ENABLED_MODELS=gemini-4-live,gemini-live-duplex-1`.
  Update clients before advertising a new ID. [Duplex](voice-integrations.md#gemini-live-duplex-1)
  has no typed input. Active time (including silence), video and background
  reasoning can incur charges.
- `gpt-realtime-2.1-mini` and `gpt-realtime-2.1` are independent OpenAI Realtime
  options. List either or both.
- Offer `gpt-live-1.1`, `gpt-live-1.2`, or both. To offer just these two, use
  `LIVE_ASSISTANT_ENABLED_MODELS=gpt-live-1.1,gpt-live-1.2`. Update clients before
  enabling 1.2: clients that do not recognize a model reject the entire model list.
  The key needs access to each enabled voice model and the Responses backend
  `gpt-6-luna` (default) or `gpt-6-sol`. Budget for Live session duration **and**
  separate Responses calls. OpenAI models do not require a Gemini key.

A ChatGPT subscription is not an API key. Restart the backend or
fixture after changes. Discovery checks local configuration, not upstream
model access or quota. The voice and backend models are pinned for the session;
clients cannot supply a key, endpoint or model override.

When at least one model is configured and available to the account, enable
**Beta features → Live Assistant** on the client. Use HTTPS for remote backends.
The self-hosted gateway must forward WebSocket upgrades for `/api/assistant/v2/ws`.
For a separate browser SPA, allow its exact origin in `CORS_ALLOWED_ORIGINS`
and, if configured, `WS_ALLOWED_ORIGINS`. Connected Desktop uses native HTTP
and the selected backend origin for product WebSockets. Development fixture
sockets still use the renderer origin (see [Assistant Lab](voice-integrations.md#live-assistant-beta-protocol-v2)).
Camera sharing requires a capable session and device, an explicit user action
and permission, not another environment switch.

Clients select the product or [local fixture](voice-integrations.md#live-assistant-beta-protocol-v2)
routes from the authenticated capability response. Neither mode enables hosted
access. Remove a model from the allowlist and retire existing sessions to disable it.

### Interactive speech synthesis

Interactive TTS is independent from the complete-text request API above. It is
disabled when `INTERACTIVE_TTS_ENABLED_PROVIDERS` is empty. Enable only explicit
backend profiles; clients connect to `/api/voice/synthesis/interactive/ws` and
never submit keys, endpoints, models, or Provider option dictionaries.

```env
# CSV allowlist: qwen_tts_realtime,deepgram_flux
INTERACTIVE_TTS_ENABLED_PROVIDERS=
INTERACTIVE_TTS_DEFAULT_PROFILE_ID=
INTERACTIVE_TTS_PROFILE_SELECTION_ENABLED=false

# qwen_tts_realtime
DASHSCOPE_API_KEY='<secret>'
QWEN_TTS_REALTIME_REGION=china
QWEN_TTS_REALTIME_WORKSPACE_ID=
QWEN_TTS_REALTIME_MODEL=qwen3-tts-flash-realtime
QWEN_TTS_REALTIME_VOICE=Cherry

# deepgram_flux
DEEPGRAM_API_KEY='<secret>'
DEEPGRAM_FLUX_TTS_MODEL=flux-haley-en
DEEPGRAM_FLUX_TTS_SPEED=1.0
DEEPGRAM_FLUX_TTS_EXPRESSIVITY=0
```

Set `INTERACTIVE_TTS_PROFILE_SELECTION_ENABLED=true` only for an allowlisted
internal Voice Lab deployment that needs provider comparison. That mode may
leave the default blank and select an explicit returned profile. Normal product
clients require the configured default profile; the backend never infers one
from allowlist order. Provider failures do not trigger fallback, and
interruption never migrates an utterance to another profile.

## Speech recognition profiles

Speech recognition is optional. Put these four lines in the backend `.env`
(Self-host: `shared/.env`). Replace the entire example hostname with your
Alibaba Cloud Model Studio workspace hostname and use a key authorized for
the models you need. Delete any unwanted features.

```env
ASR_MAIN_PROVIDER=aliyun
ASR_MAIN_WORKSPACE_HOST=example-workspace.region.maas.aliyuncs.com
ASR_MAIN_API_KEY='<your-api-key>'
ASR_MAIN_FEATURES=live_cc,podcast_alignment,dictation,clip,podcast_transcription
```

| Feature                 | What the backend sends                          | Supported providers                                                                                |
| ----------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `live_cc`               | Playback audio for continuous Podcast captions  | `aliyun`, `voxtral`, `xfyun`                                                                       |
| `podcast_alignment`     | A playback window for word timing, only on tap  | `aliyun` realtime; requires a disclosed Live CC route, not an active session                       |
| `dictation`             | Microphone audio for short dictation            | Web: `aliyun`, `voxtral`, `xfyun`. Android lookup: `aliyun` only. Native Apple speech is separate. |
| `clip`                  | A short recording of recent playback            | `aliyun`, `deepgram` (operator-funded only)                                                        |
| `podcast_transcription` | A public episode URL or the exact uploaded file | `aliyun`; `worker` and `local` accept uploads only                                                 |

Use `ASR_<NAME>_<FIELD>`. A name starts with an uppercase letter followed by
zero or more uppercase letters or digits. `MAIN` is not a default or priority.
Each feature can appear once across all `FEATURES` lists. A missing or empty
list enables nothing. Different profiles may use the same provider with
different workspaces or credentials. A key alone never enables a route;
`DASHSCOPE_API_KEY` and `DEEPGRAM_API_KEY` remain separate service credentials.

For `aliyun`, enter only the hostname: one workspace label under
`cn-beijing.maas.aliyuncs.com` or `ap-southeast-1.maas.aliyuncs.com`.
The backend builds the WSS and HTTPS paths for each operation. Defaults:

- `ASR_MAIN_REALTIME_MODEL=fun-asr-realtime` for Live CC, dictation and alignment.
- `ASR_MAIN_CLIP_MODEL=fun-asr-flash-2026-06-15` for Clip.
- `ASR_MAIN_FILE_MODEL=fun-asr` for full episodes. Submission and polling
  use the workspace host unless you set `ASR_MAIN_FILE_HOST` to a qualified
  same-region recording host (for example `dashscope.aliyuncs.com` for Beijing
  or `dashscope-intl.aliyuncs.com` for Singapore). Verify authorization for
  that host and model independently; realtime success does not prove it.

### Podcast Clip transcription

To send **only Clip** to Deepgram, replace the `ASR_MAIN_FEATURES` line in
the first example with the following. Leave the other three lines unchanged.

```env
ASR_MAIN_FEATURES=live_cc,podcast_alignment,dictation,podcast_transcription
ASR_SHORT_PROVIDER=deepgram
ASR_SHORT_API_KEY='<clip-key>'
ASR_SHORT_FEATURES=clip
```

Changing the Clip recipient requires renewed approval in **Settings → AI permissions**
before the server can send audio. The other four routes are unchanged. Clip submits one
in-memory WAV over HTTPS, with no second attempt or fallback. Alibaba Fun-ASR
Flash and Deepgram Nova-3 support optional timing. If keeping Clip on the
Alibaba `MAIN` profile, set `ASR_MAIN_CLIP_MODEL=qwen3-asr-flash` for
text-only recognition. Follow-up questions require Text AI and its own
permission. With `USAGE_ENFORCEMENT=on`, only the exact Fun-ASR Flash
binding described in [Hosted usage](hosted-usage.md) is eligible. Deepgram
and Qwen Clip remain self-hosted options.

### Other speech recognition providers

This example needs no Alibaba Cloud account. Run
[Voxtral](vllm-wsl2-voxtral-realtime.md) on the backend's loopback interface
(inside the same network namespace for Docker). Prepare a separate
[transcription worker](podcast-transcription-deployment-modes.md#mode-c-main-backend-and-worker-are-separate-self-hosted-services)
for Mobile uploads. Replace both example domains and the worker key.

```env
ASR_LIVE_PROVIDER=voxtral
ASR_LIVE_ENDPOINT=ws://127.0.0.1:8001/v1/realtime
ASR_LIVE_FEATURES=live_cc,dictation

ASR_FILES_PROVIDER=worker
ASR_FILES_ENDPOINT=https://worker.example.com/api/transcribe
ASR_FILES_API_KEY='<worker-key>'
ASR_FILES_FEATURES=podcast_transcription
PODCAST_MOBILE_TRANSCRIPTION_INPUT=mobile_upload
TRANSCRIPTION_STAGING_PUBLIC_BASE_URL=https://app.example.com
```

- `voxtral` accepts optional `ASR_LIVE_API_KEY` and `ASR_LIVE_REALTIME_MODEL`
  settings. It is loopback only and never uses a proxy. Neither alignment
  nor Android lookup is available from this route.
- For iFLYTEK instead, use `ASR_LIVE_PROVIDER=xfyun` with `ASR_LIVE_APP_ID`,
  `ASR_LIVE_ACCESS_KEY_ID` and `ASR_LIVE_ACCESS_KEY_SECRET`. Remove the
  Voxtral-only fields, including `ASR_LIVE_ENDPOINT`. The adapter signs
  requests to its fixed endpoint. `ASR_LIVE_LANGUAGE` is optional.
- For local full episodes, replace the worker profile with
  `ASR_FILES_PROVIDER=local` and `ASR_FILES_FEATURES=podcast_transcription`.
  Prepare the engine selected by `TRANSCRIPTION_LOCAL_ENGINE` first. No remote
  staging base is required. The standard App image is not an inference worker.
- Mobile defaults to `publisher_url`, available only with qualified Alibaba
  file ASR. Connected-only Windows uses that same offer without a separate
  Desktop setting. Connected Desktop builds with a local backend still default
  to `desktop_local`. No failure silently changes the input. See
  [transcription deployment modes](podcast-transcription-deployment-modes.md).

### Validation and permissions

Unknown providers, undeclared profile fields, unknown features and duplicate
assignments reject configuration. Missing credentials, invalid destinations
or unsupported model/operation pairs leave the affected feature unavailable.
There is no provider fallback. Keep secrets on the backend. When launching
directly, process settings override the selected dotenv file field by field,
even when explicitly blank. Explicit Settings constructor input takes precedence
over both.

Self-host needs Runtime `1.0.18` or newer and a compatible App. Only validated
fields of selected profiles reach the private `app.env`. Existing operator
files are not converted. Replace earlier speech routing settings by hand and
[recreate the App](#self-host-quoting-and-reload-semantics); for a direct launch,
restart the backend. Remove profile settings before rolling back to an App
without support. Do not print expanded Compose configuration or service files.

Check the authenticated [capabilities](api-client.md#backend-capabilities)
and recipients in **Settings → AI permissions** before using audio. Live CC
and alignment share **Podcast subtitles**, covering both recipients;
dictation and Clip have separate choices. New approvals must match the current
disclosure. For choices with recorded sharing terms, changing a model or
endpoint within the same recipient and purpose does not require approval
again. A different recipient or new purpose requires review before use.
Older version-only grants require a matching disclosure. Adding alignment
does not silently extend a Live CC-only grant. See [Realtime Captions](voice-integrations.md#realtime-captions).

A profile is not a hosted spending approval. Hosted usage still requires an
exact provider, account, model, endpoint and protocol match. Profile names
are not tariff IDs; `USAGE_PROVIDER_ACCOUNT_REF` is global to the App instance.

### Self-host quoting and reload semantics

The Self-host file is parsed by Docker Compose. Keep CORS/WS JSON arrays inside
outer single quotes. Also quote secret values when they may contain `$`, `#`, or
spaces, and preserve the quotes already present in the template. For example:

```env
CORS_ALLOWED_ORIGINS='[]'
WS_ALLOWED_ORIGINS='[]'
PODCAST_INDEX_API_SECRET='paste-the-secret-here'
```

Without the quotes, Compose treats `$NAME` as variable interpolation and replaces
an unset name with an empty string. A following character such as `#` ends the
variable name, which can make the middle of a secret appear to disappear. Do not
replace literal dollars with `$$`; Compose may show `$$` only when serializing a
correctly quoted literal dollar in `compose config` output.

Container environment is fixed when the container is created. Neither
`docker restart` nor `docker compose restart` reloads an edited env file. Apply
an installed Self-host change with:

```bash
sudo noquitlingo compose up -d --no-build --no-deps --force-recreate app
sudo noquitlingo status
```

## Client Policy: Podcast Audio and Beta Features

These backend settings advertise capabilities to the signed-in client; they do
not change saved user preferences. Both default to `true` so upgrading the
backend preserves existing behavior. The user opt-ins still default off.

```env
PODCAST_AUDIO_RELAY_ALLOWED=true
BETA_OPT_IN_AVAILABLE=true
```

- `PODCAST_AUDIO_RELAY_ALLOWED=false` disables new relay playback and downloads,
  including token issuance and access with previously issued relay tokens.
  Existing local copies still play. Only clients with the relay preference
  off may use publisher audio directly. RSS fetching remains server-side
  and is unaffected.
- `BETA_OPT_IN_AVAILABLE=false` hides **Beta features** and disables the
  client Beta experience. It does not change release channels or clear the
  saved opt-in. This UI policy is not an API authorization mechanism.

The [shared capability response](api-client.md#backend-capabilities) advertises
`features.podcast_audio_relay` and `features.beta_opt_in`. A missing or unavailable
response does not grant either opt-in. The server also enforces relay denial.

Restart the backend after editing the environment. On installed Self-host, edit
`/opt/noquitlingo/shared/.env` and [recreate App](#self-host-quoting-and-reload-semantics);
restarting the existing container is not enough. Reload or relaunch the client
for an immediate policy refresh.

## Podcast Discovery and Publisher Chapters

Podcast discovery defaults to Apple. Podcast Index credentials are backend-only:
never place them in `VITE_*`, `EXPO_PUBLIC_*`, browser, Mobile, generated API
responses, logs, or diagnostics.

```env
# Apple-only search (default)
PODCAST_DISCOVERY_ENABLED_PROVIDERS=apple
PODCAST_DISCOVERY_ALLOW_EXPLICIT=false
PODCAST_INDEX_API_KEY='<secret>'
PODCAST_INDEX_API_SECRET='<secret>'
PODCAST_INDEX_USER_AGENT=NoQuitLingo/<version> (<contact>)
```

`PODCAST_DISCOVERY_ENABLED_PROVIDERS` is the only provider-selection setting and
accepts a comma-separated list. Every listed provider participates in search,
so `apple,podcast_index` enables concurrent aggregate search. Results keep the
configured provider order, deduplicate by normalized RSS URL, and remain usable
when one provider has a technical/configuration failure. An error is returned
only when every enabled provider fails. Credentials alone do not enable
Podcast Index; it must also appear in the enabled list. There is no
account-level provider switch in the clients.

Trending is deliberately not aggregated because Apple storefront charts and
Podcast Index global trending use different ranking semantics. Apple remains
the canonical trending provider when enabled, with the next enabled provider
used only after an eligible technical failure. Client category values remain
stable product slugs such as `education`; each adapter maps that slug to its
Apple genre ID or Podcast Index category name.

Add `podcast_index` only after its commercial-use, quota, caching, and
attribution requirements are approved and credentials are injected securely.
Before doing so, replace the User-Agent placeholders with the deployed product
version and a monitored contact. Request timeout, result cap, retry, response
size, and cache guardrails are internal code defaults rather than operator
configuration.

Podcast discovery is English-only. Apple uses the US storefront and requests
English response metadata; when Apple includes a feed language tag, the backend
filters it to English. Podcast Index requests use `lang=en` and normalize
results to English language tags. `PODCAST_DISCOVERY_ALLOW_EXPLICIT` defaults
to `false`, which asks providers to omit feeds marked explicit. Setting it to
`true` only changes discovery results; it does not alter subscribed feeds or
episode playback.

`PODCAST_ALLOW_PRIVATE_FEED_URLS=true` is a self-host-only trust decision for
operator-supplied RSS URLs. It permits RFC1918, IPv6 ULA, and loopback RSS
destinations, but still blocks link-local/cloud-metadata, multicast, and
unspecified addresses. Discovery and artwork requests remain public-network-only. RSS-advertised
Podcasting 2.0 chapter documents use the same feed trust boundary: private
chapter URLs are allowed only with this explicit self-host opt-in, while
link-local/cloud-metadata targets remain blocked.

The backend now extracts `podcast:chapters` references, fetches bounded JSON
chapter documents before feed reconciliation, and persists normalized chapter
entries on `PodcastEpisode.chapters`. Chapter data contains a seconds-based
start, title, and optional link/image/TOC metadata. Publisher transcript bodies
are still not fetched; the existing server-generated AI transcript fields
remain the transcript contract. Chapter UI/UX is intentionally deferred.

Podcast fetchers honor only explicit `PROXY_URL`; ambient `HTTP_PROXY` and
related environment variables are disabled. RSS, publisher-chapter, and artwork
requests use their logical hostname through the normal system network path,
including operating-system-managed routing, while validating URL structure,
literal unsafe destinations, redirects, timeouts, and response sizes. They
intentionally do not pre-resolve hostnames for IP classification. Backend audio
proxy/download fetches retain the strict DNS-pinned boundary: a domain's
`198.18.0.0/15` fake-IP answer is accepted there with an explicit trusted proxy
or an operator-configured DNS CIDR exception. Literal fake-IP URLs remain blocked;
there is no automatic fallback after a rejected destination.

For a trusted system/TUN route without an HTTP/SOCKS proxy, configure a JSON array
in the backend environment and restart the backend (recreate App for Self-host):

```env
# Default: [] (no additional trusted DNS ranges).
PODCAST_TRUSTED_DNS_CIDRS='["198.18.0.0/15"]'
# Multiple ranges are supported, for example:
# PODCAST_TRUSTED_DNS_CIDRS='["198.18.0.0/16","198.19.0.0/16"]'
```

Entries must be IPv4/IPv6 network CIDRs with no host bits. Surrounding whitespace
is trimmed and duplicates are removed; invalid JSON, non-string entries, and
invalid CIDRs fail startup. This is a deliberate trust decision for backend
Podcast and RSS audiobook audio fetching (including relay/transcription), not a
global network bypass or a Mobile setting. Desktop's existing machine-local
`network.trustedDnsCidrs` setting is passed only to Desktop-owned backend
processes under this environment key. It never changes a remote server's policy.
Desktop publisher playback and direct downloads use isolated Electron system
networking; they do not require this backend exception. For the default fake IPv4
and IPv6 pools and the Desktop-only IPv6 override, see
[Desktop Runtime](desktop-runtime-release.md#system-audio-networking-and-host-local-backend-trust).
Mobile Podcast Proxy can stay on while `PROXY_URL` is unset. Every DNS answer and
redirect must pass validation, and requests still connect to the approved IP
with the logical HTTP Host/TLS SNI. The exception applies only to DNS answers,
never literal-IP URLs, and cannot override loopback, link-local (including cloud
metadata), multicast, or unspecified-address blocks, including IPv4-mapped IPv6.
Unlisted non-public addresses remain blocked. A broad CIDR widens trust: the app
cannot verify a public destination hidden behind the host's fake-IP mapping.

The subscribed-feed scheduler remains independently configurable:

```env
PODCAST_AUTO_REFRESH_ENABLED=true
PODCAST_AUTO_REFRESH_INTERVAL_SECONDS=43200
PODCAST_AUTO_REFRESH_STARTUP_DELAY_SECONDS=300
```

Podcast Feed, Episode, and Trending artwork variants share one bounded file
cache. The scheduled Apple refresh prewarms only US global/ALL ranks 1-50;
category artwork remains lazy. Successful backend reads and prewarm hits refresh
a WebP's mtime. Cleanup runs after a 120-second startup delay and then at the
configured interval:

```env
PODCAST_ARTWORK_CACHE_MAX_BYTES=536870912
PODCAST_ARTWORK_CACHE_MAX_AGE_DAYS=30
PODCAST_ARTWORK_CACHE_CLEANUP_INTERVAL_SECONDS=86400
PODCAST_ARTWORK_CACHE_STARTUP_CLEANUP_ENABLED=true
```

Set the age or byte limit to `0` to disable only that constraint. Set the cleanup
interval to `0` to disable repetition; startup cleanup still runs once when its
flag is enabled. Cleanup is confined to `CONTENT_ROOT/cache/covers/podcast/` and
does not delete podcast audio downloads or provider metadata snapshots.

## Related Playbooks

- Database setup and migrations: `docs/playbooks/database-management.md`
- Dictionary runtime env: `docs/playbooks/dictionary-runtime.md`
