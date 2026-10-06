# ruff: noqa: F811 -- shared parameterized SQL/publication fixture owners
"""No optional-drop retry may turn a started bundle projection into a fallback."""

import gc
import weakref

from httpx import ASGITransport, AsyncClient
import pytest

from app.services.content.reading import (
    epub_collocation_read,
    epub_core_response,
    epub_prepared_read,
    epub_study_projection,
)
from app.services.content.reading import epub_bundle_response as delivery
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError
from app.services.core.storage_read_cache import StorageReadCache
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_epub_bundle_streaming import make_response
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.test_managed_byte_response import run_response

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "code",
    [
        "storage.capacity_exhausted",
        "storage.integrity_failed",
        "storage.local_io_failed",
    ],
)
async def test_projection_failure_is_not_retried_or_served_from_partial_output(
    state_book, monkeypatch, code
):
    book = state_book
    calls, sent = [], []

    def fail(read, raw, scratch, output, plan, **kwargs):
        assert "collocation_bootstrap" in kwargs["decorations"]
        assert raw.is_dir() and scratch.is_dir()
        assert book.files.read_cache.used_bytes > 0
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        output.write_bytes(b'{"partial":')
        calls.append(output)
        raise StorageError(code)

    monkeypatch.setattr(epub_prepared_read, "_project", fail)

    async def send(message):
        sent.append(message)

    with pytest.raises(ApplicationError) as caught:
        await run_response(make_response(book, optional=True), send=send)
    assert caught.value.status_code == (
        502 if code == "storage.integrity_failed" else 503
    )
    assert len(calls) == 1
    assert not calls[0].exists()
    assert sent == []
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_optional_error_log_never_captures_provider_or_sql_exception_text(
    state_book, monkeypatch, caplog
):
    private = "private learning text / provider location / SQL parameters"

    async def fail(*args, **kwargs):
        raise RuntimeError(private)

    monkeypatch.setattr(epub_collocation_read, "read_epub_collocation_snapshot", fail)
    await run_response(make_response(state_book, optional=True))
    records = [
        record
        for record in caplog.records
        if record.name == epub_collocation_read.__name__
    ]
    assert len(records) == 1
    assert records[0].event == "content.collocation_bootstrap.unavailable"
    assert records[0].exc_info is None
    assert private not in caplog.text
    assert_released(state_book)
    assert state_book.files.read_cache.used_bytes == 0


@pytest.fixture(params=[True, False], ids=["gc-enabled", "gc-paused"])
def automatic_gc(request):
    enabled = gc.isenabled()
    (gc.enable if request.param else gc.disable)()
    try:
        yield
    finally:
        (gc.enable if enabled else gc.disable)()


@pytest.mark.asyncio
async def test_failed_workspace_future_cannot_retain_uncharged_optional_decorations(
    state_book, monkeypatch, automatic_gc
):
    book = state_book
    refs, creates, observed = [], [], []
    original_decorations = delivery.project_bundle_decorations
    original_create = book.files.workspaces._create
    original_project = epub_prepared_read._project

    class Tracked(dict):
        pass

    def project_decorations(payload, **kwargs):
        value, size = original_decorations(payload, **kwargs)
        value = Tracked(value)
        refs.append(weakref.ref(value))
        if len(refs) == 1:
            assert "collocation_bootstrap" in value
            gc.collect()
        return value, size

    def create(max_bytes):
        if refs:
            creates.append(max_bytes)
            if len(creates) == 1:
                # Actual staging admission fails before encoding. Its worker
                # Future must not retain optional models at reservation reuse.
                previous = book.budget.total_bytes
                book.budget.total_bytes = book.budget.used_bytes + max_bytes - 1
                try:
                    return original_create(max_bytes)
                finally:
                    book.budget.total_bytes = previous
        return original_create(max_bytes)

    def project(*args, **kwargs):
        assert len(refs) == 2
        assert "collocation_bootstrap" not in kwargs["decorations"]
        # No gc.collect here: reservation reuse cannot depend on a GC cycle.
        observed.append(refs[0]() is None)
        return original_project(*args, **kwargs)

    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    monkeypatch.setattr(delivery, "project_bundle_decorations", project_decorations)
    monkeypatch.setattr(book.files.workspaces, "_create", create)
    monkeypatch.setattr(epub_prepared_read, "_project", project)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        actual = await client.get(
            "/api/content/bundle",
            params={
                "source_id": book.source_ids[0],
                "include_collocation_bootstrap": "true",
            },
        )
    assert actual.status_code == 200, actual.text
    assert "collocation_bootstrap" not in actual.json()
    assert observed == [True]
    assert refs[0]() is None
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_required_state_does_not_overlap_article_projection_ram(
    state_book, monkeypatch, automatic_gc
):
    book = state_book
    await book.files.read_cache.aclose()
    book.files.read_cache = StorageReadCache(total_bytes=64 * 1024**2, retained_bytes=0)
    # Reproduce the real-book boundary without copying private learning data.
    monkeypatch.setattr(
        epub_study_projection.StudyOutputSizing,
        "working_bytes",
        property(lambda self: 52 * 1024**2),
    )
    refs, observed = [], []
    original_decorations = delivery.project_bundle_decorations
    original_encode = delivery.write_bundle_decorations
    original_project = epub_prepared_read._project

    class Tracked(dict):
        pass

    def decorations(*args, **kwargs):
        value, size = original_decorations(*args, **kwargs)
        value = Tracked(value)
        refs.append(weakref.ref(value))
        return value, size

    def encode(*args, **kwargs):
        assert book.files.read_cache.used_bytes >= 52 * 1024**2
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        return original_encode(*args, **kwargs)

    def project(*args, **kwargs):
        # No GC at reuse. Only article workspace and final-send buffers remain.
        assert refs and all(ref() is None for ref in refs)
        observed.append(book.files.read_cache.used_bytes)
        assert observed[-1] == epub_prepared_read._PROJECT_RAM + 3 * 64 * 1024
        return original_project(*args, **kwargs)

    monkeypatch.setattr(delivery, "project_bundle_decorations", decorations)
    monkeypatch.setattr(delivery, "write_bundle_decorations", encode)
    monkeypatch.setattr(epub_prepared_read, "_project", project)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        actual = await client.get(
            "/api/content/bundle", params={"source_id": book.source_ids[0]}
        )
    assert actual.status_code == 200, actual.text
    assert set(actual.json()["study_highlights"]) == {
        "alpha",
        "cool phrase",
        "they're ready",
    }
    assert actual.json()["unclear_sentences"]
    assert len(observed) == 1
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "code", ["storage.capacity_exhausted", "storage.integrity_failed"]
)
async def test_started_decoration_encoding_is_never_retried(
    state_book, monkeypatch, code, automatic_gc
):
    book = state_book
    calls, sent, refs = [], [], []
    original = delivery.project_bundle_decorations

    class Tracked(dict):
        pass

    def decorations(*args, **kwargs):
        value, size = original(*args, **kwargs)
        value = Tracked(value)
        refs.append(weakref.ref(value))
        return value, size

    def fail(root, value, **kwargs):
        assert "collocation_bootstrap" in value
        path = root / "partial"
        path.write_bytes(b'{"partial":')
        calls.append(path)
        raise StorageError(code)

    async def send(message):
        sent.append(message)

    monkeypatch.setattr(delivery, "project_bundle_decorations", decorations)
    monkeypatch.setattr(delivery, "write_bundle_decorations", fail)
    with pytest.raises(ApplicationError) as caught:
        await run_response(make_response(book, optional=True), send=send)
    assert caught.value.status_code == (
        502 if code == "storage.integrity_failed" else 503
    )
    assert len(calls) == 1 and not calls[0].exists() and not sent
    assert all(ref() is None for ref in refs)
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_wordbook_options_reach_the_bounded_full_text_owner(
    state_book, monkeypatch
):
    book = state_book
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    called = []

    async def highlights(files, inputs, **kwargs):
        called.append((inputs.facts, kwargs))
        return ["example"]

    monkeypatch.setattr(delivery, "optional_epub_wordbook_highlights", highlights)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        actual = await client.get(
            "/api/content/bundle",
            params={
                "source_id": book.source_ids[0],
                "book_code": "cet4",
                "min_sequence": 3,
                "max_sequence": 7,
            },
        )
    assert actual.status_code == 200, actual.text
    assert actual.json()["highlights"] == ["example"]
    assert len(called) == 1
    assert called[0][1]["book_code"] == "cet4"
    assert called[0][1]["min_sequence"] == 3
    assert called[0][1]["max_sequence"] == 7
    assert called[0][0].source_id == book.read.source_id
    assert_released(book)
