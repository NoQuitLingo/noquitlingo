# Podcast Aligned ASR Engine Design and Implementation Plan

**Date:** 2026-09-22

**Status:** Implemented; both engines pass real FP16 and BF16 backend corpus validation; regeneration-failure publication probe pending

**Scope:** Add Qwen3 ASR 1.7B and Cohere Transcribe 03-2026, each followed by Qwen3 Forced Aligner 0.6B, behind the existing transcription interface.

## Implementation Status

The deep module, factory/configuration wiring, isolated optional dependency,
Desktop environment propagation, unit tests, and operator documentation are now
implemented. Python 3.13 resolves the aligned dependency set, both pinned Qwen
processors load from the standard Hugging Face cache, and authenticated access
to the pinned official Cohere processor and weight artifact has been verified.
Both engines now pass actual multipart `POST /api/transcribe/jobs` requests and
HTTP polling on Windows RTX 2080 Ti 22 GB in FP16, using the official pinned
snapshots. Tests covered a 240-second sample and the same complete 3,445-second
Podcast file whose production player response exhibited punctuation loss.
Production access was read-only; no published transcript was replaced.

| Engine            | 240-second HTTP job | 3,445-second HTTP job | Full-file segments | Peak PyTorch allocated / reserved |
| ----------------- | ------------------: | --------------------: | -----------------: | --------------------------------: |
| Qwen3 ASR         |              76.7 s |               666.3 s |                800 |                 5,677 / 6,228 MiB |
| Cohere Transcribe |              46.5 s |               212.8 s |                813 |                 4,058 / 4,146 MiB |

Times include model initialization from cached snapshots and alignment, but not
backend process startup. Allocator peaks exclude other processes and CUDA driver
memory. Runtime: Python 3.13.14, PyTorch 2.14.0+cu130, Transformers 5.17.0,
driver 596.36. Native BF16 is unavailable on this host.

A second real-backend run exercised native BF16 and production batch size 1 on
an RTX 4090 reporting 49,140 MiB. It reused the frozen 10-episode corpus and its
model-generated pseudo-reference: 200 chunks and 46,851.68 seconds (13.01 hours).
The final ten short episode tails were submitted unpadded after the benchmark
caught Cohere hallucinating on silence used only to optimize the first corpus
submission. Both engines passed all text, punctuation, duration, and timestamp
checks at the actual multipart async-job API boundary.

| Engine            |   WER |   CER | Recognition RTF | Recognition | Alignment | Peak VRAM delta |
| ----------------- | ----: | ----: | --------------: | ----------: | --------: | --------------: |
| Qwen3 ASR         | 3.54% | 2.33% |          0.1084 |   84.65 min |   95.67 s |       6,702 MiB |
| Cohere Transcribe | 2.72% | 1.86% |          0.0270 |   21.05 min |   91.50 s |       4,622 MiB |

The harness verified 200 references, 200 reference alignments, and 200 results
and candidate alignments per engine with no missing or invalid artifacts. Quality
is effectively unchanged from the earlier aggressively batched selection run,
while production batch 1 lowers peak VRAM from 27,380 to 6,702 MiB for Qwen and
from 45,784 to 4,622 MiB for Cohere. A 24 GB GPU is therefore comfortably
sufficient; 48 GB provides no batch-1 production benefit. These WER/CER values
remain comparisons to a model-generated pseudo-reference, not human ground truth.
Private evidence is under
`.local/benchmarks/runs/podcast-asr/20260922-real-backend-4090-bf16-batch1-v1/`.

Real tests exposed and fixed three gaps:

- The aligner drops internal hyphens and curly apostrophes. Substring restoration
  failed and silently published punctuation-free tokens for an entire chunk.
  Original-character span mapping now preserves text and punctuation exactly
  apart from whitespace, including quotes and Unicode casefold expansion.
- Cohere expands one four-minute input into as many as eight model rows. The
  initial whole-batch path cast masks and decoder IDs to FP16 and produced repeated
  periods; preserving integer/bool dtypes fixed that corruption. Turing FP16 also
  needs its first generation call to contain one real row. After that bounded cold
  path, processor rows can be safely micro-batched without changing reconstruction.
- A word cut by a hard audio boundary can end slightly beyond that boundary.
  Only a final word starting inside the chunk may overhang by at most one second;
  its published end is clipped. Larger errors and words starting outside fail.

Both full-file outputs preserve every recognized punctuation mark (1,395 Qwen;
1,437 Cohere) with finite, bounded, monotonic timestamps. A fast ASGI/SQLite
regression also covers aligned text through transcript publication and the player
response. Private requests, responses, model-boundary captures, and scripts stay
under `.local/benchmarks/`.

A later FP16 tuning pass on the same RTX 2080 Ti validated bounded Cohere
processor-row micro-batches. On the same real 240-second multipart HTTP job,
batch 8 reduced recognition from 10.68 seconds to 4.68 seconds and total engine
time from 48.09 seconds to 41.29 seconds. Peak reserved PyTorch memory rose from
4,142 MiB to 4,842 MiB; full text and all 73 aligned segments, including every
timestamp, were exactly identical. Ten episode-tail chunks also produced exact
text at batch 1 and 8, with aggregate generation falling from 59.78 seconds to
17.87 seconds (3.35x). The safe Turing cold path generates the first real row
alone, then batches remaining rows without duplicate work.

The short smoke, 240-second chunk, longest selected episode, complete corpus,
independent pseudo-reference comparison, FP16 path, BF16 path, resource headroom,
and result invariants now pass. The regeneration-failure publication probe remains
open. The full backend fast gate currently has one unrelated stale mobile-selector
assertion in `tests/test_mobile_maestro_package_scripts.py`; it is not skipped.

## Decision Summary

Add one deep local module, `AlignedAsrEngine`, behind the existing
`BaseTranscriptionEngine` contract.

The operator-facing model choice is:

```env
TRANSCRIPTION_LOCAL_ENGINE=qwen3_asr
```

or:

```env
TRANSCRIPTION_LOCAL_ENGINE=cohere_transcribe
# Optional Cohere processor-row throughput tuning; default 1, range 1..8.
TRANSCRIPTION_COHERE_BATCH_SIZE=8
```

The module owns all hardware-sensitive behavior:

- require CUDA for these two engines;
- choose BF16 only when `torch.cuda.is_bf16_supported(including_emulation=False)` reports native support, otherwise FP16;
- use one 240-second-or-shorter audio chunk at a time;
- load the recognizer, transcribe every chunk, then fully unload it;
- load the forced aligner, align every chunk, then fully unload it;
- never keep the recognizer and aligner resident together;
- return the existing `TranscriptionResult` with sentence-level timestamps.

Keep one file/chunk and one job in flight. Qwen generation stays at batch 1;
Cohere may use the explicit bounded `TRANSCRIPTION_COHERE_BATCH_SIZE=1..8` for
processor-expanded rows after the measured FP16 validation above. Do not add VRAM
heuristics, automatic batch tuning, quantization, CPU fallback, multiple-GPU
scheduling, or automatic fallback to a different ASR model.

Use the existing `/api/transcribe` worker protocol and existing Podcast job
orchestration. No new public API, database schema, or user-facing model selector
is needed.

Roll out Qwen first because it won the balanced local benchmark, uses an ungated
official repository, and has lower operational friction. Add Cohere second as
the accuracy-first option after validating the official gated repository on the
target 22 GB GPU.

## Context Reviewed

This plan is based on the current implementation and these maintained design
contracts:

- `app/services/transcription/base.py`, `schemas.py`, `__init__.py`,
  `faster_whisper_engine.py`, `remote.py`, and `utils.py`;
- `app/api/routers/content_interfaces/transcription.py` and
  `podcast_transcription_routes.py`;
- `app/services/content/podcast/podcast_transcription_service.py`;
- `docs/playbooks/podcast-architecture.md`;
- `docs/playbooks/podcast-transcription-deployment-modes.md`;
- `docs/playbooks/podcast-system-runtime.md`;
- `docs/playbooks/user-facing-feedback.md`;
- `docs/plans/2026-04-14-podcast-local-file-transcription-design.md`;
- `docs/plans/2026-04-16-podcast-desktop-transcription-design.md`;
- `docs/plans/2026-04-29-podcast-audio-asset-transcripts-design.md`;
- `docs/plans/2026-05-02-mobile-podcast-remote-transcription-design.md`;
- `docs/plans/2026-07-06-podcast-transcription-job-architecture-design.md`;
- the ignored local benchmark under `.local/benchmarks/`.

The current architecture already has the correct public seam:

```text
AudioInput -> BaseTranscriptionEngine.transcribe() -> TranscriptionResult
```

It also already provides durable Podcast job ownership, queueing, local Desktop
execution, mobile staging, remote-worker delegation, transcript persistence, and
replacement behavior. This plan extends the engine implementation rather than
redesigning those layers.

## Benchmark Evidence

The completed private benchmark used 10 full production-account Podcast
downloads, 200 deterministic chunks, and 13.01 hours of English audio. The
reference was OpenRouter `openai/gpt-transcribe`, so it is a model-generated
pseudo-reference, not human ground truth.

| Candidate                                |   WER |   CER | ASR RTF |      Observed peak VRAM |
| ---------------------------------------- | ----: | ----: | ------: | ----------------------: |
| Qwen3 ASR 1.7B + Qwen aligner            | 3.56% | 2.34% |  0.0158 | 27.4 GB at ASR batch 16 |
| Cohere Transcribe 03-2026 + Qwen aligner | 2.73% | 1.87% |  0.0037 | 45.8 GB at ASR batch 48 |

The forced-aligner stress run reached about 48.2 GB at batch 32. These peaks
came from intentionally aggressive selection-benchmark batching on a 48 GB rented
GPU; they are not minimum-memory requirements. Product integration uses sequential
model residency and keeps forced alignment and Qwen generation at batch 1. The
real FP16 release run on the 22 GB RTX 2080 Ti passed; subsequent Cohere-only
processor-row tuning also stayed below 4.9 GiB reserved at its maximum batch 8.

Aggregate benchmark results may inform this design, but private audio,
transcripts, account metadata, harness code, and run artifacts remain ignored
under `.local/benchmarks/` and must not be moved into tracked source.

## Current Gap

The existing setting:

```env
TRANSCRIPTION_LOCAL_ENGINE=faster_whisper
FASTER_WHISPER_MODEL=distil-large-v3
FASTER_WHISPER_DEVICE=auto
FASTER_WHISPER_COMPUTE_TYPE=float16
```

cannot select either new system. Qwen and Cohere are Transformers models, not
Whisper/CTranslate2 model names, and both require a separate forced-alignment
phase.

The missing behavior is therefore:

1. model-specific recognition adapters;
2. bounded long-audio preparation;
3. sequential recognizer/aligner lifecycle management;
4. conversion of aligned words into the existing segment contract;
5. automatic CUDA precision selection and stable failure mapping;
6. isolated dependencies that do not collide with SenseVoice's older
   Transformers pin.

## Goals

1. Support both benchmarked aligned ASR systems through the current engine
   interface.
2. Keep model, device, dtype, chunking, and memory policy out of product UI;
   expose only a bounded Cohere processor-row batch override for measured operators.
3. Make a CUDA GPU without BF16 support, including the RTX 2080 Ti, use FP16
   automatically.
4. Bound memory independently of Podcast duration.
5. Preserve the exact downloaded-file rule for Desktop transcription.
6. Produce complete, validated, sentence-level timestamp segments or publish
   nothing.
7. Keep errors safe and actionable without exposing native/model exceptions to
   users.
8. Keep the module small enough to implement and test without creating a new ASR
   framework.

## Non-Goals

This plan does not add:

- CPU inference for Qwen or Cohere;
- INT8/INT4 quantization;
- automatic VRAM probing or chunk/batch autotuning;
- multiple concurrent GPU jobs or multi-GPU scheduling;
- simultaneous recognizer and aligner residency;
- automatic fallback to faster-whisper or another model;
- a user-facing provider/model picker;
- runtime model revision overrides;
- partial transcript publication, progress percentages, ETA, or cancellation;
- a new worker wire protocol or standalone worker product;
- multilingual routing; Podcast recognition remains explicitly English;
- the audio-hash/canonical-audio redesign from
  `2026-04-29-podcast-audio-asset-transcripts-design.md`;
- a model installer, updater, cache manager, or admin dashboard;
- changes to existing Podcast transcript tables or client payloads.

## Canonical Terms

- **Aligned ASR engine:** the complete deep module that turns one `AudioInput`
  into one validated `TranscriptionResult`.
- **Recognizer:** either Qwen3 ASR or Cohere Transcribe; it returns text for one
  bounded audio chunk.
- **Aligner:** the pinned Qwen3 Forced Aligner; it maps a chunk's recognized text
  to word timestamps.
- **Chunk:** a non-overlapping, mono 16 kHz audio file no longer than 240 seconds.
- **Operator:** the person configuring the backend or GPU worker. End users do
  not choose models or precision.

## Public Contract and Module Boundary

Do not add a second public abstraction. Keep the existing contract:

```python
class BaseTranscriptionEngine:
    @property
    def name(self) -> str: ...

    def is_available(self) -> bool: ...

    def transcribe(self, audio: AudioInput) -> TranscriptionResult: ...
```

Add one implementation:

```text
AlignedAsrEngine
  public: name, is_available, transcribe
  private: model specs, audio chunking, recognizer adapters,
           forced alignment, model teardown, segment building, validation
```

The factory creates the same module with one of two fixed recognizer specs:

```text
qwen3_asr          -> Qwen recognizer  -> Qwen forced aligner
cohere_transcribe  -> Cohere recognizer -> Qwen forced aligner
```

All provider-specific Transformers calls stay behind this module. Routers,
Podcast services, clients, and persistence continue to know only
`TranscriptionResult`.

Start with one source file,
`app/services/transcription/aligned_asr_engine.py`. Private classes or functions
inside that file are acceptable. Split it only if implementation size makes one
cohesive private concern materially hard to navigate; do not create registries,
provider packages, or public protocols pre-emptively.

## Fixed Model Specifications

Pin repositories and revisions in code rather than exposing them as environment
variables.

| Role              | Repository                             | Revision                                   | Access                        |
| ----------------- | -------------------------------------- | ------------------------------------------ | ----------------------------- |
| Qwen recognizer   | `Qwen/Qwen3-ASR-1.7B-hf`               | `bcd2b5b7f32b480ab5790554cfa8347f246a14f3` | Ungated                       |
| Cohere recognizer | `CohereLabs/cohere-transcribe-03-2026` | `b1eacc2686a3d08ceaae5f24a88b1d519620bc09` | Gated; worker-only `HF_TOKEN` |
| Forced aligner    | `Qwen/Qwen3-ForcedAligner-0.6B-hf`     | `c07281df297b9905d24a508279258cccf987a064` | Ungated                       |

All three repositories report Apache-2.0 licensing in the benchmarked metadata.
The implementation must use Cohere's official gated repository. The exact-weight
public mirror used to complete the private benchmark is evidence only and must
not become a production fallback.

A model revision change is a code change requiring a focused quality and runtime
benchmark. It is not an `.env` edit.

## Configuration Contract

Supported local values become:

```text
sensevoice
faster_whisper
qwen3_asr
cohere_transcribe
```

For the aligned engines, do not introduce settings for device, dtype, chunk
length, recognizer repository, aligner repository, or quantization. Cohere alone
accepts `TRANSCRIPTION_COHERE_BATCH_SIZE=1..8` for processor-expanded rows; it does
not alter job/file concurrency, chunking, or Qwen. Existing `FASTER_WHISPER_*`
variables remain specific to faster-whisper and are ignored by the aligned engines.

Qwen worker example:

```env
TRANSCRIPTION_LOCAL_ENGINE=qwen3_asr
TRANSCRIPTION_MAX_CONCURRENT_JOBS=1
TRANSCRIPTION_MAX_QUEUED_JOBS=2
```

Cohere worker example:

```env
TRANSCRIPTION_LOCAL_ENGINE=cohere_transcribe
TRANSCRIPTION_COHERE_BATCH_SIZE=8
TRANSCRIPTION_MAX_CONCURRENT_JOBS=1
TRANSCRIPTION_MAX_QUEUED_JOBS=2
HF_TOKEN=<worker-only token with accepted model access>
```

`HF_TOKEN` must never be returned by an API, copied to a client, or logged.
Normal Hugging Face cache variables such as `HF_HOME` remain deployment concerns,
not product settings.

## Runtime Policy

### Availability

`is_available()` is a lightweight local check. It must not download or load
weights. It returns false when required Python imports, CUDA, or the configured
audio preparation executable are unavailable. For Cohere, it also checks that a
worker token is configured without inspecting or logging its value.

Model access, cache corruption, and actual allocation can only be confirmed at
load time. Those failures are caught and normalized by `transcribe()`.

### Precision

The module chooses precision once per model load:

```python
if torch.cuda.is_bf16_supported(including_emulation=False):
    dtype = torch.bfloat16
else:
    dtype = torch.float16
```

There is no CPU fallback. A process without CUDA reports the stable runtime
unavailable error instead of starting an unexpectedly slow transcription.

### Concurrency

The aligned engine allows one in-flight `transcribe()` call per process. The
existing transcription limiter remains the primary queue, while a small
process-local lock prevents accidental duplicate model loads if a caller bypasses
or misconfigures that limiter.

Run a GPU worker as one application process with
`TRANSCRIPTION_MAX_CONCURRENT_JOBS=1`. Multiple Uvicorn worker processes would
each own a model and can exhaust one GPU; this plan does not coordinate across
processes.

### Audio Preparation

Before loading a GPU model:

1. Resolve `AudioInput` to its owned local path.
2. Use the configured/system FFmpeg executable to decode the selected audio
   stream once.
3. Write non-overlapping mono, 16 kHz PCM chunks into a managed temporary
   directory.
4. Keep each chunk at or below 240 seconds, below the aligner's five-minute
   limit.
5. Record each chunk's actual duration and cumulative start offset.

The chunker is private to the module. It must stream/decode through FFmpeg rather
than load the full Podcast into RAM. Temporary files live only for the current
call and are removed in `finally`. No transcript text or source path is written
to logs.

This plan intentionally requires FFmpeg for aligned engines instead of adding a
second multi-decoder framework. Existing playback repair behavior remains
unchanged.

### Phase A: Recognition

1. Load the configured recognizer and processor from the pinned official
   revision.
2. Process one prepared chunk at a time.
3. Use deterministic generation and explicit English language input.
4. For Cohere, retain the model processor's native long-form windowing behavior;
   do not recreate its 35-second/5-second-overlap algorithm in application code.
5. Keep only each chunk's recognized text and metadata needed for validation.
6. Treat an empty individual chunk as valid silence, but require non-empty text
   for the complete episode.

### Residency Boundary

After every chunk has a recognition result:

1. delete the recognizer and processor;
2. release retained tensors;
3. run Python garbage collection;
4. empty the CUDA allocator cache;
5. only then construct the aligner.

Cleanup also runs after exceptions. A unit test must prove that the recognizer
close event occurs before aligner construction.

### Phase B: Alignment

1. Load the pinned Qwen forced aligner with the same automatic dtype rule.
2. For each non-empty chunk, align its recognized text against that chunk at
   batch 1.
3. Skip alignment for silent chunks.
4. Normalize aligned words, add the chunk's cumulative offset, and group words
   into sentence-level `TranscriptionSegment` values.
5. End a segment at sentence punctuation or a 12-second maximum, matching the
   current faster-whisper user experience and avoiding very long subtitle
   blocks.
6. Delete a chunk file once it is no longer needed.
7. Fully unload the aligner in `finally`.

A sentence may be split at a 240-second boundary. Do not add cross-chunk overlap
and text deduplication merely to hide that rare boundary; duplicate-free,
monotonic timestamps are more important for the first implementation.

### Result Validation

Return a result only if all of these invariants hold:

- every prepared chunk completed recognition;
- the complete transcript is non-empty;
- every non-empty recognized chunk produced aligned words;
- every segment has non-empty text;
- segment text preserves the recognizer text, including punctuation, apart from whitespace;
- punctuation-only corrupt recognition is rejected before alignment;
- all timestamps are finite and non-negative;
- `start_time <= end_time` for every segment;
- segments are monotonic after chunk offsets are applied;
- all published timestamps are clipped to decoded bounds; only a final word starting inside a chunk gets a bounded one-second end-overhang allowance before clipping, while other words retain the 0.25-second rounding tolerance;
- `full_text`, duration, language, and segments satisfy the existing schema.

The engine returns only after the whole episode passes validation. Existing
Podcast orchestration then performs the one final save. During regeneration, the
previous completed transcript remains available until that save succeeds.

## User Journey

### Operator Setup

1. Install the aligned-ASR optional dependencies; on Windows the extra resolves the pinned CUDA 13.0 PyTorch wheel rather than PyPI's CPU-only wheel.
2. Install FFmpeg or set `TRANSCRIPTION_FFMPEG_PATH`.
3. For Cohere, accept the official repository terms and provide `HF_TOKEN` only
   to the worker process.
4. Pre-download the pinned snapshots using standard Hugging Face tooling.
5. Set one `TRANSCRIPTION_LOCAL_ENGINE` value.
6. Start one worker process and run a short authenticated transcription smoke
   test before routing user jobs to it.

Do not build a custom installer or prewarm endpoint. A development process may
still download lazily on first load, but a deployed worker is not considered
ready until the operator smoke test has loaded both the recognizer and aligner.

### End User

The user journey does not gain model or hardware choices:

```text
Choose Transcribe/Regenerate
  -> existing download/queue behavior
  -> Transcribing
  -> Saving
  -> completed aligned transcript
```

Desktop continues to transcribe the exact downloaded file selected for playback.
Mobile continues to upload/stage through the main backend and never talks to the
GPU worker directly. Navigation, duplicate taps, queued jobs, account scope, and
resume behavior remain owned by the current Podcast job architecture.

### Essential Failure Cases

Only four new engine-level cases need explicit treatment:

1. **Runtime unavailable:** missing dependency, CUDA, FFmpeg, Cohere access,
   model load failure, or OOM becomes `transcription_runtime_unavailable`.
2. **Long audio:** the module always uses bounded 240-second chunks and applies
   exact cumulative timestamp offsets.
3. **Invalid output:** failed recognition/alignment or invalid timestamps become
   `transcription_failed`; no partial result is returned.
4. **Regeneration failure:** existing publication remains unchanged and the user
   can retry after the runtime is fixed.

The user-facing message is stable and generic. Detailed stage, engine, model
revision, dtype, and sanitized exception category belong in operator logs. Never
render or log transcript text, local audio paths, access tokens, signed URLs, or
raw provider/model payloads.

## Deployment Shape

The recommended first deployment is the existing remote-worker mode:

```text
Desktop/Mobile
  -> main backend and durable Podcast job
  -> existing RemoteTranscriptionEngine
  -> GPU worker /api/transcribe
  -> AlignedAsrEngine
```

This isolates CUDA and Transformers dependencies from the ordinary backend and
Desktop sidecar while reusing the existing authenticated worker contract. One
worker is configured for one recognizer. Switching Qwen to Cohere is an explicit
operator deployment/configuration change, never an in-job fallback.

Direct all-local execution remains supported for a developer or a user-managed
backend with the same dependencies installed. It uses the same engine and
configuration, not a second code path.

For the current RTX 2080 Ti 22 GB machine, use the pinned Windows CUDA PyTorch
build (or the locked Linux CUDA build), FP16 selected automatically, batch 1,
and one worker process. Support is not declared until the GPU verification gate
below passes for both official model sources.

## Dependency Isolation

Add one optional extra for the shared Qwen/Cohere implementation, for example:

```text
local-asr-aligned
```

It pins compatible PyTorch, Transformers, Accelerate, Hugging Face Hub,
SentencePiece, and audio-loading dependencies required by the implementation.
PyTorch is a direct extra dependency so uv can route Windows to the explicit
CUDA 13.0 index; without that direct source rule, the same backend silently
receives PyPI's CPU-only Windows wheel. Non-Windows platforms retain the normal
locked PyTorch source.

Do not add these packages to base dependencies or to the legacy combined
`local-asr` extra. `local-asr-sensevoice` currently pins Transformers 5.5, while
the benchmarked Qwen/Cohere APIs require Transformers 5.13 or newer. Declare
`local-asr-aligned` mutually exclusive with both `local-asr-sensevoice` and the
legacy combined `local-asr` through uv's conflicting-extra metadata so the root
lock can represent these intentionally separate worker environments. A worker
should install only the engine-specific extra it needs.

Before implementation is accepted, resolve and lock a Python 3.13-compatible set
because the benchmark ran under Python 3.12 while this project requires Python
3.13. If the official model APIs cannot pass the Python 3.13 smoke test, stop and
record that blocker; do not quietly add a second application runtime or relax
the project Python contract in this scope.

## Proposed File Changes

| Path                                                                | Change                                                                                                                                            |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/services/transcription/aligned_asr_engine.py`                  | New deep module with fixed specs, chunking, recognition, teardown, alignment, segment creation, and validation.                                   |
| `app/services/transcription/__init__.py`                            | Construct the aligned engine for the two new local engine values while preserving lazy optional imports.                                          |
| `app/config.py`                                                     | Document the expanded `TRANSCRIPTION_LOCAL_ENGINE` values and aligned-engine use of `TRANSCRIPTION_FFMPEG_PATH`; add no hardware tuning settings. |
| `pyproject.toml`, `uv.lock`                                         | Add and lock the isolated `local-asr-aligned` optional dependency set, including explicit conflicts with the SenseVoice extras.                   |
| `.env.example`                                                      | Document the two values, installation command, CUDA/FFmpeg requirement, and Cohere `HF_TOKEN`.                                                    |
| `apps/desktop/src/main/managedBackendEnv.ts`                        | Allow the two explicit local engine identifiers in managed backend configuration.                                                                 |
| `apps/desktop/scripts/managed-backend-env.test.mjs`                 | Cover both new identifiers without adding UI selection behavior.                                                                                  |
| `tests/test_aligned_asr_engine.py`                                  | Add pure/unit coverage using fake processors/models and small generated audio. No model download in CI.                                           |
| `tests/test_runtime_dependencies.py`                                | Enforce optional-extra isolation and the required Transformers range.                                                                             |
| `tests/test_transcription_remote_unit.py` or a focused factory test | Cover engine construction, singleton behavior, and unsupported values.                                                                            |
| `docs/guides/transcription-service.md`                              | Add installation, model access, cache, and smoke-test guidance.                                                                                   |
| `docs/playbooks/podcast-transcription-deployment-modes.md`          | Add aligned worker configuration and single-process GPU rules.                                                                                    |
| `docs/playbooks/podcast-system-runtime.md`                          | Add the engine to the ownership/runtime map.                                                                                                      |
| `app/AGENTS.md`                                                     | Record ownership of the new transcription module.                                                                                                 |

Do not change `deploy/self-host/.env.example` merely to list a GPU worker model.
The normal self-host app should point at a separately prepared worker through the
existing remote settings. If implementation later changes the installed
self-host environment template or runtime behavior, that separate change must
also bump `deploy/self-host/runtime-version`.

No migration, generated API type update, or Web/Mobile feature work is expected.
Existing clients already understand `transcription_runtime_unavailable` and a
generic transcription failure. Change client copy only if a focused test shows
that a new safe error code is actually necessary.

## Implementation Sequence

### Phase 1: Prove Official Runtime Compatibility

1. Create an ignored Python 3.13 GPU environment.
2. Resolve the smallest compatible dependency set for the three pinned official
   revisions.
3. Run one short Qwen recognition plus alignment in BF16 where supported.
4. Run the same path in forced FP16.
5. Accept Cohere's model terms, use a worker-scoped token, and run its official
   repository in both applicable precision paths.
6. Record package pins and sanitized resource results; do not copy audio or
   transcript artifacts into Git.

This phase prevents building an abstraction around an API combination only
proven in the benchmark's Python 3.12 environment and Cohere mirror.

### Phase 2: Implement the Deep Module

1. Add fixed model specifications and engine-name validation.
2. Add lightweight availability checks and stable error normalization.
3. Add streaming FFmpeg chunk preparation with a temporary-directory lifetime.
4. Add the Qwen and Cohere private recognition paths at batch 1.
5. Add explicit model teardown and CUDA cleanup.
6. Add the Qwen forced-alignment path at batch 1.
7. Add word-to-sentence conversion, chunk offsets, and final validation.
8. Add the process-local execution lock and sanitized timing logs.

Keep provider branches private. Do not generalize beyond the two proven
recognizers and one aligner.

### Phase 3: Integrate Configuration and Packaging

1. Extend the existing engine factory with `qwen3_asr` and
   `cohere_transcribe`.
2. Add the optional dependency extra and lock file.
3. Update root environment guidance and Desktop managed-backend allowlisting.
4. Update ownership and Podcast transcription deployment documentation.
5. Preserve existing faster-whisper and SenseVoice behavior unchanged.

### Phase 4: Validate Qwen and Roll It Out First

1. Run unit and existing transcription regression tests.
2. Run a 240-second FP16 smoke test on the RTX 2080 Ti 22 GB.
3. Run the longest episode in the private benchmark corpus end to end.
4. Run the complete 10-episode corpus at product settings without buying new
   OpenRouter references.
5. Verify timestamps, cleanup, peak VRAM, and existing Podcast publication.
6. Configure the intended worker with `qwen3_asr` only after the gate passes.

### Phase 5: Validate and Enable Cohere

1. Repeat the same 22 GB FP16 gates using the official gated repository.
2. Verify no benchmark mirror is present in runtime metadata or cache setup.
3. Confirm worker startup and errors never expose `HF_TOKEN`.
4. Enable `cohere_transcribe` as an explicit accuracy-first deployment option.
5. Keep Qwen as the operational recommendation unless Cohere's measured 22 GB
   behavior is equally reliable.

## Test Plan

### Unit Tests Without GPU or Model Downloads

Use fakes/monkeypatches at the private model-construction seams. Cover:

1. BF16 is selected only when CUDA reports BF16 support.
2. FP16 is selected on CUDA devices without BF16.
3. Missing CUDA/dependencies/FFmpeg/token report unavailable safely.
4. Both engine identifiers map to the correct pinned recognizer and shared
   aligner.
5. Audio is split into ordered chunks no longer than 240 seconds.
6. Chunk offsets use actual decoded durations.
7. Recognition and alignment process one chunk at a time.
8. The recognizer is closed before the aligner is constructed.
9. Models and temporary files are cleaned after success and every failure stage.
10. Silent chunks are allowed while an entirely empty result is rejected.
11. Aligned words become punctuation/12-second-bounded sentence segments.
12. Timestamp offsets are finite, non-negative, and monotonic.
13. Missing alignment for recognized text rejects the whole result.
14. OOM and load/access failures map to
    `transcription_runtime_unavailable` without leaking native messages.
15. Inference/alignment/validation failures map to `transcription_failed`.
16. Existing factory, remote worker, job queue, and publication tests remain
    unchanged or gain only the new engine cases.
17. Desktop managed environment propagation accepts both identifiers.
18. Base installs remain free of the aligned-ASR dependency stack.
19. uv can lock and install each supported ASR extra independently, while
    rejecting an aligned-ASR/SenseVoice extra combination with incompatible
    Transformers requirements.

### GPU Verification

For each engine:

1. record GPU, driver, CUDA, Python, PyTorch, Transformers, model revisions, and
   selected dtype;
2. run a short load/inference/alignment smoke test;
3. run one full 240-second chunk;
4. run the longest selected Podcast episode;
5. run the private 10-episode corpus at batch 1;
6. verify the complete result count and timestamp invariants;
7. verify recognizer and aligner are never resident together;
8. measure peak VRAM and require at least 1 GB free headroom on the 22 GB card;
9. compare quality against the existing local pseudo-reference results without
   another paid OpenRouter run;
10. run one regeneration failure probe and confirm the prior transcript remains
    published.

The 2080 Ti gate must use FP16. A BF16-capable CUDA GPU should receive one
additional smoke test proving automatic BF16 selection, but a rented 48 GB GPU
is not required for routine development after the implementation is stable.

### Repository Gates

Run focused checks first, followed by the full gate for the touched area:

```powershell
uv run pytest tests/test_aligned_asr_engine.py tests/test_runtime_dependencies.py tests/test_transcription_remote_unit.py tests/test_transcription_router.py tests/test_podcast_transcription_routes_unit.py tests/test_podcast_transcription_service_unit.py -v
node apps/desktop/scripts/managed-backend-env.test.mjs
uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -n auto --maxprocesses=4 --dist=loadfile
pnpm test:desktop:smoke
```

Follow `docs/playbooks/post-change-verification.md` for the final touched-area
check. Real-model GPU tests stay opt-in and must not run in ordinary CI.

## Acceptance Criteria

The work is complete only when:

1. both new engine values work through `BaseTranscriptionEngine` and the existing
   local/remote worker flows;
2. ordinary configuration contains no device, dtype, batch, chunk, or VRAM
   tuning knobs for these engines;
3. BF16/FP16 selection is automatic and covered by tests;
4. recognizer and aligner residency is strictly sequential;
5. one Podcast produces a complete existing-schema result with monotonic
   sentence timestamps;
6. no partial/invalid result can reach Podcast persistence;
7. missing runtime, Cohere authorization, model load, and OOM failures are safe
   and actionable;
8. no secret, transcript text, signed URL, raw model response, or local audio
   path appears in user-facing errors or logs;
9. existing faster-whisper, SenseVoice, Desktop, mobile staging, and remote
   worker tests continue to pass;
10. Qwen passes the full 22 GB FP16 corpus gate;
11. Cohere is not declared supported on that machine until its official gated
    revision passes the same gate;
12. tracked source contains no private benchmark artifact or model cache.

## Overdesign Audit

The following tempting additions are explicitly rejected for this release:

| Rejected addition                            | Reason                                                                                        |
| -------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Universal ASR provider registry              | The existing factory plus one deep module is sufficient for two fixed recognizers.            |
| User-visible model/hardware controls         | They expose implementation details and create unsupported combinations.                       |
| Adaptive batch sizing                        | Batch 1 is predictable and is the compatibility target.                                       |
| VRAM-based chunk tuning                      | It adds heuristics before a demonstrated need; 240 seconds is already bounded by the aligner. |
| CPU/quantized fallback                       | It changes quality/runtime characteristics and was not benchmarked.                           |
| Automatic model fallback                     | It makes output provenance and retries nondeterministic.                                      |
| Warm model pool                              | Sequential unloading is the mechanism that targets 22 GB support.                             |
| New worker service/protocol                  | The existing authenticated transcription worker already carries the required contract.        |
| Progress, ETA, partial results, cancellation | Existing queued/transcribing/saving states are sufficient for first release.                  |
| Audio identity redesign                      | Important but independently specified; it should not block engine support.                    |
| Custom download/cache UI                     | Standard deployment preparation is enough before product release.                             |

This leaves one intentionally deep boundary: callers request a transcription;
the module hides model APIs, precision, chunking, GPU residency, alignment, and
validation while returning the project's existing result type.
