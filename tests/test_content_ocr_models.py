from datetime import datetime, timezone

import pytest
from pydantic import ValidationError

from app.models.content.content_schemas import (
    ContentOcrBBox,
    ContentOcrDiagnostics,
    ContentOcrJobCreateRequest,
    ContentOcrJobResponse,
    ContentOcrLine,
    ContentOcrRegion,
    ContentOcrResponse,
    ContentOcrResult,
    ContentOcrScanRequest,
    ContentOcrTarget,
    ContentOcrTriggerPolicy,
)


def _ready_result() -> ContentOcrResult:
    return ContentOcrResult(
        source_type="comic",
        source_id="comic:demo:0",
        target=ContentOcrTarget(kind="page", id="0", index=0, label="Page 1"),
        image_width=1200,
        image_height=1800,
        engine_signature="sha256:engine",
        normalization_signature="sha256:normalizer",
        generated_at=datetime(2026, 6, 7, tzinfo=timezone.utc),
        trigger_policy=ContentOcrTriggerPolicy(
            default="manual_current_target",
            allowed=["manual_current_target"],
            phase2_allowed=["manual_item_batch"],
        ),
        diagnostics=ContentOcrDiagnostics(
            latency_ms=120,
            dropped_invalid_region_count=0,
            truncated=False,
        ),
        regions=[
            ContentOcrRegion(
                id="r0",
                text="Hello world.",
                reading_order=0,
                bbox=ContentOcrBBox(x=10, y=20, width=300, height=80),
                polygon=[[10, 20], [310, 20], [310, 100], [10, 100]],
                confidence=0.91,
                detection_confidence=0.92,
                recognition_confidence=0.9,
                geometry_quality="provider",
                geometry_source="line_detector",
                provider_granularity="line",
                interaction_granularity="region_token_chooser",
                lines=[
                    ContentOcrLine(
                        id="r0l0",
                        text="Hello world.",
                        reading_order=0,
                        bbox=ContentOcrBBox(x=10, y=20, width=300, height=80),
                        confidence=0.91,
                        geometry_quality="provider",
                        geometry_source="line_detector",
                    )
                ],
            )
        ],
    )


def test_content_ocr_ready_response_serializes_app_owned_schema():
    response = ContentOcrResponse(
        status="ready",
        source_id="comic:demo:0",
        target=ContentOcrTarget(kind="page", id="0", index=0),
        result=_ready_result(),
    )

    data = response.model_dump(mode="json")

    assert data["status"] == "ready"
    assert data["result"]["schema_version"] == "content-ocr-v1"
    assert data["result"]["coordinate_space"] == "original_image_pixels"
    assert data["result"]["coordinate_origin"] == "top_left"
    assert data["result"]["coordinate_unit"] == "pixel"
    assert data["result"]["regions"][0]["bbox"] == {
        "x": 10.0,
        "y": 20.0,
        "width": 300.0,
        "height": 80.0,
    }
    assert data["result"]["regions"][0]["lines"][0]["text"] == "Hello world."


def test_content_ocr_ready_response_requires_result():
    with pytest.raises(ValidationError):
        ContentOcrResponse(
            status="ready",
            source_id="comic:demo:0",
            target=ContentOcrTarget(kind="page", id="0"),
        )


def test_content_ocr_untrusted_geometry_can_be_text_only():
    result = _ready_result().model_copy(
        update={
            "presentation_profile": "token_chooser_only",
            "coordinate_space": "unknown",
            "coordinate_unit": "unknown",
            "geometry_backprojected": False,
            "regions": [],
        }
    )

    response = ContentOcrResponse(
        status="ready",
        source_id="comic:demo:0",
        target=ContentOcrTarget(kind="page", id="0"),
        result=result,
    )

    data = response.model_dump(mode="json")
    assert data["result"]["presentation_profile"] == "token_chooser_only"
    assert data["result"]["geometry_backprojected"] is False


def test_content_ocr_scan_request_accepts_current_page_trigger_only_by_default():
    request = ContentOcrScanRequest(
        source_id="comic:demo:0",
        target=ContentOcrTarget(kind="page", id="0"),
    )

    assert request.trigger == "manual_current_target"
    assert request.force is False


def test_content_ocr_scan_request_accepts_force_manual_rescan():
    request = ContentOcrScanRequest(
        source_id="comic:demo:0",
        target=ContentOcrTarget(kind="page", id="0"),
        force=True,
    )

    assert request.force is True


def test_content_ocr_bbox_rejects_non_positive_dimensions():
    with pytest.raises(ValidationError):
        ContentOcrBBox(x=0, y=0, width=0, height=10)


def test_content_ocr_job_create_request_accepts_item_batch():
    request = ContentOcrJobCreateRequest(
        source_id="comic:book-one:0",
        scope="item",
        trigger="manual_item_batch",
    )

    assert request.source_id == "comic:book-one:0"
    assert request.scope == "item"
    assert request.trigger == "manual_item_batch"
    assert request.force is False


def test_content_ocr_job_create_request_accepts_force_rescan():
    request = ContentOcrJobCreateRequest(
        source_id="comic:book-one:0",
        scope="item",
        trigger="manual_item_batch",
        force=True,
    )

    assert request.force is True


def test_content_ocr_job_response_reports_progress_percent():
    response = ContentOcrJobResponse(
        job_id=7,
        source_id="comic:book-one:0",
        source_type="comic",
        scope="item",
        trigger="manual_item_batch",
        status="processing",
        total_targets=10,
        processed_targets=4,
        ready_targets=3,
        no_text_targets=1,
        failed_targets=0,
    )

    assert response.progress_percent == 40.0


def test_content_ocr_job_model_table_name():
    from app.models.orm import ContentOcrJob

    assert ContentOcrJob.__tablename__ == "content_ocr_jobs"


def test_content_ocr_result_model_table_name():
    from app.models.orm import ContentOcrResultRecord

    assert ContentOcrResultRecord.__tablename__ == "content_ocr_results"


def test_content_ocr_result_model_has_generic_lookup_columns():
    from app.models.orm import ContentOcrResultRecord

    columns = ContentOcrResultRecord.__table__.columns
    assert "user_id" in columns
    assert "source_type" in columns
    assert "source_id" in columns
    assert "target_kind" in columns
    assert "target_id" in columns
    assert "target_index" in columns
    assert "result_json" in columns


def test_content_ocr_job_model_has_force_rescan_column():
    from app.models.orm import ContentOcrJob

    assert "force_rescan" in ContentOcrJob.__table__.columns
