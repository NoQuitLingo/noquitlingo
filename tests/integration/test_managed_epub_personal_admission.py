# ruff: noqa: F811 -- shared parameterized SQL/publication fixture owners
"""Personal admission is independent of the small immutable-core transport lane."""

from collections import Counter
from statistics import median
from time import perf_counter

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.api.routers.content_interfaces import content_bundle
from app.models.content.content_schemas import ContentBundleResponse
from app.models.orm import SentenceCollocationCache, SentenceLearningRecord
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.core.reading_cache_projection import project_reading_state
from app.services.content.reading import epub_collocation_read, epub_core_response
from app.services.content.reading import epub_wordbook_read, managed_epub_read
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from app.services.learning import sentence_study_service as sentence_study_ops
from app.services.learning.word_list_service import word_list_service
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import (
    ordinary_personal_payload,
    state_book,  # noqa: F401
)
from tests.integration.test_epub_wordbook_read import wordbook  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def personal_book(wordbook, monkeypatch):
    book = wordbook
    assert epub_core_response._SMALL_PROJECTION_BYTES == 1024 * 1024
    assert not epub_core_response.needs_prepared_core(book.read)
    monkeypatch.setattr(sentence_study_ops, "_collocation_cache", {})
    payload = await ordinary_personal_payload(book, include_sentences=False)
    sentence = content_bundle._get_sentence_texts_from_bundle_payload(payload)[0]
    service = sentence_study_ops.sentence_study_service
    words = service._tokenize_sentence_words(sentence)
    assert len(words) >= 2
    async with book.sessions() as db:
        db.add(
            SentenceCollocationCache(
                sentence_hash=service.get_collocation_cache_key(sentence),
                sentence_preview="synthetic",
                collocations=[
                    {
                        "text": " ".join(words[:2]),
                        "start_word_idx": 0,
                        "end_word_idx": 1,
                        "difficulty": 2,
                    }
                ],
            )
        )
        await db.commit()
    return book


async def ordinary_personal_reference(book, route, **options):
    reading_state = route == "reading/state"
    payload = await ordinary_personal_payload(
        book, include_lookup_highlight_indices=reading_state, **options
    )
    if reading_state:
        return project_reading_state(payload, book.source_ids[0]).model_dump(
            mode="json", exclude_none=True
        )
    return ContentBundleResponse.model_validate(payload).model_dump(
        mode="json", exclude_unset=True
    )


def forbid_legacy_personal_owners(monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("managed personal reads must not enter legacy account/cache owners")

    for owner, method in (
        (
            content_bundle.content_bundle_overlay_service,
            "build_study_overlay_for_source",
        ),
        (content_bundle.collocation_bootstrap_service, "build_cached_snapshot"),
        (word_list_service, "identify_words_in_text"),
        (content_bundle.cache_service, "get"),
        (content_bundle.cache_service, "set"),
    ):
        monkeypatch.setattr(owner, method, forbidden)


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ["reading/state", "bundle"])
async def test_small_personal_reads_match_independent_owners_and_recheck_hot_access(
    personal_book, monkeypatch, route
):
    book = personal_book
    options = {
        "include_sentences": False,
        "include_collocation_bootstrap": True,
        "collocation_anchor_index": 1,
        **({"book_code": "stream-test"} if route == "bundle" else {}),
    }
    # Old model projection + ordinary domain overlays remain an independent
    # reference after routing switches. This also leaves the legacy overlay and
    # collocation caches warm; neither may be used by the actual requests below.
    expected = await ordinary_personal_reference(book, route, **options)
    assert set(expected["study_highlights"]) == {
        "alpha",
        "cool phrase",
        "they're ready",
    }
    assert expected["unclear_sentences"]
    assert expected["reader_bootstrap"]["lookup"]["count"] == 2
    assert expected["collocation_bootstrap"]["entries"][0]["collocations"]
    if route == "bundle":
        assert expected["highlights"]

    reads, opens = [], []
    original_range, original_open = (
        book.files.storage.read_range,
        book.files.storage.open_read,
    )

    def ranged(*args, **kwargs):
        reads.append(True)
        return original_range(*args, **kwargs)

    def opened(receipt, *, start=None, end=None):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        opens.append((receipt.sha256, start, end))
        return original_open(receipt, start=start, end=end)

    monkeypatch.setattr(book.files.storage, "read_range", ranged)
    monkeypatch.setattr(book.files.storage, "open_read", opened)
    # Warm pre-cutover model reads used no extra provider reads.
    assert await ordinary_personal_reference(book, route, **options) == expected
    assert not reads and not opens
    forbid_legacy_personal_owners(monkeypatch)
    original_run = book.files.work.run

    async def checked_work(*args, **kwargs):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        return await original_run(*args, **kwargs)

    monkeypatch.setattr(book.files.work, "run", checked_work)
    await book.files.read_cache.aclose()
    book.files.read_cache = StorageReadCache(total_bytes=20 * 1024**2, retained_bytes=0)
    query = {"source_id": book.source_ids[0], **options}
    expected_spans = [
        (book.read.directory.object_sha256, 0, book.read.directory.object_size - 1),
        *[
            (
                resource.object_sha256,
                resource.resource.delivery.offset,
                resource.resource.delivery.offset
                + resource.resource.delivery.length
                - 1,
            )
            for resource in (book.read.package, book.read.chapter)
        ],
    ]
    durations = []
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        for _ in range(3):
            started = perf_counter()
            actual = await client.get("/api/content/" + route, params=query)
            durations.append(perf_counter() - started)
            assert actual.status_code == 200, actual.text
            payload, oracle = actual.json(), dict(expected)
            if route == "bundle":
                # The shared wordbook policy has no ORDER BY. PostgreSQL may
                # reorder the token-filtered reference and admitted snapshot;
                # preserve values AND duplicate multiplicity, not query-plan order.
                assert Counter(payload.pop("highlights")) == Counter(
                    oracle.pop("highlights")
                )
            assert payload == oracle
            assert actual.headers["cache-control"] == "private, no-store"
            assert actual.headers["content-encoding"] == "identity"
            assert int(actual.headers["content-length"]) == len(actual.content)
            assert_released(book)
            assert book.files.read_cache.used_bytes == 0
        assert opens == expected_spans * 3 and not reads
        async with book.sessions() as db:
            await withdraw_content_entry(db, item_id=book.item_id, user_id="alice")
            await db.commit()
        for user in ("alice", "bob"):
            denied = await client.get(
                "/api/content/" + route, params=query, headers={"x-user": user}
            )
            assert denied.status_code == 404, denied.text
        assert len(opens) == 9
    print(
        f"{route}: adapter={book.files.storage.default} "
        f"ASGI median={median(durations) * 1000:.1f}ms n=3; "
        "warm model extra reads=0, bounded personal reads=3/request"
    )
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ["reading/state", "bundle"])
async def test_small_personal_mandatory_pressure_is_http_503_not_empty_success(
    personal_book, monkeypatch, route
):
    book = personal_book
    forbid_legacy_personal_owners(monkeypatch)
    async with book.sessions() as db:
        record = await db.scalar(
            select(SentenceLearningRecord).where(
                SentenceLearningRecord.user_id == "alice"
            )
        )
        record.word_clicks = ["giant" * 200000]
        await db.commit()
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/api/content/" + route,
            params={
                "source_id": book.source_ids[0],
                "include_collocation_bootstrap": True,
            },
        )
        assert response.status_code == 503, response.text
        assert "study_highlights" not in response.json()
    assert_released(book)
    assert book.files.read_cache.used_bytes == book.files.read_cache._retained


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ["reading/state", "bundle"])
async def test_small_personal_optional_pressure_preserves_real_mandatory_state(
    personal_book, monkeypatch, route
):
    book = personal_book
    expected = await ordinary_personal_reference(book, route, include_sentences=False)
    forbid_legacy_personal_owners(monkeypatch)

    async def unavailable(*args, **kwargs):
        raise StorageError("storage.busy", retryable=True)

    monkeypatch.setattr(
        epub_collocation_read, "read_epub_collocation_snapshot", unavailable
    )
    monkeypatch.setattr(
        epub_wordbook_read, "read_epub_wordbook_highlights", unavailable
    )
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/api/content/" + route,
            params={
                "source_id": book.source_ids[0],
                "include_sentences": False,
                "include_collocation_bootstrap": True,
                "book_code": "stream-test",
            },
        )
        assert response.status_code == 200, response.text
        assert response.json() == expected
        assert (
            response.json()["study_highlights"] and response.json()["unclear_sentences"]
        )
        assert "collocation_bootstrap" not in response.json()
    assert_released(book)
    assert book.files.read_cache.used_bytes == book.files.read_cache._retained


@pytest.mark.asyncio
async def test_small_content_only_core_keeps_model_cache_without_workspaces(
    prepared_book, monkeypatch
):
    book = prepared_book
    assert not epub_core_response.needs_prepared_core(book.read)

    def forbidden(*args, **kwargs):
        pytest.fail("small content-only core must retain its workspace-free model lane")

    monkeypatch.setattr(book.files.workspaces, "acquire", forbidden)
    monkeypatch.setattr(epub_core_response, "epub_core_response", forbidden)
    original, calls = managed_epub_read.epub_bundle, []

    async def modeled(*args, **kwargs):
        calls.append(True)
        return await original(*args, **kwargs)

    monkeypatch.setattr(managed_epub_read, "epub_bundle", modeled)
    original_range, ranges = book.files.storage.read_range, []

    def ranged(*args, **kwargs):
        ranges.append(True)
        return original_range(*args, **kwargs)

    monkeypatch.setattr(book.files.storage, "read_range", ranged)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        query = {"source_id": book.source_ids[0]}
        first = await client.get("/api/content/reading/core", params=query)
        assert first.status_code == 200, first.text
        warm = await client.get("/api/content/reading/core", params=query)
        assert warm.json() == first.json()
        unchanged = await client.get(
            "/api/content/reading/core",
            params=query,
            headers={"If-None-Match": first.headers["etag"]},
        )
        assert unchanged.status_code == 304
    assert len(calls) == 3
    assert len(ranges) == 3  # Only the cold core reads its three compressed resources.
    assert_released(book)
    assert book.files.read_cache.used_bytes == book.files.read_cache._retained > 0
