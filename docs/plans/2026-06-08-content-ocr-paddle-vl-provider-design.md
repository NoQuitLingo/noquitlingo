# Content OCR PaddleOCR-VL Provider Design

## Goal

Ship the first real Content OCR provider behind the existing Comic current-page OCR API. The selected primary provider is local PaddleOCR-VL 1.6, with GPU preferred and CPU fallback when GPU is unavailable. The official PaddleOCR-VL 1.6 API is supported only when explicitly configured.

This document supplements:

- `docs/plans/2026-06-06-overlay-design-comic-ocr.md`
- `docs/plans/2026-06-07-content-ocr-v1-implementation.md`
- `docs/evals/content-ocr/2026-06-07-model-spike.md`
- `docs/evals/content-ocr/review/2026-06-08-english-comics-provider-review/review-results.json`

## Decision

Use PaddleOCR-VL 1.6 as the real provider path for Comic current-page OCR.

The default runtime path is local PaddleOCR-VL 1.6. Local runtime attempts GPU first and falls back to CPU if GPU is unavailable or initialization fails. Official API is never used as an automatic fallback because it sends user content to a remote service and may incur cost.

The only user-facing OCR provider switch is:

```text
CONTENT_OCR_PROVIDER=local
```

Allowed values:

```text
CONTENT_OCR_PROVIDER=local
CONTENT_OCR_PROVIDER=official_api
CONTENT_OCR_PROVIDER=disabled
CONTENT_OCR_PROVIDER=fake
```

`CONTENT_OCR_PROVIDER` defaults to `local`.

`BAIDU_AISTUDIO_ACCESS_TOKEN` is only required when `CONTENT_OCR_PROVIDER=official_api`.

## Current Context

The existing backend route is already stable:

- `GET /api/content/ocr`
- `POST /api/content/ocr/scan`
- Comic-only v1 target: `source_id=comic:{item_id}:0`, `target.kind=page`

The existing backend service currently injects `FakeContentOcrProvider`. It already owns source id validation, Comic page access resolution, image loading through the opaque `pages/{index}` asset contract, and process-local cache behavior.

The Web fake OCR overlay currently trusts regions when:

- coordinate space is original image pixels
- geometry is backprojected
- region `geometryQuality` is `provider`
- region `geometrySource` is `line_detector`, `layout_block`, or `word_detector`

PaddleOCR-VL 1.6 outputs layout blocks, not provider-backed word geometry. Product UX therefore remains region/line overlay plus token chooser. Direct word taps remain disabled.

## Configuration Semantics

`CONTENT_OCR_PROVIDER=disabled` means OCR is intentionally off. `POST /api/content/ocr/scan` should return HTTP 503 with a clear message such as `Content OCR is disabled. Set CONTENT_OCR_PROVIDER=local or official_api to enable it.`

`CONTENT_OCR_PROVIDER=local` means the backend uses local PaddleOCR-VL 1.6. It first attempts GPU, then CPU. If neither can initialize or run, the scan returns HTTP 503 with a clear setup message. It must not silently call Official API.

`CONTENT_OCR_PROVIDER=official_api` means the backend calls the official PaddleOCR-VL 1.6 AI Studio API. If `BAIDU_AISTUDIO_ACCESS_TOKEN` is missing, the scan returns HTTP 503 with a clear configuration message.

`CONTENT_OCR_PROVIDER=fake` keeps the existing fake provider path for tests and local UI development.

No separate `CONTENT_OCR_ENABLED`, device selector, or official-api-enable flag should be added in v1. Keep timeout and poll settings as internal constants unless real use shows they must be configurable.

## Provider Architecture

Add a small provider factory under `app/services/content/ocr/` that reads `settings.CONTENT_OCR_PROVIDER` and returns one provider instance:

- `DisabledContentOcrProvider`
- `PaddleOcrVlLocalProvider`
- `PaddleOcrVlOfficialApiProvider`
- `FakeContentOcrProvider`

`ContentOcrService` should keep dependency injection for tests. Its default provider should come from the factory instead of directly constructing `FakeContentOcrProvider`.

The provider interface stays the current async `scan_image(image_bytes, media_type, language_hint=None, mode="ocr") -> ContentOcrProviderResult`. Heavy or blocking providers should perform their own threadpool or async HTTP work internally.

## Local PaddleOCR-VL Provider

Local provider responsibilities:

- lazy-import `paddleocr.PaddleOCRVL` and `paddle` only on first scan
- avoid breaking normal backend startup when Paddle dependencies are absent
- initialize `PaddleOCRVL(pipeline_version="v1.6", **vl16_init_kwargs)`
- apply the spike-proven options: no orientation classify, no unwarping, layout detection enabled, `format_block_content=true`, OCR for image blocks enabled
- write image bytes to a temporary file because the spike path uses image file paths
- run blocking prediction in a threadpool
- serialize initialization and prediction with a lock for v1 safety
- cache the first successfully initialized pipeline in the provider instance

Device selection:

- Try GPU when `paddle` reports CUDA support and at least one GPU device.
- If GPU setup or prediction fails before producing a result, reset to CPU and retry once.
- If CPU also fails, raise provider unavailable with both failure messages summarized.
- Record actual runtime device in `engine_signature`, for example `paddleocr-vl-1.6:local:gpu` or `paddleocr-vl-1.6:local:cpu`.

Dependency boundary:

- Do not add PaddleOCR/PaddlePaddle to the base project dependencies unless packaging confirms that is acceptable.
- The provider should fail with a helpful setup message if dependencies are missing.
- A future optional dependency group or external worker can be introduced later, but this design keeps v1 in-process and lazy.

## Official API Provider

Official API responsibilities:

- require `BAIDU_AISTUDIO_ACCESS_TOKEN`
- use `httpx.AsyncClient` rather than adding `requests` to runtime dependencies
- submit a job to the official PaddleOCR AI Studio endpoint
- poll until `done`, `failed`, or timeout
- download JSONL result output
- normalize the JSONL records to the same app-owned `content-ocr-v1` schema
- never log or persist the bearer token
- redact signed output URLs if raw diagnostics are ever stored

The official API should use the same payload shape proven by the spike: `example-test-token-e5f33c38aade`, layout detection enabled, `formatBlockContent=true`, OCR for image blocks enabled, and markdown ignore labels for header/footer/noise labels.

Official API is explicit-only. Local provider failure must not fall back to Official API.

## Normalization Contract

Both real providers must return `ContentOcrProviderResult` and let `ContentOcrService` wrap it into `ContentOcrResult`.

PaddleOCR-VL layout blocks map to `ContentOcrRegion` and `ContentOcrLine` as follows:

- region text is block content
- region bbox is block bbox clipped to original image dimensions
- line entries are split from non-empty block content lines and share the block bbox unless finer geometry is available
- `geometry_quality="provider"` for visually aligned provider layout bbox used by token chooser
- `geometry_source="layout_block"`
- `provider_granularity="region"` or `"text"` depending on available structure
- `interaction_granularity="region_token_chooser"`
- no `words` unless a future provider output exposes provider-backed word geometry

`coordinate_space` remains `original_image_pixels`, `coordinate_unit` remains `pixel`, and `geometry_backprojected` remains `true` only when no geometry-changing preprocessing is enabled or coordinates are proven mapped back to the original image.

If a provider returns text but no usable bbox, return `ready` with text-only regions only if the schema can represent it safely; otherwise return `no_text` or `unavailable` with diagnostics. Do not render unpositioned text as clickable overlay boxes.

## Error And User Messaging

Disabled or unavailable OCR should be explicit and recoverable.

Use `ContentOcrUnavailable` for configuration and runtime availability failures:

- disabled provider
- unknown `CONTENT_OCR_PROVIDER`
- local Paddle dependencies missing
- local GPU and CPU initialization both failed
- official API token missing
- official API job failed or timed out

Router behavior can stay as HTTP exceptions for now. The frontend should surface the `detail` message near the OCR scan control rather than treating this as a generic crash.

## Privacy And Security

Local OCR keeps images on the user's machine/server. This is the default.

Official API sends the current page image to an external service. It must only run when explicitly configured with `CONTENT_OCR_PROVIDER=official_api`.

Do not include tokens in logs, artifacts, diagnostics, or exception text. Do not add automatic remote fallback from local errors.

## Dependencies And Packaging

PaddleOCR-VL is a heavy optional runtime. It must not be part of the base backend dependencies.

Source/server CPU users can use the optional CPU extra:

```powershell
uv sync --extra content-ocr-local-cpu
```

GPU users should install manually according to the PaddlePaddle hardware/CUDA matrix. CUDA 12.6 example:

```powershell
uv sync
uv pip install paddlepaddle-gpu==3.2.1 -i https://www.paddlepaddle.org.cn/packages/stable/cu126/
uv pip install -U "paddleocr[doc-parser]>=3.6.0"
```

Do not install both `paddlepaddle` and `paddlepaddle-gpu` in the same environment.

Packaged desktop sidecar does not bundle PaddleOCR-VL in the standard build. Desktop should default local OCR to disabled unless an OCR-capable runtime is explicitly shipped or configured. Desktop users who need local OCR should use an external/managed backend or a future advanced CLI path.

Advanced CLI/Docker notes:

- PaddleOCR-VL is a full pipeline: layout analysis plus VLM recognition.
- vLLM/Docker service mode only accelerates VLM recognition; the PaddleOCR client still needs PaddleOCR/PaddlePaddle for layout analysis.
- CLI can process single images, URLs, directories, and PDFs, but each separate CLI invocation starts a new process and reloads runtime state.
- A future `cli` provider should parse `--save_path` JSON artifacts, not stdout, and should be positioned as an advanced external-runtime path.
- A `remote_http` worker is deferred because it implies maintaining a Docker image, API contract, health checks, model cache, CUDA compatibility, and release/rollback flow.

Detailed runtime guidance belongs in `docs/playbooks/content-ocr-runtime.md`.

## Testing Strategy

Unit tests should cover provider selection without importing Paddle:

- default `CONTENT_OCR_PROVIDER=local` selects local provider factory type
- `disabled` returns unavailable
- `official_api` without token returns unavailable
- `fake` preserves current fake route behavior
- unknown provider returns unavailable

Normalizer tests should use static raw fixture snippets from the spike, not live Paddle or live API calls:

- local PaddleOCR-VL 1.6 `parsing_res_list` block to `ContentOcrProviderResult`
- official API JSONL `layoutParsingResults` record to `ContentOcrProviderResult`
- bbox clipping and dropped invalid boxes
- multiline block content split into line records
- text-only or empty outputs do not create clickable geometry

Service/router tests should continue using injected fake providers. No fast test should require Paddle, GPU, network, or `BAIDU_AISTUDIO_ACCESS_TOKEN`.

Manual or external verification should be opt-in:

- local GPU smoke scan on one Comic page
- local CPU fallback smoke scan on one Comic page
- official API smoke scan with token and a non-sensitive test image

## Rollout Plan

Phase 1 adds provider factory, configuration, local/API providers, and normalizer tests. Web can keep its current fake prop path until API wiring is implemented.

Phase 2 wires Web Comic current-page scan to `/api/content/ocr/scan` and surfaces provider-disabled/provider-unavailable messages.

Phase 3 evaluates real current-page UX with the saved review mechanism and decides whether to persist OCR results beyond the current in-memory cache.

## Non-Goals

This design does not add whole-item batch OCR, mobile OCR UI, EPUB/PDF OCR, screenshot OCR, persisted OCR storage, direct word taps, automatic official API fallback, GPL/private provider integration, or a production ML worker/container.

## Open Follow-Ups

- Ensure provider configuration failures, such as missing Official API token or unknown provider, surface as scan-time 503 instead of backend import/startup failures.
- Ensure packaged desktop standard sidecar disables local OCR by default unless an OCR runtime is explicitly configured.
- Decide whether local OCR should eventually move out of the main FastAPI process into a worker once latency and memory behavior are measured.
- Evaluate a future advanced CLI provider after confirming stable PaddleOCR `--save_path` JSON artifact formats.
- Decide whether OCR results should be persisted after the current-page UX is validated.
