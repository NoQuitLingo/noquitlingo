from __future__ import annotations

from noquitlingo_dictionary.adapters import (
    collins_word_to_entry,
    ldoce_word_to_entry,
)
from noquitlingo_dictionary.schemas.collins import (
    CollinsEntry,
    CollinsExample,
    CollinsSense,
    CollinsWord,
)
from noquitlingo_dictionary.schemas.ldoce import (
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
                    definition_cn="to run",
                    part_of_speech="verb",
                    examples=[
                        CollinsExample(
                            text="I run every day.",
                            translation="I run daily.",
                        )
                    ],
                    synonyms=["sprint"],
                    note="Run is also a noun.",
                    note_translation="run 也可作名词。",
                    note_examples=[
                        CollinsExample(
                            text="I went for a run.",
                            translation="我去跑了步。",
                        )
                    ],
                )
            ],
            phrasal_verbs=["run into"],
        ),
    )

    entry = collins_word_to_entry(parsed, source_id="local_collins")

    assert entry is not None
    assert entry.source_id == "local_collins"
    assert entry.senses[0].definitions[0].text == "to move quickly on foot"
    assert entry.senses[0].definitions[0].translations[0].text == "to run"
    assert entry.senses[0].examples[0].translations[0].text == "I run daily."
    assert entry.senses[0].note is not None
    assert entry.senses[0].note.text == "Run is also a noun."
    assert entry.senses[0].note.translations[0].text == "run 也可作名词。"
    assert entry.senses[0].note.examples[0].text == "I went for a run."
    assert entry.senses[0].note.examples[0].translations[0].text == "我去跑了步。"
    assert entry.senses[0].related_terms[0].term == "sprint"
    assert entry.phrases[0].phrase == "run into"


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
                        definition_cn="to run",
                        examples=[
                            LDOCEExample(
                                text="Run fast.",
                                translation="Move quickly.",
                            )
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
