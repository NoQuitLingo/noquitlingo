from __future__ import annotations

import gzip
import hashlib
import json
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path
from typing import Any, Iterator

from noquitlingo_dictionary.schemas.entry import (
    DictionaryDefinition,
    DictionaryEntry,
    DictionaryExample,
    DictionaryForm,
    DictionaryPronunciation,
    DictionaryRelatedTerm,
    DictionarySense,
)


WORDNET_COMPILER_VERSION = "wordnet.v1"
POS = {"n": "noun", "v": "verb", "a": "adjective", "s": "adjective", "r": "adverb"}


def _attrs(element: ET.Element) -> dict[str, str]:
    prefixes = {
        "http://purl.org/dc/elements/1.1/": "dc",
        "http://www.w3.org/XML/1998/namespace": "xml",
    }
    result = {}
    for key, value in element.attrib.items():
        if key.startswith("{"):
            namespace, name = key[1:].split("}", 1)
            key = f"{prefixes[namespace]}:{name}" if namespace in prefixes else key
        result[key] = value
    return result


def _text(element: ET.Element) -> str:
    return "".join(element.itertext()).strip()


class WordNetSource:
    """Resolve references once from the same XML, then emit complete headword groups."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self.lexical: dict[str, dict[str, Any]] = {}
        self.synsets: dict[str, dict[str, Any]] = {}
        self.sense_owners: dict[str, tuple[str, str]] = {}
        self.words: dict[str, list[str]] = defaultdict(list)
        self.frames: dict[str, str] = {}
        self.lexicon: dict[str, str] = {}
        with (
            gzip.open(self.path, "rb")
            if self.path.suffix == ".gz"
            else self.path.open("rb")
        ) as source:
            for event, element in ET.iterparse(source, events=("start", "end")):
                if event == "start":
                    if element.tag == "Lexicon":
                        self.lexicon = _attrs(element)
                    continue
                if element.tag == "LexicalEntry":
                    lemma = element.find("Lemma")
                    if lemma is None:
                        raise ValueError("WordNet lexical entry has no lemma")
                    identity = element.attrib["id"]
                    if identity in self.lexical:
                        raise ValueError(f"duplicate lexical entry: {identity}")
                    word = lemma.attrib["writtenForm"]
                    senses = []
                    for sense in element.findall("Sense"):
                        identity_sense = sense.attrib["id"]
                        target = sense.attrib["synset"]
                        if identity_sense in self.sense_owners:
                            raise ValueError(f"duplicate sense: {identity_sense}")
                        self.sense_owners[identity_sense] = (identity, target)
                        senses.append(
                            {
                                **_attrs(sense),
                                "relations": [
                                    _attrs(r) for r in sense.findall("SenseRelation")
                                ],
                            }
                        )
                    self.lexical[identity] = {
                        "word": word,
                        "pos": lemma.attrib["partOfSpeech"],
                        "attributes": _attrs(element),
                        "lemma_attributes": _attrs(lemma),
                        "senses": senses,
                        "pronunciations": [
                            {**_attrs(p), "value": _text(p)}
                            for p in lemma.findall("Pronunciation")
                        ],
                        "forms": [_attrs(f) for f in element.findall("Form")],
                    }
                    self.words[word].append(identity)
                    element.clear()
                elif element.tag == "Synset":
                    identity = element.attrib["id"]
                    if identity in self.synsets:
                        raise ValueError(f"duplicate synset: {identity}")
                    self.synsets[identity] = {
                        **_attrs(element),
                        "definitions": [
                            {**_attrs(d), "text": _text(d)}
                            for d in element.findall("Definition")
                        ],
                        "examples": [
                            {**_attrs(e), "text": _text(e)}
                            for e in element.findall("Example")
                        ],
                        "relations": [
                            _attrs(r) for r in element.findall("SynsetRelation")
                        ],
                    }
                    element.clear()
                elif element.tag == "SyntacticBehaviour":
                    self.frames[element.attrib["id"]] = element.attrib.get(
                        "subcategorizationFrame", ""
                    )
                    element.clear()
        # Missing references are input errors, even when a small output subset is selected.
        for identity, concept in self.sense_owners.values():
            if concept not in self.synsets:
                raise ValueError(f"missing synset: {concept} ({identity})")
        for concept in self.synsets.values():
            for identity in concept["members"].split():
                if identity not in self.lexical:
                    raise ValueError(f"missing member: {identity}")
            for relation in concept["relations"]:
                if relation["target"] not in self.synsets:
                    raise ValueError(f"missing synset target: {relation['target']}")
        for lexical in self.lexical.values():
            for sense in lexical["senses"]:
                for relation in sense["relations"]:
                    if relation["target"] not in self.sense_owners:
                        raise ValueError(f"missing sense target: {relation['target']}")
                for frame in sense.get("subcat", "").split():
                    if frame not in self.frames:
                        raise ValueError(f"missing syntactic frame: {frame}")

    def _relation(
        self, relation: dict[str, str], *, level: str
    ) -> list[DictionaryRelatedTerm]:
        target = relation["target"]
        if level == "sense":
            if target not in self.sense_owners:
                raise ValueError(f"missing sense target: {target}")
            owner, concept_id = self.sense_owners[target]
            members = [owner]
            provenance = {"target_sense_id": target, "target_synset_id": concept_id}
        else:
            concept_id = target
            if target not in self.synsets:
                raise ValueError(f"missing synset target: {target}")
            members = self.synsets[target]["members"].split()
            provenance = {"target_synset_id": target}
        concept = self.synsets[concept_id]
        definition = (
            concept["definitions"][0]["text"] if concept["definitions"] else None
        )
        provenance.update(
            {k: v for k, v in relation.items() if k not in {"target", "relType"}}
        )
        provenance["origin"] = "explicit_relation"
        return [
            DictionaryRelatedTerm(
                term=self.lexical[owner]["word"],
                relation=relation["relType"],
                relation_level=level,
                definition=definition,
                metadata={"upstream": provenance},
            )
            for owner in members
        ]

    def entry(self, word: str, *, source_id: str) -> DictionaryEntry:
        senses, pronunciations, forms = [], [], []
        for identity in self.words[word]:
            lexical = self.lexical[identity]
            for pronunciation in lexical["pronunciations"]:
                pronunciations.append(
                    DictionaryPronunciation(
                        value=pronunciation["value"],
                        system="ipa",
                        region=pronunciation.get("variety"),
                        metadata={
                            "upstream": {
                                k: v for k, v in pronunciation.items() if k != "value"
                            }
                        },
                    )
                )
            forms.extend(
                DictionaryForm(form=f["writtenForm"], metadata={"upstream": f})
                for f in lexical["forms"]
            )
            for sense in lexical["senses"]:
                concept = self.synsets[sense["synset"]]
                related = []
                for relation in sense["relations"]:
                    related.extend(self._relation(relation, level="sense"))
                for relation in concept["relations"]:
                    related.extend(self._relation(relation, level="concept"))
                definition = (
                    concept["definitions"][0]["text"]
                    if concept["definitions"]
                    else None
                )
                for member in concept["members"].split():
                    term = self.lexical[member]["word"]
                    if term != word:
                        related.append(
                            DictionaryRelatedTerm(
                                term=term,
                                relation="synonym",
                                relation_level="concept",
                                definition=definition,
                                metadata={
                                    "upstream": {"target_synset_id": sense["synset"]}
                                },
                            )
                        )
                upstream = {
                    "lexical_entry_id": identity,
                    "lexical_attributes": lexical["attributes"],
                    "lemma_attributes": lexical["lemma_attributes"],
                    "sense_id": sense["id"],
                    "synset_id": sense["synset"],
                }
                upstream["synset_attributes"] = {
                    k: v
                    for k, v in concept.items()
                    if k
                    not in {"id", "members", "definitions", "examples", "relations"}
                }
                upstream["definition_attributes"] = [
                    {k: v for k, v in d.items() if k != "text"}
                    for d in concept["definitions"]
                ]
                for key, value in sense.items():
                    if key not in {"id", "synset", "relations"}:
                        upstream[key] = value
                frames = [
                    self.frames[key]
                    for key in sense.get("subcat", "").split()
                    if key in self.frames
                ]
                senses.append(
                    DictionarySense(
                        index=len(senses) + 1,
                        part_of_speech=POS[lexical["pos"]],
                        grammar="; ".join(frames) or None,
                        definitions=[
                            DictionaryDefinition(
                                text=d["text"],
                                language=d.get("language") or d.get("xml:lang"),
                            )
                            for d in concept["definitions"]
                        ],
                        examples=[
                            DictionaryExample(
                                text=e["text"],
                                language=e.get("language") or e.get("xml:lang"),
                                metadata={
                                    "upstream": {
                                        k: v for k, v in e.items() if k != "text"
                                    }
                                },
                            )
                            for e in concept["examples"]
                        ],
                        related_terms=related,
                        metadata={"upstream": upstream},
                    )
                )
        return DictionaryEntry(
            source_id=source_id,
            word=word,
            headword=word,
            language="en",
            senses=senses,
            pronunciations=pronunciations,
            forms=forms,
            metadata={"upstream": {"lexicon": self.lexicon}},
        )

    def iter_entries(
        self, *, source_id: str, words: set[str] | None = None, limit: int | None = None
    ) -> Iterator[tuple[DictionaryEntry, str, dict[str, Any]]]:
        count = 0
        for word in self.words:
            if words is not None and word not in words:
                continue
            if limit is not None and count >= limit:
                break
            entry = self.entry(word, source_id=source_id)
            raw = [self.lexical[key] for key in self.words[word]]
            source_hash = hashlib.sha256(
                json.dumps(raw, sort_keys=True).encode()
            ).hexdigest()
            originals = [sense for item in raw for sense in item["senses"]]
            concepts = [self.synsets[sense["synset"]] for sense in originals]
            expected_relations = sum(len(sense["relations"]) for sense in originals)
            expected_relations += sum(
                len(self.synsets[r["target"]]["members"].split())
                for c in concepts
                for r in c["relations"]
            )
            # Count original relations separately from inferred sibling synonyms.
            actual_explicit = sum(
                t.metadata.get("upstream", {}).get("origin") == "explicit_relation"
                for s in entry.senses
                for t in s.related_terms
            )
            counts = {
                "senses": (len(originals), len(entry.senses)),
                "definitions": (
                    sum(len(c["definitions"]) for c in concepts),
                    sum(len(s.definitions) for s in entry.senses),
                ),
                "examples": (
                    sum(len(c["examples"]) for c in concepts),
                    sum(len(s.examples) for s in entry.senses),
                ),
                "forms": (sum(len(item["forms"]) for item in raw), len(entry.forms)),
                "pronunciations": (
                    sum(len(item["pronunciations"]) for item in raw),
                    len(entry.pronunciations),
                ),
                "expanded_explicit_relations": (expected_relations, actual_explicit),
            }
            coverage = {
                "source_id": source_id,
                "word": word,
                "source_kind": "xml",
                "metrics": [
                    {
                        "name": name,
                        "source_count": source,
                        "entry_count": emitted,
                        "threshold": 1.0,
                        "passed": source == emitted,
                    }
                    for name, (source, emitted) in counts.items()
                ],
                "metadata": {
                    "explicit_sense_relations": sum(
                        len(s["relations"]) for item in raw for s in item["senses"]
                    )
                },
            }
            yield entry, source_hash, coverage
            count += 1
