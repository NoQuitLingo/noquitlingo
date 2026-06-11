---
name: Content OCR Runtime
description: Use when configuring, packaging, deploying, or debugging Content OCR providers, PaddleOCR-VL dependencies, desktop behavior, CLI paths, or OCR runtime errors.
---

# Content OCR Runtime

> **When to use**: configuring or diagnosing Content OCR provider selection, PaddleOCR-VL dependency installation, desktop packaged behavior, CLI/self-hosted OCR paths, or provider unavailable errors.

## Provider Modes

`CONTENT_OCR_PROVIDER` is the main provider switch.

- `local`: in-process PaddleOCR-VL 1.6 Python provider. It lazy-imports Paddle only on scan, prefers GPU when available, falls back to CPU, and never calls remote OCR automatically.
- `official_api`: explicit remote PaddleOCR-VL Official API provider. Requires `BAIDU_AISTUDIO_ACCESS_TOKEN`; current page images are sent to the provider.
- `disabled`: OCR is intentionally off and scan requests should return HTTP 503 with an actionable message.
- `fake`: test/dev only. Do not document as a normal user-facing mode.

Future/advanced modes should keep the provider boundary explicit:

- `cli`: external PaddleOCR CLI runtime. The backend writes a temp image, invokes `paddleocr doc_parser`, parses JSON artifacts from `--save_path`, then normalizes the output.
- `remote_http`: deferred. Only add when LumoraLingo owns or depends on a stable OCR worker HTTP contract.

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
uv pip install -U "paddleocr[doc-parser]>=3.6.0"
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

Local CPU OCR requires an OCR-capable image. Use the compose override, which sets `INSTALL_CONTENT_OCR_LOCAL_CPU=true`, tags the app image as `deploy-app:ocr-cpu`, forces `CONTENT_OCR_PROVIDER=local`, and mounts model cache volumes:

```bash
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.ocr-cpu.yml build app dictionary-service
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.ocr-cpu.yml up -d
```

The deploy helper equivalent is:

```bash
bash deploy/scripts/deploy.sh --build --with-ocr-cpu
```

For no-build/preloaded-image deployment, `CONTENT_OCR_PROVIDER=local` only works if the preloaded image was already built with `INSTALL_CONTENT_OCR_LOCAL_CPU=true`. Do not `pip install` PaddleOCR inside a running container; rebuild and redeploy the OCR-capable image.

## PaddleOCR-VL Facts

PaddleOCR-VL is a full document parsing pipeline, not just a VLM.

- Full pipeline = layout analysis + VLM recognition.
- vLLM/SGLang/FastDeploy service modes only move the VLM recognition stage to a service; layout analysis still runs in the PaddleOCR client environment.
- Running the VLM component alone is not equivalent to full PaddleOCR-VL.
- CLI `-i` can accept a single image, URL, image directory, or PDF.
- First run may download model files into the Paddle/PaddleX cache.
- Each separate CLI invocation starts a new process and reloads/initializes runtime state, even when model files are cached.

For interactive current-page OCR, prefer a warm in-process provider or long-lived worker. CLI is acceptable for advanced/self-hosted flows, diagnostics, or lower-frequency batch usage.

## Desktop Contract

Packaged desktop uses a PyInstaller backend sidecar. That sidecar cannot be repaired by asking users to run `uv pip install` after installation.

- Standard packaged desktop must not assume local PaddleOCR-VL is bundled.
- Packaged desktop should default or override to `CONTENT_OCR_PROVIDER=disabled` unless an OCR-capable runtime is intentionally shipped or configured.
- Normal desktop users should use `official_api` or leave OCR disabled.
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
- Docker local CPU OCR: use `deploy/docker-compose.ocr-cpu.yml` or build with `--with-ocr-cpu`; this is required before setting `CONTENT_OCR_PROVIDER=local` in Docker.
- Source/server local OCR outside Docker: install CPU extra or manual GPU dependencies, set `CONTENT_OCR_PROVIDER=local`.
- Advanced GPU acceleration: install PaddleOCR client dependencies, run a user-managed vLLM Docker service, then use local Python provider or future CLI provider configured with the VLM server URL.
- Official remote OCR: set `CONTENT_OCR_PROVIDER=official_api` and `BAIDU_AISTUDIO_ACCESS_TOKEN` after privacy/cost review.

Deferred path:

- LumoraLingo-maintained OCR worker image and `remote_http` provider. This adds image maintenance, health checks, model cache behavior, CUDA compatibility, API versioning, and release/rollback responsibility.

## Common Pitfalls

- `CONTENT_OCR_PROVIDER=local` with no Paddle dependencies installed should fail at scan time with 503, not at backend import/startup.
- Official API token errors and unknown provider values should also degrade to feature-level unavailable responses, not crash backend startup.
- vLLM server URL is not a complete OCR endpoint; it is only the VLM recognition backend for the PaddleOCR client.
- CLI per-page calls can be slow due to process/model initialization; batch or warm providers are better for repeated pages.
- Do not expose `fake` as a user configuration in README or product UI.
