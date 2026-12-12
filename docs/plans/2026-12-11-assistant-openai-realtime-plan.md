# Live Assistant v2: OpenAI Realtime alongside Gemini Live

**Status:** Implemented for development, 2026-12-11. Live provider and device acceptance remain unverified.

**Goal:** With only an OpenAI API key configured on the backend, a learner can open a podcast, ask “Explain this sentence and replay it at 0.75×,” interrupt the answer, and continue learning. The actual player must replay the right segment exactly once.

**Scope:** The floating Live Assistant and standalone Assistant Lab on development Web, connected Electron, Android and iOS. Keep the existing local/self-hosted restrictions. Leave Voice Practice v1, Voice Lab transcription, Desktop Local-Only, hosted billing, GPT-Live and ChatGPT sign-in out of scope. A ChatGPT subscription alone does not authorize Realtime calls.

## Keep one assistant

The [shared controller](../../packages/shared/src/assistant/controller.ts), [backend conversation](../../app/services/assistant/session.py) and [LiveSession interface](../../app/services/assistant/provider.py) already exist. Keep the same [20 tools](../../packages/shared/src/assistant/domain.ts), current-page context, permissions, validation and receipt journal. Only the provider adapter speaks the upstream protocol.

```mermaid
flowchart TD
    A[Backend enabled providers and models] --> R[Assistant provider resolver]
    R -->|Available providers| U[User choice in Settings]
    U --> C[Shared Assistant controller]
    M[Mobile] <--> C
    W[Web and connected Desktop] <--> C
    C <--> D[12 client actions: player, dictionary, navigation]
    C <-->|Existing authenticated v2 WebSocket| S[Backend conversation and receipt journal]
    R -->|Validate selection and grant| S
    S <--> Q[8 server reads: history, chapters, reviews]
    S <--> P{One LiveSession per conversation}
    P <--> G[Existing Gemini adapter]
    P <--> O[New OpenAI adapter]
    G <--> GL[Gemini Live]
    O <--> OA[OpenAI Realtime]
```

## 1. Choose a provider like remote pronunciation

Reuse [remote pronunciation's](../playbooks/voice-integrations.md#product-speech-synthesis) provider discovery and Settings picker, with one difference: **there is no backend default provider.** The operator enables providers and specifies each model. The learner chooses who receives their conversation. Assistant and pronunciation settings are independent.

### Backend configuration

Settings in [app/config.py](../../app/config.py) and [.env.example](../../.env.example). Example for offering both providers after the operator supplies the keys:

```dotenv
# Live Assistant providers available in Settings. Leave empty to disable live calls.
LIVE_ASSISTANT_ENABLED_PROVIDERS=gemini,openai

GEMINI_API_KEY=
GEMINI_VOICE_MODEL_NAME=gemini-4-live

# Live Assistant uses the OpenAI Realtime API. Set a Realtime model, not a chat model.
OPENAI_API_KEY=
OPENAI_REALTIME_MODEL=gpt-realtime-2.1-mini
```

- `LIVE_ASSISTANT_ENABLED_PROVIDERS` is the complete allowlist, not a list of extras. Parse comma-separated or JSON lists, normalize and deduplicate, and reject unknown IDs. Order does not imply priority. Empty or unset means no live providers. Existing Gemini installations must explicitly set `gemini` when upgrading.
- Offer only listed providers with a configured server-side key and supported model. A key alone never enables a provider. For OpenAI only, list `openai` and set `OPENAI_API_KEY`; no Gemini key is needed. Do not change the generic `LLM_PRIMARY_*` or `LLM_FALLBACK_*` chat settings.
- Use one backend-configured model per provider. For OpenAI, use [`gpt-realtime-2.1-mini`](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini) unless the operator selects [`gpt-realtime-2.1`](https://developers.openai.com/api/docs/models/gpt-realtime-2.1).

### Discovery and preference

Use one Assistant resolver for discovery and connection, modeled on the [speech provider service](../../app/services/voice/speech_synthesis/service.py). Both providers use the same existing socket per surface. The [current client](../../packages/shared/src/assistant/lab.ts) connects to the fixture, so changing only `/api` would not change either UI.

| Surface                                                                     | Authenticated discovery                | Existing live socket          |
| --------------------------------------------------------------------------- | -------------------------------------- | ----------------------------- |
| [Live fixture](../../scripts/serve_assistant_fixture.py)                    | `GET /_fixture/assistant/v2/providers` | `/_fixture/assistant/v2/live` |
| [Self-hosted dev](../../app/api/routers/voice_interfaces/live_assistant.py) | `GET /api/assistant/v2/providers`      | `/api/assistant/v2/ws`        |

Return safe IDs only, for example `{"providers":["gemini","openai"]}`. Check local configuration without making an upstream call. As in [useSpeechSynthesisProviders](../../packages/shared/src/hooks/useSpeechSynthesisProviders.ts), discard stale discovery responses on account/backend changes. Never sync the list, models or credentials.

Place **Assistant provider** directly below **Show Live Assistant shortcut** in [Web/Desktop Settings](../../apps/web/src/views/SettingsPage.tsx) and [Mobile Settings](../../apps/mobile/src/features/settings/SettingsScreens.tsx). The Lab and floating panel share this choice. Sync only the explicit `liveAssistantProvider` selection (`gemini | openai`, initially unset) through [account preferences](../../app/models/core/preferences_schemas.py) and [shared preference sync](../../packages/shared/src/preferences/syncedPreferences.ts). Keep shortcut visibility device-local.

- **Multiple providers:** show the saved choice, or “Choose a provider” until the learner selects one. Do not pick the first entry. If needed, link to Settings from the disconnected assistant.
- **One provider, no saved choice:** show its name instead of a redundant picker. Name the provider on Connect and require a tap to start. Do not persist an inferred choice.
- **Saved provider unavailable:** retain the preference and require an explicit new choice, even when only one alternative remains. Never silently switch recipients.
- **No providers:** disable live Connect but keep provider-free checks available. A discovery error offers retry, not a guessed provider.

### Connection and consent

- Extend the [Pydantic contract](../../app/models/assistant/__init__.py) so new clients always send `session.start.provider` (`gemini` or `openai`), even for the sole choice. The route still owns mode and access policy. `serve_socket` must recheck the selection against the current allowlist and configuration before invoking its factory. Never accept client models, URLs or keys.
- Check the recipient-specific session grant before opening upstream and a separate matching camera grant before accepting images. A legacy frame without a provider and with a Google grant can only request explicitly enabled Gemini. If the selection is no longer valid at Connect, reject it and refresh choices without opening a replacement call.
- Pin the provider and model to the conversation. Validate that binding on reattachment; never switch providers mid-call. Preference changes apply to the next call only. Preserve development gates, authentication, capacity limits, scripted and legacy text-only routes, and the `/_fixture/assistant-provider` marker.
- Run `pnpm turbo gen:types` before client work. Include discovery types in the [Assistant generator](../../scripts/generate-assistant-contract.mjs) for routes outside public OpenAPI. Do not hand-edit generated files.

## 2. Add the OpenAI adapter

Implement `AssistantOpenAISession` in `app/services/voice/realtime_conversation/assistant_openai.py` beside [AssistantGeminiSession](../../app/services/voice/realtime_conversation/assistant_gemini.py). Use [llm_service](../../app/services/core/llm.py) for the authenticated [backend WebSocket](https://developers.openai.com/api/docs/guides/voice-websockets?api=realtime). Keep upstream item and call IDs, credentials and raw frames private to the backend.

| Responsibility | OpenAI behavior                                                                                                                                                                                                                                                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connect        | Apply instructions, voice, speech detection, transcription and admitted tools with `session.update`. Confirm the effective configuration before `session.ready`.                                                                                                                                                                                                       |
| Audio and text | Preserve client mono PCM16 at 16 kHz in and 24 kHz out. Resample the incoming stream continuously to 24 kHz in the adapter. Send audio with `input_audio_buffer.append`. Avoid committing empty or already committed audio on mic-off. A typed message starts one turn.                                                                                                |
| Context        | Send only the existing filtered snapshot as untrusted reference material, without prompting a reply. Replace available tools on page changes, including `tools: []`. Server validation still applies during an update. Selecting no tools must share no learning snapshot.                                                                                             |
| Tool calls     | Derive declarations from the [trusted catalog](../../app/services/assistant/catalog.py). Dispatch only completed calls through `Conversation`, never partial arguments. Return each confirmed result or failure as `function_call_output` with its original `call_id`. Send one `response.create` after the batch, not one per tool. Do not continue a cancelled turn. |
| Output         | Translate audio, speech activity, transcripts, cancellations, usage and final status into v2 events. Associate late input transcripts with the correct turn. A provider response ending in tool calls is **not** the end of the learner's turn.                                                                                                                        |
| Failures       | Bound connection and shutdown time. Map errors to safe codes. Never log audio, images, learner content, raw SDK errors or keys. Missing usage is unknown, not free.                                                                                                                                                                                                    |

First prove one full tool round trip in the [synthetic diagnostic](../../scripts/diagnose_live_assistant.py): the assistant must say a value it could only know from `read_context`. Keep Gemini-specific checkpoint checks separate.

## 3. Make interruptions stop what the learner hears

The current v2 controller can silence playback but cannot report **how much played**. OpenAI may finish generating while the phone still has audio queued. A server timestamp or received byte count is not a playback position.

1. Add two OpenAI-path v2 controls: backend → client `playback.item` with an opaque ID before the matching binary audio, and client → backend `playback.report` with that ID, played milliseconds and a drained/interrupted outcome. Keep the mapping to OpenAI item ID and audio content index inside the adapter until playback ends, even after generation ends.
2. Extend the shared media interface to report played milliseconds for that ID. Use scheduled buffers and the [Web Audio clock](../../apps/web/src/api/interactive-tts-audio.ts) on Web/Electron. On [Mobile](../../apps/mobile/src/services/voice/MobilePcmStreamPlayer.ts), use completed segment durations plus the current track position. Exclude Android startup buffering and queued audio.
3. On speech onset or explicit interrupt, stop playback immediately, discard queued audio and report the last confirmed position. Do not wait for `response.done`. Use server speech detection for natural cancellation and `response.cancel` for an active manual cancellation. Suppress late output from the old response.
4. Send `conversation.item.truncate` with the matching item, content index and bounded `audio_end_ms` before continuing. Ignore stale or duplicate reports. If the position is uncertain, never count unconfirmed audio as heard. Retire pending tool work without undoing or repeating committed effects. Preserve Gemini's existing interruption behavior.

## 4. Recover without repeating actions

| What broke?                                                                         | Expected behavior                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App → backend, including access-token rotation                                      | Stop mic, camera and playback. Reuse the existing **12-second** reattachment window with the same account, route, profile, session ID, generation, platform and capabilities. Reconcile receipts only. Never replay commands or missed audio.                                                                                                                                      |
| Transient backend → OpenAI drop while idle                                          | Signal recovery to the attached client, stop media and pause new input. Try one bounded replacement connection to the **same** profile under the still-valid grant. Once ready, restore instructions, current tools and a fresh permitted page snapshot. Tell the learner that earlier conversation memory may be lost. Do not resend recordings, old transcripts or tool results. |
| Provider lost mid-turn, pending tool outcome, expired journal or failed replacement | End the call and offer a fresh Connect. Preserve confirmed receipts and mark unconfirmed actions as unknown. Never infer that `save_word` failed and run it again.                                                                                                                                                                                                                 |
| Logout, backgrounding, account/backend change or revoked permission                 | Retire the session and its private state. No recovery attempt.                                                                                                                                                                                                                                                                                                                     |

**Idle** means no unfinished input, response, buffered playback or unresolved tool call. Never retry rejected credentials or policy errors. A replacement OpenAI connection is **not** exact session restoration. Apply the same safe-idle rule at the [Realtime session limit](https://developers.openai.com/api/docs/guides/realtime-conversations) of 60 minutes; do not extend LumoraLingo's own timeouts. Recovery must leave both sensors off until the learner explicitly restarts them.

## 5. Integrate the clients, then enable camera

- Share provider selection, connection state and recipient-aware labels through `packages/shared/src/assistant/`. Update the floating hosts and standalone Lab on [Web/Desktop](../../apps/web/src/features/assistant/) and [Mobile](../../apps/mobile/src/features/voice/). Cover Connect, message input, history, camera receipts and errors. Use existing notices for transient feedback. Keep the floating panel mic-off at Connect and preserve the Lab's explicit mic gesture.
- Keep OpenAI camera unavailable until separately qualified. Then reuse the [Lab camera policy](../playbooks/voice-integrations.md#optional-camera-input-manual-acceptance-only): explicit consent, speech-triggered JPEGs, at most one per second for revision 2, existing size and metadata checks. Send `input_image` without triggering a standalone reply. Do not enable a camera in the floating panel or promise continuous video.

## 6. Acceptance and rollout

1. **Offline first.** Cover empty, single and multiple provider lists, missing keys and unsupported models. Verify discovery and socket admission agree, including forged IDs and a changed allowlist. Check the picker placement, first selection, cross-device preference sync, stale selections and legacy Google grants. With fake transports exercise disabled tools, invalid calls, result correlation, multiple calls, stale playback reports and recovery. Run `pnpm check:api-types`, focused backend and client tests, and affected package typechecks.
2. **Authorized live checks.** Start with OpenAI only and no Gemini key. Run the synthetic probe, then the podcast scenario above. Verify actual audio, player speed, position and stop point, not just model claims. Repeat with Gemini only and both providers configured. Verify that a bad key never routes data to the other provider.
3. **Failure drills.** Interrupt before playback, mid-sentence and after generation while audio remains queued. Drop each connection separately, including during `save_word`. Confirm no stale speech, no duplicate save, no automatic sensor restart and a successful next turn where recovery is safe.
4. **Parity.** Repeat the [20-tool acceptance matrix](assistant-lab-context-tools.md) on connected Electron and physical Android for both providers. Check Web and iPhone capture, playback, interruption and reconnect separately. Verify navigation, masked text, no-tools mode and account isolation. Compare response latency and reported usage on identical tasks. Run the two-card camera check last, with explicit authorization.
5. **Release boundary.** Keep this opt-in and self-hosted. Update the [voice](../playbooks/voice-integrations.md#development-live-assistant-protocol-v2) and [configuration](../playbooks/environment-configuration.md) playbooks when implemented. To roll back, remove `openai` from `LIVE_ASSISTANT_ENABLED_PROVIDERS` and retire OpenAI sessions. Leave the list empty to disable all live calls. Keep provider-free checks available. No automatic migration or hosted rollout.
