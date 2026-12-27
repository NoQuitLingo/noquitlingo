from __future__ import annotations

from collections import defaultdict

from noquitlingo_dictionary.compilers.opengloss import OpenGlossSource


def test_opengloss_keeps_ambiguous_and_unmatched_edges_at_entry_level():
    source = OpenGlossSource.__new__(OpenGlossSource)
    source.targets = defaultdict(
        list,
        {
            "fruit": [
                {
                    "id": "fruit",
                    "word": "fruit",
                    "definitions": ["edible part of a plant"],
                }
            ]
        },
    )

    def sense(pos, index, definition):
        return {
            "part_of_speech": pos,
            "sense_index": index,
            "definition": definition,
            "synonyms": [],
            "antonyms": [],
            "hypernyms": [],
            "hyponyms": [],
            "examples": [definition + " example"],
        }

    def edge(pos, index, target):
        return {
            "relationship_type": "hypernym",
            "source": "apple",
            "target": target,
            "source_pos": pos,
            "target_pos": None,
            "sense_index": index,
            "metadata": {"feature": None, "language": None},
        }

    row = {
        "id": "apple",
        "word": "apple",
        "processed_at": "2025-11-17T12:02:15",
        "is_stopword": False,
        "stopword_reason": "content word",
        "parts_of_speech": ["noun"],
        "senses": [
            sense("noun", 0, "fruit sense"),
            sense("noun", 1, "tree sense"),
            sense("noun", 1, "duplicate sense"),
        ],
        "edges": [
            edge("noun", 0, "fruit"),
            edge("noun", 1, "tree"),
            edge("verb", 0, "unmatched"),
            edge(None, None, "unknown"),
        ],
        "total_senses": 3,
        "total_edges": 4,
        "all_inflections": ["apples"],
        "all_derivations": [],
        "all_synonyms": [],
        "all_antonyms": [],
        "all_hypernyms": [],
        "all_hyponyms": [],
        "all_definitions": [],
        "all_examples": [],
        "all_collocations": ["apple pie"],
        "etymology_summary": "Old English source",
        "etymology_cognates": [],
        "encyclopedia_entry": "**Apple**",
    }
    entry, coverage = source.entry(row, source_id="free_opengloss_en")
    assert entry.senses[0].related_terms[0].term == "fruit"
    assert entry.senses[0].related_terms[0].definition == "edible part of a plant"
    assert entry.senses[1].related_terms == []
    assert entry.senses[2].related_terms == []
    assert [t.metadata["ownership_reason"] for t in entry.related_terms] == [
        "ambiguous_sense",
        "unmatched_sense",
        "missing_sense_hint",
    ]
    assert all(t.relation_level == "entry" for t in entry.related_terms)
    assert entry.forms[0].form == "apples"
    assert entry.collocations[0].phrase == "apple pie"
    assert entry.etymology.text == row["etymology_summary"]
    assert entry.encyclopedia.text == row["encyclopedia_entry"]
    assert entry.encyclopedia.format == "markdown"
    assert all(metric["passed"] for metric in coverage["metrics"])
    assert entry.senses[0].metadata["upstream"]["sense_index"] == 0
