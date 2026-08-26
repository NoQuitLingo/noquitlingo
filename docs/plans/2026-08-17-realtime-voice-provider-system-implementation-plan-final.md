# LumoraLingo Voice Provider Architecture — Cross-Vendor Final Plan

**Date:** 2026-08-17  
**Status:** Final architecture decision and implementation plan  
**Scope:** Realtime conversation, incremental/interactive TTS, existing request-based TTS, and realtime captions  
**Supersedes:** The earlier design that used the ambiguous name `RealtimeVoiceModule`

---

## 1. Executive Decision

LumoraLingo should **not** build one universal `VoiceProvider` interface.

The final architecture contains four product modules with deliberately different contracts:

| Product module                                 | Product meaning                                                                              | Input                   | Output                                           | Examples                                                                                                             |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `RealtimeConversationModule`                   | A stateful spoken conversation                                                               | live microphone audio   | transcripts, model events, spoken response audio | Gemini Live, Qwen-Audio Realtime, future OpenAI Realtime or Deepgram Voice Agent                                     |
| `InteractiveSpeechSynthesisModule`             | Text arrives incrementally while speech is already being generated                           | incremental text chunks | immediate audio chunks                           | Qwen-TTS Realtime, Qwen-Audio-TTS/CosyVoice duplex TTS, Deepgram Flux, ElevenLabs, Cartesia, AWS bidirectional Polly |
| Existing request-based `SpeechSynthesisModule` | A complete text request is known before synthesis starts; the response may still be streamed | complete text request   | file, byte stream, or response stream            | OpenAI Speech API, PlayHT request WebSocket/HTTP, iFlytek online TTS, normal REST TTS                                |
| `RealtimeCaptionModule`                        | Live speech recognition only                                                                 | live microphone audio   | transcript events                                | current realtime caption providers                                                                                   |

The two new names that matter are:

```text
RealtimeVoiceModule                 → RealtimeConversationModule
Realtime streaming TTS subdomain    → InteractiveSpeechSynthesisModule
```

The defining property of **interactive TTS** is not merely that audio is returned in chunks. It must accept new text after synthesis has started and be able to produce audio before all text has arrived.

This boundary is the central decision of this plan. It prevents three common failures:

1. Treating every API that returns chunked audio as the same kind of realtime system.
2. Forcing microphone conversation, TTS, and captions into a lowest-common-denominator interface.
3. Building a capability framework before LumoraLingo has a real product need for it.

---

## 2. What Cross-Vendor Research Changed

The earlier direction—one small provider seam rather than a plugin platform—was correct. The cross-vendor review changed the **shape of the TTS seam**.

A command-oriented TTS interface such as this is too provider-shaped:

```python
append_text(...)
commit(...)
flush(...)
cancel(...)
finish_session(...)
```

Different vendors use incompatible lifecycle models:

- Alibaba Qwen-TTS uses text buffers, `commit`, server-managed commit, and session completion.
- Alibaba Qwen-Audio-TTS/CosyVoice uses task start, task continuation, task finish, and task cancellation.
- Deepgram Flux uses conversational turns, `Speak`, `Flush`, and `Interrupt`.
- ElevenLabs uses text messages, generation schedules, flush, contexts, and socket/context closure.
- Cartesia uses contexts and a `continue` flag; cancellation cannot stop a request already generating.
- AWS uses bidirectional HTTP/2 events rather than WebSocket commands.
- Google uses a bidirectional gRPC stream whose first message is configuration and later messages are text.
- Azure exposes input text streaming through its Speech SDK.
- Fish Audio uses MessagePack rather than JSON.

Therefore the stable abstraction is not the vendor command set. It is a single product operation:

> Consume an asynchronous stream of text for one utterance, emit canonical PCM audio as it becomes available, and react to a cancellation signal.

That gives LumoraLingo a smaller interface than the preliminary command-based proposal while supporting more vendors.

---

## 3. Vendor Landscape and Admission Decision

### 3.1 Three API families

| Family                                          | Meaning                                                                             | Lumora placement                               |
| ----------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------- |
| Incremental text input + streaming audio output | Text can continue arriving after audio generation has begun                         | `InteractiveSpeechSynthesisModule`             |
| Complete text input + streaming audio output    | Full text must be supplied in one request, even if bytes are returned progressively | Existing request-based `SpeechSynthesisModule` |
| Audio/text conversational session               | Model owns conversation state, turn-taking, tools, transcripts, and spoken replies  | `RealtimeConversationModule`                   |

### 3.2 Cross-vendor matrix

The table records architectural compatibility, not a promise to implement every provider.

| Vendor/API                                                              | Incremental text input                                    | End-of-input model                                        | Interruption reality                                                                                                              | Upstream reuse                                                 | Final placement                                                               |
| ----------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Alibaba Qwen-TTS Realtime                                               | Yes                                                       | provider-managed commit or explicit commit/session finish | No reliable universal active-response cancel should be assumed from the reviewed TTS protocol; close/discard is the safe fallback | Session/connection reuse only after a confirmed terminal event | Interactive TTS; first candidate                                              |
| Alibaba Qwen-Audio-TTS / CosyVoice                                      | Yes                                                       | `finish-task`                                             | Explicit cancel exists for supported model/region combinations                                                                    | Reuse after `task-finished`; failed tasks are not reusable     | Interactive TTS; one shared Alibaba protocol adapter family                   |
| Deepgram Flux TTS                                                       | Yes                                                       | `Flush` ends a turn                                       | Strong `Interrupt`, including spoken/remaining text metadata                                                                      | Long-lived multi-turn connection                               | Interactive TTS; best second adapter for proving the abstraction              |
| ElevenLabs input-streaming WebSocket                                    | Yes                                                       | `flush`, context close, or socket close                   | Do not depend on a universal strong active-generation cancel; isolate/close context or connection                                 | Long-lived socket and optional multiple contexts               | Interactive TTS; later adapter                                                |
| Cartesia Sonic WebSocket                                                | Yes                                                       | final input uses `continue=false`                         | Cancel only stops work that has not begun generating; active output can continue                                                  | Context-oriented                                               | Interactive TTS, but interrupt should close/recreate rather than trust cancel |
| Rime WebSocket                                                          | Yes                                                       | `flush` or `eos`                                          | `clear` removes buffered text; adapter must still suppress late audio                                                             | Long-lived WebSocket                                           | Interactive TTS; later adapter                                                |
| Fish Audio live WebSocket                                               | Yes                                                       | flush/end session messages                                | Transport-specific cancellation must be verified during adapter work                                                              | Session-based                                                  | Interactive TTS; later adapter                                                |
| Amazon Polly `StartSpeechSynthesisStream`                               | Yes                                                       | `CloseStreamEvent`; optional force-flush                  | No strong cross-vendor cancel assumption; cancel/close HTTP/2 stream                                                              | Treat each upstream stream as one utterance initially          | Interactive TTS; future transport-diversity adapter                           |
| Google Cloud `StreamingSynthesize`                                      | Yes                                                       | end the request iterator/stream                           | Cancel the gRPC call and discard output                                                                                           | Treat one gRPC stream as one utterance                         | Interactive TTS; future adapter                                               |
| Azure Speech input text stream                                          | Yes                                                       | close SDK input stream                                    | Stop/cancel through SDK and discard output                                                                                        | SDK synthesizer may be reused                                  | Interactive TTS; experimental, SDK-backed adapter only                        |
| Baidu streaming text synthesis                                          | Yes                                                       | `system.finish`, followed by `system.finished`            | No strong active-cancel contract assumed                                                                                          | Treat as one upstream session per utterance                    | Interactive TTS; future regional adapter                                      |
| Tencent streaming text TTS                                              | Yes                                                       | complete action and final event                           | SDK exposes cancel/stop; raw protocol behavior must be verified before implementation                                             | Provider-specific                                              | Interactive TTS; future regional adapter                                      |
| Volcengine V3 bidirectional TTS                                         | Yes according to the current V3 product documentation     | Provider-specific session events                          | Must be verified from the exact selected protocol version                                                                         | Provider-specific                                              | Interactive TTS; future regional adapter                                      |
| OpenAI Speech API                                                       | No; request has a bounded complete `input` string         | HTTP request completion                                   | Cancel HTTP response locally                                                                                                      | Request-based                                                  | Existing request-based TTS module                                             |
| PlayHT HTTP/WebSocket TTS command                                       | Each synthesis command contains complete text             | per-request start/end                                     | Abort request or socket                                                                                                           | Socket can process multiple complete-text requests             | Existing request-based TTS module                                             |
| iFlytek online TTS Web API                                              | No; text is sent once per synthesis session               | final status in streamed response                         | SDK may stop, but Web API input is still complete-text                                                                            | Request/session based                                          | Existing request-based TTS module                                             |
| OpenAI Realtime, Gemini Live, Qwen-Audio Realtime, Deepgram Voice Agent | Not a deterministic TTS pipe; they own conversation state | conversational turn lifecycle                             | conversational interruption/barge-in                                                                                              | stateful conversation                                          | `RealtimeConversationModule`                                                  |

### 3.3 Provider admission rule

A provider is registered in `InteractiveSpeechSynthesisModule` only when its adapter can satisfy all of these product guarantees:

1. It accepts multiple text fragments for one logical utterance.
2. It can emit audio before the logical text stream is closed.
3. It has an end-of-input equivalent, even if implemented by closing an upstream stream.
4. Lumora can immediately stop forwarding audio after interruption.
5. The adapter can establish a deterministic terminal boundary before it is reused, or discard the upstream resource instead.
6. Credentials remain backend-owned.
7. Output can be converted to canonical PCM16 little-endian, 24 kHz, mono.

A provider that fails items 1 or 2 is not “almost interactive.” It remains in the request-based TTS module.

This static admission rule replaces runtime capability negotiation.

---

## 4. Final Domain Architecture

```mermaid
flowchart TB
    CLIENTS[Web / Desktop / Mobile clients]

    CLIENTS --> CONV_ROUTE[/api/voice/conversation/ws]
    CLIENTS --> ITTS_ROUTE[/api/voice/synthesis/interactive/ws]
    CLIENTS --> BATCH_ROUTE[existing request TTS routes]
    CLIENTS --> CAPTION_ROUTE[realtime captions route]

    CONV_ROUTE --> CONV[RealtimeConversationModule]
    ITTS_ROUTE --> ITTS[InteractiveSpeechSynthesisModule]
    BATCH_ROUTE --> BATCH[Existing SpeechSynthesisModule]
    CAPTION_ROUTE --> CAPTION[RealtimeCaptionModule]

    CONV --> GEMINI[Gemini adapter]
    CONV --> QWEN_AUDIO[Qwen-Audio realtime adapter]

    ITTS --> QWEN_TTS[Qwen-TTS adapter]
    ITTS --> DG_FLUX[Deepgram Flux adapter]
    ITTS --> DASH_DUPLEX[Future Qwen-Audio-TTS / CosyVoice adapter]

    BATCH --> OPENAI_SPEECH[OpenAI Speech adapter]
    BATCH --> OTHER_BATCH[Existing and future request adapters]

    SHARED[Small voice shared kernel]
    SHARED --> CONV
    SHARED --> ITTS
    SHARED --> BATCH
    SHARED --> CAPTION
```

### 4.1 Route naming

Use product nouns rather than the overloaded word `realtime`:

```text
/api/voice/conversation/ws
/api/voice/synthesis/interactive/ws
```

Keep existing batch TTS and realtime-caption routes unchanged during the first migration. Do not perform a broad route cleanup merely for naming symmetry.

### 4.2 The shared kernel is intentionally small

The voice modules may share these values and helpers:

```text
AudioFormat and canonical PCM helpers
stable provider-safe errors
session/request/utterance ID helpers
safe provider profile resolution
bounded byte/text queues
serialized WebSocket writer
stale-generation gate
metrics/tracing helpers
```

They must **not** share:

```text
one universal ProviderSession base class
one universal lifecycle state machine
a generic send_command(dict) escape hatch
a runtime capability registry
a generic transport registry
provider option dictionaries
cross-vendor connection pooling
```

Use composition, not inheritance. Extract a helper only after at least two modules or adapters contain materially identical logic.

---

## 5. `RealtimeConversationModule`

The previous revised conversation design remains valid, with one naming correction:

```text
RealtimeVoiceModule          → RealtimeConversationModule
RealtimeVoiceAdapter         → RealtimeConversationAdapter
RealtimeProviderSession      → RealtimeConversationProviderSession
Lumora Realtime Voice v1     → Lumora Realtime Conversation Protocol v1
```

Its interface remains command/event oriented because a full-duplex conversation is an ongoing session with spontaneous speech, transcript, interruption, and tool events:

```python
from collections.abc import AsyncIterator
from typing import Protocol


class RealtimeConversationAdapter(Protocol):
    provider_id: str

    async def open(
        self,
        settings: "ConversationProviderSettings",
        metadata: "ProviderSessionMetadata",
    ) -> "RealtimeConversationProviderSession":
        ...


class RealtimeConversationProviderSession(Protocol):
    async def send_audio(self, pcm16_16khz_mono: bytes) -> None:
        ...

    async def finish_input(self) -> None:
        ...

    async def interrupt(
        self,
        *,
        played_output_ms: int | None = None,
    ) -> None:
        ...

    def events(self) -> AsyncIterator["ConversationProviderEvent"]:
        ...

    async def close(self) -> None:
        ...
```

Conversation protocol requirements retained from the earlier final plan:

- `session_id`, `turn_id`, `response_id`, and `transcript_id` are explicit.
- Manual input ends with product-level `input.end`, not provider-level `commit`.
- Response terminal statuses are `completed`, `cancelled`, `interrupted`, or `failed`.
- Transcript completion can be `final` or `discarded`.
- Playback position is reported when a provider needs unheard output removed from context.
- No binary response frame is sent after a response terminal event.
- One serialized client WebSocket writer owns all JSON and binary output.
- No silent provider fallback occurs.

Interactive TTS must not reuse this interface. It has no microphone, VAD, user transcript, assistant transcript, tools, or conversation history.

---

## 6. `InteractiveSpeechSynthesisModule`

### 6.1 Product responsibility

The module owns the logical client session and one active utterance at a time. It is responsible for:

- authorization and provider-profile resolution;
- protocol state validation;
- client text queues and limits;
- canonical utterance IDs;
- exactly-once terminal events;
- immediate stale-audio suppression after interruption;
- canonical output PCM;
- provider-safe error mapping;
- metrics and tracing;
- lifecycle cleanup.

The adapter owns:

- provider authentication and transport;
- vendor configuration and handshakes;
- vendor buffering, flush, commit, finish, and cancel mapping;
- Base64, MessagePack, binary, gRPC, HTTP/2, or SDK framing;
- provider-native audio decoding;
- upstream connection health and reuse decisions;
- provider request IDs and diagnostic details;
- best-effort upstream cancellation.

### 6.2 Why the final adapter contract is stream-shaped

The module already receives text incrementally from its client. Representing that input as an `AsyncIterator[str]` removes all vendor verbs from the public adapter contract:

- iterator yields text → provider append/speak/text event;
- iterator ends → provider commit/flush/finish/close-stream;
- cancellation signal fires → provider interrupt/cancel/clear/transport close;
- adapter yields bytes → provider audio delta/binary/audio event;
- iterator completes → provider clean terminal was observed or upstream was discarded;
- adapter raises a typed exception → synthesis failed.

This is both more portable and smaller than `append_text + commit + finish_session + cancel`.

### 6.3 Final internal interface

```python
import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class InteractiveTTSUtterance:
    internal_utterance_id: str
    trace_id: str
    locale: str | None


@dataclass
class CancellationSignal:
    event: asyncio.Event
    reason: str | None = None

    @property
    def is_cancelled(self) -> bool:
        return self.event.is_set()


class InteractiveTTSAdapter(Protocol):
    provider_id: str

    async def open(
        self,
        settings: "InteractiveTTSProviderSettings",
        metadata: "ProviderSessionMetadata",
    ) -> "InteractiveTTSProviderSession":
        """Return a logical provider session able to accept an utterance."""
        ...


class InteractiveTTSProviderSession(Protocol):
    def stream_utterance(
        self,
        request: InteractiveTTSUtterance,
        text_chunks: AsyncIterator[str],
        cancellation: CancellationSignal,
    ) -> AsyncIterator[bytes]:
        """
        Yield canonical PCM16 little-endian, 24 kHz, mono audio.

        End of text_chunks means no more text belongs to this utterance.
        Exactly one stream_utterance call may be active on this logical
        provider session at a time.
        """
        ...

    async def close(self) -> None:
        """Idempotently close or discard all owned upstream resources."""
        ...
```

`InteractiveTTSProviderSettings` is a typed discriminated union of implemented providers, not a generic base dictionary:

```python
InteractiveTTSProviderSettings = (
    QwenTTSRealtimeSettings
    | DeepgramFluxTTSSettings
    | DashScopeDuplexTTSSettings
)
```

Do not define empty settings classes for providers that are not being implemented.

### 6.4 Required adapter contract

Every registered adapter must satisfy these rules:

1. `open()` represents a logical Lumora provider session; it does not imply a one-to-one upstream socket.
2. `stream_utterance()` may open a WebSocket, HTTP/2 stream, gRPC stream, or SDK request internally.
3. It must begin yielding audio before input completion when enough text is available.
4. It consumes text in order and must not invent a second product utterance.
5. End of `text_chunks` is the only core end-of-input signal.
6. Cancellation is best effort upstream, but the adapter must stop deliberately yielding new bytes after noticing it.
7. `stream_utterance()` must not return until either:
   - the provider produced a clean terminal acknowledgement; or
   - the uncertain/broken upstream resource was closed and made non-reusable.
8. Provider failures raise a typed provider exception; raw provider payloads never cross the module boundary.
9. `close()` is idempotent.
10. Provider sessions accept only one active utterance; no adapter may expose a provider’s unlimited pending-turn queue to the product.

### 6.5 Why no generic event stream is exposed

Protocol V1 needs only audio and terminal success/failure. Completion is represented by the async iterator ending; errors are typed exceptions. Provider usage, request IDs, alignment, and diagnostics go to internal telemetry hooks.

Do not create a large `ProviderSpeechEvent` union until a real client feature requires a second output type.

---

## 7. Interactive TTS Client Protocol v1

### 7.1 Connection flow

1. Client connects to `/api/voice/synthesis/interactive/ws` using existing WebSocket authentication and origin checks.
2. Client sends exactly one `session.start`.
3. Backend resolves an authorized provider profile and returns `session.ready`.
4. Client may run multiple utterances sequentially.
5. Client closes with `session.close`.

`session.ready` means the backend accepted the profile and can accept an utterance. It does not promise that every provider connection has already been warmed.

### 7.2 Client messages

| Message               | Required fields                                         | Meaning                                                                                        |
| --------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `session.start`       | `protocol_version`; optional authorized `profile_id`    | Starts a logical synthesis session. Normal product clients use the configured default profile. |
| `utterance.start`     | client-generated UUID `utterance_id`; optional `locale` | Starts exactly one logical spoken utterance.                                                   |
| `text.append`         | `utterance_id`, non-empty `text`                        | Adds text in order. Chunk boundaries have no guaranteed speech-boundary meaning.               |
| `text.end`            | `utterance_id`                                          | No more text belongs to this utterance.                                                        |
| `utterance.interrupt` | `utterance_id`, optional `reason`                       | Client immediately stops local playback and asks the backend to stop/suppress output.          |
| `session.close`       | none                                                    | Gracefully closes the logical session.                                                         |

### 7.3 Server messages

| Message             | Required fields                                                              | Meaning                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `session.ready`     | `session_id`, `profile_id`, canonical audio metadata                         | Session accepts utterances.                                                                                         |
| `utterance.started` | `utterance_id`                                                               | Start was accepted. The client may pipeline `text.append` after `utterance.start`; WebSocket ordering is preserved. |
| Binary frame        | canonical PCM bytes                                                          | Belongs to the single active utterance.                                                                             |
| `utterance.done`    | `utterance_id`, `status`                                                     | Exactly-once terminal event: `completed`, `interrupted`, or `failed`.                                               |
| `error`             | stable `code`, safe `message`, `scope`, optional `utterance_id`, `retryable` | Safe protocol/session/utterance error.                                                                              |
| `session.closed`    | `session_id`                                                                 | Graceful close acknowledgement.                                                                                     |

### 7.4 Example

```json
{
  "type": "session.start",
  "protocol_version": 1,
  "profile_id": "english-interactive-default"
}
```

```json
{
  "type": "session.ready",
  "session_id": "tts_s_01",
  "profile_id": "english-interactive-default",
  "audio": {
    "encoding": "pcm_s16le",
    "sample_rate_hz": 24000,
    "channels": 1
  }
}
```

```json
{
  "type": "utterance.start",
  "utterance_id": "bda73694-a231-4ed0-bb32-07dfde4c75ac",
  "locale": "en-US"
}
```

```json
{
  "type": "text.append",
  "utterance_id": "bda73694-a231-4ed0-bb32-07dfde4c75ac",
  "text": "The first part of the answer, "
}
```

```json
{
  "type": "text.append",
  "utterance_id": "bda73694-a231-4ed0-bb32-07dfde4c75ac",
  "text": "followed by the rest of the sentence."
}
```

```json
{
  "type": "text.end",
  "utterance_id": "bda73694-a231-4ed0-bb32-07dfde4c75ac"
}
```

The server sends binary PCM frames and then:

```json
{
  "type": "utterance.done",
  "utterance_id": "bda73694-a231-4ed0-bb32-07dfde4c75ac",
  "status": "completed"
}
```

### 7.5 Why binary audio remains headerless

Protocol V1 allows one active utterance only. Therefore every binary server frame between `utterance.started` and `utterance.done` belongs to that utterance.

Do not invent a custom binary envelope until the product genuinely needs concurrent output streams, multiple tracks, or multiplexed codecs.

---

## 8. State Machine and Invariants

```mermaid
stateDiagram-v2
    [*] --> STARTING
    STARTING --> READY: session.ready
    READY --> ACCEPTING_TEXT: utterance.start
    ACCEPTING_TEXT --> FINALIZING: text.end
    ACCEPTING_TEXT --> INTERRUPTING: utterance.interrupt
    FINALIZING --> INTERRUPTING: utterance.interrupt
    FINALIZING --> READY: completed
    INTERRUPTING --> READY: interrupted or forced cleanup
    READY --> CLOSING: session.close
    ACCEPTING_TEXT --> CLOSING: session.close
    FINALIZING --> CLOSING: session.close
    INTERRUPTING --> CLOSING: session.close
    CLOSING --> CLOSED
    CLOSED --> [*]
```

Required invariants:

1. A logical session has at most one active utterance.
2. `utterance.start` while another utterance is active returns `utterance_busy`; it is not queued.
3. `text.append` is rejected before start, after `text.end`, or for the wrong ID.
4. `text.end`, `utterance.interrupt`, and `session.close` are idempotent for the current lifecycle boundary.
5. Every accepted utterance receives exactly one `utterance.done`.
6. No binary frame is sent after that utterance’s terminal event.
7. A provider terminal event cannot complete a newer utterance.
8. All client output passes through one serialized WebSocket writer.
9. Queue limits are explicit; memory cannot grow with unconstrained LLM output or a slow client.
10. Closing the client socket cancels the text producer, provider task, audio forwarding task, and provider session.

---

## 9. Interruption Semantics

Interruption has two layers:

### 9.1 Product guarantee

As soon as `utterance.interrupt` is accepted:

1. The client stops every locally queued or scheduled audio source.
2. The module invalidates the utterance generation token.
3. The module stops forwarding all provider audio for that utterance.
4. The module sets the adapter cancellation signal.
5. The module eventually emits one `utterance.done` with `status="interrupted"`.

The product guarantee does not depend on provider cancellation quality.

### 9.2 Upstream best effort

The adapter maps cancellation according to the provider:

```text
strong provider interruption
    → send interrupt/cancel, await clean terminal, reuse only if safe

buffer-clear only
    → clear buffered text, suppress output, await terminal or close

active generation cannot be cancelled
    → close/discard upstream stream or connection, then lazily reopen

unknown terminal state or timeout
    → force-close and mark non-reusable
```

The module gives an adapter a bounded interruption grace period. If the adapter does not finish, the module cancels the provider task and closes the provider session.

Do not expose `supports_cancel` to the client. A provider either satisfies the product contract through suppression and cleanup or is not registered.

---

## 10. Text Delivery and Buffering

### 10.1 Core rule

Client chunk boundaries are transport boundaries, not guaranteed phrase or sentence boundaries.

The core module performs only:

- UTF-8 and frame-size validation;
- empty/whitespace policy enforcement;
- bounded queueing;
- ordered delivery;
- total-utterance limits.

It must not silently rewrite Markdown, alter punctuation, or perform language-dependent sentence segmentation. The calling AI/reading feature should provide speakable text.

### 10.2 Provider buffering stays in adapters

Vendors already implement different buffering policies. Therefore:

- Qwen-TTS V1 should use `server_commit` unless controlled testing proves manual commit is better.
- Deepgram Flux should receive chunks and use one final `Flush` at logical end.
- ElevenLabs should begin with the vendor default generation schedule and flush at logical end.
- Cartesia should use one documented buffering mode, not both provider and application buffering simultaneously.
- AWS should normally use natural buffering and force-flush only when latency measurements justify the quality tradeoff.

Do not put a public `commit_mode`, `flush`, `chunk_length_schedule`, or `max_buffer_delay_ms` field in the Lumora protocol.

### 10.3 Future phrase assembler trigger

Add a shared punctuation-aware phrase assembler only when measurements show that at least two implemented adapters need the same client-side behavior. Until then, use provider-native buffering and keep the abstraction smaller.

---

## 11. Canonical Audio Contract

### 11.1 Protocol V1 output

```text
encoding: PCM signed 16-bit little-endian
sample rate: 24,000 Hz
channels: 1
container: none
```

Adapters must decode Base64, MessagePack payloads, containers, or compressed provider audio and resample as required before yielding bytes.

### 11.2 Why the format is fixed

The existing Web/Desktop audio path already supports 24 kHz PCM playback, and the realtime-conversation protocol uses the same output format. A fixed format keeps the client simple and makes provider comparisons meaningful.

Do not add arbitrary codec negotiation in V1.

A future mobile/telephony requirement may justify a second explicit media profile, such as Opus or G.711. That should be a deliberate protocol revision, not a free-form codec list.

### 11.3 Audio forwarding rules

- Do not Base64-encode audio in the Lumora client protocol.
- Preserve low latency but coalesce pathological tiny provider chunks when necessary.
- Bound the outbound audio queue by bytes or duration.
- A slow client causes a controlled utterance failure or session close; audio is not silently dropped while claiming completion.
- Measure resampling CPU and queue delay separately from provider latency.

---

## 12. Configuration and Provider Profiles

### 12.1 Product-facing profile

Clients refer to a safe profile ID, not raw provider settings:

```python
@dataclass(frozen=True)
class SafeVoiceProfile:
    id: str
    display_name: str
    locale: str | None
    voice_display_name: str
```

### 12.2 Backend-resolved profile

```python
@dataclass(frozen=True)
class ResolvedInteractiveTTSProfile:
    id: str
    provider_id: str
    secret_ref: str
    settings: InteractiveTTSProviderSettings
```

Provider settings remain typed and provider-specific. Examples:

```python
@dataclass(frozen=True)
class QwenTTSRealtimeSettings:
    region: QwenRegion
    workspace_id: str | None
    model: str
    voice: str
    instructions: str | None
    optimize_instructions: bool


@dataclass(frozen=True)
class DeepgramFluxTTSSettings:
    model: str
    sample_rate_hz: int = 24000
    speed: float = 1.0
    expressivity: int = 0
```

Do not use:

```python
settings: dict[str, object]
provider_options: dict[str, object]
upstream_url: str  # supplied by a normal client
api_key: str       # supplied by a normal client
```

### 12.3 Provider selection

- Production clients use a configured default profile or an authorized user profile.
- Voice Lab may select from profiles returned by the backend.
- A debug provider override is accepted only when debug tooling is enabled and the profile is allowlisted.
- Provider names, models, and secrets never need to appear in ordinary product protocol messages.
- No automatic provider fallback occurs inside an utterance.

### 12.4 Secret handling

- API keys never reach browser, renderer, or mobile JavaScript.
- Logs contain secret references or credential fingerprints, never raw secrets.
- Endpoints are constructed from trusted region/workspace settings or validated against provider allowlists.
- User-owned credentials, when introduced, are stored encrypted and referenced by ID.
- Desktop local-only mode should store secrets in the OS credential store through the Electron main process, not in renderer storage or plaintext SQLite fields.

---

## 13. Connection Ownership, Reuse, and Pooling

### 13.1 Logical session is not a transport connection

`InteractiveTTSProviderSession` is a logical adapter object. Depending on the vendor, it may:

- keep one WebSocket for many utterances;
- use one provider context per utterance on a long-lived WebSocket;
- open one HTTP/2 or gRPC stream per utterance;
- call a synchronous vendor SDK through a worker thread;
- discard and recreate its connection after interruption.

The module must not know which strategy is used.

### 13.2 Initial implementation policy

Do **not** create a cross-vendor global connection pool in the first release.

Start with:

- one logical adapter session per Lumora client session;
- provider-native reuse inside that adapter when the protocol clearly supports it;
- lazy reconnection after idle timeout, interruption, or provider closure;
- explicit per-profile concurrency limits.

This is sufficient for correctness and avoids credential leakage across tenants.

### 13.3 Safe reuse rule

An upstream resource is reusable only after the adapter has received the provider-specific clean terminal boundary.

Examples:

```text
Qwen-Audio-TTS / CosyVoice: task-finished
Qwen-TTS: session.finished before a new provider session is started
Deepgram Flux: turn terminal metadata and return to Idle
Baidu: system.finished
AWS: StreamClosedEvent
Google/Azure: successful stream/request completion
```

Never reuse after:

- provider task failure;
- malformed provider event;
- timeout while finalizing;
- cancellation without a confirmed clean reset;
- local exception during protocol handling;
- unknown connection state;
- authentication or permission failure.

### 13.4 Future pooling trigger

Add a provider-specific pool only after cold-versus-warm measurements show that connection setup materially harms the product.

A pool created later must be isolated by at least:

```text
provider ID
credential fingerprint and credential version
provider profile or tenant boundary
region / workspace / project
protocol family
endpoint identity
model family where the handshake binds it
output media profile
```

For Alibaba SDK pools in particular, the credential is applied during WebSocket handshake. Changing a global API key after a pool is created does not change the key used by existing connections. Multiple credentials therefore require separate pools.

Do not copy a vendor recommendation such as “1.5–2× peak concurrency” without reconciling it with actual account QPS, memory, file descriptors, and Lumora traffic.

### 13.5 Warm-up and reconnect storms

When pooling or preconnection is introduced:

- ramp connections gradually at startup;
- use jittered reconnect backoff;
- cap concurrent handshakes;
- reject or queue within a strict bound instead of creating unlimited sockets;
- track cold and warm latency separately;
- do not return broken objects to a pool;
- drain or destroy the pool during shutdown.

---

## 14. Provider Mapping Specifications

### 14.1 Alibaba Qwen-TTS Realtime

Recommended first implementation mode:

```text
provider mode: server_commit
output: PCM 24 kHz mono
one Lumora utterance: one Qwen logical session
```

Mapping:

| Lumora lifecycle            | Qwen-TTS behavior                                                                                                                                                           |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| adapter `open()`            | Store resolved settings; connect eagerly only when Voice Lab latency testing requires it                                                                                    |
| `stream_utterance()` begins | Establish/reinitialize Qwen session and wait for accepted session configuration                                                                                             |
| each text chunk             | `input_text_buffer.append`                                                                                                                                                  |
| text iterator ends          | `session.finish`; in a future manual profile, commit remaining buffer first if required                                                                                     |
| provider audio              | decode `response.audio.delta` Base64 and yield canonical PCM                                                                                                                |
| response completion         | internal only; the Lumora utterance remains active until the provider session terminal boundary                                                                             |
| clean terminal              | `session.finished`                                                                                                                                                          |
| interrupt                   | immediately suppress output; clear unsent text when useful; close/discard the provider session unless a documented clean active-response cancel is implemented and verified |

Do not expose `server_commit` or `commit` to product clients.

A later adapter-local profile may use manual commit when a real feature needs precise phrase boundaries, but that does not change the Lumora interface.

### 14.2 Alibaba Qwen-Audio-TTS and CosyVoice

These model families use the same task-oriented WebSocket protocol and can share one internal adapter implementation:

```text
DashScopeDuplexTTSAdapter
    ├── Qwen-Audio-TTS model settings
    └── CosyVoice model settings
```

Mapping:

| Lumora lifecycle   | DashScope task behavior                                                      |
| ------------------ | ---------------------------------------------------------------------------- |
| utterance begins   | create a new task ID and send `run-task`                                     |
| each text chunk    | `continue-task`                                                              |
| text iterator ends | `finish-task`                                                                |
| audio              | provider binary frames → canonical PCM                                       |
| interrupt          | `finish-task` with cancel directive where supported; otherwise close/discard |
| clean terminal     | wait for `task-finished` before reuse                                        |
| failure            | close connection and mark it non-reusable                                    |

Model/region-specific cancel support is validated in provider settings and integration tests. It is not advertised as a runtime client capability.

Voice cloning and voice design produce provider voice IDs. Those IDs are stored in provider profiles; clone/design creation APIs remain outside the synthesis session interface.

### 14.3 Deepgram Flux TTS

Deepgram Flux is the recommended second implementation because its protocol differs substantially from Qwen while fitting the same product operation.

Mapping:

| Lumora lifecycle   | Deepgram Flux behavior                                                             |
| ------------------ | ---------------------------------------------------------------------------------- |
| adapter `open()`   | open `/v2/speak` with model and raw 24 kHz linear PCM output                       |
| text chunks        | `Speak` messages                                                                   |
| text iterator ends | one `Flush`, defining the turn boundary                                            |
| audio              | raw audio frames → yield directly if already canonical                             |
| interrupt          | send `Interrupt`; capture spoken/remaining metadata for logs or future context use |
| clean terminal     | wait for turn metadata and Idle state                                              |
| session close      | `Close` and wait for session terminal behavior                                     |

Lumora still allows only one active utterance. Do not expose Deepgram’s pending-turn queue or mid-stream `Configure` command in V1.

### 14.4 ElevenLabs

Recommended mapping for a later adapter:

- use one provider context per Lumora utterance;
- send text fragments to that context;
- use the default provider chunk schedule initially;
- flush at `text.end`;
- wait for final context output;
- close the context after completion;
- keep socket keepalives inside the adapter;
- close the context or socket on interruption when strong active-generation cancellation is not guaranteed;
- do not expose multi-context concurrency in the Lumora protocol;
- keep word alignment internal until Lumora has a concrete synchronized-text feature.

### 14.5 Cartesia

Recommended mapping:

- allocate one context ID per utterance;
- send intermediate fragments with `continue=true`;
- end with an empty fragment and `continue=false` when necessary;
- choose either provider-managed buffering or adapter-managed buffering, never both;
- on interruption, do not trust cancel to stop an already-generating request;
- close/discard the provider stream or isolate and drain the old context before reuse;
- wait for context `done=true` for normal completion.

Cartesia is an important negative test: weak provider cancellation must not weaken the Lumora product guarantee.

### 14.6 Rime

Mapping is straightforward:

```text
text chunk       → text message
text.end         → flush followed by normal logical completion, or eos when closing
interrupt        → clear buffered text + stale-output suppression; close if state is uncertain
provider audio   → Base64 decode and canonicalize
```

Do not treat Rime context IDs as evidence that the product needs concurrent contexts; the current protocol does not need them.

### 14.7 Fish Audio

The adapter translates between Lumora operations and the MessagePack WebSocket protocol:

```text
utterance start  → StartEvent
text chunk       → TextEvent
text.end         → FlushEvent / end session sequence
audio            → AudioChunk event
completion       → SessionComplete
```

MessagePack is an adapter concern. The module and client protocol remain JSON control plus binary PCM.

### 14.8 Amazon Polly bidirectional streaming

The AWS adapter demonstrates why the abstraction cannot assume WebSocket:

- `stream_utterance()` opens `StartSpeechSynthesisStream` over HTTP/2;
- text iterator items become `TextEvent` messages;
- incoming `AudioEvent` messages are converted to canonical PCM;
- iterator completion sends `CloseStreamEvent`;
- completion waits for `StreamClosedEvent`;
- force-flush is an adapter/profile latency choice, not a product command;
- the adapter handles provider stream duration and idle constraints;
- cancellation closes/cancels the upstream call and prevents any further Lumora audio.

Treat each AWS bidirectional stream as one utterance in the first implementation. Do not design global HTTP/2 multiplexing into the module.

### 14.9 Google Cloud bidirectional TTS

The Google adapter is also one upstream stream per utterance initially:

- first gRPC request carries `StreamingSynthesizeConfig`;
- later requests carry text fragments;
- streaming responses carry audio chunks;
- ending the request iterator marks end of text;
- cancellation cancels the gRPC call;
- current voice restrictions remain provider-profile validation.

The logical Lumora provider session may persist a Google client object, but the product contract does not depend on one reusable synthesis stream.

### 14.10 Azure Speech text streaming

Azure should be implemented only when there is a product or customer need because the supported integration path is SDK-oriented.

The adapter should:

- configure the documented WebSocket V2 endpoint through Speech SDK;
- create a text-stream synthesis request;
- write incoming fragments to the SDK input stream;
- close the input stream at Lumora `text.end`;
- receive audio through SDK callbacks into a bounded async queue;
- use a dedicated worker thread or carefully controlled thread-pool bridge so synchronous SDK callbacks never block the FastAPI event loop;
- stop/cancel and discard output on interruption;
- reuse a synthesizer only after clean completion.

Do not reverse-engineer Azure’s raw WebSocket framing or build a generic “SDK provider” abstraction.

### 14.11 Baidu, Tencent, and Volcengine

These are legitimate future interactive-TTS candidates, especially for China-region deployment.

Baidu maps naturally to:

```text
system.start → repeated text frames → system.finish → system.finished
```

The adapter must send the finish message immediately when no more text remains, because buffered text may otherwise be lost and no later requests are accepted after finish.

Tencent exposes a streaming-text lifecycle with an explicit completion action and final event; current SDKs also expose cancel/stop. Before implementation, verify raw WebSocket cancellation, terminal ordering, limits, and connection reuse for the exact API version chosen.

Volcengine V3 documentation identifies a bidirectional text-input/audio-output mode. Before registering an adapter, freeze one exact protocol version and verify its start, finish, cancel, terminal, and reuse rules. Do not implement against a generic “Volcengine TTS” label because the vendor also has single-request streaming protocols.

### 14.12 OpenAI Speech, PlayHT, and iFlytek

These remain in the request-based synthesis module:

- OpenAI Speech accepts a complete bounded `input` string and can stream its output.
- PlayHT’s common WebSocket command carries the complete text for one request and returns start/audio/end messages.
- iFlytek’s reviewed Web API sends text once per synthesis session and streams the result.

Their output may be low-latency and streamed, but they do not require the incremental-input session contract.

OpenAI Realtime is different: it is a conversational session and belongs in `RealtimeConversationModule`, not in deterministic TTS.

---

## 15. Advanced Features and Their Boundaries

### 15.1 Plain text only in protocol V1

The client protocol carries plain UTF-8 text.

Do not add generic SSML to V1 because:

- vendor support and streaming restrictions differ;
- some APIs require each SSML fragment to be a complete document;
- some interactive modes do not support SSML;
- malformed streamed markup creates difficult cross-chunk validation problems.

SSML can remain in request-based TTS and provider-specific Voice Lab experiments.

### 15.2 Style, emotion, speed, and instructions

Use backend voice or delivery profiles rather than a universal option dictionary:

```text
product profile: “Warm English tutor”
    → Qwen instructions
    → Deepgram speed/expressivity
    → ElevenLabs voice settings
    → CosyVoice instruction or selected voice
```

A profile may map to different provider-native values. The ordinary client selects the profile, not the raw parameters.

Do not promise identical style semantics across vendors.

### 15.3 Voice cloning and voice design

Treat cloning/design as provider resource management:

```text
create/manage provider voice asset
    ↓
store provider voice ID in an authorized Lumora voice profile
    ↓
use profile during synthesis
```

Do not add `clone_voice()` or `design_voice()` to `InteractiveTTSAdapter`.

### 15.4 Alignment and timestamps

ElevenLabs, Cartesia, Rime, and some other vendors can return word or phoneme timing, while other interactive streams do not.

Protocol V1 deliberately omits alignment events.

Add an optional `alignment.delta` extension only when Lumora has a concrete feature such as synchronized word highlighting, and only after defining fallback behavior for providers without timing data. Do not create a runtime capability registry merely to expose timestamps.

### 15.5 Multiple speakers and concurrent contexts

Provider features such as ElevenLabs multi-context sockets or multi-speaker creative TTS do not justify client multiplexing now.

V1 supports one active utterance and one selected voice profile per session. Multi-speaker generation belongs in a future explicit product workflow, likely batch or scripted content generation.

### 15.6 Mid-stream reconfiguration

Do not expose generic mid-stream speed, voice, or style changes. Start a new logical session/profile when such settings change.

A provider adapter may use safe provider-native reconfiguration internally, but it must not make V1 behavior depend on it.

### 15.7 AOQ and direct-client media SDKs

AOQ, WebRTC media SDKs, and direct mobile/client vendor transports are separate deployment choices. They should not alter the backend adapter contract until Lumora has a validated need for direct-client synthesis under weak-network conditions.

---

## 16. Error Model

Use stable application errors:

```text
unauthorized
origin_not_allowed
protocol_version_unsupported
profile_not_found
provider_disabled
invalid_state
utterance_busy
text_chunk_too_large
utterance_too_large
input_queue_full
client_too_slow
provider_rate_limited
provider_unavailable
provider_timeout
provider_protocol_error
provider_auth_failed
provider_output_invalid
internal_error
```

Error object:

```json
{
  "type": "error",
  "code": "provider_rate_limited",
  "message": "The speech provider is temporarily busy.",
  "scope": "utterance",
  "utterance_id": "bda73694-a231-4ed0-bb32-07dfde4c75ac",
  "retryable": true
}
```

Rules:

- Provider messages and URLs are logged securely, not sent verbatim to clients.
- An utterance-scoped failure emits exactly one terminal `utterance.done(status="failed")` after the safe error.
- Session-scoped authentication or protocol failures close the WebSocket.
- Rate-limit retry does not silently switch provider.
- The client may explicitly start a new session with another authorized profile after failure.

---

## 17. Initial Limits and Backpressure

Use configuration-backed defaults and tune them with real traffic. A reasonable starting contract is:

| Limit                         | Initial policy                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------- |
| JSON control frame            | bounded, for example 32 KiB maximum                                                   |
| one `text.append`             | bounded, for example 4 KiB UTF-8 maximum                                              |
| total interactive utterance   | bounded for interactive use; reject content that belongs in long-form/batch synthesis |
| active utterances per session | exactly 1                                                                             |
| pending utterances            | 0                                                                                     |
| text queue                    | bounded by bytes and item count                                                       |
| audio queue                   | bounded by bytes or approximately a small number of seconds                           |
| provider finalization         | provider-specific timeout with an application maximum                                 |
| interruption grace            | short bounded timeout, followed by forced close                                       |
| session idle                  | application timeout independent of provider keepalive details                         |

Do not hard-code every vendor’s maximum into the client protocol. Provider-profile validation may impose a stricter limit than the Lumora maximum.

Long documents, chapters, and audiobook jobs stay in the request-based or batch synthesis workflow, which can segment, persist, retry, and cache output.

---

## 18. Observability and Benchmarking

### 18.1 Timestamps captured by Lumora

For every utterance record monotonic timestamps for:

```text
utterance accepted
provider open/lease started
provider ready
first non-whitespace text received
first text sent upstream
text.end received
first provider audio received
first canonical audio produced
first audio forwarded to client
provider terminal received
utterance terminal emitted
interrupt requested
last audio forwarded after interrupt
provider cleanup completed
```

### 18.2 Required metrics

Latency:

- cold time to first audio from first text;
- warm time to first audio from first text;
- `text.end` to final audio;
- provider audio receipt to client forwarding;
- interruption request to last forwarded byte;
- provider open/handshake duration;
- resampling and decoding duration.

Reliability:

- completion, interruption, and failure rates;
- late upstream bytes after interruption;
- audio-forwarding violations after terminal events;
- provider reconnect and forced-close rates;
- clean-reuse versus discarded-resource rate;
- queue overflows and slow-client closes;
- rate-limit and authentication failures.

Audio experience:

- audible gaps and underruns;
- first-word clipping;
- unfinished final words;
- pronunciation accuracy for learner vocabulary, names, numbers, dates, and punctuation;
- long-turn prosody;
- cross-chunk prosody continuity;
- English and Chinese quality separately where relevant.

Cost:

- cost per character;
- cost per generated audio minute;
- wasted generation after interruption;
- connection/prewarm resource cost;
- cost per completed learner interaction.

### 18.3 Benchmark corpus

Use a fixed, versioned corpus containing:

- short confirmations;
- one-sentence tutor feedback;
- token-streamed multi-sentence answers;
- numbers, dates, abbreviations, and proper names;
- vocabulary definitions and example sentences;
- English with punctuation arriving late;
- Chinese and mixed-language text where supported;
- deliberate mid-sentence interruption;
- long pauses between text fragments;
- final fragment without punctuation.

### 18.4 Selection rule

Do not choose the production default from vendor marketing latency.

Select a default only after comparing at least:

```text
Qwen-TTS Realtime
Deepgram Flux TTS
one additional candidate only if it serves a real product need
```

The decision score should weight learner-perceived quality, interruption correctness, reliability, regional availability, and cost—not just first-byte latency.

---

## 19. Testing Strategy

### 19.1 Contract harness

Create a reusable test suite against a fake `InteractiveTTSProviderSession`.

It must cover:

- audio emitted before input end;
- normal input end and completion;
- interruption during input and during provider output;
- provider bytes arriving after cancellation;
- provider failure before first audio;
- provider failure after partial audio;
- finalization timeout;
- provider task that ignores cancellation;
- client disconnect;
- idempotent close;
- one-active-utterance enforcement;
- exactly-once terminal event;
- no bytes after terminal;
- bounded text and audio queues;
- serialized JSON/binary writer behavior.

### 19.2 Fake adapter variants

Use several fake behaviors rather than one happy-path fake:

```text
StrongCancelFake
    immediately stops and terminates cleanly

WeakCancelFake
    continues producing provider bytes after cancel

OneStreamPerUtteranceFake
    simulates gRPC/HTTP2 request ownership

ReusableSessionFake
    simulates a long-lived multi-turn WebSocket

SlowConsumerFake
    stresses backpressure and client writer bounds
```

This proves the abstraction without relying on external APIs.

### 19.3 Provider unit tests

Each adapter gets tests for:

- outbound event construction;
- handshake/readiness ordering;
- inbound audio decoding;
- clean terminal detection;
- provider errors mapped to typed exceptions;
- cancellation mapping;
- connection discard after uncertain state;
- provider-specific limits;
- credential and endpoint validation;
- no secret leakage in exceptions/log fields.

### 19.4 Alibaba-specific tests

Qwen-TTS:

- `server_commit` append flow;
- session update acknowledgement;
- multiple provider response chunks inside one Lumora utterance;
- session finish and terminal wait;
- late Base64 audio after interrupt;
- reconnect after forced discard.

DashScope duplex:

- unique task ID per utterance;
- run/continue/finish ordering;
- cancel directive;
- wait for `task-finished` before reuse;
- task failure invalidates connection;
- pool or reuse never crosses credential identity.

### 19.5 Deepgram-specific tests

- Speak/Flush ordering;
- no pending Lumora turns;
- interrupt handling;
- raw PCM output validation;
- return to Idle before another utterance;
- close behavior and terminal metadata.

### 19.6 External tests

External provider tests are opt-in and never run in the default gate.

For each production candidate include:

- one short utterance;
- one multi-chunk utterance;
- one interrupted utterance;
- one connection reuse or second-utterance test;
- one invalid-credential test in an isolated environment;
- metric assertions that do not assume an unrealistically strict latency.

### 19.7 Security tests

- unauthorized WebSocket rejected;
- disallowed origin rejected;
- arbitrary provider ID rejected;
- arbitrary upstream URL/model/key rejected;
- profile ownership enforced;
- secret not present in client events, trace attributes, or safe error text;
- two credentials cannot share an upstream pool/connection;
- debug override disabled in production.

---

## 20. Target File Layout

Do not reorganize the mature batch module as part of this work.

```text
app/services/voice/
├── shared/
│   ├── audio.py
│   ├── errors.py
│   ├── ids.py
│   ├── profiles.py
│   ├── runtime.py
│   └── telemetry.py
│
├── realtime_conversation/
│   ├── models.py
│   ├── module.py
│   ├── protocol.py
│   ├── gemini.py
│   └── qwen_audio.py
│
├── speech_synthesis/
│   ├── ... existing request/batch implementation ...
│   └── interactive/
│       ├── models.py
│       ├── module.py
│       ├── protocol.py
│       ├── text_queue.py
│       ├── qwen_tts.py
│       ├── deepgram_flux.py
│       ├── dashscope_duplex.py        # later milestone
│       └── _vendor_helpers/           # only helpers justified by implemented adapters
│
└── ... existing caption implementation ...
```

API routes:

```text
app/api/routers/voice_interfaces/realtime_conversation.py
app/api/routers/voice_interfaces/interactive_synthesis.py
```

Web/Desktop clients:

```text
apps/web/src/api/realtime-conversation.ts
apps/web/src/api/interactive-tts.ts
apps/web/src/components/VoiceLab/ConversationPanel.tsx
apps/web/src/components/VoiceLab/InteractiveTTSPanel.tsx
```

Tests:

```text
tests/voice/conversation/test_contract.py
tests/voice/interactive_tts/test_contract.py
tests/voice/interactive_tts/test_module.py
tests/voice/interactive_tts/test_protocol.py
tests/voice/interactive_tts/test_qwen_tts.py
tests/voice/interactive_tts/test_deepgram_flux.py
tests/voice/interactive_tts/test_security.py
```

### 20.1 Shared runtime helper boundaries

`runtime.py` may contain concrete, narrow utilities such as:

```text
BoundedAsyncQueue
SerializedWebSocketWriter
GenerationGate
TaskGroup cleanup helper
safe timeout helper
```

It must not contain a polymorphic provider base class or transport framework.

---

## 21. Implementation Phases

### Phase 0 — Freeze names and contracts

- Approve the four-module boundary.
- Rename the new conversation design before implementation begins.
- Freeze both product protocols.
- Add typed models and stable errors.
- Build fake contract harnesses.
- Decide Web/Desktop as the first interactive-TTS client scope.

Exit criteria:

- no provider code required;
- fake strong/weak-cancel adapters pass;
- protocol invariants are tested;
- no unresolved `commit`, `flush`, or transport term appears in the core interface.

### Phase 1 — Build the small shared kernel

- Add canonical audio types and normalizer entry point.
- Add IDs, stable errors, profile resolution interfaces, generation gate, bounded queues, and serialized writer.
- Reuse existing authentication and origin checks.
- Do not move the existing batch TTS code.

Exit criteria:

- helpers are concrete and covered by tests;
- no universal voice-provider base class exists.

### Phase 2 — Finalize `RealtimeConversationModule`

- Apply the earlier revised conversation contract.
- Rename module, route, protocol, and client to “conversation.”
- Migrate Gemini behind the adapter.
- Harden IDs, transcript discard, interruption, playback accounting, queues, and cleanup.
- Add Qwen-Audio Realtime only after Gemini parity.

This phase is logically independent from interactive TTS even though it shares a few runtime helpers.

### Phase 3 — Build provider-neutral interactive TTS

- Add `/api/voice/synthesis/interactive/ws`.
- Implement the logical session and utterance state machine.
- Implement async text queue → adapter async iterator plumbing.
- Implement canonical PCM binary output.
- Add interruption, generation invalidation, timeouts, and exactly-once terminal behavior.
- Add Voice Lab interactive TTS client.
- Use only fake adapters in the default test gate.

Exit criteria:

- normal, weak-cancel, timeout, slow-client, and disconnect tests pass;
- one active utterance and no-audio-after-terminal invariants hold.

### Phase 4 — Add Qwen-TTS Realtime

- Implement `QwenTTSRealtimeAdapter` using raw protocol or a carefully wrapped SDK.
- Start with server-managed commit.
- Decode Base64 audio and emit canonical PCM.
- Handle session update/readiness and session terminal events.
- On interruption, suppress immediately and discard/recreate when clean active cancel is unavailable.
- Add opt-in external tests.

Exit criteria:

- two sequential utterances work through one logical Lumora session;
- interrupted output never leaks into the next utterance;
- provider errors do not leak secrets;
- cold/warm metrics are captured.

### Phase 5 — Add Deepgram Flux as the abstraction proof

- Implement one persistent multi-turn provider session.
- Map text chunks to Speak, iterator end to Flush, and cancellation to Interrupt.
- Prevent Deepgram pending turns from becoming a product queue.
- Capture interruption metadata internally.
- Run the same client and contract tests.

Exit criteria:

- Qwen and Deepgram require no changes to the core adapter interface or client protocol;
- any new helper is justified by concrete duplication rather than speculation.

### Phase 6 — Benchmark and choose product defaults

- Run the fixed quality/latency/interruption corpus.
- Compare cold and warm behavior.
- Compare English-learning quality and regional reliability.
- Choose default profiles based on measured evidence.
- Keep explicit profile selection in Voice Lab.

Do not add a third provider merely to make the architecture look generic.

### Phase 7 — Add Alibaba duplex TTS when justified

Add `DashScopeDuplexTTSAdapter` when one of these is true:

- CosyVoice or Qwen-Audio-TTS materially improves English/Chinese quality;
- voice cloning/design is required;
- stronger provider-side cancellation is required;
- pricing or regional deployment makes it preferable.

Share its internal protocol implementation between Qwen-Audio-TTS and CosyVoice, but do not merge it with Qwen-TTS’s different session protocol.

### Later provider milestones

Add ElevenLabs, Cartesia, AWS, Google, Azure, Rime, Fish, Baidu, Tencent, or Volcengine only for a concrete product, customer, region, quality, or cost requirement.

Each new adapter must pass the existing contract without adding provider verbs to the core.

---

## 22. Rollout and Rollback

### 22.1 Rollout

1. Deploy protocol and fake adapter behind a disabled feature flag.
2. Enable Voice Lab for internal users only.
3. Enable Qwen external smoke tests in staging.
4. Enable Deepgram comparison in Voice Lab.
5. Collect cold/warm and interruption metrics.
6. Enable a small internal cohort.
7. Select the production profile from measurements.
8. Expand gradually while watching rate limits, queue pressure, and reconnects.

### 22.2 Rollback

- Disable an interactive TTS profile through backend configuration.
- Preserve the existing request-based TTS path.
- Do not silently route an in-progress utterance to another vendor.
- A UI may explicitly offer “retry with another voice/provider” after failure.
- Keep provider-specific feature flags independent.
- Roll back an adapter without rolling back the core protocol unless the core itself violates invariants.

---

## 23. Acceptance Criteria

Architecture:

- The codebase has separate conversation, interactive TTS, request-based TTS, and captions modules.
- The ambiguous `RealtimeVoiceModule` name is removed before release.
- No universal audio-provider interface exists.
- No runtime capability framework exists.
- No generic provider option dictionary exists.

Interactive TTS core:

- One logical client route and protocol work unchanged with Qwen-TTS and Deepgram Flux.
- Client messages contain no provider event names or credentials.
- Text can arrive incrementally and audio begins before `text.end` for supported inputs.
- Output is PCM16 little-endian, 24 kHz, mono.
- One active utterance is enforced.
- Every accepted utterance has exactly one terminal event.
- No audio is forwarded after interruption or terminal completion.
- Weak-cancel providers are handled by suppression and safe resource discard.
- Broken or uncertain upstream resources are never reused.

Security:

- Profiles are authorized server-side.
- Arbitrary keys, endpoints, workspaces, models, and provider IDs are rejected.
- Secrets do not reach clients or safe error messages.
- Any future pool is credential/profile isolated.

Testing:

- Default tests require no network or provider credentials.
- Fake strong/weak-cancel contract tests pass.
- Qwen and Deepgram mapping tests pass.
- External tests are explicitly opt-in.
- Fault injection proves cleanup under disconnect, timeout, malformed provider messages, and slow clients.

Product:

- Voice Lab can compare allowed profiles through the same client.
- Production default is selected from benchmark evidence.
- No silent fallback changes voice, context, cost, or provider mid-utterance.

---

## 24. Explicitly Rejected Designs

### 24.1 One `VoiceProvider` for everything

Rejected because microphone conversation, captions, request TTS, and incremental TTS have different input, lifecycle, state, and output semantics.

### 24.2 One command-oriented TTS interface

Rejected because `commit`, `flush`, `finish-task`, `continue=false`, stream close, and iterator completion are vendor representations of one product fact: no more text belongs to the utterance.

### 24.3 Runtime capability negotiation

Rejected because the core contract is mandatory. Optional advanced features stay in provider profiles or future explicit protocol extensions.

### 24.4 Generic transport abstraction

Rejected because WebSocket, MessagePack, HTTP/2, gRPC, and SDK callbacks are adapter internals. A transport registry would add indirection without simplifying product code.

### 24.5 Multi-context or concurrent utterances in protocol V1

Rejected because it would require audio multiplexing, binary headers, per-context backpressure, ordering rules, and more complex cancellation. The product has no current need.

### 24.6 Global connection pool in V1

Rejected because correctness, credential isolation, and terminal-state handling must be proven before pooling. Provider-native reuse inside an adapter is sufficient initially.

### 24.7 Provider-specific option passthrough

Rejected because a raw dictionary would make the client dependent on vendor fields and bypass backend policy. Product profiles are the correct boundary.

### 24.8 Automatic fallback

Rejected because switching vendors can change voice, behavior, cost, context, and privacy. Retry or provider change must be explicit.

### 24.9 Alignment, SSML, cloning, and multi-speaker features in the core

Rejected for V1 because they are not universally required for the initial product path. They have separate resource/profile or future-extension boundaries.

---

## 25. Final Architecture Judgment

This design is intentionally asymmetric:

- Realtime conversation keeps a command/event provider session because the provider participates continuously in a stateful spoken dialogue.
- Interactive TTS uses one async text stream to one async audio stream because an utterance is the stable unit across vendors.
- Request-based TTS remains simpler even when its HTTP response is streamed.
- Captions remain audio-to-text only.

That asymmetry is a strength. It models real product semantics rather than forcing similar words such as “voice,” “streaming,” and “realtime” into a single framework.

The resulting abstraction is deep but small:

```text
Conversation:
    send audio
    finish input
    interrupt response
    consume normalized events

Interactive TTS:
    stream one utterance from AsyncIterator[text]
    receive AsyncIterator[canonical PCM]
    cancel through one signal

Request TTS:
    synthesize a bounded request

Captions:
    stream audio and consume transcripts
```

The architecture is broad enough to support Alibaba, Deepgram, ElevenLabs, Cartesia, AWS, Google, Azure, Rime, Fish Audio, and major Chinese cloud providers without encoding their wire vocabulary into LumoraLingo.

It remains restrained because it does **not** introduce dynamic plugins, capabilities, arbitrary settings, transport registries, client multiplexing, generic pooling, or premature advanced-feature contracts.

The recommended implementation sequence is therefore:

```text
1. Freeze the four-module boundary.
2. Finalize and rename the conversation seam.
3. Build the interactive TTS core with fake adapters.
4. Implement Qwen-TTS Realtime.
5. Implement Deepgram Flux to validate cross-vendor portability.
6. Benchmark before selecting defaults or adding more vendors.
7. Add CosyVoice/Qwen-Audio-TTS or another provider only when a measured product need exists.
```

This is the final balance between portability and overengineering.

---

## Appendix A — Official Documentation Reviewed

Research snapshot: 2026-08-17. Only official vendor documentation was used for protocol conclusions.

| Vendor                     | Official documents reviewed                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Alibaba Cloud Model Studio | Realtime speech synthesis overview; Qwen-TTS realtime interaction; Qwen-Audio-TTS/CosyVoice WebSocket protocol; cancellation; connection reuse; high-concurrency and credential-pool notes |
| OpenAI                     | Text to speech; Create speech API; Audio and speech architecture; Realtime and audio                                                                                                       |
| Deepgram                   | Getting Started with Flux TTS; Flux speech lifecycle and state machine; client interruption and turn behavior                                                                              |
| ElevenLabs                 | Generate audio in real time with input-streaming WebSocket; Multi-Context WebSocket                                                                                                        |
| Cartesia                   | Contexts and continuations; input buffering; WebSocket TTS API and cancellation                                                                                                            |
| Amazon Web Services        | Amazon Polly bidirectional streaming lifecycle and `StartSpeechSynthesisStream`                                                                                                            |
| Google Cloud               | Cloud Text-to-Speech bidirectional streaming quickstart and `StreamingSynthesize` request flow                                                                                             |
| Microsoft Azure            | Lower speech-synthesis latency; Speech SDK input text streaming                                                                                                                            |
| Rime                       | Mist WebSocket JSON protocol, clear, flush, EOS, and timestamps                                                                                                                            |
| Fish Audio                 | WebSocket TTS streaming with MessagePack events                                                                                                                                            |
| Baidu AI Cloud             | Streaming text online synthesis WebSocket lifecycle                                                                                                                                        |
| Tencent Cloud              | Streaming text speech synthesis protocol and SDK control surface                                                                                                                           |
| Volcengine                 | Doubao Speech WebSocket bidirectional streaming V3 product/protocol documentation                                                                                                          |
| PlayHT                     | TTS HTTP streaming and WebSocket request lifecycle                                                                                                                                         |
| iFlytek                    | Online TTS Web API and SDK lifecycle                                                                                                                                                       |

## Appendix B — Mentor/Implementation Review Checklist

Before code starts:

- [ ] Approve the four-module boundary.
- [ ] Approve the new names and routes.
- [ ] Confirm Web/Desktop as first interactive-TTS scope.
- [ ] Approve one-active-utterance protocol V1.
- [ ] Approve fixed 24 kHz PCM output.
- [ ] Approve plain-text-only V1.
- [ ] Approve no automatic fallback.
- [ ] Approve Qwen-TTS + Deepgram Flux as the first cross-vendor pair.

Before first real-provider merge:

- [ ] Fake strong/weak-cancel contract suite passes.
- [ ] No-audio-after-terminal invariant is tested.
- [ ] All queues and timeouts are bounded.
- [ ] Provider profiles and secrets are server-resolved.
- [ ] External tests are opt-in.
- [ ] Provider failure never reuses an uncertain connection.
- [ ] Cold/warm metrics are emitted.

Before production default selection:

- [ ] Fixed benchmark corpus has been run.
- [ ] Interruption correctness has been manually heard and automatically measured.
- [ ] English-learning pronunciation and prosody have been reviewed.
- [ ] Regional reliability and rate limits have been tested.
- [ ] Cost per completed interaction has been calculated.
- [ ] Rollback can disable each provider independently.
