from __future__ import annotations

from lumoralingo_dictionary.adapters import (
    collins_word_to_entry,
    entry_to_collins_word,
    entry_to_ldoce_word,
    ldoce_word_to_entry,
)
from lumoralingo_dictionary.schemas.collins import (
    CollinsEntry,
    CollinsExample,
    CollinsSense,
    CollinsWord,
)
from lumoralingo_dictionary.schemas.ldoce import (
    LDOCEEntry,
    LDOCEExample,
    LDOCEExtraExample,
    LDOCEThesaurus,
    LDOCEThesaurusEntry,
    LDOCEWord,
    LDOCESense,
)


def test_collins_entry_adapter_preserves_core_structured_fields() -> None:
    parsed = CollinsWord(
        word="run",
        found=True,
        entry=CollinsEntry(
            headword="run",
            senses=[
                CollinsSense(
                    index=1,
                    definition="to move quickly on foot",
                    definition_cn="跑",
                    part_of_speech="verb",
                    examples=[
                        CollinsExample(text="I run every day.", translation="我每天跑。")
                    ],
                    synonyms=["sprint"],
                )
            ],
            phrasal_verbs=["run into"],
        ),
    )

    entry = collins_word_to_entry(parsed, source_id="local_collins")
    assert entry is not None
    assert entry.source_id == "local_collins"
    assert entry.senses[0].definitions[0].text == "to move quickly on foot"
    assert entry.senses[0].definitions[0].translation == "跑"
    assert entry.senses[0].examples[0].translation == "我每天跑。"
    assert entry.senses[0].related_terms[0].term == "sprint"
    assert entry.phrases[0].phrase == "run into"

    round_trip = entry_to_collins_word(entry, word="run")
    assert round_trip.found is True
    assert round_trip.entry is not None
    assert round_trip.entry.senses[0].definition == "to move quickly on foot"
    assert round_trip.entry.senses[0].synonyms == ["sprint"]


def test_ldoce_entry_adapter_preserves_core_and_popup_fields() -> None:
    parsed = LDOCEWord(
        word="run",
        found=True,
        entries=[
            LDOCEEntry(
                headword="run",
                part_of_speech="verb",
                senses=[
                    LDOCESense(
                        index=1,
                        definition="to move quickly on foot",
                        definition_cn="跑",
                        examples=[
                            LDOCEExample(text="Run fast.", translation="快跑。")
                        ],
                    )
                ],
                extra_examples=[
                    LDOCEExtraExample(text="The engine is running.", source="CORPUS")
                ],
                thesaurus=LDOCEThesaurus(
                    topic="movement",
                    entries=[
                        LDOCEThesaurusEntry(
                            word="sprint",
                            definition="to run fast",
                            examples=["She sprinted home."],
                        )
                    ],
                    word_sets=["jog"],
                ),
            )
        ],
    )

    entry = ldoce_word_to_entry(parsed, source_id="local_ldoce")
    assert entry is not None
    assert entry.source_id == "local_ldoce"
    assert entry.senses[0].definitions[0].text == "to move quickly on foot"
    assert entry.examples[0].text == "The engine is running."
    assert entry.related_terms[0].term == "sprint"
    assert entry.related_terms[1].term == "jog"

    round_trip = entry_to_ldoce_word(entry, word="run")
    assert round_trip.found is True
    assert round_trip.entries[0].senses[0].definition == "to move quickly on foot"
    assert round_trip.entries[0].extra_examples[0].text == "The engine is running."
    assert round_trip.entries[0].thesaurus is not None
    assert round_trip.entries[0].thesaurus.entries[0].word == "sprint"
