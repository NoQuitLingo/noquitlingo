import hashlib

import pytest

from app.models.content.content_schemas import SourceType
from app.services.content_providers.plain_text_provider import PlainTextProvider


def test_plain_text_provider_source_type_and_capabilities():
    provider = PlainTextProvider()

    assert provider.source_type == SourceType.PLAIN_TEXT
    caps = provider.get_capabilities()
    assert caps["has_text"] is True
    assert caps["has_audio"] is False
    assert caps["supports_sentence_study"] is True


def test_extract_sentences_normalizes_spaces_and_splits():
    provider = PlainTextProvider()
    text = " Hello   world.  How are you?  Fine! "

    sentences = provider._extract_sentences(text)

    assert sentences == ["Hello world.", "How are you?", "Fine!"]


@pytest.mark.asyncio
async def test_fetch_builds_bundle_with_default_title():
    provider = PlainTextProvider()
    text = "One. Two."

    bundle = await provider.fetch(text=text)

    expected_hash = hashlib.md5(text.encode("utf-8")).hexdigest()[:10]
    assert bundle.id == f"text:{expected_hash}"
    assert bundle.source_type == SourceType.PLAIN_TEXT
    assert bundle.title == "Untitled Text"
    assert [s.text for s in bundle.sentences] == ["One.", "Two."]
    assert bundle.metadata["capabilities"]["has_text"] is True


@pytest.mark.asyncio
async def test_fetch_respects_custom_title():
    provider = PlainTextProvider()

    bundle = await provider.fetch(text="Only one.", title="Custom")

    assert bundle.title == "Custom"
    assert bundle.full_text == "Only one."
