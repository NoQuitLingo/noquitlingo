# Content OCR PaddleOCR-VL Provider Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the default fake Content OCR backend provider with configurable PaddleOCR-VL 1.6 provider selection: local GPU-first/CPU-fallback by default, explicit Official API support, explicit disabled mode, and fake mode for tests/dev.

**Architecture:** Keep the existing `/api/content/ocr` and `/api/content/ocr/scan` contracts. Add a provider factory driven by `CONTENT_OCR_PROVIDER`, move PaddleOCR-VL raw-output normalization into app code, and keep heavy Paddle imports lazy so normal backend startup and fast tests do not require Paddle, GPU, network, or API tokens.

**Tech Stack:** FastAPI, Pydantic, `httpx`, Pillow/temp files, `fastapi.concurrency.run_in_threadpool`, pytest/pytest-asyncio.

---

## Scope Notes

This plan implements the backend provider/config slice only.

Do not implement Web API wiring, Mobile, EPUB/PDF OCR, persisted OCR storage, whole-item batch OCR, direct word taps, or worker/container packaging in this plan.

Do not commit unless the user explicitly requests it. The usual plan commit steps are intentionally omitted because repo instructions forbid unsolicited commits.

Design source: `docs/plans/2026-06-08-content-ocr-paddle-vl-provider-design.md`.

## Task 1: Configuration Contract And Provider Factory

**Files:**

- Modify: `app/config.py`
- Modify: `.env.example`
- Create: `app/services/content/ocr/provider_factory.py`
- Modify: `app/services/content/ocr/providers.py`
- Test: `tests/test_content_ocr_provider_factory.py`

**Step 1: Write failing provider factory tests**

Create `tests/test_content_ocr_provider_factory.py` with tests that do not import Paddle:

```python
import pytest

from app.config import Settings
from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable
from app.services.content.ocr.provider_factory import create_content_ocr_provider
from app.services.content.ocr.providers import (
    DisabledContentOcrProvider,
    FakeContentOcrProvider,
)


def _settings(provider: str = "local", token: str = "") -> Settings:
    return Settings(CONTENT_OCR_PROVIDER=provider, BAIDU_AISTUDIO_ACCESS_TOKEN=token)


def test_default_content_ocr_provider_is_local_without_importing_paddle():
    provider = create_content_ocr_provider(_settings())
    assert provider.__class__.__name__ == "PaddleOcrVlLocalProvider"


def test_content_ocr_provider_supports_disabled_mode():
    provider = create_content_ocr_provider(_settings("disabled"))
    assert isinstance(provider, DisabledContentOcrProvider)


def test_content_ocr_provider_supports_fake_mode():
    provider = create_content_ocr_provider(_settings("fake"))
    assert isinstance(provider, FakeContentOcrProvider)


def test_official_api_requires_token():
    with pytest.raises(ContentOcrUnavailable, match="BAIDU_AISTUDIO_ACCESS_TOKEN"):
        create_content_ocr_provider(_settings("official_api"))


def test_official_api_provider_is_created_with_token():
    provider = create_content_ocr_provider(_settings("official_api", token="token"))
    assert provider.__class__.__name__ == "PaddleOcrVlOfficialApiProvider"


def test_unknown_provider_is_unavailable():
    with pytest.raises(ContentOcrUnavailable, match="Unknown CONTENT_OCR_PROVIDER"):
        create_content_ocr_provider(_settings("bogus"))
```

**Step 2: Run tests and verify failure**

Run:

```powershell
uv run pytest tests/test_content_ocr_provider_factory.py -v
```

Expected: fail because `CONTENT_OCR_PROVIDER`, `provider_factory.py`, and real provider classes do not exist.

**Step 3: Add minimal config and factory**

Add to `app/config.py`:

```python
CONTENT_OCR_PROVIDER: str = "local"
BAIDU_AISTUDIO_ACCESS_TOKEN: str = ""
```

Add to `.env.example` near the Comic/content section:

```text
# Content OCR provider: local, official_api, disabled, or fake.
# local uses PaddleOCR-VL 1.6 with GPU first and CPU fallback.
CONTENT_OCR_PROVIDER=local
BAIDU_AISTUDIO_ACCESS_TOKEN=
```

Create `app/services/content/ocr/provider_factory.py`:

```python
from __future__ import annotations

from app.config import Settings, settings
from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable
from app.services.content.ocr.providers import (
    DisabledContentOcrProvider,
    FakeContentOcrProvider,
)
from app.services.content.ocr.paddle_vl_local import PaddleOcrVlLocalProvider
from app.services.content.ocr.paddle_vl_official_api import PaddleOcrVlOfficialApiProvider


def create_content_ocr_provider(config: Settings = settings):
    provider = (config.CONTENT_OCR_PROVIDER or "local").strip().lower()
    if provider == "disabled":
        return DisabledContentOcrProvider()
    if provider == "fake":
        return FakeContentOcrProvider()
    if provider == "local":
        return PaddleOcrVlLocalProvider()
    if provider == "official_api":
        token = config.BAIDU_AISTUDIO_ACCESS_TOKEN.strip()
        if not token:
            raise ContentOcrUnavailable(
                "BAIDU_AISTUDIO_ACCESS_TOKEN is required when CONTENT_OCR_PROVIDER=official_api"
            )
        return PaddleOcrVlOfficialApiProvider(api_token=token)
    raise ContentOcrUnavailable(
        f"Unknown CONTENT_OCR_PROVIDER={config.CONTENT_OCR_PROVIDER!r}. Use local, official_api, disabled, or fake."
    )
```

Add `DisabledContentOcrProvider` to `providers.py`:

```python
class DisabledContentOcrProvider:
    async def scan_image(self, *_args, **_kwargs) -> ContentOcrProviderResult:
        from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable

        raise ContentOcrUnavailable(
            "Content OCR is disabled. Set CONTENT_OCR_PROVIDER=local or official_api to enable it."
        )
```

Create placeholder provider modules with classes that raise unavailable on scan until later tasks fill them.

**Step 4: Run tests and verify pass**

Run:

```powershell
uv run pytest tests/test_content_ocr_provider_factory.py -v
```

Expected: pass.

## Task 2: PaddleOCR-VL Normalizer

**Files:**

- Create: `app/services/content/ocr/paddle_vl_normalizer.py`
- Test: `tests/test_content_ocr_paddle_vl_normalizer.py`

**Step 1: Write failing normalizer tests**

Create tests with static raw snippets adapted from the spike, not live model output files:

```python
from app.services.content.ocr.paddle_vl_normalizer import normalize_paddle_vl_payload


def test_normalizes_local_vl_parsing_blocks_to_region_token_chooser_result():
    raw = [
        {
            "parsing_res_list": [
                "label: text\nbbox: [10, 20, 110, 80]\ncontent: HELLO\nWORLD"
            ]
        }
    ]

    result = normalize_paddle_vl_payload(
        raw,
        image_width=200,
        image_height=100,
        provider="paddleocr-vl-1.6-local",
        engine_signature="paddleocr-vl-1.6:local:cpu",
        latency_ms=123,
    )

    assert result.status == "ready"
    assert result.image_width == 200
    assert result.image_height == 100
    assert result.engine_signature == "paddleocr-vl-1.6:local:cpu"
    assert result.regions[0].text == "HELLO\nWORLD"
    assert result.regions[0].bbox.x == 10
    assert result.regions[0].bbox.width == 100
    assert result.regions[0].geometry_quality == "provider"
    assert result.regions[0].geometry_source == "layout_block"
    assert result.regions[0].interaction_granularity == "region_token_chooser"
    assert [line.text for line in result.regions[0].lines] == ["HELLO", "WORLD"]
    assert result.regions[0].words == []


def test_normalizes_official_api_jsonl_layout_results():
    records = [
        {
            "result": {
                "layoutParsingResults": [
                    {
                        "prunedResult": {
                            "parsing_res_list": [
                                {
                                    "block_label": "text",
                                    "block_content": "A PAGE LINE",
                                    "block_bbox": [5, 6, 55, 26],
                                    "block_id": 7,
                                    "block_order": 3,
                                }
                            ]
                        }
                    }
                ]
            }
        }
    ]

    result = normalize_paddle_vl_payload(
        records,
        image_width=100,
        image_height=50,
        provider="paddleocr-vl-1.6-api",
        engine_signature="paddleocr-vl-1.6:official-api",
        latency_ms=456,
    )

    assert result.status == "ready"
    assert result.regions[0].id == "r7"
    assert result.regions[0].reading_order == 3
    assert result.regions[0].lines[0].text == "A PAGE LINE"


def test_normalizer_clips_boxes_and_drops_invalid_geometry():
    raw = [
        {"parsing_res_list": ["label: text\nbbox: [-10, -5, 500, 60]\ncontent: CLIPPED"]},
        {"parsing_res_list": ["label: text\nbbox: [10, 10, 10, 10]\ncontent: BAD"]},
    ]

    result = normalize_paddle_vl_payload(
        raw,
        image_width=100,
        image_height=40,
        provider="paddleocr-vl-1.6-local",
        engine_signature="test",
        latency_ms=1,
    )

    assert len(result.regions) == 1
    assert result.regions[0].bbox.x == 0
    assert result.regions[0].bbox.y == 0
    assert result.regions[0].bbox.width == 100
    assert result.regions[0].bbox.height == 40
    assert result.diagnostics.dropped_invalid_region_count == 1
```

**Step 2: Run tests and verify failure**

Run:

```powershell
uv run pytest tests/test_content_ocr_paddle_vl_normalizer.py -v
```

Expected: fail because the normalizer does not exist.

**Step 3: Implement normalizer**

Implement `normalize_paddle_vl_payload(...) -> ContentOcrProviderResult`.

Implementation requirements:

- accept local PaddleOCR-VL list/dict outputs and official API JSONL records
- parse string blocks containing `label:`, `bbox:`, and `content:`
- parse dict blocks containing `block_label`, `block_content`, `block_bbox`, `block_id`, and `block_order`
- clip bbox coordinates to image bounds
- drop empty text and invalid/non-positive boxes
- split multiline block text into `ContentOcrLine` entries sharing the block bbox
- set region and line `geometry_quality="provider"`
- set region and line `geometry_source="layout_block"`
- set `provider_granularity="region"`
- set `interaction_granularity="region_token_chooser"`
- return empty `regions` for no usable geometry

**Step 4: Run tests and verify pass**

Run:

```powershell
uv run pytest tests/test_content_ocr_paddle_vl_normalizer.py -v
```

Expected: pass.

## Task 3: Local PaddleOCR-VL Provider With GPU->CPU Fallback

**Files:**

- Create: `app/services/content/ocr/paddle_vl_local.py`
- Test: `tests/test_content_ocr_paddle_vl_local.py`

**Step 1: Write failing tests using injected fakes**

Test without importing Paddle:

```python
import pytest

from app.services.content.ocr.paddle_vl_local import PaddleOcrVlLocalProvider


class _Runtime:
    def __init__(self, gpu_available=True):
        self.gpu_available = gpu_available
        self.devices = []

    def has_gpu(self):
        return self.gpu_available

    def set_device(self, device: str):
        self.devices.append(device)


class _Pipeline:
    def __init__(self, raw):
        self.raw = raw

    def predict(self, input, **kwargs):
        assert input
        return self.raw


@pytest.mark.asyncio
async def test_local_provider_uses_gpu_when_available(tmp_path):
    runtime = _Runtime(gpu_available=True)
    raw = [{"parsing_res_list": ["label: text\nbbox: [1, 2, 11, 12]\ncontent: HELLO"]}]
    provider = PaddleOcrVlLocalProvider(
        runtime=runtime,
        pipeline_factory=lambda: _Pipeline(raw),
        temp_dir=tmp_path,
    )

    result = await provider.scan_image(b"image", "image/jpeg")

    assert runtime.devices[0].startswith("gpu")
    assert result.engine_signature == "paddleocr-vl-1.6:local:gpu"
    assert result.regions[0].text == "HELLO"


@pytest.mark.asyncio
async def test_local_provider_falls_back_to_cpu_when_gpu_init_fails(tmp_path):
    runtime = _Runtime(gpu_available=True)
    calls = []

    def factory():
        calls.append(runtime.devices[-1])
        if runtime.devices[-1].startswith("gpu"):
            raise RuntimeError("gpu failed")
        return _Pipeline([{"parsing_res_list": ["label: text\nbbox: [1, 2, 11, 12]\ncontent: CPU"]}])

    provider = PaddleOcrVlLocalProvider(runtime=runtime, pipeline_factory=factory, temp_dir=tmp_path)

    result = await provider.scan_image(b"image", "image/jpeg")

    assert calls == ["gpu:0", "cpu"]
    assert result.engine_signature == "paddleocr-vl-1.6:local:cpu"
    assert result.regions[0].text == "CPU"


@pytest.mark.asyncio
async def test_local_provider_raises_unavailable_when_cpu_also_fails(tmp_path):
    from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable

    runtime = _Runtime(gpu_available=True)
    provider = PaddleOcrVlLocalProvider(
        runtime=runtime,
        pipeline_factory=lambda: (_ for _ in ()).throw(RuntimeError("init failed")),
        temp_dir=tmp_path,
    )

    with pytest.raises(ContentOcrUnavailable, match="PaddleOCR-VL"):
        await provider.scan_image(b"image", "image/jpeg")
```

**Step 2: Run tests and verify failure**

Run:

```powershell
uv run pytest tests/test_content_ocr_paddle_vl_local.py -v
```

Expected: fail because the local provider is not implemented.

**Step 3: Implement provider**

Implementation requirements:

- lazy runtime wrapper imports `paddle` and `paddleocr.PaddleOCRVL`
- default runtime `has_gpu()` checks CUDA support and GPU count defensively
- default runtime `set_device("gpu:0")` or `set_device("cpu")` defensively uses Paddle APIs
- default pipeline factory constructs `PaddleOCRVL(pipeline_version="v1.6", **VL16_INIT_KWARGS)`
- write input bytes to a temporary file with suffix derived from `media_type`
- call `pipeline.predict(input=str(temp_path), **VL16_PREDICT_KWARGS)` in a threadpool
- delete temp file after prediction
- initialize and predict under a provider lock in v1
- retry CPU once if GPU init or prediction fails before returning a result
- call `normalize_paddle_vl_payload` with actual image dimensions

Image dimensions can be read from bytes with Pillow before writing temp file. If Pillow fails, raise `ContentOcrUnavailable` with a readable message.

**Step 4: Run tests and verify pass**

Run:

```powershell
uv run pytest tests/test_content_ocr_paddle_vl_local.py tests/test_content_ocr_paddle_vl_normalizer.py -v
```

Expected: pass.

## Task 4: Official API Provider

**Files:**

- Create: `app/services/content/ocr/paddle_vl_official_api.py`
- Test: `tests/test_content_ocr_paddle_vl_official_api.py`

**Step 1: Write failing tests with `httpx.MockTransport`**

Test job submit, poll, JSONL download, and normalization without network:

```python
import json

import httpx
import pytest

from app.services.content.ocr.paddle_vl_official_api import PaddleOcrVlOfficialApiProvider


@pytest.mark.asyncio
async def test_official_api_provider_submits_polls_downloads_and_normalizes():
    jsonl = json.dumps(
        {
            "result": {
                "layoutParsingResults": [
                    {
                        "prunedResult": {
                            "parsing_res_list": [
                                {
                                    "block_label": "text",
                                    "block_content": "REMOTE",
                                    "block_bbox": [1, 2, 21, 22],
                                    "block_id": 1,
                                    "block_order": 0,
                                }
                            ]
                        }
                    }
                ]
            }
        }
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            assert request.headers["Authorization"] == "bearer token"
            return httpx.Response(200, json={"code": 0, "data": {"jobId": "job-1"}})
        if request.url.path.endswith("/job-1"):
            return httpx.Response(
                200,
                json={"code": 0, "data": {"state": "done", "resultUrl": {"jsonUrl": "https://example.test/result.jsonl"}}},
            )
        if str(request.url) == "https://example.test/result.jsonl":
            return httpx.Response(200, text=jsonl)
        raise AssertionError(str(request.url))

    provider = PaddleOcrVlOfficialApiProvider(
        api_token="token",
        client_factory=lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )

    result = await provider.scan_image(b"fake-image", "image/jpeg")

    assert result.engine_signature == "paddleocr-vl-1.6:official-api"
    assert result.regions[0].text == "REMOTE"


@pytest.mark.asyncio
async def test_official_api_failure_is_unavailable():
    from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable

    provider = PaddleOcrVlOfficialApiProvider(
        api_token="token",
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(lambda request: httpx.Response(500, text="nope"))
        ),
    )

    with pytest.raises(ContentOcrUnavailable, match="Official API"):
        await provider.scan_image(b"fake-image", "image/jpeg")
```

**Step 2: Run tests and verify failure**

Run:

```powershell
uv run pytest tests/test_content_ocr_paddle_vl_official_api.py -v
```

Expected: fail because provider does not exist.

**Step 3: Implement official API provider**

Implementation requirements:

- use existing `httpx` dependency
- keep `API_JOB_URL`, `API_MODEL`, payload constants in provider module
- submit multipart file bytes with bearer token
- poll every internal default interval until done or timeout
- download JSONL URL
- parse non-empty JSONL lines
- normalize with `normalize_paddle_vl_payload`
- raise `ContentOcrUnavailable` with redacted messages on HTTP, timeout, failed job, missing job id, or malformed result URL
- never include bearer token in exception text

**Step 4: Run tests and verify pass**

Run:

```powershell
uv run pytest tests/test_content_ocr_paddle_vl_official_api.py tests/test_content_ocr_paddle_vl_normalizer.py -v
```

Expected: pass.

## Task 5: Service Default Provider Integration

**Files:**

- Modify: `app/services/content/ocr/content_ocr_service.py`
- Test: `tests/test_content_ocr_service.py`
- Test: `tests/test_content_ocr_router.py`

**Step 1: Write failing integration tests**

Add service-level test that a disabled provider maps to unavailable:

```python
@pytest.mark.asyncio
async def test_content_ocr_scan_surfaces_provider_unavailable():
    from app.services.content.ocr.providers import DisabledContentOcrProvider
    from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable

    service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=DisabledContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    with pytest.raises(ContentOcrUnavailable, match="disabled"):
        await service.scan(
            source_id="comic:comic-id:0",
            target=ContentOcrTarget(kind="page", id="0"),
            trigger="manual_current_target",
            user_id="u1",
            db=object(),
        )
```

Add route test that the HTTP response is 503 when provider is disabled:

```python
def test_scan_content_ocr_route_returns_503_when_provider_unavailable():
    from app.services.content.ocr.providers import DisabledContentOcrProvider

    app = FastAPI()
    app.include_router(content_ocr.router)
    content_ocr.content_ocr_service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=DisabledContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )
    app.dependency_overrides[content_ocr.get_current_user_id] = lambda: "u1"
    app.dependency_overrides[content_ocr.get_db] = lambda: object()

    response = TestClient(app).post(
        "/api/content/ocr/scan",
        json={"source_id": "comic:comic-id:0", "target": {"kind": "page", "id": "0"}},
    )

    assert response.status_code == 503
    assert "disabled" in response.json()["detail"]
```

**Step 2: Run tests and verify failure**

Run:

```powershell
uv run pytest tests/test_content_ocr_service.py tests/test_content_ocr_router.py -v
```

Expected: new tests fail until disabled provider and default provider integration are wired.

**Step 3: Wire default provider factory**

Modify `ContentOcrService.__init__`:

```python
if ocr_provider is None:
    from app.services.content.ocr.provider_factory import create_content_ocr_provider

    ocr_provider = create_content_ocr_provider()
self._ocr_provider = ocr_provider
```

Keep this import inside `__init__` to avoid circular import at module load.

Ensure `ContentOcrUnavailable` from providers propagates to router mapping as status 503.

**Step 4: Run tests and verify pass**

Run:

```powershell
uv run pytest tests/test_content_ocr_service.py tests/test_content_ocr_router.py tests/test_content_ocr_provider_factory.py -v
```

Expected: pass.

## Task 6: Backend Targeted Gate

**Files:**

- No code changes unless earlier tasks reveal issues.

**Step 1: Run full targeted Content OCR backend gate**

Run:

```powershell
uv run pytest tests/test_content_ocr_models.py tests/test_source_id.py tests/test_content_ocr_service.py tests/test_content_ocr_router.py tests/test_content_ocr_provider_factory.py tests/test_content_ocr_paddle_vl_normalizer.py tests/test_content_ocr_paddle_vl_local.py tests/test_content_ocr_paddle_vl_official_api.py -v
```

Expected: all tests pass without Paddle, GPU, network, or `BAIDU_AISTUDIO_ACCESS_TOKEN`.

**Step 2: Verify no eager Paddle import in fast path**

Run:

```powershell
uv run python -c "from app.services.content.ocr.provider_factory import create_content_ocr_provider; from app.config import Settings; p=create_content_ocr_provider(Settings(CONTENT_OCR_PROVIDER='local')); print(type(p).__name__)"
```

Expected: prints `PaddleOcrVlLocalProvider` without importing or initializing Paddle.

**Step 3: Check generated OpenAPI types only if schemas changed**

If `app/models/content/content_schemas.py` changed, run:

```powershell
pnpm turbo gen:types
```

Expected: generated TS schema updates are intentional. If schemas did not change, skip this step.

## Task 7: Optional Manual Provider Smoke Checks

**Files:**

- No committed test files unless user asks for live/manual probes.

**Step 1: Local GPU/CPU smoke check**

Only run after installing PaddleOCR-VL dependencies in the active backend environment.

Run the existing backend, set:

```text
CONTENT_OCR_PROVIDER=local
```

Then call `POST /api/content/ocr/scan` on a non-sensitive local Comic page.

Expected:

- returns `ready` or `no_text`
- `result.engine_signature` shows `paddleocr-vl-1.6:local:gpu` when GPU succeeds
- if GPU is unavailable, `result.engine_signature` shows `paddleocr-vl-1.6:local:cpu`
- no Official API call is made

**Step 2: Official API smoke check**

Only run with explicit user consent and token.

Set:

```text
CONTENT_OCR_PROVIDER=official_api
BAIDU_AISTUDIO_ACCESS_TOKEN=<token>
```

Call `POST /api/content/ocr/scan` on a non-sensitive test image.

Expected:

- returns `ready` or `no_text`
- `result.engine_signature` is `paddleocr-vl-1.6:official-api`
- no token appears in logs, responses, or errors

## Final Reporting

Report:

- files changed
- exact targeted tests run and outputs
- whether Paddle was installed or not
- whether optional manual smoke checks were skipped or run
- any setup guidance required for `CONTENT_OCR_PROVIDER=local`

## Post-Review Follow-Ups

Later review of dependency, desktop, CLI, and Docker runtime paths refined the implementation boundary:

- Do not add PaddleOCR/PaddlePaddle to base dependencies.
- Keep CPU local OCR as an optional extra: `uv sync --extra content-ocr-local-cpu`.
- Keep GPU installation manual and hardware-specific; do not encode CUDA-specific GPU wheels in `pyproject.toml`.
- Packaged desktop standard sidecar should disable local OCR unless an OCR-capable runtime is explicitly configured.
- Provider configuration errors should degrade to feature-level scan-time 503, not backend startup failure.
- A future CLI provider can call `paddleocr doc_parser --save_path ...`, optionally with a user-managed vLLM server URL, but vLLM is only the recognition backend and still requires a PaddleOCR client runtime for layout analysis.
- A LumoraLingo-maintained remote HTTP OCR worker is deferred because it would require maintaining an image, API, health checks, model cache behavior, CUDA compatibility, and release/rollback process.

Long-term runtime details live in `docs/playbooks/content-ocr-runtime.md`.
