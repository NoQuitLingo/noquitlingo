from datetime import datetime, timezone
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from app.models.content.content_annotation_schemas import (
    ContentAnnotationCreateRequest,
    ContentAnnotationLocalCreate,
    ContentAnnotationResponse,
    LocalAnnotationDelete,
    LocalAnnotationReplayRequest,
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


def _local_create_payload():
    return {
        "version": 1,
        "operation_id": str(uuid4()),
        "command": {
            "action": "create",
            "client_id": str(uuid4()),
            "value": _native_payload(),
        },
    }


def test_local_annotation_v1_uses_uuid_operation_and_client_identity():
    payload = _local_create_payload()
    request = LocalAnnotationReplayRequest.model_validate(payload)
    assert request.version == 1
    assert request.operation_id == UUID(payload["operation_id"])
    assert request.command.client_id == UUID(payload["command"]["client_id"])
    assert (
        request.model_dump(mode="json")["command"]["value"]["document_revision"]
        == REVISION
    )


@pytest.mark.parametrize("version", [0, 2, "1", None])
def test_local_annotation_rejects_unknown_or_untyped_version(version):
    payload = _local_create_payload()
    payload["version"] = version
    with pytest.raises(ValidationError):
        LocalAnnotationReplayRequest.model_validate(payload)


@pytest.mark.parametrize("field", ["version", "operation_id", "command"])
def test_local_annotation_requires_complete_envelope(field):
    payload = _local_create_payload()
    del payload[field]
    with pytest.raises(ValidationError):
        LocalAnnotationReplayRequest.model_validate(payload)


@pytest.mark.parametrize("target", ["operation_id", "client_id"])
@pytest.mark.parametrize("invalid", ["annotation:legacy", "", 12, None])
def test_local_annotation_rejects_non_uuid_identity(target, invalid):
    payload = _local_create_payload()
    if target == "operation_id":
        payload[target] = invalid
    else:
        payload["command"][target] = invalid
    with pytest.raises(ValidationError):
        LocalAnnotationReplayRequest.model_validate(payload)


@pytest.mark.parametrize("layer", ["envelope", "command", "value"])
def test_local_annotation_forbids_unowned_fields(layer):
    payload = _local_create_payload()
    target = {
        "envelope": payload,
        "command": payload["command"],
        "value": payload["command"]["value"],
    }[layer]
    target["user_id"] = "foreign"
    with pytest.raises(ValidationError, match="Extra inputs"):
        LocalAnnotationReplayRequest.model_validate(payload)


@pytest.mark.parametrize(
    ("field", "invalid"),
    [
        ("source_type", "epub"),
        ("source_id", ""),
        ("source_id", "x" * 1025),
        ("annotation_type", "note"),
        ("document_revision", None),
        ("document_revision", "sha256:" + "A" * 64),
        ("document_revision", "sha256:" + "a" * 63),
        ("document_revision", "a" * 64),
        ("page_index", -1),
        ("text", ""),
        ("text", "x" * 4097),
        ("rects", []),
        ("pdf_quad_points", []),
    ],
)
def test_local_annotation_create_rejects_invalid_contract_fields(field, invalid):
    payload = _native_payload()
    payload[field] = invalid
    with pytest.raises(ValidationError):
        ContentAnnotationLocalCreate.model_validate(payload)


@pytest.mark.parametrize("field", ["rects", "pdf_quad_points"])
def test_local_annotation_geometry_lists_are_bounded_at_256(field):
    payload = _native_payload()
    payload[field] = payload[field] * 256
    assert (
        len(getattr(ContentAnnotationLocalCreate.model_validate(payload), field)) == 256
    )
    payload[field].append(dict(payload[field][0]))
    with pytest.raises(ValidationError):
        ContentAnnotationLocalCreate.model_validate(payload)


@pytest.mark.parametrize("invalid", [float("inf"), float("nan"), -1, 0])
def test_local_annotation_rejects_nonfinite_or_nonpositive_page_geometry(invalid):
    payload = _native_payload()
    payload["page_width"] = invalid
    with pytest.raises(ValidationError):
        ContentAnnotationLocalCreate.model_validate(payload)


@pytest.mark.parametrize(
    "geometry", ["outside_box", "degenerate", "missing", "wrong_space"]
)
def test_local_annotation_reuses_owner_geometry_validation(geometry):
    payload = _native_payload()
    if geometry == "outside_box":
        payload["pdf_quad_points"][0]["x1"] = -100
    elif geometry == "degenerate":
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
    elif geometry == "missing":
        del payload["page_x"]
    else:
        payload["coordinate_space"] = "page_normalized_top_left_v1"
    with pytest.raises(ValidationError):
        ContentAnnotationLocalCreate.model_validate(payload)


@pytest.mark.parametrize(
    "identity",
    [
        {},
        {"annotation_id": 0},
        {"annotation_id": -1},
        {"client_id": "bad-uuid"},
        {"annotation_id": 1, "client_id": str(uuid4())},
    ],
)
def test_local_annotation_delete_requires_exactly_one_valid_identity(identity):
    with pytest.raises(ValidationError):
        LocalAnnotationDelete.model_validate(
            {
                "action": "delete",
                "source_id": "pdf:book-1:0",
                "document_revision": REVISION,
                **identity,
            }
        )


@pytest.mark.parametrize(
    "identity", [{"annotation_id": 42}, {"client_id": str(uuid4())}]
)
def test_local_annotation_delete_accepts_numeric_or_client_uuid(identity):
    command = LocalAnnotationDelete.model_validate(
        {
            "action": "delete",
            "source_id": "pdf:book-1:0",
            "document_revision": REVISION,
            **identity,
        }
    )
    assert (command.annotation_id is None) != (command.client_id is None)


@pytest.mark.parametrize("field", ["client_id", "deleted_at", "id"])
def test_local_annotation_create_cannot_set_server_state(field):
    payload = _native_payload()
    payload[field] = str(uuid4())
    with pytest.raises(ValidationError, match="Extra inputs"):
        ContentAnnotationLocalCreate.model_validate(payload)


def test_annotation_response_preserves_legacy_numeric_id_and_nullable_local_fields():
    instant = datetime(2026, 8, 1, tzinfo=timezone.utc)
    payload = {
        **_native_payload(),
        "id": 42,
        "user_id": "u1",
        "created_at": instant,
        "updated_at": instant,
    }
    legacy = ContentAnnotationResponse.model_validate(payload)
    assert legacy.id == 42
    assert legacy.client_id is None and legacy.deleted_at is None
    client_id = uuid4()
    deleted = ContentAnnotationResponse.model_validate(
        {
            **payload,
            "client_id": str(client_id),
            "deleted_at": instant,
        }
    )
    assert deleted.id == legacy.id
    assert deleted.client_id == client_id
    assert deleted.deleted_at == instant
    assert deleted.model_dump(mode="json")["client_id"] == str(client_id)
    assert deleted.pdf_quad_points == legacy.pdf_quad_points
