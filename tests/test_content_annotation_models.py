import pytest
from pydantic import ValidationError

from app.models.content.content_annotation_schemas import (
    ContentAnnotationCreateRequest,
)


REVISION = "sha256:" + "a" * 64


def _native_payload() -> dict:
    return {
        "source_type": "pdf",
        "source_id": "pdf:book-1:0",
        "annotation_type": "highlight",
        "document_revision": REVISION,
        "page_index": 0,
        "text": "selected phrase",
        "rects": [{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
        "color": "yellow",
        "coordinate_space": "pdf_user_space_v1",
        "page_box": "cropBox",
        "page_x": 10,
        "page_y": 20,
        "page_width": 200,
        "page_height": 400,
        "page_user_unit": 2,
        "page_rotation": 90,
        "pdf_quad_points": [
            {
                "x1": 20,
                "y1": 360,
                "x2": 70,
                "y2": 360,
                "x3": 20,
                "y3": 280,
                "x4": 70,
                "y4": 280,
            }
        ],
        "selector": {
            "kind": "pdf-text-range",
            "exact": "selected phrase",
            "page_text_hash": "fnv1a32-utf16:12345678",
            "start_offset": 4,
            "end_offset": 19,
        },
    }


def test_pdf_annotation_accepts_offset_crop_box_and_user_unit_metadata():
    request = ContentAnnotationCreateRequest.model_validate(_native_payload())

    assert request.page_x == 10
    assert request.page_y == 20
    assert request.page_user_unit == 2
    assert request.selector is not None
    assert request.selector.start_offset == 4


def test_pdf_annotation_rejects_quad_outside_crop_box():
    payload = _native_payload()
    payload["pdf_quad_points"][0]["x1"] = -100

    with pytest.raises(ValidationError, match="outside the page box"):
        ContentAnnotationCreateRequest.model_validate(payload)


def test_pdf_annotation_rejects_degenerate_quad():
    payload = _native_payload()
    payload["pdf_quad_points"][0] = {
        "x1": 20,
        "y1": 30,
        "x2": 30,
        "y2": 30,
        "x3": 40,
        "y3": 30,
        "x4": 50,
        "y4": 30,
    }

    with pytest.raises(ValidationError, match="area"):
        ContentAnnotationCreateRequest.model_validate(payload)


def test_pdf_annotation_rejects_partial_selector_offsets():
    payload = _native_payload()
    del payload["selector"]["end_offset"]

    with pytest.raises(ValidationError, match="provided together"):
        ContentAnnotationCreateRequest.model_validate(payload)


def test_pdf_annotation_rejects_normalized_rect_outside_page():
    payload = _native_payload()
    payload["rects"] = [{"left": 0.9, "top": 0.2, "width": 0.2, "height": 0.1}]

    with pytest.raises(ValidationError, match="within the page"):
        ContentAnnotationCreateRequest.model_validate(payload)
