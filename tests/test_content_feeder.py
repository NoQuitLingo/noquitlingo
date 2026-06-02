import sys
import types

import pytest

from app.models.content.content_schemas import (
    ContentBundle,
    ContentSentence,
    SourceType,
)
from app.services.content.core.content_feeder import ContentFeeder


class _FakeExample:
    def __init__(
        self, text: str, translation: str = "", grammar_pattern: str | None = None
    ):
        self.text = text
        self.translation = translation
        self.grammar_pattern = grammar_pattern


class _FakeSense:
    def __init__(
        self,
        definition: str,
        examples: list[_FakeExample],
        *,
        note_examples: list[_FakeExample] | None = None,
        part_of_speech: str = "n",
    ):
        self.definition = definition
        self.definition_cn = ""
        self.examples = examples
        self.note_examples = note_examples or []
        self.part_of_speech = part_of_speech


class _FakeEntry:
    def __init__(self, senses: list[_FakeSense]):
        self.senses = senses
        self.pronunciation_uk = "/x/"


class _FakeParsed:
    def __init__(self, found: bool, entry: _FakeEntry | None):
        self.found = found
        self.entry = entry


@pytest.mark.asyncio
async def test_get_next_content_returns_fallback_when_lookup_empty(monkeypatch):
    feeder = ContentFeeder()

    async def fake_lookup_collins(_word: str):
        return _FakeParsed(False, None)

    from app.services.content.core import content_feeder as module

    monkeypatch.setattr(
        module.dictionary_query_service, "lookup_collins", fake_lookup_collins
    )

    result = await feeder.get_next_content(target_word="unknown")
    assert result is not None
    assert result.source_type == "fallback"


@pytest.mark.asyncio
async def test_get_next_content_returns_dictionary_example(monkeypatch):
    feeder = ContentFeeder()

    async def fake_lookup_collins(_word: str):
        sense = _FakeSense(
            "a useful meaning",
            [_FakeExample("This is a real example.", "这是一个真实例句")],
        )
        return _FakeParsed(True, _FakeEntry([sense]))

    from app.services.content.core import content_feeder as module

    monkeypatch.setattr(
        module.dictionary_query_service, "lookup_collins", fake_lookup_collins
    )

    result = await feeder.get_next_content(target_word="test", source_book="cet4")
    assert result is not None
    assert result.text == "This is a real example."
    assert result.translation == "这是一个真实例句"
    assert result.source_word == "test"
    assert result.source_type == "dictionary_cet4"


@pytest.mark.asyncio
async def test_get_next_content_deduplicates_used_example(monkeypatch):
    feeder = ContentFeeder()

    async def fake_lookup_collins(_word: str):
        sense = _FakeSense("meaning", [_FakeExample("Same example")])
        return _FakeParsed(True, _FakeEntry([sense]))

    from app.services.content.core import content_feeder as module

    monkeypatch.setattr(
        module.dictionary_query_service, "lookup_collins", fake_lookup_collins
    )

    first = await feeder.get_next_content(target_word="test")
    second = await feeder.get_next_content(target_word="test")

    assert first is not None and first.source_type == "dictionary"
    assert second is not None and second.source_type == "fallback"


@pytest.mark.asyncio
async def test_get_all_examples_returns_grouped_result(monkeypatch):
    feeder = ContentFeeder()

    async def fake_lookup_collins(_word: str):
        senses = [
            _FakeSense("def-1", [_FakeExample("ex-1", "zh-1", "pattern-1")]),
            _FakeSense("def-2", [_FakeExample("ex-2", "zh-2")]),
        ]
        return _FakeParsed(True, _FakeEntry(senses))

    from app.services.content.core import content_feeder as module

    monkeypatch.setattr(
        module.dictionary_query_service, "lookup_collins", fake_lookup_collins
    )

    result = await feeder.get_all_examples("test")

    assert result is not None
    assert result.word == "test"
    assert result.total_senses == 2
    assert result.total_examples == 2
    assert result.entries[0].senses[0].examples[0].text == "ex-1"


@pytest.mark.asyncio
async def test_get_all_examples_includes_note_examples_and_groups_pos(monkeypatch):
    feeder = ContentFeeder()

    async def fake_lookup_collins(_word: str):
        senses = [
            _FakeSense(
                "verb definition",
                [],
                note_examples=[_FakeExample("note example", "note zh")],
                part_of_speech="verb",
            ),
            _FakeSense(
                "noun definition",
                [_FakeExample("noun example", "noun zh")],
                part_of_speech="noun",
            ),
        ]
        return _FakeParsed(True, _FakeEntry(senses))

    from app.services.content.core import content_feeder as module

    monkeypatch.setattr(
        module.dictionary_query_service, "lookup_collins", fake_lookup_collins
    )

    result = await feeder.get_all_examples("test")

    assert result is not None
    assert result.total_senses == 2
    assert result.total_examples == 2
    entries_by_pos = {entry.pos: entry for entry in result.entries}
    assert entries_by_pos["verb"].senses[0].examples[0].text == "note example"
    assert entries_by_pos["noun"].senses[0].examples[0].text == "noun example"


@pytest.mark.asyncio
async def test_get_next_content_content_mode_with_highlights_and_wsd(monkeypatch):
    feeder = ContentFeeder()

    async def fake_lookup_collins(_word: str):
        sense = _FakeSense("context meaning", [_FakeExample("x")])
        return _FakeParsed(True, _FakeEntry([sense]))

    async def fake_wsd(_word: str, _sentence: str, _senses: list[dict]):
        return 0

    async def fake_get_content(_source_type, **_kwargs):
        return ContentBundle(
            id="epub:abc:0",
            source_type=SourceType.EPUB,
            title="chapter",
            full_text="hello world",
            sentences=[ContentSentence(text="Hello world.", translation="你好世界")],
            metadata={"total_chapters": 1},
        )

    fake_content_service_mod = types.SimpleNamespace(
        content_service=types.SimpleNamespace(get_content=fake_get_content)
    )

    async def fake_get_next_word(_book, **_kwargs):
        return "hello"

    async def fake_identify_words_in_text(_text, _book):
        return ["hello"]

    fake_word_list_mod = types.SimpleNamespace(
        word_list_service=types.SimpleNamespace(
            get_next_word=fake_get_next_word,
            identify_words_in_text=fake_identify_words_in_text,
        )
    )

    from app.services.content.core import content_feeder as module

    monkeypatch.setattr(
        module.dictionary_query_service, "lookup_collins", fake_lookup_collins
    )
    monkeypatch.setattr(feeder, "_disambiguate_word_sense", fake_wsd)
    monkeypatch.setitem(
        sys.modules, "app.services.content.core.content_service", fake_content_service_mod
    )
    monkeypatch.setitem(
        sys.modules,
        "app.services.learning.word_list_service",
        fake_word_list_mod,
    )

    result = await feeder.get_next_content(
        epub_file="sample.epub",
        article_idx=0,
        sentence_idx=0,
        source_book="cet4",
    )

    assert result is not None
    assert result.source_type == "epub"
    assert result.source_word == "hello"
    assert result.definition == "HELLO: context meaning"
    assert result.has_next is False


@pytest.mark.asyncio
async def test_get_next_content_content_mode_returns_none_at_end(monkeypatch):
    feeder = ContentFeeder()

    call_state = {"n": 0}

    async def fake_get_content(_source_type, **_kwargs):
        call_state["n"] += 1
        if call_state["n"] == 1:
            return ContentBundle(
                id="epub:abc:0",
                source_type=SourceType.EPUB,
                title="chapter-0",
                full_text="t",
                sentences=[ContentSentence(text="Only one sentence")],
                metadata={"total_chapters": 99},
            )
        raise IndexError("no more chapters")

    fake_content_service_mod = types.SimpleNamespace(
        content_service=types.SimpleNamespace(get_content=fake_get_content)
    )
    monkeypatch.setitem(
        sys.modules, "app.services.content.core.content_service", fake_content_service_mod
    )

    result = await feeder.get_next_content(
        epub_file="sample.epub",
        article_idx=0,
        sentence_idx=1,
    )

    assert result is None
