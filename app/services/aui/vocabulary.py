import asyncio
import uuid
import copy
import logging
from typing import Any, List, AsyncGenerator

from app.services.aui.aui_events import (
    AUIEvent,
    StreamStartEvent,
    StreamEndEvent,
    create_snapshot_event,
    StateDeltaEvent,
    create_state_diff,
)
from app.services.dictionary.query_service import dictionary_query_service
from app.services.learning.word_list_service import word_list_service

logger = logging.getLogger(__name__)


def _dump_model(value: Any) -> Any:
    if value is None:
        return None
    if hasattr(value, "model_dump"):
        return value.model_dump()
    if isinstance(value, list):
        return [_dump_model(item) for item in value]
    if isinstance(value, dict):
        return value
    return value


def _sense_definitions(sense: Any) -> list[str]:
    definition = getattr(sense, "definition", None)
    definitions = [definition] if definition else []
    for item in getattr(sense, "definitions", []) or []:
        text = getattr(item, "text", None)
        if text:
            definitions.append(text)
    return list(dict.fromkeys(definitions))


def _sense_translation(sense: Any) -> str | None:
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


def _sense_examples(sense: Any) -> list[Any]:
    return [
        *(getattr(sense, "examples", []) or []),
        *(getattr(sense, "note_examples", []) or []),
    ]


def _example_text(example: Any) -> str:
    return getattr(example, "text", "") or ""


def _example_translation(example: Any) -> str | None:
    return getattr(example, "translation", None)


def _entry_pronunciation(entry: Any) -> str | None:
    pronunciation = getattr(entry, "pronunciation", None)
    if pronunciation:
        return pronunciation
    pronunciation_uk = getattr(entry, "pronunciation_uk", None)
    if pronunciation_uk:
        return pronunciation_uk
    pronunciations = getattr(entry, "pronunciations", []) or []
    if pronunciations:
        return getattr(pronunciations[0], "value", None)
    return None


def _entry_metadata(entry: Any) -> dict[str, Any]:
    pronunciations = getattr(entry, "pronunciations", []) or []
    audio = getattr(entry, "audio", []) or []
    forms = getattr(entry, "forms", []) or getattr(entry, "inflections", []) or []
    phrases = getattr(entry, "phrases", []) or getattr(entry, "phrasal_verbs", []) or []
    return {
        "headword": getattr(entry, "headword", None),
        "pronunciation": _entry_pronunciation(entry),
        "pronunciation_uk": getattr(entry, "pronunciation_uk", None),
        "pronunciation_us": getattr(entry, "pronunciation_us", None),
        "pronunciations": _dump_model(pronunciations),
        "audio": _dump_model(audio),
        "audio_uk": _dump_model(getattr(entry, "audio_uk", None)),
        "audio_us": _dump_model(getattr(entry, "audio_us", None)),
        "frequency": getattr(entry, "frequency", None),
        "forms": _dump_model(forms),
        "phrasal_verbs": _dump_model(phrases),
    }


def _get_lookup_sources_method():
    try:
        return object.__getattribute__(dictionary_query_service, "lookup_sources")
    except AttributeError:
        return None


async def _lookup_dictionary_entries(word: str) -> list[tuple[str, Any]]:
    lookup_sources = _get_lookup_sources_method()
    if lookup_sources is not None:
        try:
            results = await lookup_sources(word)
            return [
                (getattr(result, "source_id", "dictionary"), result.entry)
                for result in results
                if getattr(result, "found", False) and getattr(result, "entry", None)
            ]
        except Exception:
            logger.exception("source-driven dictionary lookup failed; falling back")

    entries: list[tuple[str, Any]] = []
    collins = await dictionary_query_service.lookup_collins(word)
    if getattr(collins, "found", False) and getattr(collins, "entry", None):
        entries.append(("Collins", collins.entry))
    ldoce = await dictionary_query_service.lookup_ldoce(word)
    if getattr(ldoce, "found", False):
        entries.extend(
            ("LDOCE", entry) for entry in getattr(ldoce, "entries", []) or []
        )
    return entries


async def _lookup_first_dictionary_entry(word: str) -> tuple[str | None, Any | None]:
    entries = await _lookup_dictionary_entries(word)
    return entries[0] if entries else (None, None)


class VocabularyMixin:
    async def stream_vocabulary_cards(
        self, words: List[str], user_level: int = 1, delay_per_card: float = 0.5
    ) -> AsyncGenerator[AUIEvent, None]:
        """Stream vocabulary cards one by one using STATE_DELTA."""
        session_id = str(uuid.uuid4())
        message_id = f"vocab_{session_id}"

        yield StreamStartEvent(
            session_id=session_id,
            metadata={"intention": "show_vocabulary", "user_level": user_level},
        )

        # Determine component props
        if user_level <= 1:
            component = "FlashCardStack"
            props = {
                "words": [],
                "show_translation": True,
                "messageId": message_id,
                "current_index": 0,
            }
        else:
            component = "VocabGrid"
            props = {
                "words": [],
                "show_translation": False,
                "challenge_mode": True,
                "monolingual": user_level >= 3,
                "messageId": message_id,
            }

        # 1. Send initial empty snapshot
        yield create_snapshot_event(
            intention="show_vocabulary",
            ui={"component": component, "props": props},
            fallback_text="Loading vocabulary...",
            target_level=user_level,
        )

        await asyncio.sleep(0.5)

        current_state = {
            "component": component,
            "props": copy.deepcopy(props),
            "intention": "show_vocabulary",
            "target_level": user_level,
        }

        for i, word in enumerate(words):
            word_obj = {"word": word, "definition": f"Definition of {word}"}

            patch_op = {"op": "add", "path": "/props/words/-", "value": word_obj}

            yield StateDeltaEvent(delta=[patch_op])

            current_state["props"]["words"].append(word_obj)
            await asyncio.sleep(delay_per_card)

        yield StreamEndEvent(session_id=session_id)

    async def stream_vocabulary_flip(
        self, words: List[str], user_level: int = 1
    ) -> AsyncGenerator[AUIEvent, None]:
        """Demonstrate JSON Patch by flipping a card state."""
        session_id = str(uuid.uuid4())
        message_id = f"vocab_patch_{session_id}"

        yield StreamStartEvent(
            session_id=session_id,
            metadata={"intention": "show_vocabulary", "user_level": user_level},
        )

        if user_level <= 1:
            component = "FlashCardStack"
            props = {
                "words": words,
                "show_translation": True,
                "messageId": message_id,
                "current_index": 0,
                "is_flipped": False,
            }
        else:
            component = "VocabGrid"
            props = {
                "words": words,
                "show_translation": False,
                "messageId": message_id,
                "expanded_indices": [],
            }

        # Send Initial Snapshot
        yield create_snapshot_event(
            intention="show_vocabulary",
            ui={"component": component, "props": props},
            fallback_text="Vocabulary List",
            target_level=user_level,
        )

        await asyncio.sleep(1.0)

        current_props = copy.deepcopy(props)

        for i in range(len(words)):
            new_props = copy.deepcopy(current_props)
            if component == "FlashCardStack":
                new_props["current_index"] = i
                new_props["is_flipped"] = True
            else:
                new_props["expanded_indices"] = current_props["expanded_indices"] + [i]

            old_doc = {
                "component": component,
                "props": current_props,
                "intention": "show_vocabulary",
                "target_level": user_level,
            }

            new_doc = {
                "component": component,
                "props": new_props,
                "intention": "show_vocabulary",
                "target_level": user_level,
            }

            yield create_state_diff(old_doc, new_doc)

            current_props = new_props
            await asyncio.sleep(1.0)

        yield StreamEndEvent(session_id=session_id)

    async def stream_context_resources(
        self,
        word: str = None,
        user_level: int = 1,
        delay_per_context: float = 0.3,
        book_code: str = None,
    ) -> AsyncGenerator[AUIEvent, None]:
        """Stream context resources for a word using structured dictionary data."""
        session_id = str(uuid.uuid4())
        message_id = f"contexts_{session_id}"

        # 0. Fetch word from book if needed
        if not word and book_code:
            word = await word_list_service.get_next_word(book_code)
            if not word:
                yield StreamStartEvent(
                    session_id=session_id,
                    metadata={"intention": "show_contexts", "error": "book_empty"},
                )
                yield create_snapshot_event(
                    intention="show_contexts",
                    ui={
                        "component": "MarkdownMessage",
                        "props": {
                            "content": f"No more words available in book **{book_code}**."
                        },
                    },
                    fallback_text="Book completed or empty.",
                    target_level=user_level,
                )
                yield StreamEndEvent(session_id=session_id)
                return

        if not word:
            yield StreamStartEvent(
                session_id=session_id,
                metadata={"intention": "show_contexts", "error": "no_word"},
            )
            yield create_snapshot_event(
                intention="show_contexts",
                ui={
                    "component": "MarkdownMessage",
                    "props": {"content": "No word specified."},
                },
                fallback_text="No word specified",
                target_level=user_level,
            )
            yield StreamEndEvent(session_id=session_id)
            return

        yield StreamStartEvent(
            session_id=session_id,
            metadata={
                "intention": "show_contexts",
                "word": word,
                "user_level": user_level,
            },
        )

        # 1. Send initial empty snapshot with ContextList
        initial_props = {
            "word": word,
            "contexts": [],
            "entry": None,
            "progress": {"total": 0, "mastered": 0, "learning": 0, "unseen": 0},
            "show_progress": True,
            "compact": user_level <= 1,
            "messageId": message_id,
        }

        yield create_snapshot_event(
            intention="show_contexts",
            ui={"component": "ContextList", "props": initial_props},
            fallback_text=f"Loading contexts for '{word}'...",
            target_level=user_level,
        )

        await asyncio.sleep(0.3)

        # 2. Lookup word in registered dictionaries
        try:
            source_name, entry = await _lookup_first_dictionary_entry(word)

            if not entry:
                yield create_state_diff(
                    {
                        "component": "ContextList",
                        "props": initial_props,
                        "intention": "show_contexts",
                        "target_level": user_level,
                    },
                    {
                        "component": "ContextList",
                        "props": {
                            **initial_props,
                            "error": f"Could not parse entry for '{word}'",
                        },
                        "intention": "show_contexts",
                        "target_level": user_level,
                    },
                )
                yield StreamEndEvent(session_id=session_id)
                return

        except Exception as e:
            yield create_state_diff(
                {
                    "component": "ContextList",
                    "props": initial_props,
                    "intention": "show_contexts",
                    "target_level": user_level,
                },
                {
                    "component": "ContextList",
                    "props": {
                        **initial_props,
                        "error": f"Dictionary lookup failed: {str(e)}",
                    },
                    "intention": "show_contexts",
                    "target_level": user_level,
                },
            )
            yield StreamEndEvent(session_id=session_id)
            return

        # 4. Build entry metadata
        entry_data = _entry_metadata(entry)

        # 5. Collect all examples
        all_contexts = []
        context_id = 0

        for sense in getattr(entry, "senses", []) or []:
            for example in _sense_examples(sense):
                context_id += 1
                definitions = _sense_definitions(sense)
                context_obj = {
                    "id": context_id,
                    "word": word,
                    "text_content": _example_text(example),
                    "translation": _example_translation(example),
                    "source": f"{source_name} - {getattr(sense, 'part_of_speech', None) or 'definition'}",
                    "context_type": "dictionary_example",
                    "status": "unseen",
                    "grammar_pattern": getattr(example, "grammar_pattern", None),
                    "definition": definitions[0] if definitions else None,
                    "definition_cn": _sense_translation(sense),
                    "part_of_speech": getattr(sense, "part_of_speech", None),
                    "sense_index": getattr(sense, "index", None),
                    "synonyms": getattr(sense, "synonyms", None),
                }
                all_contexts.append(context_obj)

        if not all_contexts:
            empty_props = copy.deepcopy(initial_props)
            empty_props["entry"] = entry_data
            empty_props["message"] = f"No example sentences found for '{word}'"

            yield create_state_diff(
                {
                    "component": "ContextList",
                    "props": initial_props,
                    "intention": "show_contexts",
                    "target_level": user_level,
                },
                {
                    "component": "ContextList",
                    "props": empty_props,
                    "intention": "show_contexts",
                    "target_level": user_level,
                },
            )
            yield StreamEndEvent(session_id=session_id)
            return

        # 6. Stream contexts
        current_state = {
            "component": "ContextList",
            "props": {**initial_props, "entry": entry_data},
            "intention": "show_contexts",
            "target_level": user_level,
        }

        # First update with entry data
        yield create_state_diff(
            {
                "component": "ContextList",
                "props": initial_props,
                "intention": "show_contexts",
                "target_level": user_level,
            },
            current_state,
        )

        await asyncio.sleep(0.2)

        for ctx in all_contexts:
            new_props = copy.deepcopy(current_state["props"])
            new_props["contexts"].append(ctx)
            new_props["progress"]["total"] = len(new_props["contexts"])
            new_props["progress"]["unseen"] = len(new_props["contexts"])

            new_state = {
                "component": "ContextList",
                "props": new_props,
                "intention": "show_contexts",
                "target_level": user_level,
            }

            yield create_state_diff(current_state, new_state)

            current_state = new_state
            await asyncio.sleep(delay_per_context)

        yield StreamEndEvent(session_id=session_id)

    async def stream_ldoce_lookup(
        self, word: str, user_level: int = 1
    ) -> AsyncGenerator[AUIEvent, None]:
        """Stream dictionary lookup results from registered sources."""
        session_id = str(uuid.uuid4())

        yield StreamStartEvent(
            session_id=session_id, metadata={"intention": "ldoce_lookup", "word": word}
        )

        await asyncio.sleep(0.3)

        try:
            source_entries = await _lookup_dictionary_entries(word)
        except Exception as e:
            yield create_snapshot_event(
                intention="dictionary_lookup",
                ui={
                    "component": "MarkdownMessage",
                    "props": {"content": f"❌ Dictionary lookup failed: {str(e)}"},
                },
                fallback_text=f"Lookup failed for {word}",
            )
            yield StreamEndEvent(session_id=session_id)
            return

        if not source_entries:
            yield create_snapshot_event(
                intention="dictionary_lookup",
                ui={
                    "component": "MarkdownMessage",
                    "props": {
                        "content": f"❌ Word **{word}** not found in LDOCE dictionary."
                    },
                },
                fallback_text=f"Word {word} not found",
            )
            yield StreamEndEvent(session_id=session_id)
            return

        current_state = {
            "component": "DictionaryResults",
            "props": {"word": word, "source": "Dictionary", "entries": []},
        }

        yield create_snapshot_event(
            intention="dictionary_lookup",
            ui=current_state,
            fallback_text=f"Looking up {word}...",
        )
        await asyncio.sleep(0.3)

        for source_name, entry in source_entries:
            prev_state = copy.deepcopy(current_state)

            entry_data = {
                "source": source_name,
                "headword": getattr(entry, "headword", word),
                "homnum": getattr(entry, "homnum", None),
                "pos": getattr(entry, "part_of_speech", None),
                "pronunciation": _entry_pronunciation(entry),
                "senses": [],
            }

            for sense in (getattr(entry, "senses", []) or [])[:3]:
                definitions = _sense_definitions(sense)
                sense_data = {
                    "index": getattr(sense, "index", None),
                    "definition": definitions[0] if definitions else None,
                    "definition_cn": _sense_translation(sense),
                    "grammar": getattr(sense, "grammar", None),
                    "examples": [
                        {
                            "text": _example_text(ex),
                            "translation": _example_translation(ex),
                        }
                        for ex in _sense_examples(sense)[:2]
                    ],
                }
                entry_data["senses"].append(sense_data)

            phrases = getattr(entry, "phrasal_verbs", []) or getattr(
                entry, "phrases", []
            )
            if phrases:
                entry_data["phrasal_verbs"] = _dump_model(phrases[:2])

            etymology = getattr(entry, "etymology", None)
            if etymology:
                entry_data["etymology"] = _dump_model(etymology)

            if getattr(entry, "verb_table", None):
                entry_data["verb_table"] = {
                    "lemma": entry.verb_table.lemma,
                    "simple_forms": [
                        f.model_dump() for f in entry.verb_table.simple_forms[:8]
                    ],
                    "continuous_forms": [
                        f.model_dump() for f in entry.verb_table.continuous_forms[:4]
                    ],
                }

            if getattr(entry, "thesaurus", None):
                entry_data["thesaurus"] = {
                    "topic": entry.thesaurus.topic,
                    "entries": [te.model_dump() for te in entry.thesaurus.entries[:10]],
                    "word_sets": entry.thesaurus.word_sets[:20],
                }

            collocations = getattr(entry, "collocations", []) or []
            if collocations:
                entry_data["collocations"] = _dump_model(collocations[:10])

            related_terms = getattr(entry, "related_terms", []) or []
            if related_terms:
                entry_data["related_terms"] = _dump_model(related_terms[:10])

            extra_examples = getattr(entry, "extra_examples", []) or getattr(
                entry, "examples", []
            )
            if extra_examples:
                entry_data["extra_examples"] = _dump_model(extra_examples[:10])

            current_state["props"]["entries"].append(entry_data)

            yield create_state_diff(prev_state, current_state)

            await asyncio.sleep(0.5)

        yield StreamEndEvent(session_id=session_id)
