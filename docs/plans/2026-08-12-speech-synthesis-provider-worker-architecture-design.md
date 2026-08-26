# Speech Synthesis Provider And Worker Architecture Design

**Date:** 2026-08-12

**Status:** Approved; backend foundation and three isolated model workers implemented, Desktop local-GPU routing pending

**Scope:** Implemented backend-first speech synthesis capability and local-model
workers; future Desktop local-GPU routing is specified separately below

## Implementation Status

Implemented:

- the `SpeechSynthesisService` domain contract, explicit registry, typed errors, and capability validation;
- Edge, Deepgram, disabled, and versioned remote-worker adapters with no implicit fallback;
- authenticated `POST /api/speech-synthesis`, real response streaming, and stable pre-stream error mapping;
- the V1 worker protocol, `/readyz` handshake, bounded fake reference worker, and protocol tests;
- shared authenticated Web/Mobile transport, bounded Mobile stream-to-file playback, generated API types, and removal of the superseded `/api/tts`, Voice Lab TTS, and context-audio routes;
- warm reusable provider HTTP clients with application-lifecycle cleanup and privacy-safe synthesis diagnostics.
- isolated, pinned CosyVoice 3, IndexTTS-2.5, and Qwen3-TTS 0.6B Base workers behind one shared V1 host;
- read-only/offline model mounting, an artifact lock file, shared conformance and process-boundary tests, and a reproducible GPU benchmark;
- real-model validation through the authenticated product API, including reference voice, advertised controls, streaming/cancellation, bounded capacity, and recovery.

Still pending by design:

- Desktop's capability-specific `speech_synthesis` settings, local-runtime transport resolver, per-launch token, and local-GPU process lifecycle;
- distribution-owned model installation and production operationalization decisions;
- IndexTTS production enablement, which remains gated by explicit review of its pinned bilibili Model Use License Agreement.

Machine-specific evaluation notes and generated artifacts belong under
`.local/benchmarks/runs/speech-synthesis/<date>/` and are not committed.

## Decision Summary

LumoraLingo will replace the current ad-hoc TTS paths with one capability-specific deep module: `SpeechSynthesisService`.

The first local-model integrations are:

1. **CosyVoice 3** — primary production candidate because it combines permissive licensing, Chinese and dialect coverage, native streaming, and a comparatively mature serving stack.
2. **IndexTTS-2.5** — Chinese-first quality and control candidate for moderate consumer GPUs; production use remains gated by license review and pinned-version validation.
3. **Qwen3-TTS 0.6B Base** — permissively licensed multilingual and reference-voice complement; voice design belongs to other Qwen checkpoint variants and is not advertised by the selected Base model.

The architecture has five firm rules:

1. Product code depends on a stable speech-synthesis contract, never on model-specific APIs.
2. Provider selection uses an explicit registry. There is no filesystem plugin discovery or arbitrary class loading.
3. CosyVoice, IndexTTS, and Qwen3-TTS run outside the main backend process, each in its own pinned runtime or container.
4. All model workers expose one LumoraLingo-owned versioned HTTP protocol. The main backend uses one `RemoteWorkerAdapter` for that protocol.
5. Desktop-initiated local-GPU synthesis follows the already-proven Podcast topology: the renderer calls the loopback capability runtime, which calls the local worker. The remote account backend does not need to connect back into the user's computer.

This is intentionally a clean break. LumoraLingo has not shipped to customers, so the implementation should remove superseded TTS paths instead of preserving compatibility layers.

## Context Reviewed

This design was written after checking the research report and the current implementation end to end.

| Area                      | Current fact                                                                                                                                                                                 | Design consequence                                                                                                                                                                                                                                |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| General TTS               | `app/services/voice/tts.py` hard-codes `auto`, Deepgram, Edge, and an implicit Deepgram-to-Edge fallback.                                                                                    | Replace the provider `if` tree with a small explicit registry and remove implicit fallback.                                                                                                                                                       |
| General TTS API           | `GET /api/tts` waits for complete `bytes` before wrapping them in `StreamingResponse`.                                                                                                       | The formal service must return an async audio stream; the new product route uses `POST` so text is not placed in URLs.                                                                                                                            |
| Voice Lab                 | `VoiceProvider` requires TTS, STT, configuration, and pronunciation assessment from every implementation. TTS logic is duplicated for Deepgram and other providers.                          | Do not promote `VoiceProvider` into the production extension point. Split speech synthesis into its own interface and migrate or remove duplicate Voice Lab TTS paths.                                                                            |
| Current clients           | Web and Mobile call `/api/tts` on the active authenticated backend.                                                                                                                          | Add one shared client transport that can select the active backend or Desktop loopback runtime without page-level branching.                                                                                                                      |
| Desktop runtime           | Packaged Desktop already starts a loopback FastAPI sidecar while `backendBaseUrl` may point at Cloud or Self-Hosted.                                                                         | A remote business backend and a local capability runtime can coexist; the local GPU path does not require reverse connectivity.                                                                                                                   |
| Podcast transcription     | Desktop submits `local_file_path` to loopback `/api/transcribe/jobs`, polls locally, then saves the result to the active backend.                                                            | Reuse the topology and security lessons, not the transcription-specific job protocol. Interactive TTS remains a streamed request, not a durable job.                                                                                              |
| Desktop provider settings | Provider modes already include local, remote, and disabled, but the current `voice` domain combines TTS, STT, and Voice Practice and only maps the `auto`, `edge`, and `deepgram` providers. | Reuse the settings mechanism but introduce the capability-specific `speech_synthesis` domain. Include provider changes in managed-runtime restart detection. Do not add a second settings system or keep TTS coupled to the broad `voice` bucket. |
| Python dependencies       | Edge is a base dependency; ASR and OCR already demonstrate optional heavy runtimes.                                                                                                          | Keep model frameworks, CUDA libraries, and model weights out of the main backend dependency set and Desktop sidecar binary.                                                                                                                       |
| Self-host release         | The maintained release currently ships App and Gateway images; optional GPU model services are not part of the manifest.                                                                     | First ship workers as separately managed services. Adding official worker images to the release is a later operational decision.                                                                                                                  |
| Research taxonomy         | RVC/Applio/w-okada are voice conversion, and Coolify is deployment infrastructure.                                                                                                           | Do not distort the synthesis interface to include unrelated capabilities.                                                                                                                                                                         |

Relevant maintained and historical context:

- `docs/playbooks/voice-integrations.md`
- `docs/playbooks/desktop-runtime-release.md`
- `docs/playbooks/podcast-transcription-deployment-modes.md`
- `docs/playbooks/content-ocr-runtime.md`
- `docs/plans/2026-04-14-podcast-local-file-transcription-design.md`
- `docs/plans/2026-07-01-desktop-local-cloud-sync-design.md`
- `docs/plans/2026-07-06-podcast-transcription-job-architecture-design.md`

## Goals

- Give product code one stable interface for ordinary TTS, preset voices, zero-shot reference voices, voice design, style instructions, and model-supported prosody controls.
- Stream audio from provider to client without first accumulating the complete output in backend memory.
- Support cloud APIs, a worker on the same host, a worker on a LAN/GPU server, and a Desktop-local GPU without changing product semantics.
- Isolate incompatible model dependencies and CUDA stacks from the main backend and from one another.
- Make capability mismatches explicit and typed rather than silently ignoring unsupported controls.
- Keep Web, Mobile, Desktop Cloud, Desktop Local-Only, and Desktop Self-Hosted on the same product API shape.
- Provide enough diagnostics to identify the worker protocol, engine, model revision, and supported capabilities.
- Preserve a narrow path for adding the other TTS systems in the research report later.

## Non-Goals

The first implementation does not include:

- a universal `run_ai_task` protocol;
- dynamic plugin discovery or third-party code loading inside the backend;
- model training, fine-tuning, dataset preparation, or a voice marketplace;
- a persistent user voice/reference-asset library;
- RVC-style speech-to-speech conversion;
- durable narration jobs or audiobook generation;
- automatic worker fleet scheduling, GPU memory packing, or multi-worker failover;
- a cloud service dispatching work to an idle Desktop that did not initiate the request;
- bundling three multi-gigabyte model stacks and weights in the standard Desktop installer;
- installing Python/CUDA dependencies or downloading models during an API request;
- putting worker URLs, provider API keys, or model choices in ordinary product requests;
- preserving `GET /api/tts`, `DEFAULT_TTS_PROVIDER=auto`, or the current Voice Lab TTS contract.

## Canonical Terms

**Speech Synthesis**

The product capability that converts text plus a voice intent into an audio stream. Use this term in formal module and API names; `TTS` may remain informal UI shorthand.

**Main Backend**

The active Cloud, Self-Hosted, or Local-Only backend that owns authentication and business data. It may execute synthesis itself through an adapter, but that is not part of its identity.

**Local Capability Runtime**

The loopback FastAPI sidecar available to Desktop for device-local operations. In Local-Only mode it may also be the Main Backend; in Cloud or Self-Hosted mode it remains a separate local execution path.

**Provider Adapter**

An in-process implementation of the LumoraLingo speech-synthesis interface. Edge, Deepgram, and the Lumora worker protocol each have an adapter.

**Synthesis Worker**

An independently versioned process that owns one heavy model runtime and implements the Lumora worker protocol. “Worker” describes the process boundary, not its physical location: it may run on localhost, another LAN machine, or a remote GPU server.

**Engine**

The model family loaded by a worker, such as `cosyvoice3`, `indextts2_5`, or `qwen3_tts`. Engine identity is diagnostics and capability metadata, not a product-level routing parameter.

## Initial Model Selection

### Selected Three

| Engine         | Role in the first evaluation                               | Strengths relevant to LumoraLingo                                                                                                                                                                      | Risk or gate                                                                                                              |
| -------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| CosyVoice 3    | Primary production candidate and first adapter implemented | Apache-2.0; strong Mandarin, multilingual and Chinese dialect coverage; zero-shot cloning; instruction control; first-party bi-streaming and serious FastAPI/gRPC/Docker/vLLM/TensorRT deployment work | Complex dependency graph; exact upstream commit, model revision, CUDA, and serving path must be pinned                    |
| IndexTTS-2.5   | Chinese quality/control challenger                         | Chinese-first quality; upstream family exposes emotion, pronunciation, and duration/speed features; the implemented V1 worker currently maps reference voice and speed                                | Custom Bilibili model-use license needs explicit product/legal approval; additional upstream controls need separate stable mappings |
| Qwen3-TTS 0.6B Base | Multilingual/reference complement                    | Apache-2.0; ten languages; reference cloning; compact model directory; clean Python installation                                                                                                        | This Base checkpoint has no voice-design/instruction mode and no chunked output; FP32 on the evaluated Turing GPU was slower than real time |

CosyVoice is the initial default candidate, not an irreversible product default. The final default is selected only after all three pass the same private evaluation corpus and operational tests.

### Why The Other Research Candidates Are Not In The First Three

| Candidate            | Position                                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GPT-SoVITS           | Strong fourth choice. Move it into the first three if one-minute custom-voice training becomes more important than Qwen voice design. Training remains a separate capability even if inference later uses this worker protocol. |
| ZipVoice             | Add when CPU, ONNX, or first-party INT8 becomes a product requirement. Its inference shape fits the protocol.                                                                                                                   |
| Fish Speech S2 Pro   | Basic inference fits the protocol, but high hardware demand and its research/commercial license make it a gated specialist.                                                                                                     |
| Spark-TTS            | Technically compatible, but current released weights are non-commercial and the upstream project is comparatively stale.                                                                                                        |
| RVC, Applio, w-okada | Not speech synthesis. They belong behind a future `VoiceConversionService`, potentially as a post-processing stage.                                                                                                             |
| Coolify              | Deployment tooling only. It may operate worker containers but never appears in the speech-synthesis domain interface.                                                                                                           |

## Target Architecture

```mermaid
flowchart LR
    W["Web or Mobile"] --> MB["Main Backend API"]
    D["Desktop renderer"] --> R{"Speech synthesis transport"}
    R -->|"remote or default"| MB
    R -->|"device-local"| LC["Local Capability Runtime"]

    MB --> MS["SpeechSynthesisService"]
    LC --> LS["SpeechSynthesisService"]

    MS --> MR["Explicit adapter registry"]
    LS --> LR["Explicit adapter registry"]

    MR --> E["Edge adapter"]
    MR --> DG["Deepgram adapter"]
    MR --> RW["RemoteWorkerAdapter"]
    LR --> LE["Edge adapter"]
    LR --> LDG["Deepgram adapter"]
    LR --> LRW["RemoteWorkerAdapter"]

    RW --> SW["Synthesis worker"]
    LRW --> LW["Local synthesis worker"]
    SW --> GPU1["GPU or CPU"]
    LW --> GPU2["Desktop GPU or CPU"]
```

The `SpeechSynthesisService` is the deep module. It hides:

- provider-specific authentication and request shapes;
- native model SDKs and their blocking behavior;
- worker protocol handshakes;
- audio container and stream metadata;
- capability validation;
- timeout, cancellation, and error normalization;
- safe diagnostics.

The module does not own product playback state, user learning state, model installation, or GPU scheduling.

Other device-local GPU capabilities may reuse only the local-runtime discovery, per-launch authentication, process-lifecycle, and diagnostics infrastructure. Transcription, OCR, image generation, local LLM inference, and speech synthesis keep separate capability contracts; they must not be collapsed into one universal model-task protocol.

## Core Module Contract

The formal interface is capability-specific. It does not inherit from the existing broad `VoiceProvider` abstraction.

Illustrative Python contract:

```python
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Literal, Protocol

VoiceMode = Literal["default", "preset", "reference", "design"]
OutputFormat = Literal["auto", "mp3", "wav", "pcm_s16le"]


@dataclass(frozen=True)
class VoiceSelection:
    mode: VoiceMode = "default"
    voice_id: str | None = None
    description: str | None = None


@dataclass(frozen=True)
class SynthesisControls:
    instruction: str | None = None
    speaking_rate: float | None = None
    target_duration_ms: int | None = None


@dataclass(frozen=True)
class SynthesisRequest:
    text: str
    language: str | None
    voice: VoiceSelection
    controls: SynthesisControls
    output_format: OutputFormat = "auto"


@dataclass(frozen=True)
class SynthesisAudioInfo:
    media_type: str
    codec: str
    sample_rate_hz: int | None
    channels: int | None
    provider_id: str
    engine_id: str | None
    model_id: str | None


@dataclass
class SynthesisStream:
    info: SynthesisAudioInfo
    chunks: AsyncIterator[bytes]


class SpeechSynthesisAdapter(Protocol):
    provider_id: str

    async def capabilities(self) -> "SynthesisCapabilities": ...

    async def synthesize(
        self,
        request: SynthesisRequest,
        *,
        reference_audio: "ReferenceAudio | None" = None,
    ) -> SynthesisStream: ...
```

### Request Semantics

- `text` is the exact content to speak. The interactive route retains a bounded input limit; initial default is 2,000 characters. Long-form narration is a different workflow.
- `language` is an optional BCP-47 hint. Adapters may auto-detect only when the engine supports it.
- `voice.mode=default` uses the configured provider default.
- `voice.mode=preset` uses a provider- or worker-owned voice ID, including a previously fine-tuned voice exposed by that worker.
- `voice.mode=reference` requires resolved reference audio. The binary is supplied separately from the semantic request so local paths and transport details never enter the domain model.
- `voice.mode=design` uses a natural-language voice description where supported. The selected Qwen Base checkpoint does not support it; a future Qwen VoiceDesign checkpoint would be a separate pinned worker variant.
- `controls.instruction` carries style or emotion intent.
- `speaking_rate` changes synthesis prosody. It is distinct from the existing client `ttsRate`, which changes playback speed after synthesis.
- `target_duration_ms` is optional and capability-gated for engines with a stable duration mapping. None of the three implemented workers currently advertises it.
- `output_format=auto` lets the adapter return its preferred streamable format. Clients must use the response media type rather than assume MP3.

Reference-audio upload and persistent voice assets are deliberately not part of the first product API. The service and worker contract support reference audio so the three engines can be evaluated and so a later voice-asset product design does not require replacing the adapter boundary.

### Capabilities

Capabilities describe observable behavior, not upstream marketing labels:

```python
@dataclass(frozen=True)
class SynthesisCapabilities:
    voice_modes: frozenset[VoiceMode]
    controls: frozenset[str]
    output_formats: frozenset[OutputFormat]
    streams_audio: bool
    accepted_languages: frozenset[str] | None
```

Before invoking an adapter, the service validates the request against these capabilities. Unsupported voice modes or controls return a stable `unsupported_capability` error; they are never silently dropped.

The first contract intentionally has no generic `extensions: dict`. Add a namespaced extension only after a real fourth integration demonstrates a requirement that cannot be represented by the common fields. This keeps the interface small without forcing every future upstream feature into the lowest common denominator.

### Output And Streaming

- The adapter returns metadata plus an async iterator of audio bytes.
- An adapter without native incremental output may yield one final chunk; the product contract still remains stable.
- “Streams audio” and “accepts streaming text input” are different capabilities. V1 sends complete text in one request and only standardizes streamed audio output.
- The service must not concatenate chunks merely to calculate `Content-Length`.
- Client disconnect should cancel the upstream HTTP stream and trigger best-effort engine cancellation. V1 does not promise preemptive cancellation inside every model runtime.

## Explicit Provider Registry

The main process registry is deliberately small:

```python
PROVIDER_FACTORIES = {
    "edge": create_edge_adapter,
    "deepgram": create_deepgram_adapter,
    "worker": create_remote_worker_adapter,
    "disabled": create_disabled_adapter,
}
```

Rules:

1. `SPEECH_SYNTHESIS_PROVIDER` selects one registered adapter at process startup.
2. Ordinary requests cannot provide `provider_id`, worker URL, model ID, or API key.
3. Voice Lab or internal evaluation tooling may select among already registered adapters, but may not instantiate arbitrary modules or call arbitrary URLs.
4. Unknown configured provider IDs fail as feature-level unavailable; they do not crash the whole application at import time.
5. There is no `auto` provider. Silent Deepgram-to-Edge fallback is removed.
6. V1 has no cross-provider retry. A request involving reference audio, voice design, style controls, cost, or privacy cannot be safely replayed to a semantically different provider without an explicit policy.

The worker adapter is generic because CosyVoice, IndexTTS, and Qwen3-TTS share the Lumora protocol. Model-specific translation belongs inside each worker, not in the main backend.

## Product API

Replace `GET /api/tts` with:

```text
POST /api/speech-synthesis
Content-Type: application/json
Accept: audio/*
```

Request body uses the JSON form of `SynthesisRequest`. Phase 1 exposes `default`, `preset`, and `design` voice selection where supported. `reference` remains available to internal evaluation until a user-facing reference-asset lifecycle is designed.

Successful response:

- streams the selected audio container;
- sets the real `Content-Type`;
- sets `X-Accel-Buffering: no`;
- omits `Content-Length` unless it is naturally known without buffering;
- may expose non-sensitive diagnostics such as `X-Lumora-Synthesis-Provider` and `X-Lumora-Synthesis-Model`;
- never puts the text or voice-reference identity in response headers.

Initial error mapping:

| Error code                | HTTP | Meaning                                                                |
| ------------------------- | ---: | ---------------------------------------------------------------------- |
| `invalid_request`         |  422 | Invalid text, bounds, voice selection, or control value                |
| `unsupported_capability`  |  422 | Selected adapter cannot honor a requested semantic capability          |
| `synthesis_disabled`      |  503 | Speech synthesis is intentionally disabled                             |
| `provider_not_configured` |  503 | Required key, endpoint, model, or dependency is missing                |
| `protocol_mismatch`       |  503 | Worker protocol is incompatible with the app                           |
| `capacity_exhausted`      |  429 | Worker queue is full; response should include `Retry-After` when known |
| `provider_unavailable`    |  503 | Configured provider or worker is temporarily unavailable               |
| `provider_timeout`        |  504 | Provider did not complete within the configured deadline               |
| `synthesis_failed`        |  502 | Upstream/provider execution failed without a more specific safe code   |

Migration is replacement-oriented:

- remove `GET /api/tts` after Web and Mobile callers migrate;
- route context-card audio through the same product synthesis transport instead of keeping a second context-specific synthesis implementation;
- make Voice Lab TTS call registered `SpeechSynthesisAdapter`s or hide providers that have not yet been migrated;
- remove duplicate Deepgram TTS code from `voice_lab.py` after the formal adapter exists;
- do not add a compatibility wrapper that recreates the old implicit fallback behavior.

## Worker Protocol V1

Each worker owns exactly one engine runtime. It may expose multiple preset voices or checkpoints for that engine, but it does not dynamically import unrelated model frameworks.

### `GET /readyz`

Compatibility information is necessary because the worker and app are independently versioned. A separate `/v1/info` endpoint is not necessary in V1; readiness and compatibility metadata stay together.

Healthy response:

```json
{
  "status": "ready",
  "protocol_version": 1,
  "engine_id": "cosyvoice3",
  "engine_version": "pinned-upstream-revision",
  "model_id": "Fun-CosyVoice3-0.5B-2512",
  "model_revision": "pinned-model-revision",
  "capabilities": {
    "voice_modes": ["default", "preset", "reference"],
    "controls": ["instruction", "speaking_rate"],
    "output_formats": ["wav", "pcm_s16le"],
    "streams_audio": true
  }
}
```

Rules:

- return HTTP 200 only when the selected model is loaded and can accept work;
- return HTTP 503 with the same stable envelope while starting or unavailable;
- never include local filesystem paths, access tokens, full dependency dumps, or GPU serial identifiers;
- the main adapter requires an exact supported `protocol_version`;
- `engine_id` may be checked against `SPEECH_SYNTHESIS_EXPECTED_ENGINE_ID` to catch a URL pointed at the wrong worker.

The Main Backend's own `/readyz` remains about the application and database. An unavailable optional synthesis worker must not make the whole product unready.

### `POST /v1/synthesize`

Worker request encoding is multipart so an optional short reference clip can be transferred without base64 or a worker-visible local path:

```text
request: JSON-encoded SynthesisRequest
reference_audio: optional binary file
```

The response is a chunked audio stream with the actual media type and bounded diagnostic headers.

Protocol rules:

1. `voice.mode=reference` requires `reference_audio`; other modes reject an unexpected reference file.
2. The worker validates request bounds again even when the caller is another LumoraLingo process.
3. The worker never accepts `local_file_path` across the network.
4. A worker with no free reservation returns 429 before expensive work starts.
5. Errors before streaming starts use the stable JSON error envelope. Once audio starts, the worker terminates the stream and logs the typed failure because the HTTP status can no longer change.
6. Text and reference audio are not written to logs.
7. V1 does not persist jobs or output artifacts. The caller owns the request lifetime.

### Authentication

- A non-loopback worker requires `Authorization: Bearer <worker-key>`.
- Workers bind to `127.0.0.1` by default. LAN/public binding must be explicit.
- Internet-exposed workers require TLS through a trusted reverse proxy or tunnel.
- API keys live in backend environment or an OS-level secret facility, never Web localStorage or ordinary Desktop settings JSON.
- The configured worker URL is process configuration; it is not accepted from a product request, preventing an arbitrary upstream/SSRF surface.

## Worker Runtime Isolation

CosyVoice, IndexTTS, and Qwen3-TTS have different and potentially conflicting Python, PyTorch, CUDA, vLLM, tokenizer, and native-library requirements. Therefore:

- none of their packages enter the root `pyproject.toml` base dependencies;
- none are imported by the main backend or standard PyInstaller Desktop sidecar;
- each worker has its own pinned dependency manifest and image/runtime;
- each worker pins the upstream source revision, model revision, Python version, CUDA baseline, and serving backend;
- model caches use explicit persistent directories or volumes;
- model downloads happen during an explicit install/build/warm-up step, never on the first user request;
- one worker process loads one engine family;
- a consumer GPU should run only the selected model worker unless measured VRAM headroom proves coexistence is safe.

The first implementation should share protocol models and contract tests, not a shared giant environment. Small duplication in engine bootstrap is preferable to coupling three fragile ML dependency stacks.

Initial worker order:

1. build the protocol and fake worker;
2. implement CosyVoice 3;
3. implement IndexTTS-2.5;
4. implement Qwen3-TTS 0.6B;
5. run the same contract and evaluation suites against all three.

## Execution Topologies

### Web Or Mobile Using Main Backend Capacity

```mermaid
sequenceDiagram
    participant C as Web or Mobile
    participant B as Main Backend
    participant S as SpeechSynthesisService
    participant P as Provider or Worker

    C->>B: POST /api/speech-synthesis
    B->>S: SynthesisRequest
    S->>P: provider request
    P-->>S: metadata + audio chunks
    S-->>B: SynthesisStream
    B-->>C: chunked audio response
```

The Main Backend may use Edge, Deepgram, or a routable synthesis worker. Mobile never receives provider or worker credentials.

### Desktop Using Its Own GPU While Connected To Cloud/Self-Hosted

```mermaid
sequenceDiagram
    participant D as Desktop renderer
    participant B as Remote Main Backend
    participant L as Local Capability Runtime
    participant W as Local Model Worker

    D->>B: normal account and learning requests
    B-->>D: product data and text
    D->>L: POST /api/speech-synthesis
    L->>W: POST /v1/synthesize
    W-->>L: local GPU audio chunks
    L-->>D: local audio stream
```

This is the normal Desktop local-GPU path. It has no NAT problem because all connections originate from the Desktop:

- Desktop calls the remote backend normally;
- Desktop calls its own loopback runtime;
- the loopback runtime calls its own local worker;
- synthesized audio is ephemeral and does not need to be uploaded to the remote backend.

If a future feature persists generated audio, its product service may explicitly upload the result or metadata after local execution. That persistence workflow is not part of ordinary pronunciation playback.

### Main Backend Calling A LAN Or Remote GPU Worker

```text
Client -> Main Backend -> routable worker URL -> GPU
```

This uses the same `RemoteWorkerAdapter` and worker protocol. A Worker is “remote” relative to the calling process even when it runs in another container on the same host.

### Future Server-Initiated Desktop Work

If Mobile or Web starts a job and expects an idle user's Desktop to execute it, the Desktop must register as an online device and maintain an outbound polling/long-lived channel. That is a separate distributed-device-worker product and is explicitly out of V1.

## Desktop Integration

### One Canonical Loopback Runtime Address

Because compatibility is not required, replace the narrowly named `RuntimeInfo.localContentBaseUrl` with:

```ts
type RuntimeInfo = {
  // ...
  localRuntimeBaseUrl?: string;
};
```

This is the canonical origin of the managed loopback FastAPI runtime. Local content and local capability helpers both derive from it. Do not keep both old and new fields indefinitely.

Add one shared renderer helper, conceptually:

```ts
resolveSpeechSynthesisTransport():
  | { kind: "active_backend" }
  | { kind: "desktop_local"; baseUrl: string }
```

Routing rule:

1. Non-Desktop clients use the active backend.
2. Desktop with `providerSettings.speech_synthesis.mode === "local"` and a healthy loopback runtime uses `localRuntimeBaseUrl`.
3. Otherwise Desktop uses the active backend.
4. Pages and components call the shared transport; they never inspect runtime mode or build provider URLs themselves.

`runPodcastLocalTranscriptionFlow` currently derives its loopback origin from `appUrl`. It should eventually use the same canonical local-runtime resolver, without merging transcription and synthesis protocols.

### Desktop Provider Settings

Reuse the existing provider-settings shape, but make the domain capability-specific:

```ts
providerSettings.speech_synthesis = {
  mode: "disabled" | "local" | "remote",
  provider?: string,
  endpointUrl?: string,
  configured: boolean,
};
```

Interpretation:

- `disabled`: no device-owned synthesis override. Cloud/Self-Hosted Desktop may still use the active backend; Local-Only reports synthesis unavailable.
- `local`: route product synthesis to the loopback capability runtime. The sidecar uses a local worker or another explicitly local adapter.
- `remote`: the selected configured provider intentionally sends text off device through the sidecar or active backend adapter.

Configuration alone does not assert availability. The route must also pass capability/readiness checks.

The current broad `voice` domain must stop owning TTS configuration. It may be retired or narrowed when Voice Practice/STT is redesigned, but speech synthesis must not wait for that separate work and must not inherit its provider coupling.

Current provider settings are injected into the sidecar only at process startup, while provider-only settings changes are not included in restart detection. V1 should choose the simple consistent behavior: provider-setting changes restart the managed sidecar. Do not add live configuration reload in the first slice.

### Loopback Security

The local runtime must:

- bind only to loopback by default;
- validate loopback client and trusted app origin;
- use a per-launch Desktop runtime token for local capability mutations and expensive execution, generated by Electron and injected into the sidecar environment;
- expose that token only through the trusted preload boundary or a narrowly scoped renderer request helper;
- reject ordinary browser pages and non-loopback callers;
- never accept arbitrary local file paths for synthesis.

This is stricter than relying on “localhost” alone and protects the GPU endpoint from unrelated local web pages. It does not replace normal account authentication on remote Main Backend requests.

## Configuration

Replace `DEFAULT_TTS_PROVIDER` with explicit speech-synthesis settings:

```env
# Zero-key product default is Edge; omit this setting unless overriding it.
# SPEECH_SYNTHESIS_PROVIDER=deepgram
SPEECH_SYNTHESIS_MAX_TEXT_CHARS=2000
SPEECH_SYNTHESIS_REQUEST_TIMEOUT_SECONDS=120

# provider=worker
SPEECH_SYNTHESIS_WORKER_URL=http://127.0.0.1:8020
SPEECH_SYNTHESIS_WORKER_API_KEY=
SPEECH_SYNTHESIS_EXPECTED_ENGINE_ID=cosyvoice3

# provider=edge or deepgram
SPEECH_SYNTHESIS_DEFAULT_VOICE_ID=
DEEPGRAM_API_KEY=
```

Rules:

- Official Cloud and Self-Hosted configure these through server environment.
- The application, standard Desktop sidecar, and Self-host default to `edge`,
  preserving the existing zero-key behavior; this is a selected default, not a
  runtime fallback after another Provider fails.
- Product configuration exposes only the Worker protocol URL, key, and expected
  engine ID. Model storage and GPU runtime preparation belong to the Worker
  operator and stay in a Worker-specific environment file outside application
  `Settings` and the product API.
- A managed local worker receives a per-launch secret rather than a user-persisted plaintext key.
- A user-managed LAN/remote worker key needs an OS secret-store design before it becomes a normal Desktop UI feature.
- Do not reuse transcription environment variables for synthesis merely because both can call workers.

## Capacity, Failure, And Observability

### Capacity

- Start each GPU worker with execution concurrency `1` and a small bounded waiting queue.
- Reject excess work with 429 rather than allowing unbounded memory growth.
- Raise concurrency only after per-engine VRAM and latency measurements.
- Do not start all three selected workers simultaneously on an ordinary consumer GPU by default.
- Keep provider HTTP clients and model instances warm and reused; do not reload a model per request.

### Failure Behavior

- Probe worker readiness lazily and cache the result briefly; do not synchronously block application startup on an optional worker.
- A protocol or expected-engine mismatch fails before synthesis begins.
- Do not silently switch providers after failure.
- Stop forwarding chunks immediately after client disconnect.
- Keep the initial request synchronous/streamed. Do not copy Podcast's durable job table into interactive TTS.

### Diagnostics

Record:

- request ID;
- provider, engine, and model IDs;
- requested capability set;
- text length, never text content;
- reference-audio byte count, never filename or content;
- queue wait;
- time to first audio byte;
- total synthesis latency and bytes emitted;
- cancellation and normalized error code;
- worker protocol and model revision in diagnostics bundles.

Do not record provider keys, full worker URLs containing credentials, reference audio, local paths, or synthesized audio bodies.

## Licensing And Model Supply Chain

- CosyVoice 3 and Qwen3-TTS are the permissive-license baseline candidates.
- IndexTTS-2.5 integration may be developed and evaluated, but production enablement requires explicit review of the exact Bilibili model-use license revision.
- Fish and Spark remain disabled unless their exact model licenses fit the intended use.
- Pin upstream repository commits and model revisions; preserve checksums for downloaded artifacts.
- Prefer official upstream sources and do not automatically consume community voice checkpoints.
- Display or record the selected model's license and revision in operator diagnostics.
- Reference recordings are sensitive voice data. They stay in request-scoped temporary storage and are deleted after synthesis unless a later explicit voice-asset feature defines consent and retention.

## Compatibility With The Research Report

“Compatible” means an inference adapter can honor the common synthesis contract. It does not mean every unrelated or model-exclusive workflow belongs in that contract.

| Research item              | Fits this synthesis architecture?             | Boundary                                                                                                              |
| -------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| CosyVoice 3                | Yes, initial                                  | Worker adapter maps reference voice, instructions, speed, and streamed output                                         |
| IndexTTS-2.5               | Yes, initial                                  | The current worker maps reference voice and speaking rate; further upstream controls require explicit capability mappings |
| Qwen3-TTS                  | Yes, initial                                  | The selected Base worker exposes default/reference modes; preset/design require a separately pinned checkpoint variant |
| GPT-SoVITS                 | Yes, future inference                         | Fine-tuning and dataset preparation are separate jobs/tools                                                           |
| ZipVoice                   | Yes, future inference                         | ONNX/INT8/CPU is a worker deployment choice                                                                           |
| Spark-TTS                  | Technically yes                               | License gate prevents default production use                                                                          |
| Fish Speech S2 Pro         | Basic inference yes                           | Commercial license, high-end capacity, multi-speaker scripts, and advanced inline controls require separate decisions |
| Kitta Audio hosted service | Only through a future hosted-provider adapter | Do not conflate it with local Fish Speech                                                                             |
| RVC / Applio / w-okada     | No                                            | Voice conversion is a separate capability; it may consume synthesized audio later                                     |
| Coolify                    | Not an adapter                                | It can deploy worker containers without entering application contracts                                                |

This boundary supports every actual TTS system in the report without pretending that voice conversion, orchestration, training, and multi-speaker production are the same operation.

## Overdesign Audit

### Required Now

- one capability-specific `SpeechSynthesisService`;
- one small request/output contract;
- one explicit provider registry;
- Edge, Deepgram, disabled, and generic worker adapters;
- one versioned worker protocol;
- `/readyz` compatibility metadata;
- isolated runtimes for the three selected engines;
- bounded worker capacity and typed errors;
- shared contract tests.

### Deliberately Deferred

- `/v1/info` separate from `/readyz`;
- dynamic provider plugins;
- a generic AI worker protocol;
- database-backed provider catalogs;
- per-request provider/model URLs;
- automatic provider fallback or policy engines;
- a durable TTS job table;
- output caching;
- model installation/download UI;
- Desktop capability-specific `speech_synthesis` settings, local-runtime
  resolver, per-launch token, and worker process lifecycle;
- GPU discovery and scheduling across workers;
- server-initiated Desktop device workers;
- persistent voice assets and cloning consent UI;
- fine-tuning/training orchestration;
- RVC post-processing;
- multi-speaker script DSL;
- WebSocket text-input streaming.

The design keeps the two seams already justified by real variation:

1. provider semantics vary enough to need adapters;
2. heavy local runtimes vary enough to need process isolation.

Everything else waits for a concrete product requirement.

## Proposed Code Ownership

The exact filenames may shift during implementation, but ownership should remain:

```text
app/
  models/voice/
    speech_synthesis_schemas.py       # Product HTTP schemas
  services/voice/speech_synthesis/
    base.py                           # Request/output/capability contracts
    service.py                        # Orchestration and validation
    registry.py                       # Explicit configured adapter registry
    errors.py                         # Typed normalized errors
    providers/
      edge.py
      deepgram.py
      remote_worker.py
      disabled.py
    worker_protocol.py                # V1 wire models and compatibility checks
  api/routers/voice_interfaces/
    speech_synthesis.py               # Thin product HTTP mapping

apps/services/speech-synthesis/
  protocol/                           # Shared worker contract tests/helpers
  cosyvoice3/                         # Independent manifest/runtime/image
  indextts2_5/                        # Independent manifest/runtime/image
  qwen3_tts/                          # Independent manifest/runtime/image
```

The worker packages must not import application routers or business services. The main API router maps HTTP only; selection and execution belong in the service module.

## Implementation Plan

### Phase 1 — Formal Module And Clean Cut

1. Add request, output, capability, and error contracts.
2. Add registry-backed `SpeechSynthesisService`.
3. Move Edge and Deepgram into capability-specific adapters.
4. Add `POST /api/speech-synthesis` with real streaming.
5. Migrate backend context-audio usage to the new service.
6. Remove implicit `auto` fallback and duplicate production TTS logic.
7. Add focused unit tests before changing clients.

### Phase 2 — Worker Protocol

1. Add `RemoteWorkerAdapter`.
2. Build a fake worker implementing `/readyz` and `/v1/synthesize`.
3. Add shared protocol conformance tests covering streaming, capability validation, auth, 429, timeout, cancellation, and version mismatch.
4. Document a source/dev worker run path.

### Phase 3 — Three Isolated Engines (completed 2026-08-12)

1. Implement and pin CosyVoice 3 worker.
2. Implement and pin IndexTTS-2.5 worker behind a license gate.
3. Implement and pin Qwen3-TTS 0.6B worker.
4. Keep each environment and model cache independent.
5. Run conformance tests and the private comparative evaluation.

### Phase 4 — Desktop Local GPU

1. Rename `localContentBaseUrl` to `localRuntimeBaseUrl` across IPC and consumers.
2. Add the shared synthesis transport resolver.
3. Replace the TTS meaning of `providerSettings.voice` with the capability-specific `providerSettings.speech_synthesis` mapping.
4. Restart the managed sidecar when provider settings change.
5. Add a per-launch local-runtime token and strict loopback/origin validation.
6. Migrate Web/Desktop TTS callers to the shared transport.

### Phase 5 — Web And Mobile API Migration

1. Replace `GET /api/tts` callers with `POST /api/speech-synthesis`.
2. Update Web playback to honor returned media type and release resources correctly.
3. Update Mobile `expo-audio` playback to consume the POST response through a bounded temporary-file/cache path.
4. Regenerate OpenAPI TypeScript types.
5. Remove the old route and obsolete tests/configuration.

### Phase 6 — Operationalization

1. Write the maintained speech-synthesis playbook after behavior exists.
2. Add worker runbooks, pinned model/license metadata, and GPU verification commands.
3. Decide whether official Self-host and Desktop distributions will own worker images/model installation. Until then, workers remain separately managed.
4. Select the default engine from evaluation evidence.

## Evaluation Plan

Run all three workers against the same private corpus:

- Mandarin sentences;
- English sentences used by current learning flows;
- mixed Chinese/English text;
- numbers, dates, abbreviations, proper nouns, and difficult polyphones;
- short words and sentences where startup latency dominates;
- long paragraphs within the interactive limit;
- neutral and emotional/style instructions;
- clean reference clips and intentionally mediocre reference clips;
- repeated concurrent requests at the supported queue boundary.

Measure:

- first-audio latency;
- end-to-end latency and RTF;
- peak and steady-state VRAM/RAM;
- cold-start and warm-start time;
- output intelligibility and pronunciation errors;
- speaker similarity for reference mode;
- style/control adherence;
- failure and cancellation behavior;
- stability over repeated requests;
- package/image size and operational complexity.

Published MOS or RTF values are supporting evidence only. The final product default must be based on LumoraLingo's own text, voices, hardware, and serving path.

## Verification Gates

### Automated

- service selection and disabled-provider tests;
- request/capability validation tests;
- no silent fallback tests;
- streaming tests that prove first chunks are forwarded before completion;
- client disconnect/cancellation tests;
- worker protocol version and expected-engine mismatch tests;
- worker authentication and loopback security tests;
- bounded capacity and 429 tests;
- one shared conformance suite run against fake, CosyVoice, IndexTTS, and Qwen3-TTS workers;
- Desktop transport-selection tests for Cloud, Local-Only, Self-Hosted, and local speech-synthesis mode;
- package tests proving the standard Desktop sidecar does not import or bundle model frameworks;
- generated API type checks after schema changes.

### Manual / GPU

- worker cold start and readiness transition;
- stream playback in Web and Mobile;
- Desktop connected to a remote backend while synthesizing on its local GPU;
- worker on another LAN GPU host;
- model process crash and restart;
- GPU out-of-memory behavior produces a stable failure and recovers for a later request;
- three-engine comparative evaluation on the target 12–16 GB consumer GPU class.

## Acceptance Criteria

The backend-first capability is complete when:

1. Product code invokes one `SpeechSynthesisService` regardless of provider.
2. Edge, Deepgram, and the Lumora worker protocol pass the same service-level contract tests.
3. CosyVoice, IndexTTS, and Qwen3-TTS capability profiles pass the shared host
   conformance suite; each real adapter has argument-mapping tests and each
   pinned checkpoint passes a recorded isolated-GPU exercise.
4. Audio begins forwarding before synthesis completes for engines that advertise streaming.
5. Unsupported controls fail explicitly and are never ignored.
6. No model framework or weight is added to the main backend or standard Desktop sidecar package.
7. Worker protocol mismatch, unavailable capacity, timeout, and cancellation have stable observable behavior.
8. Main application readiness remains healthy when optional synthesis is disabled or unavailable.
9. No ordinary product request can select an arbitrary provider URL or expose a provider key.
10. The old implicit fallback and duplicate formal TTS paths are removed.

Future Desktop local-GPU extension acceptance criteria (not part of the
implemented backend-first phase):

1. Desktop can remain authenticated to a remote Main Backend while sending synthesis only to its loopback runtime.
2. The remote backend does not need a tunnel or reverse connection for Desktop-initiated speech.
3. Non-Desktop Web and Mobile continue using the active Main Backend contract.
4. Loopback synthesis rejects untrusted origins/callers and uses a per-launch runtime token.
5. Components do not contain Desktop/provider routing branches.

## Final Recommendation

The formal module, worker protocol, and all three isolated workers are now
implemented. Treat CosyVoice as the first product-default candidate, subject to
a blinded listening pass. IndexTTS is the measured latency/RTF winner and
Chinese-quality challenger, but production remains license-gated. The selected
Qwen3-TTS 0.6B Base checkpoint is a compact multilingual/reference
compatibility worker; it is not a voice-design worker and was not real-time in
FP32 on the evaluated Turing GPU. The machine-specific measured evidence and
limitations remain local at
`.local/benchmarks/runs/speech-synthesis/2026-08-12/evaluation.md` and are not
committed.

The architectural seam is not “local model versus cloud model.” It is:

```text
Product speech intent
  -> SpeechSynthesisService
  -> explicit Provider Adapter
  -> provider API or versioned Synthesis Worker
```

Execution location is routing. Model semantics stay behind the adapter. This preserves the current Desktop hybrid advantage, supports all genuine TTS candidates from the research without pretending unrelated systems are TTS, and avoids committing now to a plugin platform, distributed device fleet, or universal AI runtime.
