import pytest

from app.models.content.content_schemas import ContentBundle, SourceType
from app.services.content_providers.base import BaseContentProvider


class _MinimalProvider(BaseContentProvider):
    @property
    def source_type(self) -> SourceType:
        return SourceType.PLAIN_TEXT

    async def fetch(self, *args, **kwargs) -> ContentBundle:
        return ContentBundle(id="x", source_type=self.source_type, title="t")


def test_base_content_provider_default_capabilities_are_all_false():
    provider = _MinimalProvider()
    capabilities = provider.get_capabilities()

    assert all(value is False for value in capabilities.values())
    assert len(capabilities) == 11


def test_base_content_provider_requires_abstract_methods():
    class _IncompleteProvider(BaseContentProvider):
        pass

    with pytest.raises(TypeError):
        _IncompleteProvider()
