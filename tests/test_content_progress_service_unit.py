import pytest
from fastapi import HTTPException

from app.services.content import content_catalog_service
from app.services.content import content_progress_service as service
from app.services.content.content_progress_service import validate_anchor_for_unit


class _FakeEpubProvider:
    def __init__(
        self,
        *,
        book_id: str = "stable-book-id",
        articles: list[dict] | None = None,
    ):
        self._book_id = book_id
        self._articles = articles or []

    def get_book_id(self, filename: str) -> str:
        return self._book_id

    def get_articles(self, filename: str) -> list[dict]:
        return self._articles

    def get_block_sentence_count(self, article: dict) -> int:
        return int(article.get("block_sentence_count") or 0)


class _FakeSourceSubscriptionService:
    def __init__(self, resolved: str | None):
        self._resolved = resolved

    async def resolve_user_accessible_epub_filename(
        self,
        db,
        *,
        user_id: str,
        item_reference: str,
    ) -> str | None:
        return self._resolved


def test_validate_sentence_anchor_accepts_valid_index():
    validate_anchor_for_unit(
        anchor_kind="sentence",
        anchor_index=3,
        expected_progress_unit="sentence",
        total=10,
    )


def test_validate_anchor_rejects_kind_mismatch():
    with pytest.raises(HTTPException) as exc:
        validate_anchor_for_unit(
            anchor_kind="page",
            anchor_index=3,
            expected_progress_unit="sentence",
            total=10,
        )
    assert exc.value.status_code == 400


def test_validate_anchor_rejects_out_of_range_index():
    with pytest.raises(HTTPException) as exc:
        validate_anchor_for_unit(
            anchor_kind="sentence",
            anchor_index=10,
            expected_progress_unit="sentence",
            total=10,
        )
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_returns_progress_unit_and_total(monkeypatch):
    fake_provider = _FakeEpubProvider(
        articles=[
            {
                "title": "Chapter 1",
                "block_sentence_count": 12,
                "content_profile": "prose",
            }
        ]
    )
    monkeypatch.setattr(service, "EpubProvider", lambda: fake_provider, raising=False)
    monkeypatch.setattr(
        service,
        "source_subscription_service",
        _FakeSourceSubscriptionService("book.epub"),
        raising=False,
    )

    metadata = await service.resolve_content_unit_progress_metadata(
        object(),
        user_id="user-1",
        source_type="epub",
        source_id="epub:book.epub:0",
    )

    assert metadata.progress_unit == "sentence"
    assert metadata.total == 12


@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_returns_canonical_source_id(monkeypatch):
    fake_provider = _FakeEpubProvider(
        articles=[{}, {}, {"block_sentence_count": 8, "content_profile": "prose"}]
    )
    monkeypatch.setattr(service, "EpubProvider", lambda: fake_provider, raising=False)
    monkeypatch.setattr(
        service,
        "source_subscription_service",
        _FakeSourceSubscriptionService("resolved.epub"),
        raising=False,
    )

    metadata = await service.resolve_content_unit_progress_metadata(
        object(),
        user_id="user-1",
        source_type="epub",
        source_id="epub:filename-alias:2",
    )

    assert metadata.canonical_source_id == "epub:stable-book-id:2"


def test_fixed_layout_progress_unit_normalizes_to_page():
    assert content_catalog_service.get_article_progress_unit("fixed_layout") == "page"


@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_rejects_inaccessible_source(monkeypatch):
    monkeypatch.setattr(
        service,
        "source_subscription_service",
        _FakeSourceSubscriptionService(None),
        raising=False,
    )

    with pytest.raises(HTTPException) as exc:
        await service.resolve_content_unit_progress_metadata(
            object(),
            user_id="user-1",
            source_type="epub",
            source_id="epub:missing-book:0",
        )

    assert exc.value.status_code == 404
