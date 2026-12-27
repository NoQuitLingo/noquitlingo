import asyncio
import copy
import json
from unittest.mock import AsyncMock
from urllib.parse import quote

import pytest
from fastapi import FastAPI, HTTPException, Response
from fastapi.middleware.gzip import GZipMiddleware
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import content_bundle as router
from app.models.orm import ContentProgress, VocabLearningLog
from app.services.content.core.reading_cache_projection import (
    project_reading_core,
    project_reading_state,
    reading_core_revision,
)
from app.services.content.plain_text_local_service import import_plain_text_content
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION


EPUB_SOURCE_ID = f"epub:book@u{EPUB_UNIT_MODEL_VERSION}:0"


def _payload():
    return {
        "id": EPUB_SOURCE_ID,
        "source_type": "epub",
        "title": "A chapter",
        "full_text": "One. Two.",
        "sentence_count": 2,
        "blocks": [
            {"type": "paragraph", "text": "One. Two.", "sentences": ["One.", "Two."]}
        ],
        "sentences": [{"index": 0, "text": "One."}, {"index": 1, "text": "Two."}],
        "metadata": {
            "artifact_key": "a" * 64,
            "filename": "book.epub",
            "resume_anchor": {"kind": "sentence", "index": 1},
            "job_status": "running",
            "access_token": "do-not-persist",
            "toc": [{"title": "Chapter", "source_id": EPUB_SOURCE_ID}],
        },
        "study_highlights": ["private-learning"],
        "lookup_highlight_indices": [0],
        "unclear_sentences": [],
        "reader_bootstrap": {
            "schema_version": 1,
            "navigation": {"previous": None, "next": None},
            "lookup": {"count": 1, "capped": False},
            "revisions": {"core": "a" * 64, "study": "content:2"},
        },
    }


def test_wire_projections_separate_core_and_state_without_mutating_input():
    payload = _payload()
    before = copy.deepcopy(payload)
    core = project_reading_core(payload).model_dump(mode="json", exclude_none=True)
    state = project_reading_state(payload).model_dump(mode="json", exclude_none=True)
    assert core["core_revision"] == state["core_revision"] == "a" * 64
    assert core["blocks"][0]["sentences"] == ["One.", "Two."]
    assert core["metadata"] == {
        key: payload["metadata"][key] for key in ("artifact_key", "filename", "toc")
    }
    assert (
        not {"study_highlights", "lookup_highlight_indices", "reader_bootstrap"}
        & core.keys()
    )
    assert state["lookup_highlight_indices"] == [0]
    assert not {"blocks", "full_text", "sentences", "title"} & state.keys()
    assert state["metadata"] == {"resume_anchor": {"kind": "sentence", "index": 1}}
    assert payload == before


def test_plain_text_revision_excludes_learning_state_and_flat_sentence_variant():
    payload = {**_payload(), "source_type": "plain_text", "id": "plain_text:notes:0"}
    original = reading_core_revision(payload)
    payload.pop("sentences")
    payload["study_highlights"] = ["new-learning"]
    payload["metadata"]["resume_anchor"]["index"] = 0
    assert reading_core_revision(payload) == original
    payload["title"] = "Renamed"
    assert reading_core_revision(payload) != original
    payload["title"] = "A chapter"
    payload["blocks"][0]["sentences"][0] = "Revised."
    assert reading_core_revision(payload) != original


@pytest.mark.asyncio
async def test_plain_text_core_conditional_requests_recheck_authority_and_state_is_live(
    db_session,
):
    imported = await import_plain_text_content(
        db_session, user_id="owner", title="Private notes", text="One. Two."
    )
    source_id = imported["unit"]["source_id"]
    current_user = "owner"
    app = FastAPI()
    app.add_middleware(GZipMiddleware, minimum_size=1)
    app.include_router(router.router)
    app.dependency_overrides[router.get_current_user_id] = lambda: current_user
    app.dependency_overrides[router.get_db] = lambda: db_session
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        path = "/api/content/reading/core"
        response = await client.get(path, params={"source_id": source_id})
        assert response.status_code == 200, response.text
        core = response.json()
        etag = response.headers["etag"]
        retention_headers = {
            "cache-control": "private, max-age=0",
            "x-noquitlingo-local-retention": "v1",
            "x-noquitlingo-content-key": (
                f"chapter-core/{quote(source_id, safe='')}/core-sentences"
            ),
            "x-noquitlingo-content-revision": core["core_revision"],
        }
        for header, value in retention_headers.items():
            assert response.headers[header] == value
        assert set(response.headers["vary"].split(", ")) == {
            "Authorization",
            "X-NoQuitLingo-Local-Profile-ID",
            "X-NoQuitLingo-Delivery-Capability",
            "Accept-Encoding",
            "X-NoQuitLingo-Accept-Delivery",
        }
        assert response.headers["content-encoding"] == "gzip"
        assert etag.startswith('W/"')
        identity = await client.get(
            path,
            params={"source_id": source_id},
            headers={"Accept-Encoding": "identity"},
        )
        assert identity.headers.get("content-encoding") is None
        assert identity.json() == core and identity.headers["etag"] == etag
        for header, value in retention_headers.items():
            assert identity.headers[header] == value
        assert "resume_anchor" not in core["metadata"]
        assert "study_highlights" not in core

        for validator in (etag, etag.removeprefix("W/"), '"old", ' + etag, "*"):
            unchanged = await client.get(
                path,
                params={"source_id": source_id},
                headers={"If-None-Match": validator},
            )
            assert unchanged.status_code == 304 and not unchanged.content
            for header, value in retention_headers.items():
                assert unchanged.headers[header] == value
        compact = await client.get(
            path,
            params={"source_id": source_id, "include_sentences": "false"},
            headers={"If-None-Match": etag},
        )
        assert compact.status_code == 200
        assert compact.json()["core_revision"] == core["core_revision"]
        assert "sentences" not in compact.json()
        for header, value in retention_headers.items():
            assert compact.headers[header] == (
                f"chapter-core/{quote(source_id, safe='')}/core"
                if header == "x-noquitlingo-content-key"
                else value
            )

        db_session.add_all(
            [
                ContentProgress(
                    user_id="owner",
                    source_type="plain_text",
                    source_id=source_id,
                    anchor_kind="sentence",
                    anchor_index=1,
                ),
                VocabLearningLog(
                    user_id="owner",
                    source_type="plain_text",
                    source_id=source_id,
                    word="Two",
                    lookup_key="plain-text-two",
                ),
            ]
        )
        await db_session.commit()
        state = await client.get(
            "/api/content/reading/state", params={"source_id": source_id}
        )
        assert state.status_code == 200, state.text
        assert state.headers["cache-control"] == "no-store"
        assert not any(header.startswith("x-noquitlingo-") for header in state.headers)
        assert state.json()["core_revision"] == core["core_revision"]
        assert state.json()["metadata"]["resume_anchor"] == {
            "kind": "sentence",
            "index": 1,
        }
        assert not {"blocks", "full_text", "sentences"} & state.json().keys()
        assert state.json()["study_highlights"] == ["two"]
        assert state.json()["lookup_highlight_indices"] == [0]
        # An ETag is not an access capability, including the wildcard form.
        current_user = "other"
        denied = await client.get(
            path, params={"source_id": source_id}, headers={"If-None-Match": etag}
        )
        assert denied.status_code == 404
        assert not any(header.startswith("x-noquitlingo-") for header in denied.headers)
        denied_state = await client.get(
            "/api/content/reading/state", params={"source_id": source_id}
        )
        assert denied_state.status_code == 404


def _mock_epub(monkeypatch):
    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        AsyncMock(return_value="book.epub"),
    )
    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_artifact_key",
        AsyncMock(return_value="a" * 64),
    )
    monkeypatch.setattr(
        router, "_build_epub_core_bundle_payload", AsyncMock(return_value=_payload())
    )
    overlay = router.content_bundle_overlay_service
    monkeypatch.setattr(
        overlay,
        "build_study_overlay_for_source",
        AsyncMock(
            return_value={
                "study_highlights": [],
                "unclear_sentences": [],
                "lookup_count": 0,
            }
        ),
    )
    monkeypatch.setattr(
        overlay, "fetch_resume_overlay_metadata", AsyncMock(return_value={})
    )
    monkeypatch.setattr(
        router.reading_bootstrap_service,
        "fetch_indexed_reader_navigation",
        AsyncMock(return_value={"previous": None, "next": None}),
    )
    monkeypatch.setattr(router.cache_service, "get", AsyncMock(return_value=None))
    monkeypatch.setattr(router.cache_service, "set", AsyncMock())
    monkeypatch.setattr(router.cache_service, "get_version", AsyncMock(return_value=1))


@pytest.mark.asyncio
async def test_epub_core_does_not_read_learning_state_and_conditional_read_keeps_active_revision(
    monkeypatch,
):
    _mock_epub(monkeypatch)
    response = await router.get_reading_core(EPUB_SOURCE_ID, user_id="u1", db=object())
    assert response.status_code == 200
    assert json.loads(response.body)["core_revision"] == "a" * 64
    router.content_bundle_overlay_service.build_study_overlay_for_source.assert_not_awaited()
    router.content_bundle_overlay_service.fetch_resume_overlay_metadata.assert_not_awaited()
    router.cache_service.get_version.assert_not_awaited()
    router._build_epub_core_bundle_payload.assert_awaited_once()
    assert (
        router._build_epub_core_bundle_payload.call_args.kwargs["expected_artifact_key"]
        == "a" * 64
    )
    router.source_subscription_service.resolve_user_accessible_epub_filename.return_value = None
    with pytest.raises(HTTPException) as error:
        await router.get_reading_core(
            EPUB_SOURCE_ID,
            if_none_match=response.headers["etag"],
            user_id="u1",
            db=object(),
        )
    assert error.value.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "owner,method",
    [
        ("content_bundle_overlay_service", "build_study_overlay_for_source"),
        ("content_bundle_overlay_service", "fetch_resume_overlay_metadata"),
        ("reading_bootstrap_service", "fetch_indexed_reader_navigation"),
    ],
)
async def test_epub_live_state_does_not_turn_failed_reads_into_zero_progress(
    monkeypatch, owner, method
):
    _mock_epub(monkeypatch)
    getattr(getattr(router, owner), method).side_effect = RuntimeError(
        "private failure"
    )
    with pytest.raises(HTTPException) as error:
        await router.get_reading_state(
            EPUB_SOURCE_ID, response=Response(), user_id="u1", db=object()
        )
    assert error.value.status_code == 503
    assert "private" not in str(error.value.detail)


@pytest.mark.asyncio
@pytest.mark.parametrize("source_id", ["podcast:1", "pdf:book:0", "invalid"])
async def test_reading_cache_endpoints_do_not_accept_other_protocols(source_id):
    with pytest.raises(HTTPException) as error:
        await router.get_reading_core(source_id, user_id="u1", db=object())
    assert error.value.status_code == 400


@pytest.mark.asyncio
async def test_live_state_rejects_artifact_activation_during_core_read(monkeypatch):
    _mock_epub(monkeypatch)
    router.content_index_query_service.resolve_indexed_epub_artifact_key.side_effect = [
        "a" * 64,
        "b" * 64,
    ]
    with pytest.raises(HTTPException) as error:
        await router.get_reading_state(
            EPUB_SOURCE_ID, response=Response(), user_id="u1", db=object()
        )
    assert error.value.status_code == 409
    router.content_bundle_overlay_service.fetch_resume_overlay_metadata.assert_not_awaited()


@pytest.mark.asyncio
async def test_reading_core_releases_pool_one_connection_before_artifact_work(
    monkeypatch, tmp_path
):
    _mock_epub(monkeypatch)
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'reading-cache.db'}",
        pool_size=1,
        max_overflow=0,
        pool_timeout=0.25,
    )
    factory = async_sessionmaker(engine, expire_on_commit=False)
    started, release = asyncio.Event(), asyncio.Event()

    async def resolve(session_factory, **_kwargs):
        async with session_factory() as db:
            await db.execute(text("SELECT 1"))
            assert engine.pool.checkedout() == 1
        return "book.epub"

    async def artifact(**_kwargs):
        started.set()
        await release.wait()
        return _payload()

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        resolve,
    )
    monkeypatch.setattr(router, "_build_epub_core_bundle_payload", artifact)

    async def read():
        async with factory() as db:
            return await router.get_reading_core(
                EPUB_SOURCE_ID, user_id="u1", db=db, session_factory=factory
            )

    task = asyncio.create_task(read())
    try:
        await asyncio.wait_for(started.wait(), timeout=2)
        assert engine.pool.checkedout() == 0
        async with factory() as db:
            assert (
                await asyncio.wait_for(db.execute(text("SELECT 1")), timeout=1)
            ).scalar() == 1
        release.set()
        assert (await task).status_code == 200
    finally:
        release.set()
        await task
        await engine.dispose()
