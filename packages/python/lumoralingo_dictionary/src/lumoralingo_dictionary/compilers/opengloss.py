from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from pathlib import Path
from typing import Any, Iterator

from lumoralingo_dictionary.schemas.entry import (
    DictionaryBody,
    DictionaryDefinition,
    DictionaryEntry,
    DictionaryExample,
    DictionaryForm,
    DictionaryPhrase,
    DictionaryRelatedTerm,
    DictionarySense,
)


OPENGLOSS_COMPILER_VERSION = "opengloss.v1"


class OpenGlossSource:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.shards = (
            sorted(self.path.rglob("*.parquet")) if self.path.is_dir() else [self.path]
        )
        if not self.shards:
            raise ValueError("no OpenGloss Parquet input")
        # A compact target index; no runtime graph, IDs, or inter-artifact references.
        self.targets: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self.words: list[str] = []
        for row in self.rows(columns=["id", "word", "senses"]):
            target = {
                "id": row["id"],
                "word": row["word"],
                "definitions": [s["definition"] for s in row["senses"]],
            }
            self.words.append(row["word"])
            for key in {row["word"].casefold(), row["id"].casefold()}:
                self.targets[key].append(target)

    def rows(
        self, *, columns: list[str] | None = None, words: set[str] | None = None
    ) -> Iterator[dict[str, Any]]:
        import pyarrow.dataset as ds

        for shard in self.shards:
            scanner = ds.dataset(str(shard), format="parquet").scanner(
                columns=columns,
                filter=ds.field("word").isin(sorted(words)) if words else None,
                batch_size=256,
            )
            for batch in scanner.to_batches():
                yield from batch.to_pylist()

    def entry(
        self, row: dict[str, Any], *, source_id: str
    ) -> tuple[DictionaryEntry, dict[str, Any]]:
        senses: list[DictionarySense] = []
        positions: dict[tuple[str | None, int | None], list[int]] = defaultdict(list)
        for original in row["senses"]:
            positions[(original["part_of_speech"], original["sense_index"])].append(
                len(senses)
            )
            senses.append(
                DictionarySense(
                    index=len(senses) + 1,
                    part_of_speech=original["part_of_speech"],
                    definitions=[DictionaryDefinition(text=original["definition"])],
                    examples=[
                        DictionaryExample(text=text) for text in original["examples"]
                    ],
                    metadata={
                        "upstream": {
                            "sense_index": original["sense_index"],
                            "part_of_speech": original["part_of_speech"],
                        }
                    },
                )
            )
        related, reasons, forms = [], defaultdict(int), []
        for edge in row["edges"]:
            key = (edge["source_pos"], edge["sense_index"])
            owners = (
                positions.get(key, [])
                if all(value is not None for value in key)
                else []
            )
            ownership = (
                "unique_sense"
                if len(owners) == 1
                else (
                    "ambiguous_sense"
                    if len(owners) > 1
                    else "missing_sense_hint"
                    if any(value is None for value in key)
                    else "unmatched_sense"
                )
            )
            reasons[ownership] += 1
            targets = self.targets.get(edge["target"].casefold(), [])
            # A unique target word can embed its published definitions. This is
            # entry-level context, never an inferred target-sense identity.
            target = targets[0] if len(targets) == 1 else None
            definitions = target["definitions"] if target else []
            provenance = {
                "target_id": target["id"] if target else edge["target"],
                "source_pos": edge["source_pos"],
                "sense_index": edge["sense_index"],
                "target_pos": edge["target_pos"],
                "edge_metadata": edge["metadata"],
            }
            term = DictionaryRelatedTerm(
                term=edge["target"],
                relation=edge["relationship_type"],
                relation_level="sense" if len(owners) == 1 else "entry",
                definition="\n".join(dict.fromkeys(definitions))
                if definitions
                else None,
                metadata={
                    "upstream": provenance,
                    "ownership_reason": ownership,
                    "target_definition_scope": "entry" if definitions else "unresolved",
                },
            )
            if len(owners) == 1:
                senses[owners[0]].related_terms.append(term)
            else:
                related.append(term)
            if edge["relationship_type"] == "inflection":
                forms.append(
                    DictionaryForm(
                        form=edge["target"],
                        label=edge["metadata"].get("feature"),
                        metadata={"upstream": provenance},
                    )
                )
        # Preserve each sense's published relationship strings even when edge
        # spelling/ownership differs. Mark their origin so edge reconciliation
        # does not double-count these supporting lists.
        for sense, original in zip(senses, row["senses"], strict=True):
            existing = {
                (term.relation, term.term.casefold()) for term in sense.related_terms
            }
            for field, relation in [
                ("synonyms", "synonym"),
                ("antonyms", "antonym"),
                ("hypernyms", "hypernym"),
                ("hyponyms", "hyponym"),
            ]:
                for term in original[field]:
                    if (relation, term.casefold()) not in existing:
                        sense.related_terms.append(
                            DictionaryRelatedTerm(
                                term=term,
                                relation=relation,
                                relation_level="sense",
                                metadata={
                                    "upstream": {
                                        "origin": field,
                                        "sense_index": original["sense_index"],
                                    }
                                },
                            )
                        )
        # Derived lists can contain source strings absent from the structured
        # senses/edges. Retain only those additional values at entry level.
        represented = {
            (term.relation, term.term.casefold())
            for term in [*related, *(t for s in senses for t in s.related_terms)]
        }
        for field, relation in [
            ("all_synonyms", "synonym"),
            ("all_antonyms", "antonym"),
            ("all_hypernyms", "hypernym"),
            ("all_hyponyms", "hyponym"),
            ("all_derivations", "derivation"),
        ]:
            for term in row[field]:
                if not any(
                    term.casefold() == value
                    and (
                        kind == relation
                        or (
                            relation == "derivation"
                            and str(kind).startswith("derivation")
                        )
                    )
                    for kind, value in represented
                ):
                    related.append(
                        DictionaryRelatedTerm(
                            term=term,
                            relation=relation,
                            relation_level="entry",
                            metadata={"upstream": {"origin": field}},
                        )
                    )
        published_definitions = {d.text for s in senses for d in s.definitions}
        published_examples = {e.text for s in senses for e in s.examples}
        existing_forms = {form.form for form in forms}
        forms.extend(
            DictionaryForm(form=word)
            for word in row["all_inflections"]
            if word not in existing_forms
        )
        entry = DictionaryEntry(
            source_id=source_id,
            word=row["word"],
            headword=row["word"],
            language="en",
            senses=senses,
            related_terms=related,
            definitions=[
                DictionaryDefinition(text=text)
                for text in row["all_definitions"]
                if text not in published_definitions
            ],
            examples=[
                DictionaryExample(text=text)
                for text in row["all_examples"]
                if text not in published_examples
            ],
            forms=forms,
            collocations=[
                DictionaryPhrase(phrase=phrase, type="collocation")
                for phrase in row["all_collocations"]
            ],
            etymology=DictionaryBody(text=row["etymology_summary"])
            if row["etymology_summary"]
            else None,
            encyclopedia=DictionaryBody(
                text=row["encyclopedia_entry"], format="markdown"
            )
            if row["encyclopedia_entry"]
            else None,
            metadata={
                "upstream": {
                    "id": row["id"],
                    "processed_at": row["processed_at"],
                    "is_stopword": row["is_stopword"],
                    "stopword_reason": row["stopword_reason"],
                    "etymology_cognates": row["etymology_cognates"],
                    "parts_of_speech": row["parts_of_speech"],
                }
            },
        )
        emitted_edges = sum(
            1
            for term in [*related, *(t for s in senses for t in s.related_terms)]
            if "edge_metadata" in term.metadata.get("upstream", {})
        )
        metrics = [
            {
                "name": "senses",
                "source_count": len(row["senses"]),
                "entry_count": len(senses),
            },
            {
                "name": "edges",
                "source_count": len(row["edges"]),
                "entry_count": emitted_edges,
            },
            {
                "name": "examples",
                "source_count": sum(len(s["examples"]) for s in row["senses"]),
                "entry_count": sum(len(s.examples) for s in senses),
            },
        ]
        for metric in metrics:
            metric.update(
                threshold=1.0, passed=metric["source_count"] == metric["entry_count"]
            )
        if row["total_senses"] != len(senses) or row["total_edges"] != emitted_edges:
            raise ValueError(f"OpenGloss count mismatch: {row['word']}")
        return entry, {
            "source_id": source_id,
            "word": row["word"],
            "source_kind": "parquet",
            "metrics": metrics,
            "normalization": {
                "ownership": dict(reasons),
                "excluded_fields": {
                    "text": "duplicate Markdown presentation",
                    "all_*": "derived summary lists",
                },
            },
        }

    def iter_entries(
        self, *, source_id: str, words: set[str] | None = None, limit: int | None = None
    ) -> Iterator[tuple[DictionaryEntry, str, dict[str, Any]]]:
        count = 0
        for row in self.rows(words=words):
            if limit is not None and count >= limit:
                break
            entry, coverage = self.entry(row, source_id=source_id)
            raw_hash = hashlib.sha256(
                json.dumps(row, sort_keys=True).encode()
            ).hexdigest()
            yield entry, raw_hash, coverage
            count += 1
