from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.models.learning.contextual_lookup_schemas import ContextualLookupTurnRequest
from app.services.learning.contextual_lookup_evidence import DictionaryEvidenceProvider
from app.services.learning.contextual_lookup_prompts import (
    build_contextual_lookup_messages,
)


def source(source_id: str, *, redistributable: bool, status: str = "ready"):
    return SimpleNamespace(
        source_id=source_id,
        status=status,
        capabilities=["entry"],
        license=SimpleNamespace(redistributable=redistributable),
    )


def lookup(source_id: str, *, found: bool = True, entry=None):
    return SimpleNamespace(source_id=source_id, found=found, entry=entry)


def entry(headword: str, definition: str, example: str = "Example sentence."):
    return SimpleNamespace(
        headword=headword,
        word=headword,
        senses=[
            SimpleNamespace(
                part_of_speech="verb",
                definitions=[
                    SimpleNamespace(
                        text=definition,
                        translation="中文释义",
                        metadata={"raw_html": "<b>unsafe</b>"},
                    )
                ],
                examples=[
                    SimpleNamespace(
                        text=example,
                        audio={"api_url": "https://example.test/audio.mp3"},
                    )
                ],
            )
        ],
        assets=[{"api_url": "https://example.test/image.png"}],
        metadata={"raw_html": "<script>unsafe</script>"},
    )


class FakeSourceService:
    def __init__(self, items):
        self.items = items

    async def list_sources(self):
        return SimpleNamespace(items=self.items)


class FakeQueryService:
    def __init__(self, responses_by_query):
        self.responses_by_query = responses_by_query
        self.calls = []

    async def lookup_sources(self, word, source_ids, *, learning_language):
        assert learning_language == "en"
        self.calls.append((word, list(source_ids)))
        response = self.responses_by_query.get(word, [])
        if isinstance(response, Exception):
            raise response
        return response


@pytest.mark.asyncio
async def test_evidence_uses_headword_not_translation_language_in_requested_order():
    english = source("english", redistributable=True)
    english.headword_language = "en-GB"
    spanish = source("spanish", redistributable=True)
    spanish.headword_language = "es-MX"
    spanish.translation_languages = ["en"]
    legacy = source("legacy", redistributable=True)
    query = FakeQueryService({})
    provider = DictionaryEvidenceProvider(
        source_service=FakeSourceService([legacy, spanish, english]),
        query_service=query,
    )
    await provider.collect(
        learning_language="en",
        target_text="pan",
        key_word=None,
        requested_source_ids=["spanish", "english", "legacy"],
    )
    assert query.calls == [("pan", ["english", "legacy"])]


@pytest.mark.asyncio
async def test_evidence_provider_allows_only_ready_redistributable_entry_sources():
    query = FakeQueryService(
        {
            "bulk up": [
                lookup("free_one", entry=entry("bulk up", "increase volume")),
                lookup("local_collins", entry=entry("bulk", "private definition")),
                lookup("free_two", entry=entry("bulk up", "make larger")),
                lookup("free_three", entry=entry("bulk up", "third definition")),
            ]
        }
    )
    provider = DictionaryEvidenceProvider(
        source_service=FakeSourceService(
            [
                source("local_collins", redistributable=False),
                source("free_one", redistributable=True),
                source("free_two", redistributable=True),
                source("free_three", redistributable=True),
                source("missing", redistributable=True, status="missing"),
            ]
        ),
        query_service=query,
    )

    evidence = await provider.collect(
        learning_language="en",
        target_text="bulk up",
        key_word="bulk",
        requested_source_ids=[
            "local_collins",
            "free_one",
            "free_two",
            "free_three",
            "missing",
        ],
    )

    assert query.calls == [("bulk up", ["free_one", "free_two"])]
    assert [item["source_id"] for item in evidence] == ["free_one", "free_two"]
    assert all(item["key_word_fallback"] is False for item in evidence)
    serialized = str(evidence).lower()
    assert "private definition" not in serialized
    assert "raw_html" not in serialized
    assert "metadata" not in serialized
    assert "asset" not in serialized
    assert "http" not in serialized

    prompt_request = ContextualLookupTurnRequest.model_validate(
        {
            "learning_language": "en",
            "explanation_locale": "zh-CN",
            "context": {
                "version": 1,
                "target": {"text": "bulk up"},
                "selection": {"sentence": "They bulk up the meal."},
                "scene": {
                    "kind": "reading",
                    "snippets": [{"text": "They bulk up the meal."}],
                },
            },
            "dictionary_source_ids": ["local_collins", "free_one"],
            "initial_explanation": "",
            "history": [],
            "question": "What does it mean?",
        }
    )
    prompt_text = "\n".join(
        message["content"]
        for message in build_contextual_lookup_messages(
            prompt_request,
            evidence,
        )
    ).lower()
    assert "increase volume" in prompt_text
    assert "private definition" not in prompt_text
    assert "raw_html" not in prompt_text
    assert "https://example.test" not in prompt_text


@pytest.mark.asyncio
async def test_evidence_provider_uses_one_bounded_key_word_fallback():
    query = FakeQueryService(
        {
            "bulk up": [lookup("free_one", found=False)],
            "bulk": [lookup("free_one", entry=entry("bulk", "a large amount"))],
        }
    )
    provider = DictionaryEvidenceProvider(
        source_service=FakeSourceService([source("free_one", redistributable=True)]),
        query_service=query,
    )

    evidence = await provider.collect(
        learning_language="en",
        target_text="bulk up",
        key_word="bulk",
        requested_source_ids=["free_one"],
    )

    assert query.calls == [
        ("bulk up", ["free_one"]),
        ("bulk", ["free_one"]),
    ]
    assert evidence[0]["key_word_fallback"] is True
    assert evidence[0]["query"] == "bulk"


@pytest.mark.asyncio
async def test_evidence_provider_caps_definitions_examples_and_total_text():
    huge = "<b>definition</b> " + "x" * 5000 + " https://example.test/raw"
    rich_entry = SimpleNamespace(
        headword="word",
        senses=[
            SimpleNamespace(
                part_of_speech="noun",
                definitions=[SimpleNamespace(text=huge) for _ in range(5)],
                examples=[SimpleNamespace(text="example " + "y" * 1000)],
            )
        ],
        definitions=[],
        examples=[],
    )
    provider = DictionaryEvidenceProvider(
        source_service=FakeSourceService([source("free_one", redistributable=True)]),
        query_service=FakeQueryService(
            {"word": [lookup("free_one", entry=rich_entry)]}
        ),
        text_budget=600,
    )

    evidence = await provider.collect(
        learning_language="en",
        target_text="word",
        key_word=None,
        requested_source_ids=["free_one"],
    )

    assert len(evidence[0]["senses"]) <= 2
    total_text = sum(len(value) for item in evidence for value in _walk_strings(item))
    assert total_text <= 600
    assert "<b>" not in str(evidence)
    assert "http" not in str(evidence).lower()


def _walk_strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from _walk_strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from _walk_strings(item)
