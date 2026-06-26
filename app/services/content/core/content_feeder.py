"""
ContentFeeder Service - Provides content for the Voice Learning Interface.

Uses structured dictionary artifacts to pull real example sentences.
"""

from typing import Optional, List
from pydantic import BaseModel, Field

from app.services.dictionary.query_service import dictionary_query_service
from app.models.content.word_example_schemas import (
    WordExampleSet,
    WordEntry,
    SenseWithExamples,
    ExampleItem,
)
import logging

logger = logging.getLogger(__name__)


async def _lookup_first_dictionary_entry(word: str):
    lookup_sources = _get_lookup_sources_method()
    if lookup_sources is not None:
        try:
            results = await lookup_sources(word)
            for result in results:
                if getattr(result, "found", False) and getattr(result, "entry", None):
                    return getattr(result, "source_id", "dictionary"), result.entry
            return None, None
        except Exception:
            logger.exception("source-driven dictionary lookup failed; falling back")

    parsed = await dictionary_query_service.lookup_collins(word)
    if getattr(parsed, "found", False) and getattr(parsed, "entry", None):
        return "collins", parsed.entry
    return None, None


def _get_lookup_sources_method():
    try:
        return object.__getattribute__(dictionary_query_service, "lookup_sources")
    except AttributeError:
        return None


def _sense_definition(sense) -> str:
    definition = getattr(sense, "definition", None)
    if definition:
        return definition
    for item in getattr(sense, "definitions", []) or []:
        text = getattr(item, "text", None)
        if text:
            return text
    return ""


def _sense_translation(sense) -> str | None:
    translation = getattr(sense, "definition_cn", None)
    if translation:
        return translation
    translations = getattr(sense, "translations", []) or []
    if translations:
        return translations[0]
    for item in getattr(sense, "definitions", []) or []:
        item_translation = getattr(item, "translation", None)
        if item_translation:
            return item_translation
    return None


def _sense_examples(sense):
    return [
        *(getattr(sense, "examples", []) or []),
        *(getattr(sense, "note_examples", []) or []),
    ]


def _entry_pronunciation(entry) -> str | None:
    pronunciation = getattr(entry, "pronunciation_uk", None)
    if pronunciation:
        return pronunciation
    pronunciations = getattr(entry, "pronunciations", []) or []
    if pronunciations:
        return getattr(pronunciations[0], "value", None)
    return None


class FeedContent(BaseModel):
    """A piece of content to feed to the Voice Interface."""

    text: str = Field(..., description="The main text/sentence to present")
    translation: Optional[str] = Field(
        None, description="Chinese translation if available"
    )
    source_word: str = Field(..., description="The word this example came from")
    definition: Optional[str] = Field(None, description="The definition of the word")
    source_type: str = Field(
        default="dictionary", description="dictionary, rss, podcast, etc."
    )
    highlights: List[str] = Field(
        default_factory=list, description="List of words to highlight in the text"
    )
    article_title: Optional[str] = Field(
        None, description="Title of the source article (for RSS)"
    )
    article_link: Optional[str] = Field(
        None, description="URL of the source article (for RSS)"
    )
    # Sequential reading support
    article_idx: Optional[int] = Field(None, description="Current article index")
    sentence_idx: Optional[int] = Field(
        None, description="Current sentence index within article"
    )
    total_sentences: Optional[int] = Field(
        None, description="Total sentences in current article"
    )
    has_next: Optional[bool] = Field(
        None, description="Whether there's more content to read"
    )
    # Debug field - full article content for troubleshooting
    raw_content: Optional[str] = Field(
        None, description="Full raw article content (for debugging)"
    )


class ContentFeeder:
    """
    Pulls content from various sources (Dictionary, RSS, Podcast) for the Voice Interface.

    For Phase 20, we focus on Dictionary examples only.
    """

    # A curated list of common, learnable words for demo purposes
    SEED_WORDS = [
        "accumulate",
        "approach",
        "benefit",
        "challenge",
        "determine",
        "establish",
        "facilitate",
        "generate",
        "highlight",
        "implement",
        "justify",
        "leverage",
        "maintain",
        "negotiate",
        "obtain",
        "perceive",
        "require",
        "significant",
        "transform",
        "utilize",
        "achieve",
        "analyze",
        "assume",
        "available",
        "concept",
        "consist",
        "context",
        "create",
        "define",
        "demonstrate",
    ]

    def __init__(self):
        self._used_examples: set[str] = set()  # Track used examples to avoid repetition
        self._current_index = 0

    async def _disambiguate_word_sense(
        self, word: str, sentence: str, senses: List[dict]
    ) -> int:
        """
        Use LLM to determine which sense of a word is being used in the given sentence.

        Args:
            word: The word to disambiguate
            sentence: The sentence containing the word
            senses: List of sense dicts with 'definition' key

        Returns:
            Index of the most appropriate sense (0-based)
        """
        if not senses:
            return 0
        if len(senses) == 1:
            return 0

        try:
            from app.services.core.llm import llm_service

            # Build prompt with numbered senses
            senses_text = "\n".join(
                [
                    f"{i + 1}. {s.get('definition', 'No definition')}"
                    for i, s in enumerate(senses[:5])  # Limit to first 5 senses
                ]
            )

            prompt = f"""Given this sentence: "{sentence}"

The word "{word}" appears with these possible meanings:
{senses_text}

Which meaning number (1-{min(len(senses), 5)}) best matches how "{word}" is used in the sentence?
Reply with ONLY the number, nothing else."""

            response = await llm_service.chat_complete(
                messages=[{"role": "user", "content": prompt}], temperature=0.0
            )

            # Parse response - should be just a number
            try:
                sense_num = int(response.strip())
                if 1 <= sense_num <= min(len(senses), 5):
                    return sense_num - 1  # Convert to 0-based
            except ValueError:
                pass

        except Exception:
            logger.exception("WSD error for '%s'", word)

        return 0  # Default to first sense

    async def get_next_content(
        self,
        target_word: Optional[str] = None,
        source_book: Optional[str] = None,
        min_sequence: Optional[int] = None,
        max_sequence: Optional[int] = None,
        exclude_word: Optional[str] = None,
        rss_url: Optional[str] = None,
        epub_file: Optional[str] = None,
        article_idx: Optional[int] = None,
        sentence_idx: Optional[int] = None,
    ) -> Optional[FeedContent]:
        """
        Get the next piece of content.

        Args:
            target_word: Optional specific word to look up. If None, picks from seed list or book.
            source_book: Optional book code (e.g. 'cet4', 'coca').
            min_sequence: Optional min sequence (inclusive).
            max_sequence: Optional max sequence (inclusive).
            exclude_word: Optional word to exclude (for SKIP functionality).
            rss_url: Optional RSS feed URL for RSS mode.
            epub_file: Optional EPUB filename for EPUB mode.

        Returns:
            FeedContent with a real dictionary example, or None if not found.
        """
        # Pick a word
        word = target_word

        if not word and source_book:
            from app.services.learning.word_list_service import word_list_service

            # Note: Uses default user_id; per-user word tracking is a future enhancement
            word = await word_list_service.get_next_word(
                source_book,
                min_sequence=min_sequence,
                max_sequence=max_sequence,
                exclude_word=exclude_word,
            )

        # 0. Content Driven Mode (Unified Provider)
        content_source_type = None
        content_params = {}

        if epub_file:
            content_source_type = "epub"
            content_params = {"filename": epub_file, "chapter_index": article_idx or 0}
        elif rss_url:
            content_source_type = "rss"
            content_params = {"url": rss_url, "article_index": article_idx or 0}

        if content_source_type:
            from app.services.content.core.content_service import content_service
            from app.models.content.content_schemas import SourceType

            try:
                # 1. Fetch Bundle (Chapter/Article)
                try:
                    bundle = await content_service.get_content(
                        SourceType(content_source_type), **content_params
                    )
                except IndexError:
                    # Tried fetching non-existent index (End of Content)
                    return None

                # 2. Navigation Logic (Sequential)
                current_s_idx = sentence_idx or 0
                sentences = bundle.sentences

                # Verify bounds
                if current_s_idx >= len(sentences):
                    # End of this article, try next one
                    # Recursively call self (to avoid duplicating logic)
                    if content_source_type == "epub":
                        return await self.get_next_content(
                            epub_file=epub_file,
                            article_idx=(article_idx or 0) + 1,
                            sentence_idx=0,
                            source_book=source_book,
                        )
                    elif content_source_type == "rss":
                        return await self.get_next_content(
                            rss_url=rss_url,
                            article_idx=(article_idx or 0) + 1,
                            sentence_idx=0,
                            source_book=source_book,
                        )
                    return None

                # 3. Construct Feed Content
                target_sentence = sentences[current_s_idx]
                text = target_sentence.text
                highlights = []
                definition = None

                # 4. Enrichment (Highlighting & WSD)
                if source_book:
                    from app.services.learning.word_list_service import (
                        word_list_service,
                    )

                    highlights = await word_list_service.identify_words_in_text(
                        text, source_book
                    )

                    # WSD for first word
                    if highlights:
                        target_word = highlights[0]
                        _, entry = await _lookup_first_dictionary_entry(target_word)
                        if entry:
                            all_senses = [
                                {"definition": _sense_definition(sense)}
                                for sense in entry.senses
                                if _sense_definition(sense)
                            ]
                            if all_senses:
                                best_sense_idx = await self._disambiguate_word_sense(
                                    target_word, text, all_senses
                                )
                                best_sense = all_senses[best_sense_idx]
                                definition = f"{target_word.upper()}: {best_sense.get('definition', '')}"

                # Calculate has_next
                has_next_sentence = current_s_idx + 1 < len(sentences)
                # Naive has_next_article (assume there might be more, or check metadata)
                total_articles = (
                    bundle.metadata.get("total_chapters")
                    or bundle.metadata.get("total_articles")
                    or 999
                )
                has_next_article = (article_idx or 0) + 1 < int(total_articles)

                return FeedContent(
                    text=text,
                    translation=target_sentence.translation,
                    source_word=highlights[0] if highlights else "reader",
                    definition=definition,
                    source_type=content_source_type,
                    highlights=highlights,
                    article_title=bundle.title,
                    article_link=bundle.source_url,
                    # Navigation State
                    article_idx=article_idx or 0,
                    sentence_idx=current_s_idx,
                    total_sentences=len(sentences),
                    has_next=has_next_sentence or has_next_article,
                    raw_content=bundle.full_text,  # Carry full text for contexts
                )

            except Exception:
                logger.exception("ContentFeeder Error")
                return None

        # 2. Dictionary Mode (Word-Driven)

        if not word:
            # Round-robin through seed words
            word = self.SEED_WORDS[self._current_index % len(self.SEED_WORDS)]
            self._current_index += 1

        # Look up in dictionary
        _, entry = await _lookup_first_dictionary_entry(word)

        if not entry:
            # Fallback: try next word
            return self._fallback_content()

        for sense in entry.senses:
            definition = _sense_definition(sense)
            for example in _sense_examples(sense):
                if example.text in self._used_examples:
                    continue

                self._used_examples.add(example.text)

                return FeedContent(
                    text=example.text,
                    translation=example.translation,
                    source_word=word,
                    definition=definition[:100] + "..."
                    if len(definition) > 100
                    else definition,
                    source_type=f"dictionary_{source_book}"
                    if source_book
                    else "dictionary",
                )

        # No suitable example found
        return self._fallback_content()

    def _fallback_content(self) -> FeedContent:
        """Return a fallback content when dictionary lookup fails."""
        return FeedContent(
            text="The meeting has been rescheduled to next week.",
            translation="会议已改期到下周。",
            source_word="reschedule",
            definition="to arrange a new time for an event",
            source_type="fallback",
        )

    def reset(self):
        """Reset the feeder state."""
        self._used_examples.clear()
        self._current_index = 0

    async def get_all_examples(self, word: str) -> Optional[WordExampleSet]:
        """
        Get ALL examples for a word, grouped by sense.

        Args:
            word: The word to look up.

        Returns:
            WordExampleSet with all senses and examples, or None if not found.
        """
        source_id, dictionary_entry = await _lookup_first_dictionary_entry(word)

        if not dictionary_entry:
            return None

        entries_by_pos: dict[str, WordEntry] = {}
        total_senses = 0
        total_examples = 0

        for i, sense in enumerate(dictionary_entry.senses, 1):
            raw_examples = _sense_examples(sense)
            examples_list = [
                ExampleItem(text=ex.text, translation=ex.translation, audio_url=None)
                for ex in raw_examples
            ]

            definition = _sense_definition(sense)
            if definition:
                first_grammar = None
                for example in raw_examples:
                    grammar_pattern = getattr(example, "grammar_pattern", None)
                    if grammar_pattern:
                        first_grammar = grammar_pattern
                        break

                pos = getattr(sense, "part_of_speech", None) or "unknown"
                word_entry = entries_by_pos.get(pos)
                if word_entry is None:
                    word_entry = WordEntry(
                        pos=pos,
                        pronunciation=_entry_pronunciation(dictionary_entry),
                        audio_url=None,
                        senses=[],
                    )
                    entries_by_pos[pos] = word_entry

                word_entry.senses.append(
                    SenseWithExamples(
                        index=i,
                        definition=definition,
                        definition_cn=_sense_translation(sense),
                        grammar_pattern=first_grammar or pos,
                        examples=examples_list,
                    )
                )
                total_senses += 1
                total_examples += len(examples_list)

        entries = list(entries_by_pos.values())

        if not entries:
            return None

        return WordExampleSet(
            word=word,
            entries=entries,
            source=source_id or "dictionary",
            total_senses=total_senses,
            total_examples=total_examples,
        )


# Singleton
content_feeder = ContentFeeder()
