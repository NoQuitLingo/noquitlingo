from datetime import datetime, timezone
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.models.core.reading_preview_diagnostics_schemas import (
    ReadingPreviewDiagnosticUpload,
)
from app.services.core.reading_preview_diagnostics_service import (
    ReadingPreviewDiagnosticsStore,
)


def _snapshot(*, sequence: int = 1, session_id=None):
    now = datetime.now(timezone.utc)
    return ReadingPreviewDiagnosticUpload.model_validate(
        {
            "schema_version": 1,
            "session_id": str(session_id or uuid4()),
            "upload_sequence": sequence,
            "started_at": now.isoformat(),
            "captured_at": now.isoformat(),
            "source_hash": f"sha256:{'a' * 64}",
            "source_type": "epub",
            "app": {
                "channel": "preview",
                "version": "1.0.0",
                "build": "42",
            },
            "device": {
                "platform": "android",
                "os_version": "16",
                "model": "Pixel",
            },
            "viewport": {
                "width": 412,
                "height": 915,
                "pixel_ratio": 2.625,
                "font_scale": 1,
            },
            "events": [
                {
                    "sequence": 0,
                    "at_ms": 10,
                    "name": "api.request",
                    "dimensions": {
                        "method": "GET",
                        "path": "/api/content/bundle",
                        "status_group": "2xx",
                    },
                    "measurements": {"status_code": 200, "response_bytes": 12},
                }
            ],
        }
    )


def test_preview_diagnostic_schema_rejects_content_and_query_dimensions():
    payload = _snapshot().model_dump(mode="json")
    payload["events"][0]["dimensions"]["term"] = "private word"
    with pytest.raises(ValidationError):
        ReadingPreviewDiagnosticUpload.model_validate(payload)

    payload = _snapshot().model_dump(mode="json")
    payload["events"][0]["dimensions"]["path"] = "/api/content/bundle?source_id=private"
    with pytest.raises(ValidationError):
        ReadingPreviewDiagnosticUpload.model_validate(payload)


def test_preview_diagnostic_store_keeps_newest_upload_and_scopes_users(tmp_path):
    store = ReadingPreviewDiagnosticsStore(tmp_path)
    session_id = uuid4()

    newest = store.save(
        user_id=7, snapshot=_snapshot(sequence=2, session_id=session_id)
    )
    stale = store.save(user_id=7, snapshot=_snapshot(sequence=1, session_id=session_id))
    store.save(user_id=8, snapshot=_snapshot())

    assert newest.upload_sequence == 2
    assert stale.upload_sequence == 2
    assert [item.user_id for item in store.list(user_id=7, limit=10)] == [7]
    assert {item.user_id for item in store.list(user_id=None, limit=10)} == {7, 8}
    stored = store.get(user_id=7, session_id=session_id)
    assert stored is not None
    assert stored.snapshot.upload_sequence == 2
    assert store.get(user_id=8, session_id=session_id) is None
