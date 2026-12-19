import asyncio
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from types import SimpleNamespace
from sqlalchemy import select

from app.api.routers.content_interfaces import podcast_transcription_routes as router
from app.api.routers.core.client_capabilities import router as capabilities_router
from app.api.security.auth_deps import AuthenticatedPrincipal, get_current_user
from app.config import Settings
from app.models.core.local_sync_orm import DesktopLocalMutation
from app.services import desktop_local_mutation_service
from app.services.core import client_capabilities
from app.services.core.observability import ApplicationError


@pytest.mark.asyncio
async def test_save_transcription_result_returns_completed(monkeypatch):
    saved = {}

    async def fake_save_episode_transcription_result(
        *, db, episode_id, full_text, segments
    ):
        saved["db"] = db
        saved["episode_id"] = episode_id
        saved["full_text"] = full_text
        saved["segments"] = segments

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "save_episode_transcription_result",
        fake_save_episode_transcription_result,
    )

    db = object()
    payload = router.SaveTranscriptionResultRequest(
        full_text="hello world",
        segments=[{"start": 0.0, "end": 1.5, "text": "Hello world"}],
    )

    response = await router.save_transcription_result(
        42,
        req=payload,
        user_id="u1",
        db=db,
    )

    assert saved == {
        "db": db,
        "episode_id": 42,
        "full_text": "hello world",
        "segments": [{"start": 0.0, "end": 1.5, "text": "Hello world"}],
    }
    assert response.status == "completed"
    assert response.message == "Transcript saved."


@pytest.mark.asyncio
async def test_save_transcription_job_result_binds_completion_to_job(monkeypatch):
    saved = {}

    async def fake_save_transcription_job_result(
        *, db, user_id, job_id, full_text, segments
    ):
        saved.update(
            {
                "db": db,
                "user_id": user_id,
                "job_id": job_id,
                "full_text": full_text,
                "segments": segments,
            }
        )
        return SimpleNamespace(id=job_id, status="completed", episode_id=42)

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "save_transcription_job_result",
        fake_save_transcription_job_result,
        raising=False,
    )

    db = object()
    payload = router.SaveTranscriptionResultRequest(
        full_text="hello world",
        segments=[{"start": 0.0, "end": 1.5, "text": "Hello world"}],
    )

    response = await router.save_transcription_job_result(
        "job-1",
        req=payload,
        user_id="u1",
        db=db,
    )

    assert saved == {
        "db": db,
        "user_id": "u1",
        "job_id": "job-1",
        "full_text": "hello world",
        "segments": [{"start": 0.0, "end": 1.5, "text": "Hello world"}],
    }
    assert response.status == "completed"
    assert response.message == "Transcript saved."


@pytest.mark.asyncio
async def test_fail_desktop_local_transcription_job_binds_failure_to_job(monkeypatch):
    failed = {}

    async def fake_fail_desktop_local_transcription_job(
        *, db, user_id, job_id, error_code, error_message
    ):
        failed.update(
            {
                "db": db,
                "user_id": user_id,
                "job_id": job_id,
                "error_code": error_code,
                "error_message": error_message,
            }
        )
        return SimpleNamespace(id=job_id, status="failed")

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "fail_desktop_local_transcription_job",
        fake_fail_desktop_local_transcription_job,
    )

    db = object()
    response = await router.fail_desktop_local_transcription_job(
        "job-1",
        req=router.FailTranscriptionJobRequest(
            error_code="ffmpeg_required_for_audio_recovery",
            error_message="Install FFmpeg and retry transcription.",
        ),
        user_id="u1",
        db=db,
    )

    assert failed == {
        "db": db,
        "user_id": "u1",
        "job_id": "job-1",
        "error_code": "ffmpeg_required_for_audio_recovery",
        "error_message": "Install FFmpeg and retry transcription.",
    }
    assert response.status == "failed"
    assert response.message == "Transcription marked as failed."


@pytest.mark.asyncio
async def test_save_transcription_job_result_records_metadata_only_outbox(
    db_session,
    monkeypatch,
):
    async def fake_save_transcription_job_result(
        *, db, user_id, job_id, full_text, segments
    ):
        _ = (db, user_id, full_text, segments)
        return SimpleNamespace(id=job_id, status="completed", episode_id=42)

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "save_transcription_job_result",
        fake_save_transcription_job_result,
        raising=False,
    )
    monkeypatch.setattr(
        desktop_local_mutation_service.settings,
        "LUMORALINGO_LOCAL_DATABASE_PATH",
        "local-test.sqlite",
    )

    response = await router.save_transcription_job_result(
        "job-42",
        req=router.SaveTranscriptionResultRequest(
            full_text="hello local",
            segments=[{"start": 0.0, "end": 1.5, "text": "Hello local"}],
        ),
        user_id="u1",
        db=db_session,
    )

    assert response.status == "completed"
    result = await db_session.execute(select(DesktopLocalMutation))
    rows = result.scalars().all()
    assert len(rows) == 1
    row = rows[0]
    assert row.mutation_class == "metadata_only_resource"
    assert row.domain == "podcast_transcription"
    assert row.entity_type == "episode_transcript"
    assert row.entity_id == "42"
    assert row.operation == "save_result"
    assert row.payload_json["episode_id"] == 42
    assert row.payload_json["job_id"] == "job-42"
    assert row.payload_json["segment_count"] == 1
    assert row.payload_json["transcript_bytes"] == len(b"hello local")
    assert row.payload_json["body_upload_policy"] == "never_by_default"
    assert "hello local" not in str(row.payload_json)


@pytest.mark.asyncio
async def test_save_transcription_result_records_metadata_only_outbox(
    db_session,
    monkeypatch,
):
    async def fake_save_episode_transcription_result(
        *, db, episode_id, full_text, segments
    ):
        _ = (db, episode_id, full_text, segments)

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "save_episode_transcription_result",
        fake_save_episode_transcription_result,
    )
    monkeypatch.setattr(
        desktop_local_mutation_service.settings,
        "LUMORALINGO_LOCAL_DATABASE_PATH",
        "local-test.sqlite",
    )

    response = await router.save_transcription_result(
        42,
        req=router.SaveTranscriptionResultRequest(
            full_text="hello world",
            segments=[{"start": 0.0, "end": 1.5, "text": "Hello world"}],
        ),
        user_id="u1",
        db=db_session,
    )

    assert response.status == "completed"
    result = await db_session.execute(select(DesktopLocalMutation))
    rows = result.scalars().all()
    assert len(rows) == 1
    row = rows[0]
    assert row.mutation_class == "metadata_only_resource"
    assert row.domain == "podcast_transcription"
    assert row.entity_type == "episode_transcript"
    assert row.entity_id == "42"
    assert row.operation == "save_result"
    assert row.payload_json["segment_count"] == 1
    assert row.payload_json["transcript_bytes"] == len(b"hello world")
    assert row.payload_json["body_upload_policy"] == "never_by_default"
    assert "hello world" not in str(row.payload_json)


@pytest.mark.asyncio
async def test_save_transcription_result_maps_missing_episode(monkeypatch):
    async def fake_save_episode_transcription_result(
        *, db, episode_id, full_text, segments
    ):
        _ = (db, episode_id, full_text, segments)
        raise router.podcast_transcription_service.EpisodeNotFoundError(
            "Episode not found"
        )

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "save_episode_transcription_result",
        fake_save_episode_transcription_result,
    )

    with pytest.raises(HTTPException) as exc:
        await router.save_transcription_result(
            9,
            req=router.SaveTranscriptionResultRequest(full_text="", segments=[]),
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 404
    assert exc.value.detail == "Episode not found"


def _transcription_offer():
    app = FastAPI()
    app.include_router(capabilities_router)
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedPrincipal(
        user_id=42, is_verified=True
    )
    with TestClient(app) as client:
        response = client.get("/api/client-capabilities")
    assert response.status_code == 200
    return response.json()["features"]["podcast_transcription"]


@pytest.mark.parametrize("usage_policy", ["self_hosted", "on"])
def test_default_publisher_capability_is_independent_of_usage_policy(
    monkeypatch, usage_policy
):
    monkeypatch.delenv("PODCAST_MOBILE_TRANSCRIPTION_INPUT", raising=False)
    monkeypatch.setattr(
        client_capabilities,
        "settings",
        Settings(
            _env_file=None,
            USAGE_ENFORCEMENT=usage_policy,
            USAGE_PAID_PROVIDER_CALLS_ENABLED=False,
            PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR="desktop_local",
            TRANSCRIPTION_REMOTE_PROVIDER="aliyun_official",
            TRANSCRIPTION_REMOTE_MODEL="fun-asr",
            TRANSCRIPTION_REMOTE_API_KEY="synthetic",
            TRANSCRIPTION_STAGING_PUBLIC_BASE_URL="",
        ),
    )

    assert _transcription_offer() == {
        "state": "available",
        "mobile_input": "publisher_url",
        "desktop_executor": "desktop_local",
    }


def test_unsupported_publisher_policy_never_advertises_upload(monkeypatch):
    monkeypatch.setattr(
        client_capabilities,
        "settings",
        Settings(
            _env_file=None,
            PODCAST_MOBILE_TRANSCRIPTION_INPUT="publisher_url",
            PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR="desktop_local",
            TRANSCRIPTION_REMOTE_PROVIDER="aliyun_official",
            TRANSCRIPTION_REMOTE_MODEL="other",
            TRANSCRIPTION_REMOTE_API_KEY="synthetic",
            TRANSCRIPTION_STAGING_PUBLIC_BASE_URL="https://app.example.com",
        ),
    )

    assert _transcription_offer() == {
        "state": "available",
        "mobile_input": "unavailable",
        "desktop_executor": "desktop_local",
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mobile_input,desktop_executor",
    [("publisher_url", "desktop_local"), ("disabled", "server")],
)
async def test_start_self_hosted_publisher_job_without_staging(
    monkeypatch, mobile_input, desktop_executor
):
    monkeypatch.setattr(router.settings, "USAGE_ENFORCEMENT", "self_hosted")
    monkeypatch.setattr(
        router.settings, "PODCAST_MOBILE_TRANSCRIPTION_INPUT", mobile_input
    )
    monkeypatch.setattr(
        router.settings,
        "PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR",
        desktop_executor,
    )
    monkeypatch.setattr(
        router.settings, "TRANSCRIPTION_REMOTE_PROVIDER", "aliyun_official"
    )
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_MODEL", "fun-asr")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_API_KEY", "synthetic")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_STAGING_PUBLIC_BASE_URL", "")
    service = router.podcast_transcription_service
    monkeypatch.setattr(service, "ensure_episode_transcription_access", AsyncMock())
    queue = AsyncMock(return_value="pending")
    monkeypatch.setattr(service, "queue_episode_transcription", queue)
    monkeypatch.setattr(
        service,
        "list_latest_transcription_jobs",
        AsyncMock(return_value=[SimpleNamespace(id="job")]),
    )

    response = await router.start_transcription_job(
        42,
        req=router.StartTranscriptionRequest(executor="publisher_url"),
        user_id="u1",
        db=object(),
    )

    assert response.status == "pending" and response.job_id == "job"
    queued = queue.await_args.kwargs
    assert queued["publisher_audio"] and queued["trigger"] == "publisher_url"
    assert "audio_url_override" not in queued and "local_file_path" not in queued


@pytest.mark.asyncio
async def test_publisher_policy_rejects_mobile_multipart_before_staging(monkeypatch):
    monkeypatch.setattr(
        router.settings, "PODCAST_MOBILE_TRANSCRIPTION_INPUT", "publisher_url"
    )
    monkeypatch.setattr(
        router.settings, "TRANSCRIPTION_REMOTE_PROVIDER", "aliyun_official"
    )

    with pytest.raises(HTTPException, match="audio uploads are disabled") as exc:
        await router.start_mobile_transcription_job(
            42, request=object(), file=object(), force=False, user_id="u1", db=object()
        )

    assert exc.value.status_code == 503


@pytest.mark.asyncio
async def test_start_transcription_job_queues_with_server_config(monkeypatch):
    queued = {}
    checked = {}

    async def fake_ensure_episode_transcription_access(*, db, user_id, episode_id):
        checked.update({"db": db, "user_id": user_id, "episode_id": episode_id})

    async def fake_queue_episode_transcription(
        *,
        db,
        episode_id,
        force,
        remote_url,
        api_key,
        remote_provider,
        remote_model,
        user_id,
        trigger,
        provider,
        publisher_audio,
    ):
        queued.update(
            {
                "db": db,
                "episode_id": episode_id,
                "force": force,
                "remote_url": remote_url,
                "api_key": api_key,
                "remote_provider": remote_provider,
                "remote_model": remote_model,
                "user_id": user_id,
                "trigger": trigger,
                "provider": provider,
                "publisher_audio": publisher_audio,
            }
        )
        return "pending"

    async def fake_get_current_transcription_job(*, db, user_id, episode_id):
        _ = (db, user_id, episode_id)
        return SimpleNamespace(id="job-1")

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "get_current_transcription_job",
        fake_get_current_transcription_job,
    )
    monkeypatch.setattr(
        router.settings,
        "TRANSCRIPTION_REMOTE_URL",
        "https://gpu-worker.example.com/api/transcribe",
    )
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_API_KEY", "worker-key")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_PROVIDER", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_MODEL", "")

    db = object()
    response = await router.start_transcription_job(
        42,
        req=router.StartTranscriptionRequest(force=True),
        user_id="u1",
        db=db,
    )

    assert checked == {"db": db, "user_id": "u1", "episode_id": 42}
    assert queued == {
        "db": db,
        "episode_id": 42,
        "force": True,
        "remote_url": "https://gpu-worker.example.com/api/transcribe",
        "api_key": "worker-key",
        "remote_provider": None,
        "remote_model": None,
        "user_id": "u1",
        "trigger": "web",
        "provider": "remote",
        "publisher_audio": False,
    }
    assert response.status == "pending"
    assert response.message == "Transcription queued."
    assert response.job_id == "job-1"


@pytest.mark.asyncio
async def test_start_transcription_job_records_provider_job_outbox(
    db_session,
    monkeypatch,
):
    async def fake_ensure_episode_transcription_access(*, db, user_id, episode_id):
        _ = (db, user_id, episode_id)

    async def fake_queue_episode_transcription(**kwargs):
        _ = kwargs
        return "pending"

    async def fake_get_current_transcription_job(**kwargs):
        _ = kwargs
        return None

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "get_current_transcription_job",
        fake_get_current_transcription_job,
    )
    monkeypatch.setattr(
        desktop_local_mutation_service.settings,
        "LUMORALINGO_LOCAL_DATABASE_PATH",
        "local-test.sqlite",
    )
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_URL", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_API_KEY", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_PROVIDER", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_MODEL", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_LOCAL_ENGINE", "sensevoice")

    response = await router.start_transcription_job(
        42,
        req=router.StartTranscriptionRequest(force=False),
        user_id="u1",
        db=db_session,
    )

    assert response.status == "pending"
    result = await db_session.execute(select(DesktopLocalMutation))
    rows = result.scalars().all()
    assert len(rows) == 1
    row = rows[0]
    assert row.mutation_class == "provider_job"
    assert row.domain == "podcast_transcription"
    assert row.entity_type == "episode_transcription_job"
    assert row.entity_id == "42"
    assert row.operation == "queue"
    assert row.payload_json == {
        "episode_id": 42,
        "force": False,
        "status": "pending",
        "execution_mode": "local",
        "provider": "sensevoice",
        "uses_remote_url": False,
        "staged_audio_upload": False,
        "provider_upload_policy": "requires_configured_provider",
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "user_id,executor",
    [
        ("u1", "desktop_local"),
        ("local:owner", "publisher_url"),
        ("local:owner", "server"),
    ],
)
async def test_rejects_unoffered_transcription_executor(monkeypatch, user_id, executor):
    monkeypatch.setattr(
        router.settings, "PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR", "server"
    )
    monkeypatch.setattr(
        router.settings, "TRANSCRIPTION_REMOTE_PROVIDER", "aliyun_official"
    )
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_MODEL", "fun-asr")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_API_KEY", "synthetic")
    service = router.podcast_transcription_service
    monkeypatch.setattr(service, "ensure_episode_transcription_access", AsyncMock())
    start = AsyncMock(side_effect=AssertionError("unoffered job started"))
    monkeypatch.setattr(service, "create_or_reuse_transcription_job", start)
    monkeypatch.setattr(service, "queue_episode_transcription", start)

    with pytest.raises(ApplicationError) as exc:
        await router.start_transcription_job(
            42,
            req=router.StartTranscriptionRequest(executor=executor),
            user_id=user_id,
            db=object(),
        )

    assert exc.value.status_code == 503 and exc.value.code == "feature.unavailable"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "user_id,connected_executor", [("u1", "desktop_local"), ("local:owner", "server")]
)
async def test_start_transcription_job_registers_desktop_local_without_server_queue(
    monkeypatch, user_id, connected_executor
):
    monkeypatch.setattr(
        router.settings,
        "PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR",
        connected_executor,
    )
    created = {}

    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs

    async def fake_create_or_reuse_transcription_job(**kwargs):
        created.update(kwargs)
        return SimpleNamespace(id="job-local", status="queued")

    async def fake_queue_episode_transcription(**kwargs):
        _ = kwargs
        raise AssertionError("desktop local registration must not start server ASR")

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "create_or_reuse_transcription_job",
        fake_create_or_reuse_transcription_job,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_URL", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_PROVIDER", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_LOCAL_ENGINE", "sensevoice")

    response = await router.start_transcription_job(
        42,
        req=router.StartTranscriptionRequest(force=True, executor="desktop_local"),
        user_id=user_id,
        db=object(),
    )

    assert created["user_id"] == user_id
    assert created["episode_id"] == 42
    assert created["force"] is True
    assert created["trigger"] == "desktop_local"
    assert response.status == "pending"
    assert response.job_id == "job-local"


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["", "aliyun_official"])
async def test_start_transcription_job_requires_configured_provider(
    monkeypatch, provider
):
    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs
        raise AssertionError("access check should not run when provider is disabled")

    async def fake_queue_episode_transcription(**kwargs):
        _ = kwargs
        raise AssertionError("queue should not run when provider is disabled")

    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_URL", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_PROVIDER", provider)
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_API_KEY", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_LOCAL_ENGINE", "disabled")
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )

    with pytest.raises(HTTPException) as exc:
        await router.start_transcription_job(
            42,
            req=router.StartTranscriptionRequest(force=False),
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 503
    assert "provider is disabled" in exc.value.detail


@pytest.mark.asyncio
async def test_start_transcription_job_returns_existing_running_status(monkeypatch):
    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs

    async def fake_queue_episode_transcription(**kwargs):
        _ = kwargs
        raise router.podcast_transcription_service.TranscriptionAlreadyRunningError(
            "processing"
        )

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )

    response = await router.start_transcription_job(
        42,
        req=router.StartTranscriptionRequest(),
        user_id="u1",
        db=object(),
    )

    assert response.status == "processing"
    assert response.message == "Transcription already processing."


@pytest.mark.asyncio
async def test_start_transcription_job_maps_overload_to_429(monkeypatch):
    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs

    async def fake_queue_episode_transcription(**kwargs):
        _ = kwargs
        raise router.podcast_transcription_service.TranscriptionCapacityExceededError(
            "Transcription capacity is full"
        )

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )

    with pytest.raises(HTTPException) as exc:
        await router.start_transcription_job(
            42,
            req=router.StartTranscriptionRequest(),
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 429
    assert "capacity" in str(exc.value.detail).lower()


@pytest.mark.asyncio
async def test_start_transcription_job_maps_missing_episode(monkeypatch):
    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs

    async def fake_queue_episode_transcription(**kwargs):
        _ = kwargs
        raise router.podcast_transcription_service.EpisodeNotFoundError(
            "Episode not found"
        )

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )

    with pytest.raises(HTTPException) as exc:
        await router.start_transcription_job(
            9,
            req=router.StartTranscriptionRequest(),
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 404
    assert exc.value.detail == "Episode not found"


@pytest.mark.asyncio
async def test_start_transcription_job_maps_access_denied(monkeypatch):
    class FakeAccessDenied(PermissionError):
        pass

    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs
        raise FakeAccessDenied("No podcast access")

    async def fake_queue_episode_transcription(**kwargs):
        raise AssertionError("queue should not be called when access is denied")

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "EpisodeAccessDeniedError",
        FakeAccessDenied,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )

    with pytest.raises(HTTPException) as exc:
        await router.start_transcription_job(
            9,
            req=router.StartTranscriptionRequest(),
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 403
    assert exc.value.detail == "Podcast episode access denied"


@pytest.fixture
def mobile_upload_policy(monkeypatch):
    monkeypatch.setattr(
        router.settings, "PODCAST_MOBILE_TRANSCRIPTION_INPUT", "mobile_upload"
    )


@pytest.mark.asyncio
@pytest.mark.usefixtures("mobile_upload_policy")
@pytest.mark.parametrize("user_id,key", [("u1", ""), ("local:owner", "synthetic")])
async def test_unavailable_mobile_upload_rejected_before_staging(
    monkeypatch, user_id, key
):
    monkeypatch.setattr(
        router.settings, "TRANSCRIPTION_REMOTE_PROVIDER", "aliyun_official"
    )
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_API_KEY", key)
    monkeypatch.setattr(
        router.settings,
        "TRANSCRIPTION_STAGING_PUBLIC_BASE_URL",
        "https://app.example.com",
    )
    service = router.podcast_transcription_service
    monkeypatch.setattr(service, "ensure_episode_transcription_access", AsyncMock())
    monkeypatch.setattr(
        service, "get_current_transcription_job", AsyncMock(return_value=None)
    )
    stage = AsyncMock(side_effect=AssertionError("unoffered upload staged"))
    monkeypatch.setattr(service, "stage_mobile_transcription_upload", stage)

    with pytest.raises(ApplicationError) as exc:
        await router.start_mobile_transcription_job(
            42,
            request=object(),
            file=object(),
            force=False,
            user_id=user_id,
            db=object(),
        )

    assert exc.value.status_code == 503 and exc.value.code == "feature.unavailable"


@pytest.mark.asyncio
@pytest.mark.usefixtures("mobile_upload_policy")
async def test_start_mobile_transcription_job_stages_upload_and_queues_staged_url(
    monkeypatch,
):
    checked = {}
    staged = {}
    queued = {}

    class FakeRequest:
        base_url = "https://app.example.com/"

    async def fake_ensure_episode_transcription_access(*, db, user_id, episode_id):
        checked.update({"db": db, "user_id": user_id, "episode_id": episode_id})

    async def fake_stage_mobile_transcription_upload(**kwargs):
        staged.update(kwargs)
        return SimpleNamespace(
            audio_url=(
                "https://app.example.com/api/podcast/"
                "transcription-artifacts/upload-token"
            ),
            file_path="/tmp/upload-token.mp3",
        )

    async def fake_queue_episode_transcription(**kwargs):
        queued.update(kwargs)
        return "pending"

    async def fake_get_current_transcription_job(**kwargs):
        _ = kwargs
        return None

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "stage_mobile_transcription_upload",
        fake_stage_mobile_transcription_upload,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "get_current_transcription_job",
        fake_get_current_transcription_job,
    )
    monkeypatch.setattr(
        router.settings,
        "TRANSCRIPTION_REMOTE_URL",
        "https://gpu-worker.example.com/api/transcribe",
    )
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_API_KEY", "worker-key")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_PROVIDER", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_MODEL", "")
    monkeypatch.setattr(
        router.settings,
        "TRANSCRIPTION_STAGING_PUBLIC_BASE_URL",
        "https://app.example.com",
    )
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES", 1234)

    db = object()
    file = object()

    response = await router.start_mobile_transcription_job(
        42,
        request=FakeRequest(),
        file=file,
        force=True,
        user_id="u1",
        db=db,
    )

    assert checked == {"db": db, "user_id": "u1", "episode_id": 42}
    assert staged["file"] is file
    assert staged["episode_id"] == 42
    assert staged["user_id"] == "u1"
    assert staged["base_url"] == "https://app.example.com"
    assert staged["max_bytes"] == 1234
    assert queued == {
        "db": db,
        "episode_id": 42,
        "force": True,
        "remote_url": "https://gpu-worker.example.com/api/transcribe",
        "api_key": "worker-key",
        "remote_provider": None,
        "remote_model": None,
        "audio_url_override": (
            "https://app.example.com/api/podcast/transcription-artifacts/upload-token"
        ),
        "cleanup_file_path": "/tmp/upload-token.mp3",
        "user_id": "u1",
        "trigger": "mobile_upload",
        "provider": "remote",
    }
    assert response.status == "pending"
    assert response.message == "Uploaded audio queued for transcription."


@pytest.mark.asyncio
@pytest.mark.usefixtures("mobile_upload_policy")
async def test_start_mobile_transcription_job_maps_invalid_upload(monkeypatch):
    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs

    async def fake_stage_mobile_transcription_upload(**kwargs):
        _ = kwargs
        raise router.podcast_transcription_service.MobileTranscriptionUploadError(
            "Unsupported audio file"
        )

    async def fake_queue_episode_transcription(**kwargs):
        raise AssertionError("queue should not be called for invalid upload")

    async def fake_get_current_transcription_job(**kwargs):
        _ = kwargs
        return None

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "stage_mobile_transcription_upload",
        fake_stage_mobile_transcription_upload,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "get_current_transcription_job",
        fake_get_current_transcription_job,
    )
    monkeypatch.setattr(
        router.settings,
        "TRANSCRIPTION_STAGING_PUBLIC_BASE_URL",
        "https://app.example.com",
    )

    with pytest.raises(HTTPException) as exc:
        await router.start_mobile_transcription_job(
            42,
            request=SimpleNamespace(base_url="https://app.example.com/"),
            file=object(),
            force=False,
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 400
    assert exc.value.detail == "Unsupported audio file"


@pytest.mark.asyncio
@pytest.mark.usefixtures("mobile_upload_policy")
async def test_start_mobile_transcription_job_requires_configured_staging_base_url(
    monkeypatch,
):
    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs

    async def fake_stage_mobile_transcription_upload(**kwargs):
        raise AssertionError("upload should not be staged without public base URL")

    async def fake_get_current_transcription_job(**kwargs):
        _ = kwargs
        return None

    monkeypatch.setattr(router.settings, "TRANSCRIPTION_STAGING_PUBLIC_BASE_URL", "")
    monkeypatch.setattr(
        router.settings,
        "TRANSCRIPTION_REMOTE_URL",
        "https://gpu-worker.example.com/api/transcribe",
    )
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_PROVIDER", "")
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "stage_mobile_transcription_upload",
        fake_stage_mobile_transcription_upload,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "get_current_transcription_job",
        fake_get_current_transcription_job,
    )

    with pytest.raises(HTTPException) as exc:
        await router.start_mobile_transcription_job(
            42,
            request=SimpleNamespace(base_url="https://spoofed.example.com/"),
            file=object(),
            force=False,
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 503
    assert exc.value.detail == "Transcription staging public base URL is not configured"


@pytest.mark.asyncio
@pytest.mark.usefixtures("mobile_upload_policy")
async def test_start_mobile_transcription_job_uses_staged_file_for_local_executor(
    monkeypatch,
):
    staged = {}
    queued = {}

    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs

    async def fake_stage_mobile_transcription_upload(**kwargs):
        staged.update(kwargs)
        return SimpleNamespace(
            audio_url=(
                "http://127.0.0.1:8000/api/podcast/transcription-artifacts/upload-token"
            ),
            file_path="/tmp/upload-token.mp3",
        )

    async def fake_queue_episode_transcription(**kwargs):
        queued.update(kwargs)
        return "pending"

    async def fake_get_current_transcription_job(**kwargs):
        _ = kwargs
        return None

    monkeypatch.setattr(router.settings, "TRANSCRIPTION_STAGING_PUBLIC_BASE_URL", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_URL", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_PROVIDER", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_API_KEY", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_MODEL", "")
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "stage_mobile_transcription_upload",
        fake_stage_mobile_transcription_upload,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "get_current_transcription_job",
        fake_get_current_transcription_job,
    )

    response = await router.start_mobile_transcription_job(
        42,
        request=SimpleNamespace(base_url="http://192.168.0.10:8000/"),
        file=object(),
        force=False,
        user_id="u1",
        db=object(),
    )

    assert staged["base_url"] == "http://127.0.0.1:8000"
    assert queued["local_file_path"] == "/tmp/upload-token.mp3"
    assert "audio_url_override" not in queued
    assert response.status == "pending"


@pytest.mark.asyncio
@pytest.mark.usefixtures("mobile_upload_policy")
async def test_start_mobile_transcription_job_cleans_upload_on_unexpected_queue_error(
    monkeypatch,
):
    cleaned = []

    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs

    async def fake_stage_mobile_transcription_upload(**kwargs):
        _ = kwargs
        return SimpleNamespace(
            audio_url="https://app.example.com/api/podcast/transcription-artifacts/t",
            file_path="/tmp/t.mp3",
        )

    async def fake_queue_episode_transcription(**kwargs):
        _ = kwargs
        raise RuntimeError("db is down")

    async def fake_get_current_transcription_job(**kwargs):
        _ = kwargs
        return None

    monkeypatch.setattr(
        router.settings,
        "TRANSCRIPTION_STAGING_PUBLIC_BASE_URL",
        "https://app.example.com",
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "stage_mobile_transcription_upload",
        fake_stage_mobile_transcription_upload,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "get_current_transcription_job",
        fake_get_current_transcription_job,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "cleanup_transcription_artifact",
        lambda file_path: cleaned.append(file_path),
    )

    with pytest.raises(RuntimeError):
        await router.start_mobile_transcription_job(
            42,
            request=SimpleNamespace(base_url="https://app.example.com/"),
            file=object(),
            force=False,
            user_id="u1",
            db=object(),
        )

    assert cleaned == ["/tmp/t.mp3"]


@pytest.mark.asyncio
@pytest.mark.usefixtures("mobile_upload_policy")
async def test_start_mobile_transcription_job_cleans_upload_on_queue_cancellation(
    monkeypatch,
):
    cleaned = []

    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs

    async def fake_stage_mobile_transcription_upload(**kwargs):
        _ = kwargs
        return SimpleNamespace(
            audio_url="https://app.example.com/api/podcast/transcription-artifacts/t",
            file_path="/tmp/t.mp3",
        )

    async def fake_queue_episode_transcription(**kwargs):
        _ = kwargs
        raise asyncio.CancelledError()

    async def fake_get_current_transcription_job(**kwargs):
        _ = kwargs
        return None

    monkeypatch.setattr(
        router.settings,
        "TRANSCRIPTION_STAGING_PUBLIC_BASE_URL",
        "https://app.example.com",
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "stage_mobile_transcription_upload",
        fake_stage_mobile_transcription_upload,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "get_current_transcription_job",
        fake_get_current_transcription_job,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "cleanup_transcription_artifact",
        lambda file_path: cleaned.append(file_path),
    )

    with pytest.raises(asyncio.CancelledError):
        await router.start_mobile_transcription_job(
            42,
            request=SimpleNamespace(base_url="https://app.example.com/"),
            file=object(),
            force=False,
            user_id="u1",
            db=object(),
        )

    assert cleaned == ["/tmp/t.mp3"]


@pytest.mark.asyncio
async def test_get_transcription_artifact_disables_response_caching(monkeypatch):
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "resolve_staged_transcription_artifact",
        lambda token: "C:/tmp/upload-token.mp3",
    )

    response = await router.get_transcription_artifact("upload-token")

    assert response.headers["cache-control"] == "no-store"
