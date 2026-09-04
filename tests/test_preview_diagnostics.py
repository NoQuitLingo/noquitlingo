from datetime import datetime, timedelta, timezone
import os
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.config import Settings
from app.models.core.preview_diagnostics_schemas import PreviewDiagnosticUpload
from app.services.core.preview_diagnostics_service import PreviewDiagnosticsStore


def _snapshot(
    *,
    sequence: int = 1,
    session_id=None,
    captured_at=None,
    module: str = "reading",
):
    now = captured_at or datetime.now(timezone.utc)
    return PreviewDiagnosticUpload.model_validate(
        {
            "schema_version": 1,
            "session_id": str(session_id or uuid4()),
            "upload_sequence": sequence,
            "module": module,
            "started_at": now.isoformat(),
            "captured_at": now.isoformat(),
            "subject_hash": f"sha256:{'a' * 64}",
            "subject_type": "epub" if module == "reading" else "contextual_lookup",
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
    payload["article_text"] = "private sentence"
    with pytest.raises(ValidationError):
        PreviewDiagnosticUpload.model_validate(payload)

    payload = _snapshot().model_dump(mode="json")
    payload["events"][0]["dimensions"]["term"] = "private word"
    with pytest.raises(ValidationError):
        PreviewDiagnosticUpload.model_validate(payload)

    payload = _snapshot().model_dump(mode="json")
    payload["events"][0]["dimensions"]["path"] = "/api/future/private-word"
    with pytest.raises(ValidationError):
        PreviewDiagnosticUpload.model_validate(payload)

    payload = _snapshot().model_dump(mode="json")
    payload["events"][0]["dimensions"]["path"] = "/api/content/bundle?source_id=private"
    with pytest.raises(ValidationError):
        PreviewDiagnosticUpload.model_validate(payload)


def test_preview_diagnostics_flag_accepts_existing_reading_alias(monkeypatch):
    monkeypatch.delenv("PREVIEW_DIAGNOSTICS_ENABLED", raising=False)
    monkeypatch.setenv("READING_PREVIEW_DIAGNOSTICS_ENABLED", "true")

    configured = Settings(_env_file=None)

    assert configured.PREVIEW_DIAGNOSTICS_ENABLED is True


def test_preview_diagnostic_store_keeps_newest_upload_and_scopes_users(tmp_path):
    store = PreviewDiagnosticsStore(tmp_path)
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


def test_preview_diagnostic_store_filters_modules(tmp_path):
    store = PreviewDiagnosticsStore(tmp_path)
    store.save(user_id=7, snapshot=_snapshot(module="reading"))
    store.save(user_id=7, snapshot=_snapshot(module="voice_dictation"))

    sessions = store.list(user_id=7, module="voice_dictation", limit=10)

    assert [item.module for item in sessions] == ["voice_dictation"]


def test_preview_diagnostic_store_rejects_older_equal_sequence_snapshot(tmp_path):
    store = PreviewDiagnosticsStore(tmp_path)
    session_id = uuid4()
    newest_at = datetime.now(timezone.utc)

    store.save(
        user_id=7,
        snapshot=_snapshot(
            sequence=3,
            session_id=session_id,
            captured_at=newest_at,
        ),
    )
    retained = store.save(
        user_id=7,
        snapshot=_snapshot(
            sequence=3,
            session_id=session_id,
            captured_at=newest_at - timedelta(seconds=1),
        ),
    )

    assert retained.captured_at == newest_at


def test_preview_diagnostic_store_prunes_expired_sessions_on_read(tmp_path):
    store = PreviewDiagnosticsStore(tmp_path)
    session_id = uuid4()
    store.save(user_id=7, snapshot=_snapshot(session_id=session_id))
    stored_path = tmp_path / "7" / f"{session_id}.json"
    expired_at = (datetime.now(timezone.utc) - timedelta(days=15)).timestamp()
    os.utime(stored_path, (expired_at, expired_at))

    assert store.list(user_id=7, limit=10) == []
    assert not stored_path.exists()
