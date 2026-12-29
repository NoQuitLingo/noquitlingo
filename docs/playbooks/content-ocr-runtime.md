---
name: Content OCR Runtime
description: Use when configuring, packaging, deploying, or debugging Content OCR providers, PaddleOCR-VL dependencies, desktop behavior, CLI paths, or OCR runtime errors.
---

# Content OCR Runtime

> **When to use**: configuring or diagnosing Content OCR provider selection, PaddleOCR-VL dependency installation, desktop packaged behavior, CLI/self-hosted OCR paths, or provider unavailable errors.

## Ownership

`app/services/content/ocr/` owns provider selection and scan orchestration;
`provider_factory.py` selects providers and `content_ocr_service.py` owns scans.
API routes delegate to this package and the App-owned OCR runtime.

For new server scans the [account snapshot](api-client.md#backend-capabilities) must
offer `features.ocr.state === "available"`; whole-comic jobs additionally require
`comic_item_jobs === true`. Do not embed server provider details in document
metadata. The backend checks account access and provider configuration before
accepting new work, independently of the client. Missing offers do not hide
previously published results or prevent users from following existing jobs.

## Provider Modes

Comic OCR results now bind to the archive's exact SHA256 `document_revision`,
like PDF results bind to indexed PDF bytes. Status reads resolve the current
comic identity and cannot reuse historical `unversioned` results. A supplied old
revision returns `comic.revision.changed` (409); missing revision on legacy
comic callers still resolves the current document, not an unversioned cache key.
Before publishing a scan, the service rechecks the source and then locks the
active indexed filename/revision in a short database phase. No database session
is held across the external OCR call. Replacing or removing the source during
that call must not publish its result as current. See
`comic-content-protocol.md` for verified snapshot ownership and limits.

Comic status/scan/job requests require the caller's active Library Entry before
file or provider work, including hot result-cache reads. Whole-item jobs recheck
access when execution starts and at every page; withdrawal fails the job without
publishing new results. Final scan publication locks the indexed item and freshly
rechecks membership after any PostgreSQL lock wait. File/provider/queue waits do
not retain the database connection. Never use provider filename discovery as an
authorization fallback.

Whole-item jobs freeze their page count and document revision when processing
begins, persist that revision, and supply it to every page scan. Replacement or
removal terminates the job as failed rather than counting pages from a new
document in the old job. Historical jobs have an unknown (null) revision;
migrations must not invent one or rewrite their counts. Mobile/Web completed
result persistence remains tracked in the SQLite/client-cache implementation
plan and is not implied by this server contract.

### Managed local/S3 inputs

The App content runtime owns its OCR service, job scheduler, limiters and injected
session factory. Shutdown cancels/drains owned jobs before closing managed byte
storage; queued tasks canceled before their first instruction also release
admission and record terminal intent. No per-request storage pool or provider
credentials are introduced.

Managed Comic status/jobs resolve the imported directory and exact revision;
scans read only the qualified/prepared **original** page, never a display-optimized
image or full archive. Each original page is streamed into a private, disk-budgeted
workspace with fixed-size buffers; do not require a complete compressed image RAM
reservation. The workspace and bounded transfer reservation stay live until the
OCR consumer actually drains. Local Paddle receives the borrowed path without
copying it and retains it through lazy prediction normalization. Official API
multipart encoding advances off-loop in at most 64 KiB chunks on the App's bounded
worker owner; cancellation drains reads before closing handles and deleting the
workspace. Providers must not delete or retain borrowed files after returning.
This bounds input transfer, not Paddle's native model/pixel memory or provider
result size. After a queue wait the service freshly resolves access before
fetching the image, then keeps the existing final item-lock/revocation check before
saving results. Warm completed-result caches do not bypass current access.

Managed PDF scans resolve an exact document receipt, close SQL, and lease source
materialization only for the explicit native page render. They do not take another
source snapshot or repeat its whole-file hash. Existing revision-required and
final-publication checks remain. Legacy mutable sources retain their protections.

Real HTTP/service tests cover SQLite/PostgreSQL and local/fake-S3 sources after
removing import inputs, exact Comic OCR originals, explicit PDF raster work,
withdrawal during queue/provider waits, batch jobs, and cancellation/shutdown.
These are deterministic provider fixtures, not qualification of an actual external
OCR provider or every large-image/native-memory workload.

### Client completed-result cache

The `ocr-result` read-cache domain is separate from `visual-content` manifests
and original page images. Successful `/api/content/ocr/scan` and `/jobs`
mutations retire OCR results only; content replacement/removal and access
denials retire the related projections together. OCR must not cause original
page images to be downloaded again.

Only completed `ready` / `no_text` page results are eligible for persistence.
The projection binds source, page, exact document SHA256, OCR schema and
normalization version, and retains the actual engine signature. The GET route
selects the latest completed result, not a caller-selected engine: its cache
key is a versioned latest-result slot, and refresh replaces that slot. Do not
claim it is an immutable OCR artifact. Jobs, provider availability, diagnostics,
source context and provider payloads are not persistent reader data. Network
transient states remain usable but cannot be restored from disk. Bound both
HTTP bytes and projected regions/text, in addition to per-domain/total quotas.

Paddle's engine signature includes `paddle-vl-parser:v2` for inert plain-text
extraction from formatted/table blocks. New explicit scans (including jobs)
reuse only a result from the requested provider, model and parser version.
Local CPU and GPU share the same provider. The API has a separate identity.
Both the memory and database checks reject 1.6 results, including those with
the current parser suffix. Status reads still return historical evidence.
A failed rescan leaves the last completed result available. The existing
engine-signature uniqueness key saves new results alongside old evidence.
Do not delete rows or rewrite saved text to repair normalization. Keep both
Paddle providers and scan-cache admission on the same parser version when this
representation changes.

Consumer rollout and device acceptance remain tracked in the implementation
plan; this contract alone does not demonstrate Web/Mobile cache-first rendering.

`CONTENT_OCR_PROVIDER` is the main provider switch.

- `local`: in-process PaddleOCR-VL 1.8 Python provider. It lazy-imports Paddle only on scan, prefers GPU when available, falls back to CPU, and never calls remote OCR automatically.
- `official_api`: explicit remote AI Studio PaddleOCR-VL 1.8 provider. Requires `BAIDU_AISTUDIO_ACCESS_TOKEN`; current page images are sent to the provider.
- `disabled`: OCR is intentionally off and scan requests should return HTTP 503 with an actionable message.
- `fake`: test/dev only. Do not document as a normal user-facing mode.

Future/advanced modes should keep the provider boundary explicit:

- `cli`: external PaddleOCR CLI runtime. The backend writes a temp image, invokes `paddleocr doc_parser`, parses JSON artifacts from `--save_path`, then normalizes the output.
- `remote_http`: deferred. Only add when NoQuitLingo owns or depends on a stable OCR worker HTTP contract.

## Dependency Model

PaddleOCR-VL is a heavy optional runtime. Do not put PaddleOCR/PaddlePaddle in base dependencies.

Source/server CPU users can install the optional CPU extra:

```powershell
uv sync --extra content-ocr-local-cpu
```

GPU users should install manually according to the PaddlePaddle hardware/CUDA matrix. CUDA 12.6 example:

```powershell
uv sync
uv pip install paddlepaddle-gpu==3.2.1 -i https://www.paddlepaddle.org.cn/packages/stable/cu126/
uv pip install -U "paddleocr[doc-parser]>=3.8.0,<3.9.0"
```

Do not install both `paddlepaddle` and `paddlepaddle-gpu` in the same environment.

Do not auto-install Paddle at runtime. If dependencies are missing, return `ContentOcrUnavailable`/HTTP 503 with setup guidance.

## Docker Runtime Images

The standard Docker image does not include PaddleOCR/PaddlePaddle and should run with `CONTENT_OCR_PROVIDER=disabled` or `CONTENT_OCR_PROVIDER=official_api`.

Official API mode uses the standard image:

```env
CONTENT_OCR_PROVIDER=official_api
BAIDU_AISTUDIO_ACCESS_TOKEN=<token>
```

Standard Self-host App images do not include local CPU OCR dependencies.
Operators should use `official_api` or keep OCR disabled. A source-based backend
may build a custom image with `INSTALL_CONTENT_OCR_LOCAL_CPU=true`, but that
image is outside the standard manifest and rollback contract. Do not
install PaddleOCR inside a running container.

## PaddleOCR-VL Facts

PaddleOCR-VL is a full document parsing pipeline, not just a VLM.

Known `table`, `html`, and `formatted_text` blocks pass through the standard-library
HTML text extractor: attributes/comments and script/style/non-text containers are
ignored, entities are decoded once, and cells/rows retain useful separators.
Region IDs, reading order and block geometry remain provider-owned; per-row lines
reuse that geometry rather than inventing cell boxes. Plain `text` blocks remain
verbatim, including angle-bracket English comparisons and literal markup prose.

- The local CPU extra uses Python 3.13, PaddleOCR and PaddleX 3.8.x, and PaddlePaddle 3.2.1. Set the [pipeline version](https://www.paddleocr.ai/main/en/version3.x/pipeline_usage/PaddleOCR-VL.html) to `v1.8` to select PP-DocLayoutV4 and PaddleOCR-VL-1.8-0.9B.
- Both providers recognize text in image blocks. Keep document rotation, unwarping and layout deformation off so the reader can use the original page coordinates.
- The optional diagnostic `scripts/content_ocr_model_spike.py` accepts `--provider paddleocr-vl-1-8` or `--provider paddleocr-vl-1-6` for a local comparison. Use only authorized samples. The explicit `--provider paddleocr-vl-1-8-official-api` option uploads those pages.
- To roll back, restore the previous backend build and its matching usage profile. Keep existing result rows.
- vLLM/SGLang/FastDeploy service modes only move the VLM recognition stage to a service; layout analysis still runs in the PaddleOCR client environment.
- Running the VLM component alone is not equivalent to full PaddleOCR-VL.
- CLI `-i` can accept a single image, URL, image directory, or PDF.
- First run may download model files into the Paddle/PaddleX cache.
- Each separate CLI invocation starts a new process and reloads/initializes runtime state, even when model files are cached.

For interactive current-page OCR, prefer a warm in-process provider or long-lived worker. CLI is acceptable for advanced/self-hosted flows, diagnostics, or lower-frequency batch usage.

The local provider's complete blocking scan runs in one worker-thread phase:
image inspection, lazy Paddle imports/device probing, device selection, model
initialization, temporary-file handling, prediction, and result normalization.
Offloading only pipeline construction and `predict` still leaves first-use
imports on the request loop. Keep per-provider serialization until the native
worker actually finishes, even when its awaiting request is cancelled; the
shared pipeline must not be reused concurrently by a following request.

## Desktop Contract

macOS and Linux packages can use the PyInstaller backend sidecar. Windows
uses its connected backend. Device comic OCR runs independently of the Python
provider and keeps model downloads and device results out of the backend.
A device failure must never cause an automatic provider upload.

The [desktop guide](../../apps/desktop/README.md#on-device-comic-ocr-in-desktop-dev)
covers setup and real-model verification. Only a trusted loopback renderer with
a staged Rust helper exposes device controls. The account's OCR lock still
applies. Server unavailability and the server batch flag do not block device
work. A batch reads original images sequentially and commits each completed
page to the account's local store. A missing original may require a server
download. Device scans never submit page images to a remote recognizer.

The CPU helper uses OAR 0.12 with full PaddleOCR-VL 1.8 and PP-DocLayoutV4
weights. It reads image blocks as well as captions and disables adjacent text
merging to keep separate bubbles tappable. On hosts below 12 GiB of RAM,
oversized recognition crops are limited to 784 × 784 pixels in area to bound
attention memory. Detection and coordinates always use original pixels.
The compact mode has a separate engine signature. Very small text in a
large panel may differ between modes. A scanned region is a selectable block,
not a word-level box. The helper stops after 90 seconds idle.

- Standard packaged desktop must not assume local PaddleOCR-VL is bundled.
- Packaged desktop should default or override to `CONTENT_OCR_PROVIDER=disabled` unless an OCR-capable runtime is intentionally shipped or configured.
- Users who select Server keep their configured server behavior. Enabling device OCR does not enable the Python provider.
- Power users can use an external/managed backend with Paddle installed, or a future `cli` provider pointing at an external `paddleocr` executable/wrapper.

Do not bundle GPU PaddleOCR-VL in the standard desktop installer without a separate size, native-library, CUDA, model-cache, PyInstaller, and support review.

## CLI And Docker Guidance

CLI provider, if implemented, should be an advanced external-runtime path.

Minimal config shape:

```env
CONTENT_OCR_PROVIDER=cli
CONTENT_OCR_CLI_PATH=paddleocr
CONTENT_OCR_CLI_TIMEOUT_SECONDS=600
CONTENT_OCR_VL_REC_SERVER_URL=http://127.0.0.1:8080/v1
```

Implementation boundaries:

- Use subprocess argument arrays, never `shell=True`.
- Prefer `CONTENT_OCR_CLI_PATH` over arbitrary command templates.
- Write input bytes to a temp image.
- Use a unique temp `--save_path` and parse JSON artifacts, not stdout.
- Treat stdout/stderr as bounded diagnostics only.
- Validate optional VLM server URL as `http`/`https`.
- Enforce timeouts, terminate the process, and clean temp files.
- Serialize scans initially unless a concurrency model is proven safe.

GPU Docker/vLLM should be user-managed, not app-managed, unless a separate OCR runtime product is designed.

- Do not have the desktop app automatically pull/run multi-GB GPU OCR images.
- For vLLM acceleration, users still need PaddleOCR/PaddlePaddle in the CLI/client environment for layout analysis.
- If a full OCR worker is needed later, define a `remote_http` provider with an owned API contract instead of exposing Docker details through app config.

## Service Deployment Guidance

Recommended v1 service paths:

- Docker standard/official OCR: use the standard image, set `CONTENT_OCR_PROVIDER=official_api`, and set `BAIDU_AISTUDIO_ACCESS_TOKEN`.
- Docker local CPU OCR: custom source-built image only; standard Self-host App
  images intentionally exclude the dependency.
- Source/server local OCR outside Docker: install CPU extra or manual GPU dependencies, set `CONTENT_OCR_PROVIDER=local`.
- Advanced GPU acceleration: install PaddleOCR client dependencies, run a user-managed vLLM Docker service, then use local Python provider or future CLI provider configured with the VLM server URL.
- Official remote OCR: set `CONTENT_OCR_PROVIDER=official_api` and `BAIDU_AISTUDIO_ACCESS_TOKEN` after privacy/cost review.

Deferred path:

- NoQuitLingo-maintained OCR worker image and `remote_http` provider. This adds image maintenance, health checks, model cache behavior, CUDA compatibility, API versioning, and release/rollback responsibility.

## Common Pitfalls

- Official API multipart `model` must be the public protocol identifier
  `PaddleOCR-VL-1.8`, matching the provider engine signature and any hosted
  usage profile. Keep this public value out of secret redaction rules. Keep the
  model assertion in the submission contract test. See the official
  [AI Studio jobs API](https://ai.baidu.com/ai-doc/AISTUDIO/Mml7n69e7).

- `CONTENT_OCR_PROVIDER=local` with no Paddle dependencies installed should fail at scan time with 503, not at backend import/startup.
- Official API token errors and unknown provider values should also degrade to feature-level unavailable responses, not crash backend startup.
- vLLM server URL is not a complete OCR endpoint; it is only the VLM recognition backend for the PaddleOCR client.
- CLI per-page calls can be slow due to process/model initialization; batch or warm providers are better for repeated pages.
- Do not expose `fake` as a user configuration in README or product UI.
