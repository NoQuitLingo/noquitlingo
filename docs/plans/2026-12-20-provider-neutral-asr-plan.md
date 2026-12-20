# Provider-neutral speech recognition

**Status:** Implemented in the working tree · December 20, 2026. [Isolated process acceptance](../playbooks/hosted-usage.md#isolated-process-acceptance) uses synthetic upstreams. Live model permissions, recognition quality and vendor billing require separate verification.

**Goal:** Configure five speech features with one connection, then move just Podcast Clip to another provider without changing the player, the other four routes, or their permissions.

**Clean replacement:** Ship one configuration contract across the backend, Desktop and Self-host. No dual reads, provider aliases, compatibility switches, migration scripts, or automatic edits to operator files. The steps below are a build order, not separately supported configurations.

## Operator experience

One Alibaba Cloud workspace, assuming the key is authorized for the selected models:

```dotenv
ASR_MAIN_PROVIDER=aliyun
ASR_MAIN_WORKSPACE_HOST=example-workspace.cn-beijing.maas.aliyuncs.com
ASR_MAIN_API_KEY='<workspace-key>'
ASR_MAIN_FEATURES=live_cc,podcast_alignment,dictation,clip,podcast_transcription
```

To move **only Clip** to Deepgram, replace the last line above with:

```dotenv
ASR_MAIN_FEATURES=live_cc,podcast_alignment,dictation,podcast_transcription
ASR_SHORT_PROVIDER=deepgram
ASR_SHORT_API_KEY='<clip-key>'
ASR_SHORT_FEATURES=clip
```

`MAIN` and `SHORT` are arbitrary profile names, not priorities. Two profiles can use the same provider with different credentials. There is no default provider, discovery by key presence, or automatic fallback. For a separate Alibaba recording destination, set `ASR_MAIN_FILE_HOST` explicitly; sharing a key does not establish that two hosts are interchangeable.

### One parsing contract

- Use `ASR_<NAME>_<FIELD>`. Names match `[A-Z][A-Z0-9]*`. `PROVIDER` selects a known schema; `FEATURES` is a comma-separated list of the five IDs above. A missing or empty list enables nothing. An empty installation must start without speech credentials.
- Reject unknown feature IDs, duplicate assignments, unknown providers and undeclared fields on a profile. Report the profile and field, never the input value. An incomplete credential, unsafe destination or unsupported model/operation makes the affected route unavailable, not eligible for a different profile. Unrelated valid routes still work.
- Share one parser between [Settings](../../app/config.py) and the [Self-host renderer](../../deploy/self-host/scripts/database.py). Respect explicit constructor input, then process values, then the selected dotenv file. An explicit blank wins. Keep secrets out of dumps, exceptions, logs, serialized jobs and client responses.
- Each provider owns its credential fields, destination validation, defaults and protocol. No free-form recipient names, capability flags, client-supplied provider selectors or arbitrary environment variable references.

## Runtime design

```mermaid
flowchart TD
    F[Feature and input type] --> R[Resolve one route]
    P[Validated operator profiles] --> R
    A[Registered adapters and model capabilities] --> R
    R -->|Missing or unsupported| Off[Unavailable: no audio sent]
    R -->|Supported| B[Bind destination, model and operation]
    B --> D[Capability and recipient disclosure]
    B --> G{Permission and usage checks pass?}
    G -->|No| Stop[Stop before sending audio]
    G -->|Yes| X[Run the bound adapter only]
    X --> S[Streaming session]
    X --> C[Short recording]
    X --> L[File job]
    S --> O[Normalized result or error]
    C --> O
    L --> O
```

Keep a small explicit registry, not a plugin framework, gateway, or LiveKit dependency. Resolve supported operations per **provider, model and input**. Discovery must not contact a provider, read a learner's grant or reserve quota. At admission, bind the chosen route to the request or job. Never reselect a provider after a wait, timeout, failure or restart.

| Feature                 | Required result                                                     | Initial support                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `live_cc`               | Replaceable partials, stable final segments and explicit completion | Alibaba Fun-ASR, loopback Voxtral, iFLYTEK                                                                                                 |
| `dictation`             | Short streaming session with a reliable stop and final text         | Same Web adapters; keep Android lookup on its qualified Fun-ASR path. Native iOS speech stays independent.                                 |
| `podcast_alignment`     | Final, ordered word times relative to a captured playback window    | Fun-ASR realtime initially. Require a disclosed Live CC route, not an active caption session.                                              |
| `clip`                  | Text for one recording; timing optional                             | Alibaba Fun-ASR Flash or Qwen ASR Flash, then Deepgram recorded audio. Self-hosted only until a hosted contract exists.                    |
| `podcast_transcription` | Timed segments for a long recording, with explicit input support    | Alibaba file ASR, an authenticated worker or an installed local engine. Only the qualified Alibaba route accepts publisher URLs initially. |

Alignment consumes timed words, **not a WebSocket**. A future short-recording adapter may qualify without implementing Live CC. Never fabricate word times from plain text or assume segment timestamps are sufficient. Clip follow-up questions still use Text AI and its own permission.

### Provider settings

| `PROVIDER` | Profile-specific fields and constraints                                                                                                                                                                                                                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `aliyun`   | `WORKSPACE_HOST`, `API_KEY`. Derive approved WSS and HTTPS paths. Default `REALTIME_MODEL=fun-asr-realtime`, `CLIP_MODEL=fun-asr-flash-2026-06-15`, `FILE_MODEL=fun-asr`. Allow a validated `FILE_HOST` override for the separate recording endpoint. Bind submission and polling to the same host. Never infer file access from realtime success. |
| `voxtral`  | `ENDPOINT`, optional `API_KEY` and `REALTIME_MODEL`. Keep the disclosed loopback-only, no-proxy policy.                                                                                                                                                                                                                                            |
| `xfyun`    | `APP_ID`, `ACCESS_KEY_ID`, `ACCESS_KEY_SECRET`, optional `LANGUAGE`. Sign requests inside the adapter to the approved endpoint.                                                                                                                                                                                                                    |
| `worker`   | `ENDPOINT`, `API_KEY`. Preserve worker authentication, transport restrictions, staged input and task lifecycle.                                                                                                                                                                                                                                    |
| `local`    | Use the installed engine selected by `TRANSCRIPTION_LOCAL_ENGINE`. Do not download weights or assume the standard App image contains an inference runtime.                                                                                                                                                                                         |
| `deepgram` | `API_KEY`. Implement [recorded-audio recognition](https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded) for Clip only. Pin a tested model and language policy in the adapter; do not advertise streaming, alignment or full episodes based on the vendor catalog.                                                          |

## Implementation order

### 1. Build the route contract and remove competing selectors

- [x] Replace `app/realtime_asr_config.py` with a pure `app/asr_config.py` parser. Keep the runtime registry and typed routes in `app/services/asr/`, outside the parser so rendering settings never initializes a provider. Keep provider-specific settings private. Carry a stable recipient identity, endpoint, model, protocol, operation, accepted input and secret reference. Build the routing table once per settings snapshot.
- [x] Remove `REALTIME_ASR`, the old `REALTIME_CAPTION_*` provider, allowlist, URL, key and model fields, `FUN_ASR_REALTIME_*`, `XFYUN_RTASR_*`, `PODCAST_CLIP_ASR_*`, `PODCAST_ALIGNMENT_ENABLED`, `TRANSCRIPTION_REMOTE_*` and `TRANSCRIPTION_ALIYUN_BASE_URL`. Remove the old resolvers, URL-marker shortcuts and provider spelling aliases. Keep session time limits and proxy policy as operational controls. Fixed audio format belongs in the adapter.
- [x] Retain `DASHSCOPE_API_KEY` and `DEEPGRAM_API_KEY` only for unrelated services. Neither may enable ASR. Do not change Text AI, Live Assistant, TTS, Voice Lab or native speech.

### 2. Connect captions, alignment and Clip

- [x] Reuse [caption sessions and events](../../app/services/voice/realtime_caption/models.py) and the existing three adapters. Replace [provider selection](../../app/services/voice/realtime_caption/configured.py) and hard-coded named-profile checks in [caption availability](../../app/services/voice/realtime_caption/capabilities.py). Keep the client protocol, session limits and cancellation semantics.
- [x] Remove direct Fun-ASR construction from [alignment](../../app/services/content/podcast/alignment_service.py). Preserve bounded admission, transcript revision checks, timing validation and [offset matching](../../app/services/content/podcast/alignment.py). A text-only route must never be offered for alignment.
- [x] Extract the short-recording boundary from [Clip](../../app/services/content/podcast/clip_asr.py). Preserve its in-memory audio, single submission, timeout, size bounds and optional timed spans. Add Deepgram as the second implementation, not as a special case in the podcast service.

### 3. Isolate full episodes from shared file execution

- [x] Pass one resolved file route through [capabilities](../../app/services/content/podcast/transcription_capabilities.py), [admission](../../app/api/routers/content_interfaces/podcast_transcription_routes.py), [queue and execution](../../app/services/content/podcast/podcast_transcription_service.py). No assignment means no server Podcast job, even if a local engine is installed.
- [x] Keep `PODCAST_MOBILE_TRANSCRIPTION_INPUT` and `PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR` independent. Never substitute an upload for a publisher URL or vice versa. Verify staging reachability for remote uploads. Preserve artifact expiry, cancellation and retention after uncertain submission.
- [x] Separate explicit route construction from local engine lifecycle in the [engine factory](../../app/services/transcription/__init__.py). Preserve local tuning, worker service keys, job limits and staging controls. [Audiobooks](../../app/api/routers/content_interfaces/audiobook.py), [worker requests](../../app/api/routers/content_interfaces/transcription.py), local Desktop and benchmarks must not inherit a Podcast credential. Authenticate explicit delegation independently and only for its exact approved destination.

### 4. Enforce the actual destination

- [x] Use the same route for [client availability](../../app/services/core/client_capabilities.py), [consent](../../app/services/core/ai_consent.py) and execution. Replace literal Alibaba disclosures. Keep one Podcast subtitles choice covering both recipients, plus separate Clip and dictation choices. Validate the current disclosure on opt-in without changing how saved feature choices are stored or checked.
- [x] Bind the initiating grant. Recheck it after queues, before opening an upstream and before sending prepared or buffered audio. Revoking and re-enabling must not authorize work started under the old grant.
- [x] Match hosted provider, account, model, endpoint and protocol exactly across [live usage](../../app/services/usage/live.py), [file usage](../../app/services/usage/media.py), [publisher jobs](../../app/services/usage/publisher_transcription.py) and [recovery](../../app/services/usage/recovery.py). Keep existing tariff identities distinct from profile names. No new hosted charges without an approved contract. Recover only the original task using its original binding; if unavailable, retain the unresolved hold rather than resubmit.

### 5. Cut over tooling and documentation together

- [x] Forward only the validated fields of selected profiles to private `app.env`, never wildcard-copy `ASR_*`. Update [Desktop environment construction](../../apps/desktop/src/main/managedBackendEnv.ts) to clear inherited routes for disabled domains and prevent redirecting a saved secret. Block accidental reloading from dotenv in isolated processes. Update [caption diagnostics](../../scripts/diagnose_realtime_captions.py), [test isolation](../../tests/conftest.py), [hosted fixtures](../../tests/helpers/usage_process_backend.py), [mobile mutation](../../scripts/run_mobile_learning_mutation_e2e.py) and [packaged Desktop checks](../../apps/desktop/scripts/verify-linux-package.mjs).
- [x] Update both environment templates, Self-host README, [configuration](../playbooks/environment-configuration.md), [voice](../playbooks/voice-integrations.md), [Podcast runtime](../playbooks/podcast-system-runtime.md), [deployment modes](../playbooks/podcast-transcription-deployment-modes.md) and [proxy guidance](../playbooks/setup-proxy-client.md). Bump the [installed Runtime version](../../deploy/self-host/runtime-version) with the renderer/template changes. Keep the first-run draft's four sections; show the simple profile and link to advanced examples. Installer behavior is a separate task.

## Acceptance checks

| Scenario                                                              | Required evidence                                                                                                                                                        |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Empty configuration, key only, malformed profile, duplicate ownership | No implicit route. Reject ambiguous configuration before publishing environment files. No leaked secrets, including explicit blank overrides.                            |
| One profile, five features                                            | Correct model and destination per operation. A file-host override changes only file submission and polling.                                                              |
| Two profiles with the same provider                                   | Use different fixture keys and workspaces. Verify each operation reaches only its own host with its own key.                                                             |
| Move only Clip to Deepgram                                            | Only Clip changes recipient. Saved choices stay in effect. Timeout or malformed response causes no second submission. Other four routes are unchanged.                   |
| No Alibaba credentials                                                | Loopback Voxtral captions and a prepared worker with mobile upload operate independently. Unsupported alignment, lookup dictation and publisher jobs remain unavailable. |
| Revocation, billing or recovery                                       | Zero sends after revocation, no submission on mismatched policy, no hosted Clip, no replay of an uncertain job.                                                          |
| Shared runtime and credentials                                        | No Podcast key reaches another service, audiobook override, arbitrary worker URL or disabled Desktop domain. Existing local playback and saved transcripts still work.   |

Extend the existing suites first. Run these focused gates with synthetic credentials and fake transports; add new parser and Deepgram tests to the relevant gate. Use the [hosted process harness](../playbooks/hosted-usage.md#isolated-process-acceptance) for cross-process accounting changes.

```bash
uv run pytest -m "not external and not manual" tests/voice/captions tests/test_client_capabilities.py tests/integration/test_ai_consent.py tests/test_podcast_alignment_unit.py tests/test_podcast_recent_audio_unit.py
uv run pytest -m "not external and not manual" tests/test_podcast_transcription_routes_unit.py tests/test_podcast_transcription_service_unit.py tests/test_transcription_aliyun_bailian_unit.py tests/test_transcription_remote_unit.py tests/test_transcription_router.py tests/test_audiobook_transcription.py tests/integration/test_usage_media_boundaries.py
uv run pytest -m "not external and not manual" tests/test_self_host_database.py tests/test_self_host_postgres_observability_config.py tests/test_self_host_release_bundle.py tests/test_mobile_learning_mutation_e2e.py
pnpm --filter @lumoralingo/desktop typecheck
pnpm test:desktop:smoke
git diff --check
```

**Done when:** both examples pass through the real parser and renderer; discovery, consent, accounting and actual transport agree; retired selectors have no active readers or examples; and adding the second Clip adapter requires no client or matching-algorithm changes. Live model access, accuracy and billing are separate, explicitly authorized checks. No deployment is part of this plan.
