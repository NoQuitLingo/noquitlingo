from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from app.services.core.storage_work import StorageWork

from app.models.content.content_schemas import (
    ContentOcrBBox,
    ContentOcrDiagnostics,
    ContentOcrLine,
    ContentOcrRegion,
)


@dataclass(frozen=True)
class ContentOcrFileInput:
    """Borrowed exact page; the caller holds its workspace until scan drains.

    Blocking reads use the App's bounded worker owner. Providers must neither
    delete this file nor retain it beyond scan_image's actual completion.
    """

    path: Path
    work: StorageWork


@dataclass(frozen=True)
class ContentOcrProviderResult:
    image_width: int
    image_height: int
    regions: list[ContentOcrRegion]
    engine_signature: str
    latency_ms: int | None = None
    preprocessing_applied: list[str] = field(default_factory=list)
    transform_history: list[str] = field(default_factory=lambda: ["none"])
    diagnostics: ContentOcrDiagnostics = field(default_factory=ContentOcrDiagnostics)

    @property
    def status(self) -> str:
        return "ready" if self.regions else "no_text"


class FakeContentOcrProvider:
    async def scan_image(
        self,
        image_bytes: bytes | ContentOcrFileInput,
        media_type: str,
        *,
        language_hint: str | None = None,
        mode: str = "ocr",
    ) -> ContentOcrProviderResult:
        _ = (image_bytes, media_type, language_hint, mode)
        line = ContentOcrLine(
            id="r0l0",
            text="Hello from OCR.",
            reading_order=0,
            bbox=ContentOcrBBox(x=120, y=160, width=360, height=90),
            confidence=0.95,
            geometry_quality="provider",
            geometry_source="line_detector",
        )
        region = ContentOcrRegion(
            id="r0",
            text=line.text,
            reading_order=0,
            bbox=line.bbox,
            polygon=[[120, 160], [480, 160], [480, 250], [120, 250]],
            confidence=0.95,
            detection_confidence=0.96,
            recognition_confidence=0.94,
            geometry_quality="provider",
            geometry_source="line_detector",
            provider_granularity="line",
            interaction_granularity="region_token_chooser",
            lines=[line],
        )
        return ContentOcrProviderResult(
            image_width=1200,
            image_height=1800,
            regions=[region],
            engine_signature="fake-content-ocr:v1",
            latency_ms=0,
        )


class DisabledContentOcrProvider:
    async def scan_image(self, *_args, **_kwargs) -> ContentOcrProviderResult:
        from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable

        raise ContentOcrUnavailable(
            "Content OCR is disabled. Set CONTENT_OCR_PROVIDER=local or official_api to enable it."
        )
