"""
Tests for Context Service and Context Router.
"""

import pytest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from app.services.ai_tools.context_service import ContextService
from app.models.ai_tools.context_schemas import ContextType, LearningStatus


class _ExecResult:
    def __init__(self, scalar_one_or_none=None, scalars_all=None, all_rows=None):
        self._scalar_one_or_none = scalar_one_or_none
        self._scalars_all = scalars_all or []
        self._all_rows = all_rows or []

    def scalar_one_or_none(self):
        return self._scalar_one_or_none

    def scalars(self):
        return SimpleNamespace(all=lambda: list(self._scalars_all))

    def all(self):
        return list(self._all_rows)


class _FakeDB:
    def __init__(self, results):
        self._results = list(results)
        self.added = []
        self.commits = 0
        self.flushed = 0
        self.refreshed = []

    async def execute(self, _stmt):
        return self._results.pop(0)

    def add(self, obj):
        self.added.append(obj)

    async def flush(self):
        self.flushed += 1
        for idx, obj in enumerate(self.added, start=1):
            if getattr(obj, "id", None) is None:
                obj.id = 3000 + idx
            if getattr(obj, "created_at", None) is None:
                obj.created_at = datetime.utcnow()

    async def commit(self):
        self.commits += 1

    async def refresh(self, obj):
        if getattr(obj, "id", None) is None:
            obj.id = 4000 + len(self.refreshed)
        self.refreshed.append(obj)


class TestContextService:
    """Unit tests for ContextService."""

    def test_clean_example_text_variants(self):
        service = ContextService()
        assert service._clean_example_text("") == ""
        cleaned = service._clean_example_text(
            "  ▶  This is a long enough sentence  (LDOCE) "
        )
        assert cleaned == "his is a long enough sentence."
        assert service._clean_example_text("a) He is here") == "He is here"

    def test_is_valid_example_rules(self):
        service = ContextService()
        assert service._is_valid_example("I am simmering the soup slowly.", "simmer")
        assert not service._is_valid_example("too short", "simmer")
        assert not service._is_valid_example("SYN: use another word here.", "simmer")
        assert not service._is_valid_example("lowercase no punctuation", "simmer")
        assert not service._is_valid_example(
            "This sentence is valid even without token.", "simmer"
        )

    def test_extract_examples_from_html_with_example_class(self):
        """Test extraction from HTML with .example class."""
        service = ContextService()
        html = """
        <div class="entry">
            <span class="example">The chef let the soup simmer for an hour.</span>
            <span class="example">Don't boil it, just let it simmer.</span>
        </div>
        """
        examples = service._extract_examples_from_html(html, "TestDict")

        assert len(examples) == 2
        assert "simmer for an hour" in examples[0]
        assert "just let it simmer" in examples[1]

    def test_extract_examples_from_html_with_exa_class(self):
        """Test extraction from HTML with .exa class (LDOCE style)."""
        service = ContextService()
        html = """
        <div>
            <span class="exa">She simmered the vegetables in butter.</span>
        </div>
        """
        examples = service._extract_examples_from_html(html, "LDOCE")

        assert len(examples) == 1
        assert "simmered the vegetables" in examples[0]

    def test_extract_examples_filters_short_text(self):
        """Test that very short texts are filtered out."""
        service = ContextService()
        html = """
        <div>
            <span class="example">Too short</span>
            <span class="example">This is a proper example sentence that should be included.</span>
        </div>
        """
        examples = service._extract_examples_from_html(html, "TestDict")

        assert len(examples) == 1
        assert "proper example sentence" in examples[0]

    def test_extract_examples_deduplication(self):
        """Test that duplicate examples are not included."""
        service = ContextService()
        html = """
        <div>
            <span class="example">The same example appears here.</span>
            <span class="example">The same example appears here.</span>
        </div>
        """
        examples = service._extract_examples_from_html(html, "TestDict")

        assert len(examples) == 1

    def test_extract_examples_fallback_italic_and_limit(self):
        service = ContextService()
        many = "".join(
            [
                f"<i>This is fallback example sentence number {i} in italics.</i>"
                for i in range(12)
            ]
        )
        html = f"<div>{many}</div>"
        examples = service._extract_examples_from_html(html, "TestDict")
        assert len(examples) == 8
        assert "number 0" in examples[0]


@pytest.mark.asyncio
class TestContextServiceAsync:
    """Async tests for ContextService."""

    async def test_extract_from_dictionary(self):
        """Test dictionary extraction integration."""
        service = ContextService()

        with patch("app.services.ai_tools.context_service.dictionary_query_service") as mock_service:
            mock_service.lookup_sources = AsyncMock(
                return_value=[
                    SimpleNamespace(
                        source_id="free_ecdict",
                        found=True,
                        entry=SimpleNamespace(
                            senses=[
                                SimpleNamespace(
                                    examples=[
                                        SimpleNamespace(
                                            text="The soup simmered gently on the stove."
                                        ),
                                        SimpleNamespace(
                                            text="Leave the tomatoes to simmer for ten minutes."
                                        ),
                                    ],
                                )
                            ]
                        ),
                    ),
                    SimpleNamespace(
                        source_id="free_wiktextract_en",
                        found=True,
                        entry=SimpleNamespace(
                            senses=[
                                SimpleNamespace(
                                    examples=[
                                        SimpleNamespace(
                                            text="The anger continued to simmer beneath the surface."
                                        ),
                                        SimpleNamespace(
                                            text="Leave the tomatoes to simmer for ten minutes."
                                        ),
                                    ]
                                )
                            ]
                        ),
                    ),
                    SimpleNamespace(
                        source_id="missing_source",
                        found=False,
                        entry=None,
                    ),
                    SimpleNamespace(
                        source_id="entry_level_examples",
                        found=True,
                        entry=SimpleNamespace(
                            senses=[],
                            examples=[
                                SimpleNamespace(
                                    text="The sauce should simmer until it thickens."
                                )
                            ],
                        ),
                    ),
                ]
            )

            contexts = await service.extract_from_dictionary("simmer")

            assert [c.text_content for c in contexts] == [
                "The soup simmered gently on the stove.",
                "Leave the tomatoes to simmer for ten minutes.",
                "The anger continued to simmer beneath the surface.",
                "The sauce should simmer until it thickens.",
            ]
            assert all(c.word == "simmer" for c in contexts)
            assert all(c.context_type == ContextType.DICTIONARY_EXAMPLE for c in contexts)
            assert [c.source for c in contexts] == [
                "free_ecdict",
                "free_ecdict",
                "free_wiktextract_en",
                "entry_level_examples",
            ]
            mock_service.lookup_sources.assert_awaited_once_with("simmer")

    async def test_generate_tts(self):
        """Test TTS generation integration."""
        service = ContextService()

        with patch("app.services.ai_tools.context_service.tts_service") as mock_tts:
            # Use AsyncMock for async function
            from unittest.mock import AsyncMock

            mock_tts.generate_audio = AsyncMock(return_value=b"fake_audio_bytes")

            audio = await service.generate_tts("Hello world")

            assert audio == b"fake_audio_bytes"
            mock_tts.generate_audio.assert_called_once_with("Hello world", None)

    async def test_save_contexts_get_contexts_and_get_by_id(self):
        service = ContextService()
        contexts = [
            service_context(1, "simmer", "Sentence A.", "Collins"),
            service_context(2, "simmer", "Sentence B.", "LDOCE"),
        ]

        # First existing duplicate, second should be inserted
        db_save = _FakeDB(
            [
                _ExecResult(scalar_one_or_none=object()),
                _ExecResult(scalar_one_or_none=None),
            ]
        )
        saved = await service.save_contexts(contexts, db_save)
        assert len(saved) == 1
        assert saved[0].text_content == "Sentence B."
        assert db_save.commits == 1
        assert db_save.flushed == 1

        rows = [
            SimpleNamespace(
                id=9,
                word="simmer",
                sense_label=None,
                context_type="dictionary_example",
                text_content="Sentence B.",
                source="LDOCE",
                audio_url=None,
                created_at=datetime.utcnow(),
            )
        ]
        db_get = _FakeDB([_ExecResult(scalars_all=rows)])
        got = await service.get_contexts_for_word("simmer", db_get)
        assert len(got) == 1
        assert got[0].id == 9

        db_get_id = _FakeDB([_ExecResult(scalar_one_or_none=rows[0])])
        one = await service.get_context_by_id(9, db_get_id)
        assert one is not None
        assert one.word == "simmer"

        db_missing = _FakeDB([_ExecResult(scalar_one_or_none=None)])
        none_ctx = await service.get_context_by_id(999, db_missing)
        assert none_ctx is None

    async def test_update_learning_status_and_progress(self):
        service = ContextService()

        existing_record = SimpleNamespace(
            id=8,
            context_id=3,
            user_id="u1",
            status="learning",
            last_practiced_at=datetime.utcnow(),
            practice_count=2,
        )
        db_update = _FakeDB([_ExecResult(scalar_one_or_none=existing_record)])
        out_existing = await service.update_learning_status(
            3, "u1", LearningStatus.MASTERED, db_update
        )
        assert out_existing.status == LearningStatus.MASTERED
        assert out_existing.practice_count == 3
        assert db_update.commits == 1

        db_create = _FakeDB([_ExecResult(scalar_one_or_none=None)])
        out_new = await service.update_learning_status(
            4, "u1", LearningStatus.LEARNING, db_create
        )
        assert out_new.context_id == 4
        assert out_new.practice_count == 1
        assert len(db_create.added) == 1

        ctx_row_1 = SimpleNamespace(
            id=1,
            word="simmer",
            sense_label=None,
            context_type="dictionary_example",
            text_content="Sentence one.",
            source="Collins",
            audio_url=None,
            created_at=datetime.utcnow(),
        )
        ctx_row_2 = SimpleNamespace(
            id=2,
            word="simmer",
            sense_label=None,
            context_type="dictionary_example",
            text_content="Sentence two.",
            source="LDOCE",
            audio_url=None,
            created_at=datetime.utcnow(),
        )
        progress_rows = [
            (ctx_row_1, SimpleNamespace(status="mastered")),
            (ctx_row_2, None),
        ]
        db_progress = _FakeDB([_ExecResult(all_rows=progress_rows)])
        progress = await service.get_learning_progress("simmer", "u1", db_progress)
        assert progress.total == 2
        assert progress.mastered == 1
        assert progress.unseen == 1


def service_context(ctx_id: int, word: str, text: str, source: str):
    from app.models.ai_tools.context_schemas import ContextResource

    return ContextResource(
        id=ctx_id,
        word=word,
        sense_label=None,
        context_type=ContextType.DICTIONARY_EXAMPLE,
        text_content=text,
        source=source,
        audio_url=None,
    )


# Run with: uv run pytest tests/test_context_service.py -v
