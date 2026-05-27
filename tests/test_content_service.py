import pytest

from app.models.content.content_schemas import ContentBundle, SourceType
from app.services.content.core.content_service import ContentService


class _FakeProvider:
    def __init__(self, source_type: SourceType):
        self.source_type = source_type

    async def fetch(self, **kwargs):
        return ContentBundle(
            id="x",
            source_type=self.source_type,
            title="fake",
            full_text=str(kwargs),
        )


def _make_service() -> ContentService:
    service = ContentService.__new__(ContentService)
    service._providers = {}
    return service


def test_register_provider_and_get_provider_by_enum_and_string():
    service = _make_service()
    provider = _FakeProvider(SourceType.EPUB)

    service.register_provider(provider)

    assert service.get_provider(SourceType.EPUB) is provider
    assert service.get_provider("epub") is provider


def test_get_provider_raises_for_invalid_source_type_string():
    service = _make_service()

    with pytest.raises(ValueError, match="Invalid source_type"):
        service.get_provider("not-a-source")


def test_get_provider_raises_when_provider_missing():
    service = _make_service()

    with pytest.raises(ValueError, match="No provider registered"):
        service.get_provider(SourceType.RSS)


@pytest.mark.asyncio
async def test_get_content_routes_to_provider_fetch():
    service = _make_service()
    provider = _FakeProvider(SourceType.PLAIN_TEXT)
    service.register_provider(provider)

    bundle = await service.get_content("plain_text", text="hello")

    assert bundle.source_type == SourceType.PLAIN_TEXT
    assert "hello" in (bundle.full_text or "")


@pytest.mark.asyncio
async def test_get_content_raises_for_invalid_source_type_string():
    service = _make_service()

    with pytest.raises(ValueError, match="Invalid source_type"):
        await service.get_content("bad", text="x")
