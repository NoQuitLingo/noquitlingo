# LumoraLingo: Free Launch Usage Limits and API Cost Protection

**Status:** Implementation authorized on October 30, 2026 and present in the repository. Local PostgreSQL process acceptance passes with fake upstream providers, including idempotency, concurrent budget admission, restart recovery and the final SQL audit. Actual Web and Electron acceptance passes for enabled, disabled and self-hosted configurations. Android native acceptance remains pending while the device is reserved by another session; client unit/Jest evidence does not replace it. Production deployment, real provider traffic and email delivery are outside this acceptance. Do not inspect existing environment variables, secrets, or ENV files; use isolated test settings and fake upstream providers.

**Single source of truth:** Maintain the agreed scope, configuration behavior, and acceptance criteria in this document. Later discussion must update the relevant sections before implementation; do not rely on superseded chat decisions or maintain conflicting plans.

**Prepared:** October 29, 2026, America/Los_Angeles.

**Design baseline:** [dev, commit 89175e2](https://github.com/lumoralingo/lumoralingo/commit/89175e284da5e818c704e77d3cb7d494f7843478). Baseline observations and source links describe that snapshot; use the current implementation and [hosted usage playbook](../playbooks/hosted-usage.md) for runtime behavior. Preserve concurrent work.

## 0. What you need to do before public launch

1. **Configure the four implemented USD ceilings:** per user per day, per user per month, whole app per day, and whole app per month. The owner confirmed USD configuration but has not selected amounts. Do not hardcode or treat illustrative amounts as approved. Development can proceed with small synthetic test budgets; actual amounts are required before enabling hosted paid-provider work.
2. **Choose the provider/model combinations offered by the free version.** Fill a server-owned price catalog from the current pricing for your actual provider accounts. Include all billable inputs, outputs, rounding, and minimum charges.
3. **Keep provider keys on the hosted backend.** Use your deployment's existing operator-owned environment file or secret manager. Do not place them in Web, Expo, or Electron bundles, frontend environment variables, or committed configuration. The existing self-host Compose setup already loads backend configuration through an operator-owned env file. [S1](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/deploy/self-host/compose.yml#L32-L71)
4. **Keep payments disabled for this release.** Every eligible account gets the same free policy. Exhausted users wait for a reset. Enable upgrade and credit purchase actions only after checkout and entitlement fulfillment exist.
5. **Set provider-side hard spending caps where supported, plus alerts.** Confirm whether each provider setting stops spending or only sends a notification. The application's budget guard remains necessary. [E1](https://api-security.owasp.org/editions/2023/en/0xa4-unrestricted-resource-consumption/)

The usage-accounting implementation requires no new external service or secret. Use FastAPI, SQLAlchemy, and PostgreSQL already in the project. Introduce Redis only if measured counter contention later justifies it. Email verification will be integrated with Resend later; that separate integration will require backend-owned mail credentials and sender configuration before its production rollout.

### Confirmed product decisions

| Decision                                                                                                                                                 | Implementation consequence                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LumoraLingo pays using server API keys                                                                                                                   | Every externally billed operation must be attributed to a server-authenticated account or an explicit, bounded system operation.                                                                                                                                                               |
| First release is free with usage limits                                                                                                                  | One policy, `free_v1`; no payment provider integration or subscription database in this task.                                                                                                                                                                                                  |
| Subscriptions and credits will come later                                                                                                                | Resolve entitlements through one policy function and retain versioned usage records.                                                                                                                                                                                                           |
| Users may wait or buy more usage in the future                                                                                                           | V1 exposes `wait`. Later, the backend may expose `upgrade` and `buy_credits`.                                                                                                                                                                                                                  |
| Monetary budgets are configurable in USD; the owner will select amounts before launch                                                                    | Production paid-provider admission stays disabled until valid ceilings and provider prices are configured. Development does not wait for final amounts.                                                                                                                                        |
| Product allowances are configurable; the owner will select amounts before launch                                                                         | Put counts, character/minute limits, rates, and concurrency thresholds in server-owned policy configuration. Suggested pilot numbers are not approved production values.                                                                                                                       |
| Maintain model prices and usage-policy values in files tracked in Git                                                                                    | Review and deploy versioned JSON configuration; retain immutable per-attempt pricing/FX snapshots for historical calculation. Keep provider credentials outside Git. No editable database price catalog or admin dashboard is required.                                                        |
| Image generation, audio transcription, realtime AI conversation, and OCR are fully in implementation scope, with their hosted launch switches set to off | Complete ownership, metering, limits, settlement/recovery, client feedback, and both enabled/disabled acceptance paths now when implementation is authorized. Hide their hosted entry points and deny submissions while off. A disabled launch setting is not permission to defer integration. |
| Preserve device pronunciation and implement paid backend speech synthesis with a server-owned on/off setting                                             | Paid TTS is in implementation scope. Default it off until explicitly enabled with valid provider/pricing/budget/allowance configuration; require verified email and usage admission for paid synthesis. Device pronunciation is independent of this switch.                                    |
| Verified email is required before receiving company-funded AI allowance                                                                                  | Enforce eligibility on the backend before reservation/submission, including queued dispatch. Unverified users retain login and ordinary learning access.                                                                                                                                       |
| Resend will be integrated later for email verification                                                                                                   | Implement the eligibility seam now; enable production funded AI only after a trustworthy verification flow is available. Do not grant verified status automatically to existing unverified accounts.                                                                                           |

Here, “paid provider” means an upstream API that costs LumoraLingo money; it does not mean a paying user.

### Implementation scope and first-release configuration

The implementation covers text AI, image generation, backend speech synthesis, audio transcription, realtime AI conversation, and OCR. All six require authenticated ownership, appropriate product meters, traffic/concurrency limits, bounded cost admission, settlement/recovery, and usable client feedback. Development is authorized; production exposure still requires the configuration and verification conditions below.

| Capability                    | Required implementation                                                                               | Initial hosted exposure                                                                                   |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Text AI                       | Full guard, including automatic and multi-call actions                                                | Operator selects enablement and limits before launch; no paid work until all admission requirements pass. |
| Device/browser pronunciation  | Preserve the existing explicit client pronunciation path                                              | Retained independently of hosted paid-AI switches.                                                        |
| Paid backend speech synthesis | Full guard, character metering, streaming lifecycle, and client controls                              | Off by default; later enabled through backend configuration.                                              |
| Image generation              | Full guard, cache/deduplication ownership, image meters, and client entry points                      | Off for first release; later enabled through backend configuration.                                       |
| Audio transcription           | Full guard, verified audio duration, persisted job ownership, cancellation/recovery, and client flows | Off for first release; later enabled through backend configuration.                                       |
| Realtime AI conversation      | Full guard, bounded audio input/output/session work, shutdown, and client flows                       | Off for first release; later enabled through backend configuration.                                       |
| OCR                           | Full guard, validated page/image meters, local resource bounds, job recovery, and client flows        | Off for first release; later enabled through backend configuration.                                       |

- While a hosted feature is off, hide its generating entry points, omit it from available provider choices, and deny new direct or automatic submissions at the backend. Authorized reuse of existing content/results remains available under the cache and access rules.
- Every listed server capability must pass tests with its switch both on and off. Do not defer its metering or enabled client path merely because production launches with it disabled.
- Later activation of an implemented and verified feature uses backend configuration: feature enablement, supported provider/model, credentials, valid tariffs, USD budgets, and product limits. No new accounting integration, migration, or client build should be needed for that already supported combination. A new provider/model outside the verified support inventory may still require implementation and validation; an unknown price or unbounded integration cannot be enabled by a flag alone.
- Preserve device/browser pronunciation. Backend synthesis may use Edge, Deepgram, or an operator-owned worker and is not automatically a billable API call. The paid-speech switch does not disable device pronunciation or independently approved zero-priced synthesis. Keep provider selection explicit; do not silently change providers or switch to device speech on denial.
- Cover existing caption and incremental-speech provider paths with the relevant audio/speech accounting and error contracts. Give those paths separate default-off exposure controls; enabling file transcription or ordinary TTS must not implicitly open a different live protocol. Legacy/provider experiments remain outside ordinary product exposure and must not bypass hosted guards.
- Preserve existing local/self-host implementations and Desktop Local-Only startup. Apply an explicit hosted policy rather than deleting capabilities or inferring a funded-work exemption from an arbitrary client flag.
- Budget and allowance amounts will be configured together by the owner before launch. Keep them in server-owned policy files tracked in Git, without adding an admin dashboard or hot-reload requirement. Explicit test-only amounts must not silently become production entitlements.

## 1. What the current code tells us

These are findings from the repository snapshot, not an inspection of the live deployment.

| Existing code                        | Finding                                                                                                                                                                                                                                                                                                                       | Required response                                                        |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Self-host Nginx                      | Defines 20 API requests/second/IP and burst allowances; WebSocket routes also have IP connection limits. [S2](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/deploy/self-host/gateway/nginx.conf#L56-L61)                                                                           | Keep these traffic controls and add account-level cost controls.         |
| Shared `llm_service`                 | Owns primary and DashScope clients, but its completion methods do not take a usage owner or reserve an allowance. Raw client access and other providers create additional call paths. [S3](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/core/llm.py)                 | Require an immutable usage context before every hosted billable attempt. |
| Image and HTTP speech routes         | Authenticate the user, then discard `user_id` before generation. [S4](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/ai_tools/images.py#L43-L54)                                                                                                                    | Pass ownership through the service/provider boundary.                    |
| Uploads, transcription, collocations | Some useful per-user upload limits and process-local work limits already exist. [S5](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/config.py)                                                                                                                                  | Preserve resource limits; add durable account and global allowances.     |
| Cache backend                        | Non-memory cache configuration falls back to memory. Redis is not implemented by changing one setting. [S6](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/core/cache_service.py#L23-L42)                                                                              | Store authoritative accounting in PostgreSQL.                            |
| Errors and client feedback           | A stable application error envelope exists, but generic 429 handling loses the distinction between quota exhaustion and temporary traffic limits. Speech and voice have additional adapters. [S7](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/models/core/schemas.py#L9-L31) | Extend the existing contracts and presentation paths.                    |

### Priority zero: protect legacy paid voice routes

The following registered handlers accept WebSockets without an application-level authentication check, and can open paid connections when the corresponding server key is configured:

- `/api/voice-lab/deepgram/streaming-tts`
- `/api/voice-lab/deepgram/voice-agent`
- `/api/voice-lab/deepgram/unified-voice-agent`

The route registration and handler code establish this gap; live edge access was not assessed. [S8](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/voice_interfaces/deepgram/router.py)

**For the hosted release, disable these legacy routes until they meet the same authentication, model allowlist, quota, duration, and cancellation requirements as the production voice paths.** Hiding their buttons does not protect their endpoints. An already authenticated sibling, `live-stt`, still needs usage limits.

The unified agent is especially important: it can arrange LLM work through Deepgram rather than the normal completion wrapper. Its complete session must be bounded and accounted for before it is offered.

## 2. Launch policy

### 2.1 Three complementary controls

1. **Traffic and concurrency:** how often an account starts work and how much it can run simultaneously.
2. **Product allowances:** understandable limits such as AI actions, speech characters, transcription minutes, and images.
3. **Cost ceilings:** internal daily/monthly dollar budgets for both the account and the whole application.

All relevant checks must pass. A short text response and a long conversation may each start with one request but have very different costs.

The account key comes from verified backend authentication. Changing device, reconnecting, refreshing a token, or using a different endpoint does not create a fresh allowance. Do not use an IP address or client-supplied account ID as the primary quota identity.

### 2.2 Suggested pilot settings

The following are **illustrative proposed settings only**, not approved production allowances or statements about provider pricing. The owner confirmed that these limits should be configurable and has not selected their values. Keep them in one versioned, server-owned policy configuration file. Meters for default-off features are required implementation contracts, but the illustrative amounts do not create launch entitlements. Adjust explicitly configured allowances after measuring real sessions.

| Meter                                     | Proposed pilot allowance                                                                     | What consumes it                                                                                                                                              |
| ----------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text AI                                   | 10 new actions/minute; 30/day; 500/month                                                     | A new explanation, practice generation, or similar user action. All internal provider attempts also consume the cost budget.                                  |
| Generated images                          | 2/minute; 3/day; 30/month                                                                    | New image generation, excluding reuse of an existing cached image.                                                                                            |
| Generated speech                          | 20 starts/minute; 5,000 characters/day; 50,000/month                                         | Text submitted to synthesis, including automatic pronunciation.                                                                                               |
| File transcription and live caption input | 10 minutes/day; 60/month                                                                     | Verified audio submitted to the provider; a shared audio-input allowance avoids route switching.                                                              |
| Live AI conversation                      | 5 minutes/day; 30/month                                                                      | Server-observed session duration, plus all billable input/output in the cost ledger.                                                                          |
| OCR                                       | Values to be configured before enablement; no numerical proposal approved                    | Validated submitted pages or images, using separate explicitly named meters where units differ, plus action/rate/concurrency bounds and actual provider cost. |
| Concurrent user work                      | 2 active operations total, including at most 1 live voice session and 1 heavy background job | Across all devices; queued jobs have a separate cap of 1/account.                                                                                             |
| Global active work                        | Start with 8 active operations; retain existing stricter subsystem caps                      | A pilot capacity setting, independent of the global dollar ceiling.                                                                                           |

A long-lived session may generate many turns or utterances. Apply the relevant inner-operation rate and work-size limits as well as the session-start limit. An utterance still consumes speech characters when played through an already open socket.

For v1, use fixed UTC minute windows for short request counters. They can allow a burst around a minute boundary; concurrency and dollar reservations remain authoritative. Do not describe this as a strict rolling 60-second limit.

**Cost ceilings override the numerical feature allowances.** The UI must explain when the shared AI allowance is exhausted even if an individual feature counter remains positive. Keep internal vendor dollar amounts out of ordinary product screens.

### 2.3 Reset and consumption rules

- Daily windows reset at **00:00 UTC**; monthly windows start at **00:00 UTC on the first day of the calendar month**. Display reset times in the user's local timezone.
- Use explicit period rows. Do not clear one counter with a midnight cron job.
- Finite work settles against its original reservation windows. New stream extensions after a boundary reserve against the new windows.
- Outstanding reservations survive resets, restarts, and policy changes.
- Policy changes do not create a fresh allowance. A lower limit blocks new work when already spent plus reserved usage reaches it.
- Reusing an authorized cached answer, image, audio file, or transcript consumes no new generation allowance in this proposed v1 policy. Normal traffic controls still apply.
- Claim an action allowance and the parent operation/session slot once per user action. Consume the action unit when its first upstream submission starts; release it if the action is canceled before any submission. An idempotent replay or internal retry does not consume a second action unit.
- Each intentional new upstream attempt reserves its additional cost and billable input/output units. Parallel child attempts have a separate bounded provider-attempt limit; retries never claim the parent slot again.
- A provider error or disconnected client does not automatically mean that the upstream operation was free.

### 2.4 Configuration contract

These settings select the implemented hosted-usage runtime. JSON files tracked in Git are the editable source of truth for tariffs, FX policy, the four USD budget ceilings, and product allowances. Environment configuration selects their deployed paths and retains credentials, feature switches, and deployment capacity controls; it must not define a second writable copy of file-owned values.

```dotenv
USAGE_ENFORCEMENT=on
USAGE_POLICY=free_v1

# Enable only after the four ceilings and price catalog are validated.
USAGE_PAID_PROVIDER_CALLS_ENABLED=false
# Configure all four USD ceilings in usage-free-v1.json, not parallel env values.
USAGE_PRICE_CATALOG_PATH=/etc/lumoralingo/provider-prices.json
USAGE_FX_CONFIG_PATH=/etc/lumoralingo/usage-fx.json
# Versioned eligibility, provider/model allowlists, USD ceilings, and product/rate limits.
# Feature switches below are the authoritative operator exposure settings;
# do not duplicate independently writable switches in the policy file.
# Suggested pilot amounts require explicit selection; no implicit unlimited values.
USAGE_LIMITS_CONFIG_PATH=/etc/lumoralingo/usage-free-v1.json
USAGE_MONETIZATION_ENABLED=false
USAGE_LEGACY_VOICE_LAB_ENABLED=false

# Safe staging/example values: select text enablement before launch.
USAGE_TEXT_AI_ENABLED=false
# These capabilities are fully implemented but closed at the first hosted release.
USAGE_IMAGE_GENERATION_ENABLED=false
USAGE_AUDIO_TRANSCRIPTION_ENABLED=false
USAGE_REALTIME_CONVERSATION_ENABLED=false
USAGE_OCR_ENABLED=false
# Paid backend TTS is independently configurable; device speech is unaffected.
USAGE_PAID_SPEECH_ENABLED=false
# Separate live-protocol exposure; sibling feature switches do not open them.
USAGE_REALTIME_CAPTIONS_ENABLED=false
USAGE_INTERACTIVE_SPEECH_ENABLED=false

USAGE_USER_MAX_ACTIVE_OPERATIONS=2
USAGE_USER_MAX_ACTIVE_VOICE_SESSIONS=1
USAGE_USER_MAX_QUEUED_JOBS=1
USAGE_GLOBAL_MAX_ACTIVE_OPERATIONS=8
```

Missing, invalid, or zero monetary allowances mean **no new hosted paid-provider work**, never unlimited usage. Missing or invalid required product limits must keep the corresponding hosted generation capability unavailable rather than imply unlimited use or silently adopt unapproved pilot amounts. Operator changes follow the versioned policy/reset rules; they do not reset usage. Invalid usage configuration should leave ordinary non-paid learning available and expose a clear operator diagnostic.

Feature enablement is server-authoritative and applies to direct requests, automatic work, provider discovery, queued dispatch, retries, and stream extensions. A feature switch never bypasses verified-email eligibility for company-funded work, the global paid-provider switch, price validation, or atomic admission. Existing resource-specific settings remain additional restrictions; the effective permission must pass all applicable controls.

Configuration changes may use the supported backend reload/recreate procedure; hot reload is not required. Publish one effective configuration version through safe authenticated capability metadata and have all clients consume it. A config-only feature activation must not depend on frontend build-time flags. Turning a feature off blocks new submissions and extensions; cancel unsubmitted queued work safely and terminate or finish already submitted bounded work within its funded liability. Settlement and reconciliation must continue while a feature is disabled. Changing switches does not reset usage.

Use signed 64-bit counters and monetary amounts, with nonnegative balance constraints. Parse tariffs with Decimal or exact rational arithmetic, aggregate at the provider's billing-unit boundary, and round reservations and conservative settlements **up** to whole micro-USD. Never floor a positive charge to zero or round each token independently. Validate configuration and arithmetic for overflow. Retain exact observed usage for reconciliation.

Feature counters use their own explicit units: characters, milliseconds, images, or actions. Do not mix units in one counter.

### 2.5 Git-managed pricing and calculation

The three runtime configuration files are `config/usage/provider-prices.json`, `config/usage/usage-fx.json`, and `config/usage/usage-free-v1.json`. Their editable source of truth is Git; see the [configuration guide](../../config/usage/README.md) for the implemented schema and commands. Split the price catalog by provider only when its size warrants it. Deploy the selected files together as an immutable configuration bundle, validate all references before activation, and use the supported backend/worker reload or recreate procedure. Record a schema version, content hash, and available release/Git identity. Hot reload is not required.

A price profile binds a server-owned account reference, provider, endpoint/protocol, region, requested/allowed returned model, native billing currency, plan, and allowed paid options. Each rate has an explicit meter/unit, decimal-string price, and denominator. Keep tariff applicability, evidence/review status, vendor quantity increments/minimums, and billing entity scope explicit. An observed research date is not a tariff effective date. Unknown prices remain unresolved; explicit zero external-API cost requires a verified local deployment binding and still receives resource controls.

Provider adapters capture and normalize usage into disjoint quantities. The shared pricing module applies the selected tariff and FX policy for both bounded reservations and settlements. New rates or an already supported profile can be configuration-only changes after validation; new protocols, usage semantics, or unsupported billing rules require code and verification. Do not add arbitrary formulas or executable expressions to configuration.

Each submitted `UsageAttempt` retains the selected profile/binding, exact rate and FX snapshots, applicable billing rules, calculation/normalization versions, and observed usage. PostgreSQL stores these immutable accounting snapshots together with usage and reservations; editable prices remain in Git-managed files. Later price edits or Git rollbacks do not rewrite historical attempts or reset allowance windows. Recheck queued work before submission; new stream liability must use the applicable tariff and sufficient funding without silently repricing earlier submitted work. Reconcile later vendor corrections through explicit adjustments. A catalog rollback cannot restore an expired vendor tariff; unresolved price-boundary selection requires conservative funding.

Validate candidate configuration and show a cost-change preview before deployment. Reject ambiguous active matches, unsupported units/rules, invalid money, missing required FX/bounds, and reference or synthetic profiles selected for paid production use. The supplied `provider-prices.reference.json` is research input; its `arithmetic_ready` field only establishes arithmetic readiness. It is not production approval. No production prices, FX factor, budget amounts, or new feature enablement are approved by this design update.

The owner approved a lightweight offline check and preview. Keep the implementation to one local command that reuses the runtime configuration loader/validator and the same pricing functions used for reservations and settlement. Report configuration errors with the affected profile/field and print a small, fixed set of synthetic usage examples. When an old configuration is supplied, show its costs beside the candidate configuration's costs. Use plain text output; additional services, UI, simulation infrastructure, or a dedicated CI/deployment workflow are outside this tool's scope.

For example, a hypothetical input rate changing from USD 0.30 to USD 0.40 per million tokens changes the input component for 10,000 tokens from USD 0.003 to USD 0.004. This is a synthetic arithmetic example, not a new vendor price or a full request bill. The command does not submit provider work or verify prices against a live vendor. Continue using ordinary Git review and the existing backend/worker deployment procedure; a commit alone does not change running configuration. The implemented offline command is `python scripts/check_usage_config.py`; use `--previous /path/to/previous/usage` to compare against an earlier configuration bundle.

## 3. Architecture

Add a small usage service inside the existing backend. Keep the current provider integrations and the `llm_service` singleton.

```mermaid
flowchart TD
    A["Request or queued job"] --> B["Authenticate and apply request limits"]
    B --> C{"Reusable authorized result?"}
    C -->|Yes| D["Return existing result"]
    C -->|No| E{"Atomically reserve allowance and capacity"}
    E -->|Denied| F["Return limit and recovery information"]
    E -->|Allowed| G["Call approved provider"]
    G --> H{"Usage outcome known?"}
    H -->|Yes| I["Settle cost and release unused allowance"]
    H -->|No| J["Keep uncertain reservation for reconciliation"]
```

### Required boundaries

- The API layer authenticates, validates input, applies action/request limits, and establishes an operation.
- The provider boundary reserves the maximum bounded charge before starting each billable attempt.
- Workers recover the initiating account and operation from durable job records.
- All workers share PostgreSQL accounting; Python dictionaries, semaphores, and frontend state are not authoritative for budgets.
- Every hosted provider call requires a valid `UsageContext`. Missing context rejects paid work.
- Pass immutable context explicitly. Never store the current user on the shared `llm_service` singleton.
- Administrative and scheduled operations use an explicit system allowance and the global budget. They do not receive an unlimited bypass.

A context should contain the authenticated subject, operation ID, feature, and policy version. Resolve provider/model and pricing on the server. Persist provider request/task IDs when available.

### Database transaction rule

Use:

1. A short transaction to check/reserve allowance and capacity.
2. Commit and close the session.
3. Provider or queue work without an open SQL transaction.
4. A fresh short transaction to settle or release.

This matches the repository's existing database-session invariant. PostgreSQL row locking supports atomic admission, and concurrent tasks need separate SQLAlchemy sessions. [S9](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/docs/playbooks/async-database-session-boundaries.md) [E2](https://www.postgresql.org/docs/current/explicit-locking.html) [E3](https://docs.sqlalchemy.org/en/20/orm/extensions/asyncio.html#using-asyncsession-with-concurrent-tasks)

## 4. Durable accounting and race handling

### 4.1 Accounting models

These models are implemented in `app/models/usage/orm.py`; the ledger service owns their atomic transitions.

| Model              | Purpose and essential fields                                                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UsageSubject`     | Stable global/user identity and synchronization row across reset windows; bounded active/queued counts.                                                                                 |
| `UsageBucket`      | Subject, meter, unit, period start/end, used units, reserved units. Unique on subject + meter + period; policy versions must not form a fresh quota key.                                |
| `UsageOperation`   | One user action: owner, feature, idempotency key, request fingerprint, policy version, state, job/result reference, timestamps. Unique on owner + feature + idempotency key.            |
| `UsageAttempt`     | One actual provider submission: operation, attempt number, approved provider/model, price snapshot/version, bounded inputs/outputs, provider request ID, observed usage, outcome state. |
| `UsageReservation` | Allocation from an operation/attempt to a bucket, reserved amount, settled amount, settlement state. This records which daily/monthly/global buckets must be adjusted together.         |

Keep schemas compatible with local SQLite metadata creation. Put PostgreSQL-specific locking/upsert code in the hosted usage service. Reuse existing job leases where suitable; do not introduce a new task-queue framework.

Store metadata needed for accounting, not prompts, transcripts, audio, or provider credentials. Account deletion must not erase global spending or unresolved external work; integrate retention/pseudonymization with the existing deletion flow.

### 4.2 Atomic admission

Create or recover the parent operation atomically using its account-scoped idempotency key. Claim its action allowance and operation/session capacity once. For every chargeable provider attempt:

1. Validate the server-owned model, input/output bounds, price version, and intended maximum work.
2. Create missing subject/bucket rows safely under their unique constraints.
3. Lock subjects and applicable buckets in a consistent order: global, then user, then meter/window. Use the same order for reservation and settlement.
4. Require `used + reserved + requested <= effective_limit` for every applicable monetary budget and billable-unit allowance. Do not charge another parent action unit for a retry or child call.
5. Claim any required provider-attempt capacity in that transaction. Bound parallel children separately; start with 2 active provider attempts per account and 8 globally, or stricter existing limits. Do not hold child-attempt slots while waiting to acquire them for a parent. Stable subject locking prevents midnight from resetting concurrency.
6. Persist the reservation and claim submission ownership. Write a `submission_started` transition before external I/O, commit, and close the session before calling the provider. If a crash leaves submission uncertain, do not automatically replay it.

Set short SQL lock timeouts. A database admission failure produces an unavailable response and **zero new upstream calls**. Retry a rolled-back transaction only before submission; never replay the provider call as part of a transaction retry.

For a queued transcription job, admission reserves its action unit and expected cost plus a **queued-job slot**, not an active slot. Dispatch atomically moves `queued → active`, releases the queued slot, acquires operation/attempt capacity once, and reuses the monetary hold. Cancellation before submission releases the unused hold and queued slot.

Before dispatch, recheck account status, provider policy, emergency stop, and the currently applicable tariff. If the approved model or price changed, adjust the unsubmitted attempt's hold and price snapshot atomically; if the new reservation cannot be funded, stop the job before submission. Do not rewrite historical price snapshots after submission.

### 4.3 Settlement, retries, and uncertainty

| Situation                                                      | Required behavior                                                                                                                         |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Provider returns trustworthy usage                             | Calculate actual cost using the captured price version; settle exactly once and release the proven unused amount.                         |
| Provider has no detailed usage report                          | Use the documented, conservative charge supported by submitted work and the bounded tariff; mark the measurement as estimated.            |
| Validation fails before submission                             | Release unused monetary reservations; apply the documented action-attempt policy consistently.                                            |
| Timeout, cancellation, worker crash, or lost provider response | Mark the attempt uncertain; retain its possible charge until reconciled.                                                                  |
| Repeated settlement event or worker redelivery                 | Idempotent no-op after the first completed transition.                                                                                    |
| User retries the same action with the same key                 | Return the existing result/status, or the recorded uncertain outcome; do not submit again automatically.                                  |
| Same key with different input                                  | Reject with a conflict. Bind keys to account + feature + a bounded request fingerprint.                                                   |
| Explicit new retry or provider fallback                        | Create another bounded attempt and reserve its additional possible cost.                                                                  |
| Actual cost exceeds the reserved bound                         | Record the full actual amount, alert, and pause the affected provider/policy; never truncate the ledger to make the cap appear satisfied. |

The OpenAI Python SDK documents automatic retries. Disable opaque SDK retries on metered calls, for example with `max_retries=0`, and route permitted retries through the usage service. Audit all other SDKs as well. Existing `empty_content_retries` and fallback paths must also be counted. [S3](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/core/llm.py) [E4](https://github.com/openai/openai-python#retries)

A lease expiration is not proof that a remote job stopped. Reclaim execution capacity only after confirmed termination or an enforced maximum lifetime; preserve monetary uncertainty separately. Recovery should reconcile a known provider job ID instead of submitting the whole job again.

Across a process crash, exactly-once external execution cannot be assumed unless the provider supports it. If submission may have occurred, keep the operation uncertain. Provider idempotency keys can strengthen this boundary where supported.

## 5. Provider coverage: complete supported paths even when launch switches are off

The table below is a required implementation map for the supported provider inventory. Cover every actual submission, including work triggered by prefetch, automatic pronunciation, and batched AI features. Image generation, transcription, realtime conversation, and OCR require complete metering, limits, failure recovery, and client integration in this implementation even though their first-release switches are off. Test those integrations in an enabled test configuration as well as verifying zero submissions while disabled. Keep an explicit provider/model support inventory so later operator configuration cannot accidentally expose an unintegrated path.

| Area                                              | Existing integration seam                                                                       | Required implementation                                                                                                                                                                 |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text AI                                           | `app/services/core/llm.py`; explanation/context, practice, AUI, collection, and related callers | Require usage context in all completion paths; enforce input/output bounds; retain usage before reducing a response to a string; handle usage-only streaming events.                    |
| Library organization and other multi-call actions | `library_collection_intent_service.py`                                                          | Keep one parent action and charge every taxonomy, assignment batch, retry, and fallback. Preflight the bounded workflow; do not apply partial collection changes if allowance runs out. |
| Images                                            | Image router and `ImageGenerationService`                                                       | Attribute the owner, check cache first, reserve only the generation owner, preserve deduplication, and charge every actual generation attempt.                                          |
| HTTP TTS                                          | Speech router and `SpeechSynthesisService.synthesize()`                                         | Pass user context; reserve text/cost before submission; settle through the streaming response cleanup lifecycle.                                                                        |
| Interactive TTS                                   | `speech_synthesis/interactive/module.py` and provider adapters                                  | Reserve a session slot; admit text before each utterance/upstream chunk; enforce characters and inner-operation rates across reconnects.                                                |
| Live captions                                     | `realtime_caption/module.py`                                                                    | Meter server-accepted audio before forwarding it; enforce shared audio allowance, session duration, and idle limits.                                                                    |
| Live conversation                                 | `realtime_conversation/module.py` and Gemini adapter                                            | Bound input and generated output; reserve before further work; add normalized provider usage observations.                                                                              |
| Voice Lab and legacy Deepgram                     | Voice Lab HTTP router, direct provider service, legacy WebSockets                               | Protect authentication/model selection and direct calls; keep legacy routes disabled until complete.                                                                                    |
| Podcast/audiobook transcription                   | Existing persisted user-owned transcription jobs and runners                                    | Persist operation/reservation ownership; verify duration; reuse job/transcript results; reconcile remote submissions.                                                                   |
| OCR                                               | OCR job/service and configured provider factory                                                 | Meter externally billed OCR by validated pages/images; enforce resource limits for local OCR; carry the initiating account through jobs.                                                |
| Internal ASR workers                              | Remote transcription service/API-key endpoints                                                  | Keep service-only. Carry trusted operation references; do not expose a public path around hosted admission or charge both coordinator and worker for the same provider work.            |

The code already includes batched collection AI, multiple independent voice integrations, and an optional external OCR provider, so one decorator on the main chat route is insufficient. [S10](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/content/subscription/library_collection_intent_service.py) [S11](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/docs/playbooks/voice-integrations.md) [S12](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/content/ocr/provider_factory.py)

### Model and input controls

Resolve providers, models, voices, image sizes/counts, and expensive options from the free policy. Reject client-selected unapproved variants.

Validate the real input submitted to the vendor. For media URLs, bound downloads and verify staged media duration; do not trust caller/RSS duration fields. Hosted transcription must reject arbitrary provider URLs/key overrides, while any existing personal self-host configuration remains governed by its explicit deployment mode. [S11](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/docs/playbooks/voice-integrations.md)

Use feature-specific work bounds. For example, library taxonomy currently has a larger output allowance than a short explanation. Do not silently apply a universal 2,048-token cap that breaks existing features; price and bound each supported operation. [S10](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/content/subscription/library_collection_intent_service.py)

The price catalog must cover uncached/cached input where applicable, output including provider-specific reasoning billing, audio input/output, image variants, OCR units, billing increments, and minimum fees. Unknown or unbounded combinations remain unavailable on the hosted free plan. Explicitly zero-priced local work still needs CPU/GPU/concurrency controls.

## 6. Streaming and long-running jobs

### Live usage rules

- Reserve the next bounded interval **before** forwarding more audio or text. A 15–30 second interval is a starting engineering choice only for providers whose input and output liability can be bounded that way.
- Include the maximum possible output and provider shutdown/rounding allowance in the reservation.
- Renew early. On failed renewal, stop forwarding input, cancel/close upstream work, send a safe terminal limit event, and settle what is known.
- If the provider cannot enforce a bounded interval/turn, reserve a bounded whole session or keep that integration unavailable until it can be bounded.
- Do not write to PostgreSQL for every audio frame or token. Batch accounting at the bounded reservation interval or utterance.
- Concurrency covers the complete stream/worker lifetime. An HTTP handler returning a stream object is not completion.
- Disconnecting, stopping playback, or discarding output does not refund already submitted work.
- Reconnects use the same account windows. Quota exhaustion must not cause automatic reconnect loops.

The existing voice-session “active seconds” are client-reported learning telemetry, unsuitable for quota authority. Gemini's adapter also needs usage observations added to its current event normalization. [S13](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/voice_interfaces/voice_session.py)

### Jobs and automatic work

Persist initiating user, operation ID, reservation/attempt reference, and provider task ID. Recheck authorization and pause state when a queued job starts. Cancel unsubmitted queued jobs cleanly.

Every automatic action needs a budget owner. Background prefetch must not become free unlimited generation. Cached material is reused without a fresh provider charge; multiple waiting clients must not each fund one shared provider call. If a race still causes two actual vendor calls, account for both costs and fix deduplication rather than hiding one from the ledger.

## 7. API and user experience

### 7.1 Usage endpoint

Add authenticated `GET /api/usage` for the current account only. Return:

- `policy_id`, policy version, and server time.
- Email-verification eligibility and whether company-funded AI is available. An unverified account can read its status without receiving or reserving AI allowance.
- Safe per-feature availability metadata derived from effective server configuration: feature ID, enabled/available state, configuration version, and a stable unavailable reason where appropriate. No vendor credentials or operator-only configuration is exposed. Clients use this to activate already implemented flows without a new build.
- Per-feature units, used/reserved/remaining amounts, and daily/monthly reset times for offered features. Disabled capabilities are not presented as usable allowances.
- A shared AI availability state, so the UI can explain an internal account budget limit even when a feature counter remains positive.
- Current limiting reason and recovery actions.
- `monetization_enabled: false` and `available_actions: ["wait"]` for v1.

Do not return vendor keys, raw prices, other users' usage, or the global dollar budget. This endpoint informs the UI; the backend still rechecks every admission.

### 7.2 Error contract

Raise the existing `ApplicationError` with safe params and headers. Its handler preserves the error envelope; generic `HTTPException` handling can replace a specific quota code with a generic rate-limit code. [S7](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/models/core/schemas.py#L9-L31)

| New code                            | HTTP | User action                                                                                  |
| ----------------------------------- | ---- | -------------------------------------------------------------------------------------------- |
| `usage.rate_limited`                | 429  | Wait briefly; include `Retry-After` and a bounded delay.                                     |
| `usage.concurrency_limited`         | 429  | Finish/cancel another operation; do not repeatedly auto-start work.                          |
| `usage.quota_exhausted`             | 429  | Show the limiting allowance and reset time; no automatic generation retry.                   |
| `usage.temporarily_unavailable`     | 503  | Explain that AI is temporarily unavailable; preserve non-paid functionality.                 |
| `usage.operation_conflict`          | 409  | Resolve the existing operation or use a new action after user intent changes.                |
| `usage.email_verification_required` | 403  | Verify the account email before starting company-funded AI work; do not automatically retry. |

Example, with placeholders for runtime values:

```json
{
  "error": "usage.quota_exhausted",
  "message": "Your free AI allowance has been used.",
  "params": {
    "feature": "text_ai",
    "limit_type": "daily",
    "reset_at": "<ISO-8601 UTC>",
    "available_actions": ["wait"]
  },
  "retryable": false,
  "request_id": "<server request ID>"
}
```

When several allowance windows block work, report the next time the known blocking user allowances can permit the action; do not promise that a daily reset fixes an exhausted monthly allowance. A global pause or uncertain recovery should not promise a reset time the server cannot establish.

For SSE/WebSocket failures after the connection starts, extend the existing stream error/terminal protocol; HTTP status handling alone cannot convey the new limit. Add safe quota codes and reset/retry metadata to the voice error allowlist.

### 7.3 Client work

| Existing location                                                 | Change                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/api/src/auth.ts`                                        | Preserve the existing `ApiError` code/params contract; do not treat quota errors as token-refresh failures.                                                                                                                                                                   |
| New `packages/api/src/endpoints/usage.ts`                         | Typed usage snapshot endpoint.                                                                                                                                                                                                                                                |
| `packages/api/src/endpoints/speechSynthesis.ts`                   | Retain quota codes and params; its current allowlist otherwise turns unknown errors into a generic speech failure.                                                                                                                                                            |
| `packages/shared/src/utils/actionFailureFeedback.ts`              | Match usage codes before generic 429/503 mapping.                                                                                                                                                                                                                             |
| Web/Mobile/Desktop feature entry points and presentation adapters | Implement enabled flows for all scoped features, consume server capability metadata, hide generating entry points while disabled, and render allowance/reset/concurrency/disabled messages consistently. No new client build for later activation of already supported flows. |
| Existing i18n locale files                                        | Add localized limit, reset, and temporary AI-unavailable messages.                                                                                                                                                                                                            |
| `app/app_factory.py` CORS expose headers                          | Expose `Retry-After` if clients read the header.                                                                                                                                                                                                                              |
| OpenAPI-derived client schemas                                    | Regenerate with `pnpm turbo gen:types` after Pydantic changes.                                                                                                                                                                                                                |

These are existing integration points, not a request to replace the current error system. Ensure feature-specific exception wrappers propagate usage errors instead of converting them into a generic provider failure, caching an empty success, or triggering a retry. [S7](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/models/core/schemas.py#L9-L31) [S14](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/packages/shared/src/utils/actionFailureFeedback.ts#L246-L282)

On the settings/account screen show “Free plan,” remaining feature allowances, and reset times. At exhaustion show a message such as “You've used today's free AI allowance. It resets at 8:00 PM.” Calculate the time dynamically.

Keep reading, existing content playback, downloaded material, cached results, and non-generating learning actions usable. Do not show a purchase/upgrade button until those actions actually work. Any AI auto-pronunciation/prefetch should pause without repeated warnings once blocked.

For Desktop Local-Only mode, cloud-funded AI requires a cloud account and the hosted guard. Never distribute company provider keys to the local sidecar. Local-only startup and SQLite metadata creation must continue to work. [S15](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/security/auth_deps.py#L47-L65)

## 8. Implementation sequence and file map

The owner has authorized these implementation stages with a separate verified commit for each completed block. Once authorized, implement in reviewable stages. Intermediate stages may keep incomplete features unavailable, but the agreed implementation is not complete until all scoped features pass their enabled and disabled acceptance criteria.

| Stage                                             | Deliverable                                                                                                                                                                                                                                              | Main locations                                                                                                                  |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 0. Close bypasses                                 | Authentication and explicit hosted allowlist; image generation, audio transcription, realtime conversation, OCR, and legacy sockets closed; inventory all paid submissions                                                                               | Hosted feature/policy boundaries, voice router registration, `app/api/security/websocket_auth.py`, direct provider adapters     |
| 1. Policy and durable guard                       | `free_v1`, configurable USD budgets and product limits, verified-email eligibility, required prices, portable ORM, Alembic migration, reserve/settle/recovery, global pause                                                                              | New `app/services/usage/`, `app/models/usage/`, `app/config.py`, `alembic/versions/`                                            |
| 2. Text AI and images                             | Context propagation, bounded attempts, cache/deduplication ownership, image/product meters, explicit retries, and settlement; image exposure remains off at launch                                                                                       | `app/services/core/llm.py`, AI callers, image service/router                                                                    |
| 3. Speech, realtime voice, transcription, and OCR | Complete provider/utterance/session/job admission, verified input, appropriate meters, bounded cost holds, cancellation/uncertainty recovery, and configuration switches for all supported paths; retain default-off hosted exposure                     | `app/services/voice/`, transcription services/jobs, OCR services/routers, safe provider discovery                               |
| 4. Client behavior                                | Implement feature flows and server-driven availability for all scoped features, usage snapshot, verification-required feedback, quota/reset UI, localized copy, and HTTP/stream/job errors. Preserve device pronunciation independently of paid switches | Usage router/schemas, `packages/api`, `packages/shared`, Web/Mobile/Desktop presentation, locales                               |
| 5. Full acceptance, pilot, and launch             | Validate every scoped feature with switches on and off using fakes, PostgreSQL race tests, config-only client activation, tariff reconciliation for selected live providers, and explicit production configuration                                       | Isolated process/client acceptance harnesses and `docs/playbooks/hosted-usage.md`; deployment configuration selected separately |

Implemented service boundaries under `app/services/usage/`:

- `configuration.py` and `capabilities.py`: validate the versioned policy and resolve effective feature availability.
- `pricing.py`: normalize rates and calculate bounded reservations and actual charges.
- `service.py`: ownership, atomic admission, idempotency, settlement, and safe cancellation.
- `recovery.py`: reconcile unfinished attempts from durable provider references without resubmission.
- `runtime.py`: immutable context types and request/job ownership; portable ORM and schemas live under `app/models/usage/`.
- `chat.py`, `media.py`, `speech.py`, and `live.py`: enforce the relevant provider submission and lifecycle contracts.

Avoid creating an invoicing system, credit wallet, checkout service, new distributed queue, or new admin dashboard in this task. Reuse logging and existing operator mechanisms; add only the small diagnostics needed to inspect usage and pause paid work.

Before implementation, inspect current source with a targeted search for provider submissions and bypasses, including `AsyncOpenAI`, `chat.completions.create`, `generate_content`, `live.connect`, `dashscope`, `httpx`, and `websockets.connect`. Include tasks/prefetch that call these indirectly. This plan's map is a starting inventory, not permission to assume it is exhaustive.

## 9. Verification and acceptance criteria

Use mocked/fake providers for automated tests; do not consume production API credits. Run real PostgreSQL integration tests for race behavior rather than relying only on SQLite. All scoped capabilities must pass enabled-path metering, quota, error, cancellation, and recovery coverage under explicit test configuration, including those whose first-release switches are off. Disabled-path denial tests are additional coverage and cannot replace enabled-path acceptance.

| Test                                                       | Required result                                                                                                                                                                                                          |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Hosted request or automatic work for a disabled feature    | No product generation entry point and zero upstream calls, even for a verified user with remaining budget.                                                                                                               |
| Each scoped feature enabled in test configuration          | Ownership, product and cost limits, idempotent settlement, provider errors, cancellation, and uncertain-outcome recovery work end to end with fakes. Production default-off status is not a reason to skip these checks. |
| Config-only activation of an already supported feature     | After the supported backend configuration reload, the same client build observes capability metadata and exposes its implemented flow. No code edit, accounting migration, or native/Web rebuild is required.            |
| Disable a feature with queued/active work                  | New starts/retries/renewals stop; unsubmitted jobs release safe holds; active work stops within its funded bound; existing liabilities still settle/reconcile.                                                           |
| Paid speech disabled                                       | No paid provider in hosted speech discovery and zero paid TTS submissions, including direct requests and auto-pronunciation. Device pronunciation remains available; no silent provider/source fallback.                 |
| Paid speech enabled                                        | Verified account, approved provider/model, global paid enablement, valid pricing/budgets/product limits, and character/rate/concurrency admission are all required. Stream cleanup retains already incurred liability.   |
| Unverified email                                           | No company-funded AI grant/reservation/submission; login, usage eligibility status, and ordinary learning remain available.                                                                                              |
| Successful durable email verification                      | Only the verified authenticated account becomes eligible; limits still apply and no client-declared verification flag is trusted.                                                                                        |
| Two simultaneous requests compete for the last allowance   | At most one gets admission; disallowed work makes no upstream call.                                                                                                                                                      |
| Multiple users compete for the final global allowance      | The global cap is enforced atomically across workers.                                                                                                                                                                    |
| Same user on Web and Mobile                                | Both consume the same allowance and concurrency slots.                                                                                                                                                                   |
| Duplicate action, job redelivery, duplicate settlement     | No duplicate provider submission or accounting transition.                                                                                                                                                               |
| SDK retry, empty-response retry, fallback                  | Each additional attempt reserves cost/units; the action allowance and parent slot are claimed only once.                                                                                                                 |
| Queued job dispatch or cancellation                        | Exactly one queued-to-active transition; the existing cost hold is reused and checked against the applicable tariff.                                                                                                     |
| Positive charge below one micro-dollar                     | Upward rounding preserves a nonzero charge without per-token rounding or integer overflow.                                                                                                                               |
| Lost response after submission / worker termination        | Possible cost remains accounted for; recovery does not blindly resubmit or refund.                                                                                                                                       |
| Stream exhaustion, disconnect, reconnect                   | Upstream work stops within the reserved bound; reconnect does not reset allowance.                                                                                                                                       |
| Midnight/month boundary with active work                   | Old reservations remain valid; new work uses new windows; concurrency does not reset.                                                                                                                                    |
| Unknown price, invalid policy, DB admission outage         | No new paid provider work.                                                                                                                                                                                               |
| Excessive input, hidden reasoning/output, unapproved model | Rejected or bounded before provider submission.                                                                                                                                                                          |
| Cached result with exhausted allowance                     | Authorized reuse works without another generation charge.                                                                                                                                                                |
| Multi-call collection/prefetch workflows                   | Every attempt is owned and metered; partial proposals are not applied on failure.                                                                                                                                        |
| Legacy unauthenticated socket and worker endpoints         | No company-funded provider connection through an unguarded route.                                                                                                                                                        |
| Speech/voice-specific error adapters                       | Correct quota/reset message; no generic failure or reconnect/retry loop.                                                                                                                                                 |
| Account deletion or policy change                          | Global historical spend and unresolved liability remain; no fresh allowance through a version change.                                                                                                                    |
| Database pool size 1                                       | No connection is held over provider calls, queue waits, or streams.                                                                                                                                                      |
| Desktop Local-Only startup                                 | New metadata does not break SQLite initialization; no hosted secret exposure.                                                                                                                                            |

Reuse existing route-auth, WebSocket, speech, API-error, and database-session tests, extending them at the smallest useful layer. Add a provider-call inventory/coverage check for registered billable routes and adapters. Run focused backend/client checks first; broaden only for changed shared contracts or required repository gates.

Acceptance is based on observed provider-call counts and durable accounting, not merely a 429 response appearing in the UI.

## 10. Rollout and operations

1. Apply additive migrations and deploy the guard with paid-provider admission disabled until policy/pricing validation succeeds.
2. Protect or disable legacy bypasses, then verify the complete supported-provider inventory, including successful enabled-path acceptance for every scoped default-off feature.
3. Configure the four real monetary ceilings, approved models, and explicit product allowances before an invited pilot. Require trustworthy completed email verification before company-funded AI admission. Keep image generation, audio transcription, realtime conversation, and OCR off for the first hosted release; paid speech remains an independent operator choice, initially off.
4. Measure product allowances and vendor usage together. Review unknown outcomes, underestimates, concurrency waits, rate-limit hits, and interrupted sessions.
5. Compare estimated/settled usage against provider records; correct price catalog or reservation bounds before expanding access.
6. Tune allowances without resetting already consumed usage. Record policy versions and effective changes.
7. Enable public free access only after the acceptance criteria and signup-abuse controls are ready. Later, activate an already implemented feature through its backend switch and valid provider/pricing/allowance configuration, using the existing supported reload/recreate procedure and the same client build. Recheck actual provider tariffs and operational readiness at activation; new unintegrated provider/model combinations are not config-only changes.

Use daily/monthly global cost alerts, for example at 50%, 80%, and 95%, and a hard application admission stop at the configured ceiling. The stop must block new attempts and stream renewals; an emergency stop should also signal active workers/sessions to terminate within their reserved bounds.

If accounting becomes unavailable, new paid work stops. Existing sessions stop before exhausting their already reserved liability. Existing cost reservations are retained for recovery.

**Rollback:** turn off paid-provider admission or affected features, retain the accounting tables, and keep ordinary learning available. Do not roll back to an unguarded version that can spend with the same production keys.

### Account creation and email verification

Per-account limits alone cannot prevent someone from creating many accounts; keep the global budget as the final cost backstop. Current source has Turnstile registration verification integrated, but actual deployment enablement has not been assessed. Email verification/delivery remains separate work; see the current `docs/playbooks/environment-configuration.md` public-signup section.

The owner confirmed that verified email is required before receiving company-funded AI allowance, with Resend integration planned later. The snapshot has an `is_verified` field but no completed verification requirement in the authenticated principal flow. [S16](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/models/auth/user_orm.py#L41-L53)

- Build the backend eligibility boundary alongside usage accounting and expose verification-required status/feedback without blocking ordinary login or learning.
- Require durable server-validated verification before granting/reserving AI allowance or starting paid work, including dispatch of queued work. A client flag or a successful email send is not proof of verification.
- Existing unverified accounts must also complete verification; do not bulk-mark them verified or create an unlimited exception. Preserve existing usage across the eligibility transition.
- Resend sender/domain configuration and backend-only credentials are needed when implementing mail delivery, not for developing the usage ledger with fakes. Until a trustworthy verification flow is available, do not open funded AI admission to unverified accounts.

## 11. Future subscriptions and credits

Keep one seam now:

```python
resolve_usage_policy(authenticated_user_id) -> UsagePolicy
# V1: free_v1
# Later: resolve real subscription entitlements and eligible grants.
```

Later subscription plans can change allowances and approved features. Purchased credits require their own grant/ledger semantics, expiry rules, and consumption order. **Customer credits and provider micro-dollar accounting are different units.**

Upgrade/credit fulfillment must be idempotent and server-verified. Buying more allowance must not bypass traffic, concurrency, model restrictions, or the application's global safety budget.

The API can expose additional recovery actions only when that future functionality is available. V1 needs neither fake paid plans nor a dormant checkout implementation.

## 12. Scope and practical limits

This design protects company-funded provider calls admitted through LumoraLingo. It does not itself cap hosting, storage, downloads/egress, or use of a leaked key outside the application.

Application dollar accounting depends on correctly bounded work and a maintained tariff catalog. Delayed/uncertain provider billing can differ from estimates. Preserve conservative reservations, reconcile with provider records, and use provider hard caps where supported. Do not promise an exact invoice ceiling from an estimated application ledger alone.

**Completion definition:** every scoped supported hosted capability, including image generation, audio transcription, realtime AI conversation, and OCR launched with switches off, has authenticated ownership, atomic allowance reservation, bounded work, durable settlement/recovery, implemented client flows, and usable limit feedback on Web, Mobile, and Desktop where supported. Both enabled and disabled acceptance paths pass. Already supported features can later be activated through validated backend configuration without adding their missing guard/client implementation. The owner authorized implementation on October 30, 2026; completion requires the acceptance evidence above.

---

## Source references

All repository links below point to the reviewed commit rather than the moving dev branch.

- [S1 — Self-host backend environment and PostgreSQL](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/deploy/self-host/compose.yml#L32-L71).
- [S2 — Nginx rate definitions](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/deploy/self-host/gateway/nginx.conf#L56-L61) and [route application](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/deploy/self-host/gateway/server-locations.conf#L57-L139).
- [S3 — Shared LLM clients, retries, completion and streaming methods](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/core/llm.py).
- [S4 — Image generation route](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/ai_tools/images.py#L43-L54) and [HTTP synthesis route](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/voice_interfaces/speech_synthesis.py#L151-L170).
- [S5 — Upload/transcription settings](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/config.py), [transcription limiter](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/transcription/job_limiter.py), and [collocation admission](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/learning/collocation_detection_service.py).
- [S6 — Cache fallback to memory](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/core/cache_service.py#L23-L42).
- [S7 — Error envelope](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/models/core/schemas.py#L9-L31), [ApplicationError](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/core/observability.py#L82-L108), and [exception handlers](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/app_factory.py#L766-L834).
- [S8 — Legacy voice route registration](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/voice_interfaces/deepgram/router.py), [outer registration](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/voice_interfaces/__init__.py#L11-L18), [streaming TTS](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/voice_interfaces/deepgram/streaming_tts.py#L11-L37), [voice agent](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/voice_interfaces/deepgram/voice_agent.py#L13-L45), [unified agent](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/voice_interfaces/deepgram/unified_agent.py#L21-L54), and [application setup](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/app_factory.py#L1308-L1317).
- [S9 — Async database session boundaries](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/docs/playbooks/async-database-session-boundaries.md).
- [S10 — Library collection AI batches and token limits](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/content/subscription/library_collection_intent_service.py).
- [S11 — Voice integration guide](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/docs/playbooks/voice-integrations.md), [direct Voice Lab providers](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/voice/voice_lab.py), [podcast transcription](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/content/podcast/podcast_transcription_service.py), [audiobook jobs](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/content/audiobook/audiobook_transcription_service.py), and [audiobook request overrides](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/content_interfaces/audiobook.py#L156-L159).
- [S12 — OCR provider selection](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/content/ocr/provider_factory.py) and [external OCR provider](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/content/ocr/paddle_vl_official_api.py).
- [S13 — Client-reported voice-session duration](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/voice_interfaces/voice_session.py) and [Gemini event normalization](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/voice/realtime_conversation/gemini.py#L186-L224).
- [S14 — Shared error presentation](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/packages/shared/src/utils/actionFailureFeedback.ts#L246-L282), [speech error adapter](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/packages/api/src/endpoints/speechSynthesis.ts#L40-L104), [voice error contract](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/services/voice/shared/errors.py), and [API client playbook](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/docs/playbooks/api-client.md).
- [S15 — Local-profile authentication boundary](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/security/auth_deps.py#L47-L65) and [local schema initialization](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/db/local_schema.py#L828-L830).
- [S16 — User verification field](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/models/auth/user_orm.py#L41-L53), [authenticated principal checks](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/security/auth_deps.py#L94-L120), and [authentication router](https://github.com/lumoralingo/lumoralingo/blob/89175e284da5e818c704e77d3cb7d494f7843478/app/api/routers/core/auth.py).
- [E1 — OWASP: Unrestricted Resource Consumption](https://api-security.owasp.org/editions/2023/en/0xa4-unrestricted-resource-consumption/).
- [E2 — PostgreSQL: Explicit Locking](https://www.postgresql.org/docs/current/explicit-locking.html).
- [E3 — SQLAlchemy: AsyncSession and concurrent tasks](https://docs.sqlalchemy.org/en/20/orm/extensions/asyncio.html#using-asyncsession-with-concurrent-tasks).
- [E4 — Official OpenAI Python SDK: Retries](https://github.com/openai/openai-python#retries).
