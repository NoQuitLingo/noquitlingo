import asyncio
import hashlib
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.testclient import TestClient
from starlette.requests import ClientDisconnect
from starlette.responses import StreamingResponse

from app.api.routers.content_interfaces import content_bundle as router
from app.models.content.content_schemas import (
    CollocationBootstrapSnapshot,
    ContentBlock,
    ContentBundle,
    ContentBundleResponse,
    ContentSentence,
)
from app.models.orm import ContentSource, LibraryEntry, SourceItem, SourceItemUnit
from app.services.content_providers.comic.library_repository import (
    ComicLibraryRepository,
)
from app.services.content_providers import epub_provider as epub_provider_module
from app.services.content_providers.epub_provider import (
    EpubArtifactConsistencyError,
    EpubProvider,
)
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


def _pdf_revision_for_bytes(data: bytes) -> str:
    return f"sha256:{hashlib.sha256(data).hexdigest()}"


async def _response_body(response) -> bytes:
    body = getattr(response, "body", None)
    if isinstance(body, bytes):
        return body
    chunks = []
    async for chunk in response.body_iterator:
        chunks.append(chunk.encode() if isinstance(chunk, str) else chunk)
    return b"".join(chunks)


def _content_bundle_test_client() -> TestClient:
    app = FastAPI()
    app.include_router(router.router)
    app.dependency_overrides[router.get_current_user_id_with_access_or_refresh] = (
        lambda: "u1"
    )
    app.dependency_overrides[router.get_db] = lambda: object()
    return TestClient(app)


async def _missing_indexed_comic_cover_thumb(_db, *, item_id, user_id):
    assert user_id == "u1"
    _ = item_id
    return None


async def _seed_indexed_comic_source_item(
    db_session,
    *,
    item_id: str = "comic-id",
    filename: str = "comic.cbz",
):
    source = ContentSource(
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        title="Local Comic Library",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title="Indexed Comic",
        item_type="comic_book",
        status="active",
        capabilities_json={},
        detail_json={"filename": filename, "page_count": 1},
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="u1", source_item_id=item.id))
    await db_session.flush()
    return item


async def _seed_indexed_pdf_source_item(
    db_session,
    *,
    item_id: str = "pdf-item",
    filename: str = "sample.pdf",
    document_revision: str = "sha256:" + "a" * 64,
    unit_document_revision: str | None = None,
    source_size_bytes: int | None = None,
    source_mtime_ns: int | None = None,
    pdf_load_policy: dict | None = None,
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title="Indexed PDF",
        item_type="book",
        size_bytes=source_size_bytes,
        checksum=document_revision,
        status="active",
        capabilities_json={"reading": "native", "sentence_study": "unsupported"},
        detail_json={
            "filename": filename,
            "local_book_id": item_id,
            "source_format": "pdf",
            "index_status": "indexed",
            "indexed_pdf_item_id": item_id,
            "indexed_pdf_revision": document_revision,
            "page_count": 2,
            **(
                {"source_mtime_ns": source_mtime_ns}
                if source_mtime_ns is not None
                else {}
            ),
        },
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=f"pdf:{item_id}:0",
            source_type="pdf",
            unit_index=0,
            title="Indexed PDF",
            progress_unit="page",
            progress_total=2,
            content_profile="fixed_layout",
            capabilities_json={"supports_sentence_study": False},
            detail_json={
                "filename": filename,
                "page_count": 2,
                "document_revision": unit_document_revision or document_revision,
                **(
                    {"pdf_load_policy": pdf_load_policy}
                    if pdf_load_policy is not None
                    else {}
                ),
                **(
                    {"source_size_bytes": source_size_bytes}
                    if source_size_bytes is not None
                    else {}
                ),
                **(
                    {"source_mtime_ns": source_mtime_ns}
                    if source_mtime_ns is not None
                    else {}
                ),
            },
            status="active",
            indexed_generation=1,
        )
    )
    db_session.add(LibraryEntry(user_id="u1", source_item_id=item.id))
    await db_session.flush()
    return item


@pytest.mark.asyncio
async def test_epub_fetch_marks_image_heavy_bundle_metadata(tmp_path):
    epub_provider_module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_EPUB_DIR = tmp_path / "local"

    write_epub_fixture(
        tmp_path / "image-pages.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    "page",
                    "Text/page.xhtml",
                    "Image Page",
                    '<h1>Image Page</h1><img src="../Images/panel.jpg" alt="Panel"/>',
                )
            ],
            resources=[
                EpubResource("panel", "Images/panel.jpg", b"panel", "image/jpeg")
            ],
            spine_ids=["page"],
        ),
    )

    bundle = await provider.fetch(filename="image-pages.epub", chapter_index=0)

    assert bundle.full_text == "Image Page"
    assert [block.type.value for block in bundle.blocks] == ["heading", "image"]
    assert bundle.metadata["content_profile"] == "image_pages"
    assert bundle.metadata["progress_unit"] == "page"
    assert bundle.metadata["capabilities"]["supports_sentence_study"] is False


@pytest.mark.asyncio
async def test_epub_fetch_marks_fixed_layout_bundle_unsupported(tmp_path):
    epub_provider_module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_EPUB_DIR = tmp_path / "local"

    epub_path = tmp_path / "fixed-layout.epub"
    with ZipFile(epub_path, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
""",
            compress_type=ZIP_DEFLATED,
        )
        zf.writestr(
            "OEBPS/Text/page.xhtml",
            """<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Page One</title></head>
  <body><p>First sentence has enough words. Second sentence has enough words. Third sentence has enough words.</p></body>
</html>
""",
            compress_type=ZIP_DEFLATED,
        )
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Fixed Layout</dc:title>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="page" href="Text/page.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="page"/></spine>
</package>
""",
            compress_type=ZIP_DEFLATED,
        )

    bundle = await provider.fetch(filename="fixed-layout.epub", chapter_index=0)

    assert bundle.metadata["content_profile"] == "fixed_layout"
    assert bundle.metadata["progress_unit"] == "page"
    assert bundle.metadata["capabilities"]["supports_sentence_study"] is False


class _ExecResult:
    def __init__(self, rows):
        self._rows = rows

    def fetchall(self):
        return list(self._rows)

    def all(self):
        return list(self._rows)

    def first(self):
        return self._rows[0] if self._rows else None


class _FakeDB:
    def __init__(self, results):
        self._results = list(results)

    async def execute(self, _stmt):
        return self._results.pop(0)


@pytest.mark.asyncio
async def test_get_content_bundle_validates_and_dispatches(monkeypatch):
    monkeypatch.setattr(router, "parse_source_id", lambda _sid: None)
    with pytest.raises(HTTPException) as exc:
        await router.get_content_bundle("bad", user_id="u1", db=object())
    assert exc.value.status_code == 400

    monkeypatch.setattr(
        router,
        "parse_source_id",
        lambda _sid: SimpleNamespace(source_type="podcast", item_id="x", unit_index=1),
    )
    with pytest.raises(HTTPException) as exc2:
        await router.get_content_bundle("podcast:x:1", user_id="u1", db=object())
    assert exc2.value.status_code == 400

    captured_article_kwargs = {}

    async def _fake_get_article_content(**kwargs):
        captured_article_kwargs.update(kwargs)
        return {"ok": True, "source_id": kwargs["source_id"]}

    monkeypatch.setattr(
        router,
        "parse_source_id",
        lambda _sid: SimpleNamespace(source_type="epub", item_id="book", unit_index=1),
    )
    monkeypatch.setattr(router, "get_article_content", _fake_get_article_content)
    out = await router.get_content_bundle(
        "epub:book:1",
        include_sentences=False,
        include_collocation_bootstrap=True,
        collocation_anchor_index=7,
        book_code="nce1",
        min_sequence=2,
        max_sequence=8,
        user_id="u1",
        db=object(),
    )
    assert out == {"ok": True, "source_id": "epub:book:1"}
    assert captured_article_kwargs["include_collocation_bootstrap"] is True
    assert captured_article_kwargs["collocation_anchor_index"] == 7


def test_core_bundle_payload_omits_flat_sentences_but_counts_block_sentences():
    bundle = ContentBundle(
        id="epub:book:1",
        source_type="epub",
        title="Chapter",
        full_text="First sentence. Second sentence.",
        blocks=[
            ContentBlock(
                type="paragraph",
                block_id="p1",
                sentences=["First sentence.", "Second sentence."],
            )
        ],
    )

    payload = router._build_core_bundle_payload(bundle, include_sentences=False)

    assert "sentences" not in payload
    assert payload["sentence_count"] == 2
    assert payload["full_text"] == "First sentence. Second sentence."


def test_collocation_bootstrap_sentence_texts_match_native_normalization():
    assert router._get_sentence_texts_from_bundle_payload(
        {
            "sentences": [
                {"text": "  First sentence.  "},
                {"text": "   "},
                {"text": "Second sentence."},
            ]
        }
    ) == ["First sentence.", "Second sentence."]
    assert router._get_sentence_texts_from_bundle_payload(
        {
            "blocks": [
                {
                    "type": "paragraph",
                    "sentences": ["  First sentence.  ", "", "Second sentence."],
                }
            ]
        }
    ) == ["First sentence.", "Second sentence."]


@pytest.mark.parametrize(
    ("metadata", "expected"),
    [
        ({"progress_unit": "sentence", "content_profile": "prose"}, True),
        ({"progress_unit": "page", "content_profile": "mixed"}, False),
        ({"progress_unit": "region", "content_profile": "mixed"}, False),
        ({"progress_unit": "sentence", "content_profile": "image_pages"}, False),
        ({"content_profile": "fixed_layout"}, False),
    ],
)
def test_collocation_bootstrap_supports_only_prose_bundles(metadata, expected):
    assert router._supports_collocation_bootstrap({"metadata": metadata}) is expected


def test_content_bundle_response_preserves_core_fields_without_null_decoration():
    response = ContentBundleResponse.model_validate(
        {
            "id": "epub:book:1",
            "title": "Chapter",
            "full_text": None,
            "metadata": {"resume_anchor": None},
        }
    )

    assert response.model_dump(mode="json", exclude_unset=True) == {
        "id": "epub:book:1",
        "title": "Chapter",
        "full_text": None,
        "metadata": {"resume_anchor": None},
    }


def test_content_bundle_response_does_not_reintroduce_null_collocation_fields():
    response = ContentBundleResponse.model_validate(
        {
            "collocation_bootstrap": {
                "anchor_index": 0,
                "anchor_source": "start",
                "start_index": 0,
                "end_index": 0,
                "requested_sentence_count": 1,
                "cache_hit_count": 1,
                "cache_miss_count": 0,
                "entries": [
                    {
                        "sentence_index": 0,
                        "collocations": [
                            {
                                "text": "in context",
                                "start_word_idx": 0,
                                "end_word_idx": 1,
                                "difficulty": 2,
                            }
                        ],
                    }
                ],
            }
        }
    )

    collocation = response.model_dump(mode="json", exclude_unset=True)[
        "collocation_bootstrap"
    ]["entries"][0]["collocations"][0]
    assert collocation == {
        "text": "in context",
        "start_word_idx": 0,
        "end_word_idx": 1,
        "difficulty": 2,
    }


def test_core_bundle_payload_preserves_list_presentation_metadata():
    bundle = ContentBundle(
        id="epub:book:1",
        source_type="epub",
        title="Chapter",
        blocks=[
            ContentBlock(
                type="paragraph",
                sentences=["A nested ordered item."],
                list_kind="ordered",
                list_level=1,
                list_index=3,
            )
        ],
    )

    payload = router._build_core_bundle_payload(bundle, include_sentences=False)

    assert payload["blocks"][0]["list_kind"] == "ordered"
    assert payload["blocks"][0]["list_level"] == 1
    assert payload["blocks"][0]["list_index"] == 3


def test_core_bundle_payload_omits_flat_sentences_but_counts_fallback_sentences():
    bundle = ContentBundle(
        id="epub:book:1",
        source_type="epub",
        title="Chapter",
        sentences=[
            ContentSentence(text="Fallback one."),
            ContentSentence(text="Fallback two."),
        ],
    )

    payload = router._build_core_bundle_payload(bundle, include_sentences=False)

    assert "sentences" not in payload
    assert payload["sentence_count"] == 2


@pytest.mark.asyncio
async def test_article_content_overlays_do_not_mutate_cached_core(monkeypatch):
    core_payload = {
        "id": "epub:book:1",
        "source_type": "epub",
        "title": "Chapter",
        "full_text": "A sentence.",
        "metadata": {"filename": "book.epub"},
        "highlights": [],
        "study_highlights": [],
        "blocks": [
            {
                "type": "paragraph",
                "block_id": "p1",
                "sentences": ["A sentence."],
            }
        ],
        "sentence_count": 1,
    }

    class _CacheableDB:
        async def execute(self, _stmt):
            raise AssertionError("database should not be queried by this unit test")

    monkeypatch.setattr(
        router,
        "parse_epub_source_id",
        lambda _source_id: ("book", 1),
    )

    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        assert _kwargs == {"source_id": "epub:book:1"}
        _ = user_id, item_reference
        return "book.epub"

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )

    async def _resolve_artifact_key(*_args, **_kwargs):
        return "a" * 64

    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_artifact_key",
        _resolve_artifact_key,
    )

    async def _build_core(**_kwargs):
        return core_payload

    monkeypatch.setattr(router, "_build_epub_core_bundle_payload", _build_core)

    async def _get_version(*_args):
        return 1

    monkeypatch.setattr(router.cache_service, "get_version", _get_version)
    monkeypatch.setattr(
        router.cache_service,
        "namespaced",
        lambda *parts: ":".join(parts),
    )

    async def _cache_get(key):
        assert "bundle_overlay" in key
        return {
            "study_highlights": ["overlayword"],
            "unclear_sentences": [{"sentence_index": 0, "reason": "unclear"}],
        }

    monkeypatch.setattr(router.cache_service, "get", _cache_get)

    async def _resume_metadata(**_kwargs):
        return {"resume_anchor": {"kind": "sentence", "index": 0}}

    monkeypatch.setattr(
        router.content_bundle_overlay_service,
        "fetch_resume_overlay_metadata",
        _resume_metadata,
    )

    async def _collocation_snapshot(**kwargs):
        assert kwargs["sentences"] == ["A sentence."]
        assert kwargs["anchor_hint"] == 0
        assert kwargs["resume_anchor"] == {"kind": "sentence", "index": 0}
        return CollocationBootstrapSnapshot(
            anchor_index=0,
            anchor_source="client_hint",
            start_index=0,
            end_index=0,
            requested_sentence_count=1,
            cache_hit_count=1,
            cache_miss_count=0,
            entries=[{"sentence_index": 0, "collocations": []}],
        )

    monkeypatch.setattr(
        router.collocation_bootstrap_service,
        "build_cached_snapshot",
        _collocation_snapshot,
    )

    result = await router.get_article_content(
        "epub:book:1",
        include_collocation_bootstrap=True,
        collocation_anchor_index=0,
        user_id="u1",
        db=_CacheableDB(),
    )

    assert result["study_highlights"] == ["overlayword"]
    assert result["unclear_sentences"] == [{"sentence_index": 0, "reason": "unclear"}]
    assert result["metadata"]["resume_anchor"] == {"kind": "sentence", "index": 0}
    assert result["collocation_bootstrap"]["cache_hit_count"] == 1
    assert core_payload["study_highlights"] == []
    assert "unclear_sentences" not in core_payload
    assert "collocation_bootstrap" not in core_payload
    assert core_payload["metadata"] == {"filename": "book.epub"}

    async def _collocation_failure(**_kwargs):
        raise RuntimeError("cache unavailable")

    monkeypatch.setattr(
        router.collocation_bootstrap_service,
        "build_cached_snapshot",
        _collocation_failure,
    )
    fail_open_result = await router.get_article_content(
        "epub:book:1",
        include_collocation_bootstrap=True,
        collocation_anchor_index=0,
        user_id="u1",
        db=_CacheableDB(),
    )
    assert "collocation_bootstrap" not in fail_open_result
    assert fail_open_result["metadata"]["resume_anchor"] == {
        "kind": "sentence",
        "index": 0,
    }

    async def _unexpected_page_snapshot(**_kwargs):
        raise AssertionError("page-mode EPUB must not query collocation caches")

    monkeypatch.setattr(
        router.collocation_bootstrap_service,
        "build_cached_snapshot",
        _unexpected_page_snapshot,
    )
    core_payload["metadata"] = {
        "filename": "book.epub",
        "progress_unit": "page",
        "content_profile": "fixed_layout",
    }
    page_result = await router.get_article_content(
        "epub:book:1",
        include_collocation_bootstrap=True,
        collocation_anchor_index=0,
        user_id="u1",
        db=_CacheableDB(),
    )
    assert "collocation_bootstrap" not in page_result


@pytest.mark.asyncio
async def test_get_content_asset_validates_and_dispatches(monkeypatch):
    monkeypatch.setattr(router, "parse_source_id", lambda _sid: None)
    with pytest.raises(HTTPException) as exc:
        await router.get_content_asset("bad", "img.png", user_id="u1", db=object())
    assert exc.value.status_code == 400

    monkeypatch.setattr(
        router,
        "parse_source_id",
        lambda _sid: SimpleNamespace(source_type="podcast", item_id="x", unit_index=1),
    )
    with pytest.raises(HTTPException) as exc2:
        await router.get_content_asset(
            "podcast:x:1", "img.png", user_id="u1", db=object()
        )
    assert exc2.value.status_code == 400

    monkeypatch.setattr(
        router,
        "parse_source_id",
        lambda _sid: SimpleNamespace(source_type="epub", item_id="book", unit_index=1),
    )

    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        assert _kwargs == {"source_id": "epub:book:1"}
        _ = user_id
        return item_reference

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )
    monkeypatch.setattr(
        router,
        "get_epub_image",
        lambda filename, image_path, **kwargs: (filename, image_path),
    )

    async def _artifact(*_args, **_kwargs):
        return "a" * 64

    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_artifact_key",
        _artifact,
    )
    assert await router.get_content_asset(
        "epub:book:1", "cover.png", user_id="u1", db=object()
    ) == ("book", "cover.png")


@pytest.mark.asyncio
async def test_get_content_bundle_rejects_unindexed_comic_without_provider_scan(
    monkeypatch,
    db_session,
):
    async def _fake_get_content(*_args, **_kwargs):
        raise AssertionError("unindexed comic bundle must not load provider content")

    class _Provider:
        def resolve_item_reference(self, item_reference):
            raise AssertionError(
                "unindexed comic bundle must not scan provider catalog"
            )

    monkeypatch.setattr(router, "ComicProvider", _Provider)
    monkeypatch.setattr(router.content_service, "get_content", _fake_get_content)

    with pytest.raises(HTTPException) as exc:
        await router.get_content_bundle("comic:comic-id:0", user_id="u1", db=db_session)

    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_get_content_bundle_resolves_indexed_comic_without_provider_scan(
    db_session,
    monkeypatch,
    tmp_path,
):
    (tmp_path / "comic.cbz").write_bytes(b"placeholder")
    await _seed_indexed_comic_source_item(db_session, filename="comic.cbz")

    async def _fake_get_content(source_type, **params):
        assert source_type.value == "comic"
        assert params == {
            "filename": "comic.cbz",
            "unit_index": 0,
            "item_id": "comic-id",
        }
        return ContentBundle(
            id="comic:comic-id:0",
            source_type=source_type,
            title="Indexed Comic",
            blocks=[],
            metadata={"content_profile": "image_pages", "progress_unit": "page"},
        )

    class _Provider:
        def __init__(self):
            self.repository = ComicLibraryRepository(
                main_dir=tmp_path,
                local_dir=tmp_path / "local",
            )

        def resolve_item_reference(self, _item_reference):
            raise AssertionError("indexed comic bundle must not scan provider catalog")

    monkeypatch.setattr(router, "ComicProvider", _Provider)
    monkeypatch.setattr(router.content_service, "get_content", _fake_get_content)

    result = await router.get_content_bundle(
        "comic:comic-id:0", user_id="u1", db=db_session
    )

    assert result["id"] == "comic:comic-id:0"
    assert result["title"] == "Indexed Comic"


@pytest.mark.asyncio
async def test_get_content_bundle_supports_indexed_pdf(db_session, monkeypatch):
    await _seed_indexed_pdf_source_item(
        db_session,
        pdf_load_policy={
            "version": 1,
            "mode": "verified_flat_direct",
            "page_count": 2,
        },
    )

    async def _fake_get_content(source_type, **params):
        assert source_type.value == "pdf"
        assert params == {
            "filename": "sample.pdf",
            "unit_index": 0,
            "item_id": "pdf-item",
            "include_text_layer": False,
            "text_layer_min_page": None,
            "text_layer_max_page": None,
            "document_revision": "sha256:" + "a" * 64,
            "expected_source_size_bytes": None,
            "expected_source_mtime_ns": None,
        }
        return ContentBundle(
            id="pdf:pdf-item:0",
            source_type=source_type,
            title="Indexed PDF",
            blocks=[
                ContentBlock(
                    type="image",
                    block_id="p0",
                    page_index=0,
                    image_path="pages/0",
                )
            ],
            full_text="",
            metadata={
                "content_profile": "fixed_layout",
                "progress_unit": "page",
                "page_refs": [{"asset_path": "pages/0", "width": 240}],
            },
        )

    monkeypatch.setattr(router.content_service, "get_content", _fake_get_content)

    result = await router.get_content_bundle(
        "pdf:pdf-item:0", user_id="u1", db=db_session
    )

    assert result["id"] == "pdf:pdf-item:0"
    assert result["source_type"] == "pdf"
    assert result["metadata"]["progress_unit"] == "page"
    assert result["metadata"]["document_revision"] == "sha256:" + "a" * 64
    assert result["metadata"]["pdf_load_policy"] == {
        "version": 1,
        "mode": "verified_flat_direct",
        "page_count": 2,
    }
    assert result["sentence_count"] == 0


@pytest.mark.asyncio
async def test_get_content_bundle_maps_pdf_text_window_limit_to_bad_request(
    db_session, monkeypatch
):
    await _seed_indexed_pdf_source_item(db_session)

    async def _reject_text_window(*_args, **_kwargs):
        raise ValueError("PDF text layer page limit exceeded")

    monkeypatch.setattr(router.content_service, "get_content", _reject_text_window)

    with pytest.raises(HTTPException) as exc:
        await router.get_content_bundle(
            "pdf:pdf-item:0",
            include_text_layer=True,
            text_layer_min_page=0,
            text_layer_max_page=99,
            user_id="u1",
            db=db_session,
        )

    assert exc.value.status_code == 400
    assert exc.value.detail == "PDF text layer page limit exceeded"


@pytest.mark.asyncio
async def test_get_content_bundle_rejects_stale_pdf_unit_revision(
    db_session, monkeypatch
):
    await _seed_indexed_pdf_source_item(
        db_session,
        document_revision="sha256:" + "b" * 64,
        unit_document_revision="sha256:" + "a" * 64,
    )

    async def _fake_get_content(*_args, **_kwargs):
        raise AssertionError("stale PDF unit must not load provider content")

    monkeypatch.setattr(router.content_service, "get_content", _fake_get_content)

    with pytest.raises(HTTPException) as exc:
        await router.get_content_bundle("pdf:pdf-item:0", user_id="u1", db=db_session)

    assert exc.value.status_code == 409
    assert exc.value.code == "pdf.revision.unavailable"


@pytest.mark.asyncio
async def test_get_content_bundle_rejects_unindexed_pdf_without_provider_scan(
    monkeypatch,
):
    async def _fake_get_content(*_args, **_kwargs):
        raise AssertionError("unindexed PDF bundle must not load provider content")

    class _Provider:
        def resolve_item_reference(self, item_reference):
            raise AssertionError("unindexed PDF bundle must not scan provider catalog")

    async def _resolve_indexed_pdf_resource(*_args, **_kwargs):
        return None

    monkeypatch.setattr(router, "PdfProvider", _Provider)
    monkeypatch.setattr(router.content_service, "get_content", _fake_get_content)
    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_pdf_resource",
        _resolve_indexed_pdf_resource,
    )

    with pytest.raises(HTTPException) as exc:
        await router.get_content_bundle("pdf:pdf-id:0", user_id="u1", db=object())

    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_get_content_asset_rejects_unindexed_comic_without_provider_scan(
    monkeypatch,
    db_session,
):
    class _Provider:
        def resolve_item_reference(self, item_reference):
            raise AssertionError("unindexed comic asset must not scan provider catalog")

        def get_image(self, filename, image_path, *, item_id=None):
            raise AssertionError("unindexed comic asset must not load provider content")

    monkeypatch.setattr(router, "ComicProvider", _Provider)
    monkeypatch.setattr(
        router,
        "get_indexed_comic_cover_thumbnail_metadata",
        _missing_indexed_comic_cover_thumb,
        raising=False,
    )

    with pytest.raises(HTTPException) as exc:
        await router.get_content_asset(
            "comic:comic-id:0", "pages/0", user_id="u1", db=db_session
        )

    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_get_content_asset_resolves_indexed_comic_without_provider_scan(
    db_session,
    monkeypatch,
    tmp_path,
):
    (tmp_path / "comic.cbz").write_bytes(b"placeholder")
    await _seed_indexed_comic_source_item(db_session, filename="comic.cbz")

    class _Provider:
        def __init__(self):
            self.repository = ComicLibraryRepository(
                main_dir=tmp_path,
                local_dir=tmp_path / "local",
            )

        def resolve_item_reference(self, _item_reference):
            raise AssertionError("indexed comic asset must not scan provider catalog")

        def get_image(self, filename, image_path, *, item_id=None):
            assert filename == "comic.cbz"
            assert image_path == "pages/0"
            assert item_id == "comic-id"
            return b"indexed-page", "image/jpeg"

    monkeypatch.setattr(router, "ComicProvider", _Provider)
    monkeypatch.setattr(
        router,
        "get_indexed_comic_cover_thumbnail_metadata",
        _missing_indexed_comic_cover_thumb,
        raising=False,
    )

    response = await router.get_content_asset(
        "comic:comic-id:0", "pages/0", user_id="u1", db=db_session
    )

    assert response.body == b"indexed-page"
    assert response.media_type == "image/jpeg"


@pytest.mark.asyncio
async def test_get_content_asset_supports_indexed_pdf_page(db_session, monkeypatch):
    await _seed_indexed_pdf_source_item(db_session)

    class _Provider:
        def resolve_item_reference(self, _item_reference):
            raise AssertionError("indexed PDF asset must not scan provider catalog")

        def get_page_image(
            self,
            filename,
            asset_path,
            *,
            item_id=None,
            expected_document_revision=None,
            expected_source_size_bytes=None,
            expected_source_mtime_ns=None,
        ):
            assert filename == "sample.pdf"
            assert asset_path == "pages/0"
            assert item_id == "pdf-item"
            assert expected_document_revision == "sha256:" + "a" * 64
            assert expected_source_size_bytes is None
            assert expected_source_mtime_ns is None
            return b"png", "image/png"

    monkeypatch.setattr(router, "PdfProvider", _Provider)

    response = await router.get_content_asset(
        "pdf:pdf-item:0", "pages/0", user_id="u1", db=db_session
    )

    assert response.media_type == "image/png"
    assert response.body == b"png"
    assert response.headers["cache-control"] == "private, no-cache"


@pytest.mark.asyncio
async def test_get_content_asset_supports_indexed_pdf_thumbnail(
    db_session, monkeypatch
):
    revision = "sha256:" + "a" * 64
    await _seed_indexed_pdf_source_item(db_session, document_revision=revision)

    class _Provider:
        def get_page_image(
            self,
            filename,
            asset_path,
            *,
            item_id=None,
            expected_document_revision=None,
            expected_source_size_bytes=None,
            expected_source_mtime_ns=None,
        ):
            assert filename == "sample.pdf"
            assert asset_path == "page-thumbnails/v1/0"
            assert item_id == "pdf-item"
            assert expected_document_revision == revision
            assert expected_source_size_bytes is None
            assert expected_source_mtime_ns is None
            return b"webp", "image/webp"

    monkeypatch.setattr(router, "PdfProvider", _Provider)

    response = await router.get_content_asset(
        "pdf:pdf-item:0",
        "page-thumbnails/v1/0",
        document_revision=revision,
        user_id="u1",
        db=db_session,
    )

    assert response.media_type == "image/webp"
    assert response.body == b"webp"
    assert response.headers["cache-control"] == ("private, max-age=31536000, immutable")


@pytest.mark.asyncio
async def test_get_content_asset_returns_stable_pdf_runtime_overload(
    db_session, monkeypatch
):
    await _seed_indexed_pdf_source_item(db_session)

    class _Provider:
        def get_page_image(self, *_args, **_kwargs):
            raise router.PdfRuntimeBusyError()

    monkeypatch.setattr(router, "PdfProvider", _Provider)

    with pytest.raises(router.ApplicationError) as exc:
        await router.get_content_asset(
            "pdf:pdf-item:0",
            "pages/0",
            user_id="u1",
            db=db_session,
        )

    assert exc.value.status_code == 503
    assert exc.value.code == "pdf.runtime.busy"
    assert exc.value.retryable is True
    assert int(exc.value.headers["Retry-After"]) >= 1


@pytest.mark.asyncio
async def test_get_content_asset_uses_revision_addressed_pdf_page_cache(
    db_session, monkeypatch
):
    revision = "sha256:" + "a" * 64
    await _seed_indexed_pdf_source_item(db_session, document_revision=revision)

    class _Provider:
        def get_page_image(self, filename, asset_path, **_kwargs):
            return b"png", "image/png"

    monkeypatch.setattr(router, "PdfProvider", _Provider)

    response = await router.get_content_asset(
        "pdf:pdf-item:0",
        "pages/0",
        document_revision=revision,
        user_id="u1",
        db=db_session,
    )

    content_revision = hashlib.sha256(b"png").hexdigest()
    assert response.headers["cache-control"] == "private, max-age=0"
    assert response.headers["x-noquitlingo-local-retention"] == "v1"
    assert response.headers["x-noquitlingo-content-key"] == (
        f"page-image/pdf%3Apdf-item%3A0/pages%2F0/{revision}"
    )
    assert response.headers["x-noquitlingo-content-revision"] == content_revision
    assert response.headers["etag"] == f'"{content_revision}"'
    assert set(response.headers["vary"].split(", ")) == {
        "Authorization",
        "X-NoQuitLingo-Local-Profile-ID",
        "X-NoQuitLingo-Delivery-Capability",
        "Accept-Encoding",
        "X-NoQuitLingo-Accept-Delivery",
    }


@pytest.mark.asyncio
async def test_get_content_asset_rejects_requested_stale_pdf_revision(
    db_session, monkeypatch
):
    await _seed_indexed_pdf_source_item(
        db_session,
        document_revision="sha256:" + "b" * 64,
    )

    class _Provider:
        def get_page_image(self, *_args, **_kwargs):
            raise AssertionError("stale revision must be rejected before render")

    monkeypatch.setattr(router, "PdfProvider", _Provider)

    with pytest.raises(HTTPException) as exc:
        await router.get_content_asset(
            "pdf:pdf-item:0",
            "pages/0",
            document_revision="sha256:" + "a" * 64,
            user_id="u1",
            db=db_session,
        )

    assert exc.value.status_code == 409
    assert exc.value.code == "pdf.revision.changed"
    assert exc.value.safe_params == {
        "current_document_revision": "sha256:" + "b" * 64,
    }


@pytest.mark.asyncio
async def test_get_content_asset_supports_indexed_pdf_document(
    db_session, monkeypatch, tmp_path
):
    pdf_path = tmp_path / "sample.pdf"
    pdf_bytes = b"%PDF-1.7\n0123456789\n%%EOF\n"
    pdf_path.write_bytes(pdf_bytes)
    document_revision = _pdf_revision_for_bytes(pdf_bytes)
    await _seed_indexed_pdf_source_item(
        db_session,
        document_revision=document_revision,
    )

    class _Provider:
        def resolve_item_reference(self, _item_reference):
            raise AssertionError("indexed PDF document must not scan provider catalog")

        def get_document_file(self, filename, *, item_id=None):
            assert filename == "sample.pdf"
            assert item_id == "pdf-item"
            return pdf_path

    monkeypatch.setattr(router, "PdfProvider", _Provider)

    response = await router.get_content_asset(
        "pdf:pdf-item:0", "document", user_id="u1", db=db_session
    )

    assert isinstance(response, StreamingResponse)
    assert response.media_type == "application/pdf"
    assert await _response_body(response) == pdf_bytes
    assert response.headers["accept-ranges"] == "bytes"
    assert response.headers["content-encoding"] == "identity"
    assert response.headers["content-length"] == str(len(pdf_bytes))
    assert response.headers["cache-control"].startswith("private")
    assert response.headers["etag"] == (
        '"' + document_revision.removeprefix("sha256:") + '"'
    )


def test_pdf_document_response_bypasses_gzip_middleware(tmp_path):
    pdf_path = tmp_path / "sample.pdf"
    pdf_bytes = b"%PDF-1.7\n" + b"0" * 2048 + b"\n%%EOF\n"
    pdf_path.write_bytes(pdf_bytes)
    document_revision = _pdf_revision_for_bytes(pdf_bytes)
    app = FastAPI()
    app.add_middleware(GZipMiddleware, minimum_size=1000)

    @app.get("/document")
    def get_document():
        return router._serve_pdf_document_asset(
            pdf_path,
            range_header=None,
            is_head=False,
            document_revision=document_revision,
        )

    with TestClient(app) as client:
        response = client.get(
            "/document",
            headers={"Accept-Encoding": "gzip"},
        )

    assert response.status_code == 200
    assert response.content == pdf_bytes
    assert response.headers["content-encoding"] == "identity"
    assert response.headers["content-length"] == str(len(pdf_bytes))


@pytest.mark.asyncio
async def test_get_content_asset_rejects_pdf_file_changed_after_index(
    db_session, monkeypatch, tmp_path
):
    pdf_path = tmp_path / "sample.pdf"
    pdf_path.write_bytes(b"indexed bytes")
    indexed_bytes = b"indexed bytes"
    indexed_stat = pdf_path.stat()
    indexed_revision = _pdf_revision_for_bytes(indexed_bytes)
    await _seed_indexed_pdf_source_item(
        db_session,
        document_revision=indexed_revision,
        source_size_bytes=indexed_stat.st_size,
        source_mtime_ns=indexed_stat.st_mtime_ns,
    )
    pdf_path.write_bytes(b"replacement bytes with another size")

    class _Provider:
        def get_document_file(self, filename, *, item_id=None):
            return pdf_path

    monkeypatch.setattr(router, "PdfProvider", _Provider)

    with pytest.raises(HTTPException) as exc:
        await router.get_content_asset(
            "pdf:pdf-item:0",
            "document",
            document_revision=indexed_revision,
            user_id="u1",
            db=db_session,
        )

    assert exc.value.status_code == 409
    assert exc.value.code == "pdf.revision.changed"


@pytest.mark.asyncio
async def test_get_content_asset_supports_indexed_pdf_document_range(
    db_session, monkeypatch, tmp_path
):
    pdf_path = tmp_path / "sample.pdf"
    pdf_bytes = b"0123456789"
    pdf_path.write_bytes(pdf_bytes)
    await _seed_indexed_pdf_source_item(
        db_session,
        document_revision=_pdf_revision_for_bytes(pdf_bytes),
    )

    class _Provider:
        def get_document_file(self, filename, *, item_id=None):
            assert filename == "sample.pdf"
            assert item_id == "pdf-item"
            return pdf_path

    monkeypatch.setattr(router, "PdfProvider", _Provider)

    response = await router.get_content_asset(
        "pdf:pdf-item:0",
        "document",
        user_id="u1",
        db=db_session,
        range_header="bytes=2-5",
    )

    assert isinstance(response, StreamingResponse)
    assert response.status_code == 206
    assert await _response_body(response) == b"2345"
    assert response.headers["accept-ranges"] == "bytes"
    assert response.headers["content-encoding"] == "identity"
    assert response.headers["content-range"] == "bytes 2-5/10"
    assert response.headers["content-length"] == "4"


@pytest.mark.asyncio
async def test_get_content_asset_streams_pdf_document_in_bounded_chunks(
    db_session, monkeypatch, tmp_path
):
    pdf_path = tmp_path / "sample.pdf"
    pdf_bytes = b"0123456789"
    pdf_path.write_bytes(pdf_bytes)
    await _seed_indexed_pdf_source_item(
        db_session,
        document_revision=_pdf_revision_for_bytes(pdf_bytes),
    )

    class _Provider:
        def get_document_file(self, filename, *, item_id=None):
            return pdf_path

    def _forbid_read_bytes(_path):
        raise AssertionError("PDF document responses must not use Path.read_bytes")

    monkeypatch.setattr(router, "PdfProvider", _Provider)
    monkeypatch.setattr(router, "_PDF_STREAM_CHUNK_SIZE", 3)
    monkeypatch.setattr(Path, "read_bytes", _forbid_read_bytes)

    response = await router.get_content_asset(
        "pdf:pdf-item:0", "document", user_id="u1", db=db_session
    )
    chunks = []
    async for chunk in response.body_iterator:
        chunks.append(chunk)

    assert chunks == [b"012", b"345", b"678", b"9"]


@pytest.mark.asyncio
async def test_get_content_asset_keeps_verified_snapshot_when_source_changes_mid_stream(
    db_session, monkeypatch, tmp_path
):
    pdf_path = tmp_path / "sample.pdf"
    pdf_bytes = b"0123456789"
    pdf_path.write_bytes(pdf_bytes)
    await _seed_indexed_pdf_source_item(
        db_session,
        document_revision=_pdf_revision_for_bytes(pdf_bytes),
    )

    class _Provider:
        def get_document_file(self, filename, *, item_id=None):
            return pdf_path

    monkeypatch.setattr(router, "PdfProvider", _Provider)
    monkeypatch.setattr(router, "_PDF_STREAM_CHUNK_SIZE", 3)
    response = await router.get_content_asset(
        "pdf:pdf-item:0", "document", user_id="u1", db=db_session
    )
    body_iterator = response.body_iterator

    assert await body_iterator.__anext__() == b"012"
    try:
        pdf_path.write_bytes(b"abcdefghij")
    except PermissionError:
        await body_iterator.aclose()
        pytest.skip("platform denies writes while the served descriptor is open")

    remaining = []
    async for chunk in body_iterator:
        remaining.append(chunk)
    assert b"".join(remaining) == b"3456789"


@pytest.mark.asyncio
async def test_pdf_streaming_response_releases_snapshot_on_disconnect(
    db_session, monkeypatch, tmp_path
):
    pdf_path = tmp_path / "sample.pdf"
    pdf_bytes = b"0123456789"
    pdf_path.write_bytes(pdf_bytes)
    await _seed_indexed_pdf_source_item(
        db_session,
        document_revision=_pdf_revision_for_bytes(pdf_bytes),
    )

    class _Provider:
        def get_document_file(self, filename, *, item_id=None):
            return pdf_path

    monkeypatch.setattr(router, "PdfProvider", _Provider)
    response = await router.get_content_asset(
        "pdf:pdf-item:0", "document", user_id="u1", db=db_session
    )
    cleanup = response._cleanup

    async def _receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def _send(message):
        if message["type"] == "http.response.body":
            raise OSError("client disconnected")

    with pytest.raises(ClientDisconnect):
        await response(
            {
                "type": "http",
                "method": "GET",
                "path": "/api/content/asset",
                "headers": [],
                "asgi": {"version": "3.0", "spec_version": "2.4"},
            },
            _receive,
            _send,
        )

    assert cleanup._file.closed is True
    assert cleanup._snapshot._released is True


@pytest.mark.asyncio
async def test_get_content_asset_rejects_oversized_pdf_document(
    db_session, monkeypatch, tmp_path
):
    pdf_path = tmp_path / "sample.pdf"
    pdf_bytes = b"0123456789"
    pdf_path.write_bytes(pdf_bytes)
    await _seed_indexed_pdf_source_item(
        db_session,
        document_revision=_pdf_revision_for_bytes(pdf_bytes),
    )

    class _Provider:
        def get_document_file(self, filename, *, item_id=None):
            return pdf_path

    monkeypatch.setattr(router, "PdfProvider", _Provider)
    monkeypatch.setattr(router, "_MAX_PDF_DOCUMENT_BYTES", 9)

    with pytest.raises(router.ApplicationError) as exc:
        await router.get_content_asset(
            "pdf:pdf-item:0", "document", user_id="u1", db=db_session
        )

    assert exc.value.status_code == 413
    assert exc.value.code == "pdf.document.too.large"
    assert exc.value.safe_params == {"max_bytes": 9}


@pytest.mark.asyncio
async def test_get_content_asset_closes_db_before_pdf_file_work(monkeypatch, tmp_path):
    pdf_path = tmp_path / "sample.pdf"
    pdf_bytes = b"0123456789"
    pdf_path.write_bytes(pdf_bytes)
    document_revision = _pdf_revision_for_bytes(pdf_bytes)
    events: list[str] = []

    class _DB:
        async def close(self):
            events.append("db_closed")

    async def _resolve(_db, *, user_id, item_reference):
        events.append("resolved")
        return router.content_index_query_service.IndexedPdfResource(
            filename="sample.pdf",
            document_revision=document_revision,
            source_size_bytes=None,
            source_mtime_ns=None,
            page_count=1,
        )

    class _Provider:
        def get_document_file(self, filename, *, item_id=None):
            assert events == ["resolved", "db_closed"]
            return pdf_path

    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_pdf_resource",
        _resolve,
    )
    monkeypatch.setattr(router, "PdfProvider", _Provider)

    response = await router.get_content_asset(
        "pdf:pdf-item:0", "document", user_id="u1", db=_DB()
    )

    assert await _response_body(response) == b"0123456789"


@pytest.mark.asyncio
async def test_get_content_asset_rejects_invalid_pdf_document_range(
    db_session, monkeypatch, tmp_path
):
    pdf_path = tmp_path / "sample.pdf"
    pdf_bytes = b"0123456789"
    pdf_path.write_bytes(pdf_bytes)
    await _seed_indexed_pdf_source_item(
        db_session,
        document_revision=_pdf_revision_for_bytes(pdf_bytes),
    )

    class _Provider:
        def get_document_file(self, filename, *, item_id=None):
            return pdf_path

    monkeypatch.setattr(router, "PdfProvider", _Provider)

    with pytest.raises(router.ApplicationError) as exc:
        await router.get_content_asset(
            "pdf:pdf-item:0",
            "document",
            user_id="u1",
            db=db_session,
            range_header="bytes=20-25",
        )

    assert exc.value.status_code == 416
    assert exc.value.code == "pdf.range.not.satisfiable"
    assert exc.value.safe_params == {"size_bytes": len(pdf_bytes)}


def test_get_content_asset_route_supports_pdf_document_head(monkeypatch, tmp_path):
    pdf_path = tmp_path / "sample.pdf"
    pdf_bytes = b"0123456789"
    pdf_path.write_bytes(pdf_bytes)
    document_revision = _pdf_revision_for_bytes(pdf_bytes)

    async def _resolve(_db, *, user_id, item_reference):
        assert user_id == "u1"
        assert item_reference == "pdf-item"
        return router.content_index_query_service.IndexedPdfResource(
            filename="sample.pdf",
            document_revision=document_revision,
            source_size_bytes=None,
            source_mtime_ns=None,
            page_count=2,
        )

    class _Provider:
        def get_document_file(self, filename, *, item_id=None):
            assert filename == "sample.pdf"
            assert item_id == "pdf-item"
            return pdf_path

    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_pdf_resource",
        _resolve,
    )
    monkeypatch.setattr(router, "PdfProvider", _Provider)

    response = _content_bundle_test_client().head(
        "/api/content/asset",
        params={"source_id": "pdf:pdf-item:0", "path": "document"},
    )

    assert response.status_code == 200
    assert response.content == b""
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["accept-ranges"] == "bytes"
    assert response.headers["content-length"] == "10"


@pytest.mark.asyncio
async def test_get_content_asset_rejects_pdf_non_page_asset(db_session, monkeypatch):
    await _seed_indexed_pdf_source_item(db_session)

    class _Provider:
        def get_page_image(self, *_args, **_kwargs):
            raise AssertionError(
                "invalid PDF asset path must be rejected before render"
            )

    monkeypatch.setattr(router, "PdfProvider", _Provider)

    with pytest.raises(HTTPException) as exc:
        await router.get_content_asset(
            "pdf:pdf-item:0", "sample.pdf", user_id="u1", db=db_session
        )

    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_get_content_asset_rejects_unindexed_comic_cover_without_provider_scan(
    monkeypatch,
    db_session,
):
    class _Provider:
        def resolve_item_reference(self, item_reference):
            raise AssertionError("unindexed comic cover must not scan provider catalog")

        def get_cover_thumbnail(self, filename, *, item_id=None):
            raise AssertionError("unindexed comic cover must not load provider content")

    monkeypatch.setattr(router, "ComicProvider", _Provider)
    monkeypatch.setattr(
        router,
        "get_indexed_comic_cover_thumbnail_metadata",
        _missing_indexed_comic_cover_thumb,
        raising=False,
    )

    with pytest.raises(HTTPException) as exc:
        await router.get_content_asset(
            "comic:comic-id:0", "cover-thumb", user_id="u1", db=db_session
        )

    assert exc.value.status_code == 404


def test_get_content_asset_route_serves_exact_epub_asset_path(monkeypatch):
    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        assert user_id == "u1"
        assert item_reference == "book"
        return item_reference

    class _Provider:
        def get_image(self, filename, image_path, *, expected_artifact_key):
            assert filename == "book"
            assert image_path == "Images/a.jpg"
            assert expected_artifact_key == "a" * 64
            return (b"asset-bytes", "image/jpeg")

    import app.services.content_providers.epub_provider as epub_provider_module

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )
    monkeypatch.setattr(epub_provider_module, "EpubProvider", _Provider)

    async def _artifact(*_args, **_kwargs):
        return "a" * 64

    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_artifact_key",
        _artifact,
    )

    response = _content_bundle_test_client().get(
        "/api/content/asset",
        params={"source_id": "epub:book:1", "path": "Images/a.jpg"},
    )

    assert response.status_code == 200
    assert response.content == b"asset-bytes"
    assert response.headers["cache-control"] == "private, no-cache"
    assert response.headers["content-type"] == "image/jpeg"


def test_get_content_asset_route_rejects_traversal_path(monkeypatch):
    dispatched = {"access": False, "asset": False}

    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        dispatched["access"] = True
        return item_reference

    def _serve_traversal(**_kwargs):
        dispatched["asset"] = True
        return router.Response(content=b"secret", media_type="text/plain")

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )
    monkeypatch.setattr(router, "get_epub_image", _serve_traversal)

    response = _content_bundle_test_client().get(
        "/api/content/asset",
        params={"source_id": "epub:book:1", "path": "../secret"},
    )

    assert response.status_code == 400
    assert response.content != b"secret"
    assert dispatched == {"access": False, "asset": False}


@pytest.mark.parametrize(
    "unsafe_path",
    [
        "C:/Images/panel.jpg",
        "http://example.com/a.jpg",
        "%252e%252e%252Fsecret.txt",
    ],
)
def test_get_content_asset_route_rejects_provider_invalid_paths_before_dispatch(
    monkeypatch, unsafe_path
):
    dispatched = {"access": False, "asset": False}

    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        dispatched["access"] = True
        return item_reference

    class _Provider:
        def get_image(self, _filename, _image_path):
            dispatched["asset"] = True
            return None

    import app.services.content_providers.epub_provider as epub_provider_module

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )
    monkeypatch.setattr(epub_provider_module, "EpubProvider", _Provider)

    client = _content_bundle_test_client()
    if unsafe_path.startswith("%"):
        response = client.get(
            f"/api/content/asset?source_id=epub:book:1&path={unsafe_path}"
        )
    else:
        response = client.get(
            "/api/content/asset",
            params={"source_id": "epub:book:1", "path": unsafe_path},
        )

    assert response.status_code == 400
    assert dispatched == {"access": False, "asset": False}


@pytest.mark.asyncio
async def test_get_article_content_success_with_highlights_and_sentences(monkeypatch):
    bundle = ContentBundle(
        id="epub:book:0",
        source_type="epub",
        title="Chapter 1",
        full_text="alpha beta gamma",
        metadata={"k": "v", "artifact_key": "a" * 64},
        blocks=[
            ContentBlock(type="heading", text="H1"),
            ContentBlock(type="paragraph", text="P1", sentences=["S1", "S2"]),
            ContentBlock(type="paragraph", text="P2", sentences=["S3"]),
        ],
    )

    async def _fake_get_content(
        _source_type, filename, chapter_index, expected_artifact_key
    ):
        assert filename == "book"
        assert chapter_index == 0
        assert expected_artifact_key == "a" * 64
        return bundle

    monkeypatch.setattr(router, "parse_epub_source_id", lambda _sid: ("book", 0))
    monkeypatch.setattr(router.content_service, "get_content", _fake_get_content)

    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        _ = user_id
        return item_reference

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )

    async def _resolve_artifact_key(*_args, **_kwargs):
        return "a" * 64

    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_artifact_key",
        _resolve_artifact_key,
    )

    import app.services.learning.word_list_service as word_list_module

    class _WordListService:
        async def identify_words_in_text(self, **_kwargs):
            return ["alpha", "beta"]

    monkeypatch.setattr(word_list_module, "word_list_service", _WordListService())

    class _ArticleDB(_FakeDB):
        async def scalar(self, _stmt):
            # No persisted alias controls for this indexed unit.
            return None

    class _NavigationResult(_ExecResult):
        def one_or_none(self):
            return self.first()

    db = cast(
        Any,
        _ArticleDB(
            [
                _ExecResult([(["alpha", "MasteredWord"], ["cool phrase"])]),
                _ExecResult(
                    [
                        ("lookup phrase", "epub:book:0"),
                        ("MasteredLookup", "epub:book:0"),
                    ]
                ),
                _ExecResult(
                    [
                        (
                            1,
                            "unclear",
                            "grammar",
                            [{"action": "simplify_stage", "stage": 2}],
                        )
                    ]
                ),
                _ExecResult([("word", "masteredword"), ("word", "masteredlookup")]),
                _ExecResult(
                    [
                        SimpleNamespace(
                            anchor_kind="sentence",
                            anchor_index=1,
                        )
                    ]
                ),
                _NavigationResult(
                    [
                        SimpleNamespace(
                            previous_source_id=None,
                            previous_title=None,
                            next_source_id=None,
                            next_title=None,
                        )
                    ]
                ),
            ]
        ),
    )

    out = await router.get_article_content(
        source_id="epub:book:0",
        include_sentences=True,
        book_code="nce1",
        min_sequence=1,
        max_sequence=20,
        user_id="u1",
        db=db,
    )

    assert out["id"] == "epub:book:0"
    assert out["highlights"] == ["alpha", "beta"]
    assert set(out["study_highlights"]) == {"alpha", "cool phrase", "lookup phrase"}
    assert out["unclear_sentences"][0]["max_simplify_stage"] == 2
    assert out["sentence_count"] == 3
    assert out["sentences"][2]["text"] == "S3"
    assert out["metadata"]["resume_anchor"] == {"kind": "sentence", "index": 1}
    assert out["metadata"]["resume_progress_current"] == 2
    assert out["metadata"]["resume_progress_total"] == 3
    assert "resume_sentence_index" not in out["metadata"]
    assert "resume_progress_count" not in out["metadata"]
    assert "resume_locator" not in out["metadata"]

    assert not db._results


@pytest.mark.asyncio
async def test_get_article_content_resolves_v2_alias_before_core_cache(monkeypatch):
    bundle = ContentBundle(
        id="epub:stable-book@u4:9",
        source_type="epub",
        title="Logical Chapter",
        full_text="alpha beta gamma",
        metadata={"unit_model_version": 3, "artifact_key": "a" * 64},
        blocks=[ContentBlock(type="paragraph", text="P1", sentences=["S1"])],
    )

    async def _fake_get_content(
        _source_type, filename, chapter_index, expected_artifact_key
    ):
        assert filename == "resolved.epub"
        assert chapter_index == 9
        assert expected_artifact_key == "a" * 64
        return bundle

    async def _resolve_progress(_db, **_kwargs):
        return SimpleNamespace(canonical_source_id="epub:stable-book@u4:9")

    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        assert item_reference == "stable-book"
        return "resolved.epub"

    async def _resolve_artifact_key(*_args, **_kwargs):
        return "a" * 64

    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_artifact_key",
        _resolve_artifact_key,
    )

    cache_get_keys = []

    class _Cache:
        def namespaced(self, *parts):
            return "|".join(str(part) for part in parts)

        async def get(self, key):
            cache_get_keys.append(key)
            return None

        async def set(self, *_args, **_kwargs):
            return None

        async def get_version(self, *_args, **_kwargs):
            return 0

    async def _build_study_overlay(**_kwargs):
        return {"study_highlights": [], "unclear_sentences": []}

    async def _fetch_resume_overlay(**_kwargs):
        return {}

    monkeypatch.setattr(router.content_service, "get_content", _fake_get_content)
    monkeypatch.setattr(
        router.content_progress_service,
        "resolve_content_unit_progress_metadata",
        _resolve_progress,
    )
    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )
    monkeypatch.setattr(router, "cache_service", _Cache())
    monkeypatch.setattr(
        router.content_bundle_overlay_service,
        "build_study_overlay_for_source",
        _build_study_overlay,
    )
    monkeypatch.setattr(
        router.content_bundle_overlay_service,
        "fetch_resume_overlay_metadata",
        _fetch_resume_overlay,
    )

    out = await router.get_article_content(
        source_id="epub:stable-book@u2:2",
        include_sentences=True,
        user_id="u1",
        db=_FakeDB([]),
    )

    assert out["id"] == "epub:stable-book@u4:9"
    core_keys = [key for key in cache_get_keys if "bundle_core" in key]
    assert any("epub:stable-book@u4:9" in key for key in core_keys)
    assert all("schema|3" in key for key in core_keys)
    assert all(f"artifact|{'a' * 64}" in key for key in core_keys)
    assert not any("epub:stable-book@u2:2" in key for key in core_keys)
    assert not any("epub:resolved.epub:2" in key for key in core_keys)


@pytest.mark.asyncio
async def test_get_article_content_coalesces_concurrent_core_cache_misses(monkeypatch):
    build_started = asyncio.Event()
    release_build = asyncio.Event()
    build_calls = 0

    bundle = ContentBundle(
        id="epub:stable-book@u2:2",
        source_type="epub",
        title="Logical Chapter",
        full_text="alpha beta gamma",
        metadata={"unit_model_version": 2, "artifact_key": "a" * 64},
        blocks=[ContentBlock(type="paragraph", text="P1", sentences=["S1"])],
    )

    async def _fake_get_content(
        _source_type, filename, chapter_index, expected_artifact_key
    ):
        nonlocal build_calls
        assert filename == "resolved.epub"
        assert chapter_index == 2
        assert expected_artifact_key == "a" * 64
        build_calls += 1
        build_started.set()
        await release_build.wait()
        return bundle

    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        assert item_reference == "stable-book"
        return "resolved.epub"

    async def _resolve_progress(_db, **_kwargs):
        return SimpleNamespace(canonical_source_id="epub:stable-book@u2:2")

    async def _resolve_artifact_key(*_args, **_kwargs):
        return "a" * 64

    class _Cache:
        def __init__(self):
            self.store = {}

        def namespaced(self, *parts):
            return "|".join(str(part) for part in parts)

        async def get(self, key):
            return self.store.get(key)

        async def set(self, key, value, **_kwargs):
            self.store[key] = value

        async def get_version(self, *_args, **_kwargs):
            return 0

    async def _build_study_overlay(**_kwargs):
        return {"study_highlights": [], "unclear_sentences": []}

    async def _fetch_resume_overlay(**_kwargs):
        return {}

    monkeypatch.setattr(router.content_service, "get_content", _fake_get_content)
    monkeypatch.setattr(
        router.content_progress_service,
        "resolve_content_unit_progress_metadata",
        _resolve_progress,
    )
    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )
    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_artifact_key",
        _resolve_artifact_key,
    )
    monkeypatch.setattr(router, "cache_service", _Cache())
    monkeypatch.setattr(
        router.content_bundle_overlay_service,
        "build_study_overlay_for_source",
        _build_study_overlay,
    )
    monkeypatch.setattr(
        router.content_bundle_overlay_service,
        "fetch_resume_overlay_metadata",
        _fetch_resume_overlay,
    )

    first = asyncio.create_task(
        router.get_article_content(
            source_id="epub:stable-book@u2:2",
            include_sentences=True,
            user_id="u1",
            db=_FakeDB([]),
        )
    )
    await build_started.wait()
    second = asyncio.create_task(
        router.get_article_content(
            source_id="epub:stable-book@u2:2",
            include_sentences=True,
            user_id="u1",
            db=_FakeDB([]),
        )
    )
    await asyncio.sleep(0)

    release_build.set()
    results = await asyncio.gather(first, second)

    assert [result["id"] for result in results] == [
        "epub:stable-book@u2:2",
        "epub:stable-book@u2:2",
    ]
    assert build_calls == 1


@pytest.mark.asyncio
async def test_get_article_content_preserves_anchor_fields_in_flattened_sentences(
    monkeypatch, tmp_path
):
    epub_provider_module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_EPUB_DIR = tmp_path / "local"

    write_epub_fixture(
        tmp_path / "anchor-payload.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    "chapter",
                    "Text/chapter.xhtml",
                    "Anchor Payload",
                    "<h1>Anchor Payload</h1>"
                    "<p>First payload sentence is here with enough surrounding prose "
                    "to keep this fixture in the EPUB article list. Second payload "
                    "sentence follows with more words for the same reason.</p>",
                )
            ],
            spine_ids=["chapter"],
        ),
    )
    bundle = await provider.fetch(filename="anchor-payload.epub", chapter_index=0)

    payload = router._build_core_bundle_payload(bundle, include_sentences=True)

    assert payload["blocks"][1]["block_id"] == "b1"
    assert payload["blocks"][1]["anchor_id"] == f"{bundle.id}#b1"
    expected_first_sentence = (
        "First payload sentence is here with enough surrounding prose to keep this "
        "fixture in the EPUB article list."
    )
    assert payload["sentences"][0] == {
        "index": 0,
        "text": expected_first_sentence,
        "anchor_id": f"{bundle.id}#b1:s0",
        "block_id": "b1",
        "block_sentence_index": 0,
    }
    assert payload["sentences"][1]["index"] == 1
    assert payload["sentences"][1]["block_sentence_index"] == 1


@pytest.mark.asyncio
async def test_resume_overlay_returns_anchor_progress_metadata():
    db = cast(
        Any,
        _FakeDB(
            [_ExecResult([SimpleNamespace(anchor_kind="sentence", anchor_index=41)])]
        ),
    )

    metadata = (
        await router.content_bundle_overlay_service.fetch_resume_overlay_metadata(
            db=db,
            user_id="u1",
            source_id="epub:book:0",
            progress_total=100,
        )
    )

    assert metadata == {
        "resume_anchor": {"kind": "sentence", "index": 41},
        "resume_progress_current": 42,
        "resume_progress_total": 100,
    }


def test_bundle_page_progress_total_uses_dense_page_count():
    image_payload = {
        "metadata": {"progress_unit": "page", "content_profile": "image_pages"},
        "blocks": [
            {"type": "heading", "text": "Cover"},
            {"type": "image", "image_path": "a.jpg", "page_index": 0},
            {"type": "image", "image_path": "b.jpg", "page_index": 1},
        ],
        "sentence_count": 9,
    }
    assert router._get_progress_total_from_bundle_payload(image_payload) == 2

    fixed_layout_payload = {
        "metadata": {"progress_unit": "page", "content_profile": "fixed_layout"},
        "blocks": [
            {"type": "heading", "text": "Page One"},
            {"type": "paragraph", "text": "Fixed layout text."},
        ],
        "sentence_count": 9,
    }
    assert router._get_progress_total_from_bundle_payload(fixed_layout_payload) == 1


@pytest.mark.asyncio
async def test_get_article_content_handles_highlight_and_study_failures(monkeypatch):
    bundle = ContentBundle(
        id="epub:book:1",
        source_type="epub",
        title="Chapter 2",
        metadata={"artifact_key": "a" * 64},
        blocks=[],
        sentences=[ContentSentence(text="A"), ContentSentence(text="B")],
    )

    async def _fake_get_content(
        _source_type, filename, chapter_index, expected_artifact_key
    ):
        assert filename == "book"
        assert chapter_index == 1
        assert expected_artifact_key == "a" * 64
        return bundle

    monkeypatch.setattr(router, "parse_epub_source_id", lambda _sid: ("book", 1))
    monkeypatch.setattr(router.content_service, "get_content", _fake_get_content)

    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        _ = user_id
        return item_reference

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )

    async def _resolve_artifact_key(*_args, **_kwargs):
        return "a" * 64

    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_artifact_key",
        _resolve_artifact_key,
    )

    import app.services.learning.word_list_service as word_list_module

    class _WordListService:
        async def identify_words_in_text(self, **_kwargs):
            raise RuntimeError("highlight failed")

    monkeypatch.setattr(word_list_module, "word_list_service", _WordListService())

    class _ExplodingDB:
        async def execute(self, _stmt):
            raise RuntimeError("db failed")

    out = await router.get_article_content(
        source_id="epub:book:1",
        include_sentences=True,
        book_code="nce1",
        user_id="u1",
        db=cast(Any, _ExplodingDB()),
    )

    assert out["highlights"] == []
    assert out["unclear_sentences"] == []
    assert out["sentence_count"] == 2


@pytest.mark.asyncio
async def test_get_article_content_requires_active_artifact_without_building_candidate(
    monkeypatch,
):
    monkeypatch.setattr(router, "parse_epub_source_id", lambda _sid: ("book", 0))

    async def _resolve(*_args, **_kwargs):
        return "book.epub"

    async def _missing_key(*_args, **_kwargs):
        return None

    async def _no_blocker(*_args, **_kwargs):
        return None

    triggered: list[str] = []

    async def _trigger(reason: str):
        triggered.append(reason)

    async def _must_not_build(*_args, **_kwargs):
        raise AssertionError("bundle request must not build or activate a candidate")

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )
    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_artifact_key",
        _missing_key,
    )
    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_migration_blocker",
        _no_blocker,
    )
    monkeypatch.setattr(router, "_trigger_epub_reindex", _trigger)
    monkeypatch.setattr(router.content_service, "get_content", _must_not_build)

    with pytest.raises(HTTPException) as exc:
        await router.get_article_content(
            "epub:book:0", user_id="u1", db=cast(Any, object())
        )

    assert exc.value.status_code == 409
    assert triggered == ["missing_active_epub_artifact"]


@pytest.mark.asyncio
async def test_get_article_content_surfaces_terminal_migration_blocker_without_reindex(
    monkeypatch,
):
    monkeypatch.setattr(router, "parse_epub_source_id", lambda _sid: ("book", 0))

    async def _resolve(*_args, **_kwargs):
        return "book.epub"

    async def _missing_key(*_args, **_kwargs):
        return None

    blocker = {
        "code": "epub_migration_blocked",
        "message": "This book's learning positions could not be migrated safely.",
        "item_id": "book",
        "index_status": "migration_blocked",
        "error": "EPUB reference migration cannot commit",
    }

    async def _resolve_blocker(*_args, **_kwargs):
        return blocker

    triggered: list[str] = []

    async def _trigger(reason: str):
        triggered.append(reason)

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )
    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_artifact_key",
        _missing_key,
    )
    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_migration_blocker",
        _resolve_blocker,
    )
    monkeypatch.setattr(router, "_trigger_epub_reindex", _trigger)

    with pytest.raises(router.ApplicationError) as exc:
        await router.get_article_content(
            "epub:book:0", user_id="u1", db=cast(Any, object())
        )

    assert exc.value.status_code == 422
    assert exc.value.code == "epub.migration.blocked"
    assert exc.value.safe_params == {
        "index_status": "migration_blocked",
        "policy_version": None,
    }
    assert "error" not in exc.value.safe_params
    assert triggered == []


@pytest.mark.asyncio
async def test_core_bundle_rejects_bundle_from_different_artifact(monkeypatch):
    bundle = ContentBundle(
        id="epub:book:0",
        source_type="epub",
        title="Chapter",
        metadata={"artifact_key": "b" * 64},
    )

    async def _get_content(*_args, **_kwargs):
        return bundle

    monkeypatch.setattr(router.content_service, "get_content", _get_content)

    with pytest.raises(EpubArtifactConsistencyError, match="active index"):
        await router._build_epub_core_bundle_payload(
            core_cache_key="unused",
            resolved_filename="book.epub",
            chapter_index=0,
            include_sentences=False,
            can_use_cache=False,
            expected_artifact_key="a" * 64,
        )


@pytest.mark.asyncio
async def test_get_article_content_error_mapping(monkeypatch):
    async def _resolve_artifact_key(*_args, **_kwargs):
        return "a" * 64

    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_epub_artifact_key",
        _resolve_artifact_key,
    )
    monkeypatch.setattr(router, "parse_epub_source_id", lambda _sid: None)
    with pytest.raises(HTTPException) as exc:
        await router.get_article_content("bad", user_id="u1", db=cast(Any, object()))
    assert exc.value.status_code == 400
    assert "Invalid source_id format" in str(exc.value.detail)

    monkeypatch.setattr(router, "parse_epub_source_id", lambda _sid: ("book", 1))

    async def _raise_index(*_args, **_kwargs):
        raise IndexError("bad index")

    async def _raise_not_found(*_args, **_kwargs):
        raise FileNotFoundError("missing")

    async def _raise_generic(*_args, **_kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(router.content_service, "get_content", _raise_index)

    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        _ = user_id
        return item_reference

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )
    with pytest.raises(HTTPException) as exc2:
        await router.get_article_content(
            "epub:book:1", user_id="u1", db=cast(Any, object())
        )
    assert exc2.value.status_code == 400

    monkeypatch.setattr(router.content_service, "get_content", _raise_not_found)
    with pytest.raises(HTTPException) as exc3:
        await router.get_article_content(
            "epub:book:1", user_id="u1", db=cast(Any, object())
        )
    assert exc3.value.status_code == 404

    monkeypatch.setattr(router.content_service, "get_content", _raise_generic)
    with pytest.raises(HTTPException) as exc4:
        await router.get_article_content(
            "epub:book:1", user_id="u1", db=cast(Any, object())
        )
    assert exc4.value.status_code == 500


@pytest.mark.asyncio
async def test_get_content_asset_denies_inaccessible_epub(monkeypatch):
    monkeypatch.setattr(
        router,
        "parse_source_id",
        lambda _sid: SimpleNamespace(source_type="epub", item_id="book", unit_index=1),
    )

    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        _ = (user_id, item_reference)
        return None

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )

    with pytest.raises(HTTPException) as exc:
        await router.get_content_asset(
            "epub:book:1", "cover.png", user_id="u1", db=object()
        )
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_get_content_asset_serves_local_book_cover(monkeypatch):
    monkeypatch.setattr(
        router,
        "parse_source_id",
        lambda _sid: SimpleNamespace(
            source_type="local-book", item_id="local-book-1", unit_index=0
        ),
    )
    monkeypatch.setattr(
        router,
        "get_local_book_cover_asset",
        lambda item_id, asset_path, *, cover_metadata=None: (
            b"cover-bytes",
            "image/jpeg",
        ),
        raising=False,
    )

    async def _accessible_item(_db, *, user_id, local_book_id):
        assert user_id == "u1"
        assert local_book_id == "local-book-1"
        return SimpleNamespace(detail_json={"cover": {}})

    monkeypatch.setattr(
        router.source_subscription_service,
        "get_accessible_local_book_source_item",
        _accessible_item,
        raising=False,
    )

    response = await router.get_content_asset(
        "local-book:local-book-1:0", "cover", user_id="u1", db=object()
    )

    assert response.status_code == 200
    assert response.media_type == "image/jpeg"
    assert response.body == b"cover-bytes"
    assert response.headers["cache-control"] == "private, max-age=86400"


@pytest.mark.asyncio
async def test_get_content_asset_rejects_unindexed_comic_cover_thumb(
    monkeypatch, db_session
):
    class _Provider:
        def resolve_item_reference(self, item_reference):
            raise AssertionError("unindexed comic cover must not scan provider catalog")

        def get_image(self, _filename, _image_path, *, item_id=None):
            _ = item_id
            raise AssertionError("cover-thumb must be served from the thumbnail cache")

        def get_cover_thumbnail(self, filename, *, item_id=None):
            raise AssertionError("unindexed comic cover must not load provider content")

    monkeypatch.setattr(router, "ComicProvider", _Provider)
    monkeypatch.setattr(
        router,
        "get_indexed_comic_cover_thumbnail_metadata",
        _missing_indexed_comic_cover_thumb,
        raising=False,
    )

    with pytest.raises(HTTPException) as exc:
        await router.get_content_asset(
            "comic:comic-id:0", "cover-thumb", user_id="u1", db=db_session
        )

    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_get_content_asset_serves_indexed_comic_cover_thumb_without_provider_scan(
    monkeypatch,
):
    async def _indexed_thumb(_db, *, item_id, user_id):
        assert item_id == "comic-id"
        assert user_id == "u1"
        return {"thumbnail_asset_key": "comic/comic-id/thumb.webp"}

    def _read_thumb(metadata):
        assert metadata == {"thumbnail_asset_key": "comic/comic-id/thumb.webp"}
        return b"indexed-thumb", "image/webp"

    class _Provider:
        def __init__(self):
            raise AssertionError(
                "ComicProvider must not be used for indexed cover-thumb"
            )

    monkeypatch.setattr(
        router,
        "get_indexed_comic_cover_thumbnail_metadata",
        _indexed_thumb,
        raising=False,
    )
    monkeypatch.setattr(router, "get_comic_cover_thumbnail_asset", _read_thumb)
    monkeypatch.setattr(router, "ComicProvider", _Provider)

    response = await router.get_content_asset(
        "comic:comic-id:0", "cover-thumb", user_id="u1", db=object()
    )

    assert response.body == b"indexed-thumb"
    assert response.media_type == "image/webp"
    assert response.headers["cache-control"] == "private, no-store"


@pytest.mark.asyncio
async def test_get_content_asset_does_not_fallback_for_missing_indexed_comic_cover_thumb(
    monkeypatch,
    db_session,
):
    class _Provider:
        def resolve_item_reference(self, item_reference):
            raise AssertionError("unindexed comic cover must not scan provider catalog")

        def get_cover_thumbnail(self, filename, *, item_id=None):
            raise AssertionError("unindexed comic cover must not load provider content")

    monkeypatch.setattr(
        router,
        "get_indexed_comic_cover_thumbnail_metadata",
        _missing_indexed_comic_cover_thumb,
        raising=False,
    )
    monkeypatch.setattr(router, "ComicProvider", _Provider)

    with pytest.raises(HTTPException) as exc:
        await router.get_content_asset(
            "comic:comic-id:0", "cover-thumb", user_id="u1", db=db_session
        )

    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_get_content_asset_sets_immutable_cache_for_local_book_cover_variants(
    monkeypatch,
):
    monkeypatch.setattr(
        router,
        "parse_source_id",
        lambda _sid: SimpleNamespace(
            source_type="local-book", item_id="local-book-1", unit_index=0
        ),
    )
    monkeypatch.setattr(
        router,
        "get_local_book_cover_asset",
        lambda item_id, asset_path, *, cover_metadata=None: (b"thumb", "image/webp"),
        raising=False,
    )

    async def _accessible_item(_db, *, user_id, local_book_id):
        _ = (user_id, local_book_id)
        return SimpleNamespace(
            detail_json={
                "cover": {
                    "thumbnail_asset_key": "local-book/local-book-1/v1-thumb.webp",
                    "thumbnail_mime": "image/webp",
                    "version": "v1",
                }
            }
        )

    monkeypatch.setattr(
        router.source_subscription_service,
        "get_accessible_local_book_source_item",
        _accessible_item,
        raising=False,
    )

    thumb_response = await router.get_content_asset(
        "local-book:local-book-1:0", "cover-thumb", user_id="u1", db=object()
    )
    large_response = await router.get_content_asset(
        "local-book:local-book-1:0", "cover-large", user_id="u1", db=object()
    )

    assert thumb_response.status_code == 200
    assert thumb_response.media_type == "image/webp"
    assert thumb_response.headers["cache-control"] == (
        "private, max-age=31536000, immutable"
    )
    assert large_response.status_code == 200
    assert large_response.media_type == "image/webp"
    assert large_response.headers["cache-control"] == (
        "private, max-age=31536000, immutable"
    )


@pytest.mark.asyncio
async def test_get_content_asset_denies_inaccessible_local_book_cover(monkeypatch):
    monkeypatch.setattr(
        router,
        "parse_source_id",
        lambda _sid: SimpleNamespace(
            source_type="local-book", item_id="local-book-1", unit_index=0
        ),
    )

    async def _deny(_db, *, user_id, local_book_id):
        _ = (user_id, local_book_id)
        return None

    monkeypatch.setattr(
        router.source_subscription_service,
        "get_accessible_local_book_source_item",
        _deny,
        raising=False,
    )
    monkeypatch.setattr(
        router,
        "get_local_book_cover_asset",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            AssertionError("asset bytes must not be read before access is verified")
        ),
        raising=False,
    )

    with pytest.raises(HTTPException) as exc:
        await router.get_content_asset(
            "local-book:local-book-1:0", "cover", user_id="u2", db=object()
        )

    assert exc.value.status_code == 404


def test_get_epub_image_success_not_found_and_error(monkeypatch):
    class _ProviderOK:
        def get_image(self, _filename, _image_path):
            return (b"img", "image/png")

    class _ProviderNone:
        def get_image(self, _filename, _image_path):
            return None

    class _ProviderErr:
        def get_image(self, _filename, _image_path):
            raise RuntimeError("provider boom")

    import app.services.content_providers.epub_provider as epub_provider_module

    monkeypatch.setattr(epub_provider_module, "EpubProvider", _ProviderOK)
    resp = router.get_epub_image("book", "img.png")
    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "private, no-cache"

    monkeypatch.setattr(epub_provider_module, "EpubProvider", _ProviderNone)
    with pytest.raises(HTTPException) as exc:
        router.get_epub_image("book", "missing.png")
    assert exc.value.status_code == 404

    monkeypatch.setattr(epub_provider_module, "EpubProvider", _ProviderErr)
    with pytest.raises(HTTPException) as exc2:
        router.get_epub_image("book", "err.png")
    assert exc2.value.status_code == 500
