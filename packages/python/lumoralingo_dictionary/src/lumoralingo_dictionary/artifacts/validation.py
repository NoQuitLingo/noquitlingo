from __future__ import annotations

import hashlib
from collections.abc import Mapping
from typing import Any

from bs4 import BeautifulSoup

from lumoralingo_dictionary.schemas.artifact import CoverageMetric, CoverageReport
from lumoralingo_dictionary.schemas.entry import DictionaryEntry


HTML_SEMANTIC_SELECTORS: dict[str, str] = {
    "definitions": ".def, .DEF, .def_en, [class*=definition]",
    "examples": ".example, .EXAMPLE, .exa, [class*=example]",
    "audio_links": "a[href^='sound://'], a[href$='.mp3'], audio, source[src]",
    "forms_inflections": ".infl, .inflection, .verb_form, .lexvar, .variant",
    "collocations": ".collocation, .colloc, .collo, .COLLO",
    "phrase_idiom_blocks": ".phrase, .idiom, .phrasal_verb, .PhrVbEntry, .pv",
    "related_cross_reference_links": "a[href], .xref, .crossRef, .ref, .XR",
}


def count_html_semantic_elements(html: str) -> dict[str, int]:
    soup = BeautifulSoup(html or "", "lxml")
    return {
        name: len(soup.select(selector))
        for name, selector in HTML_SEMANTIC_SELECTORS.items()
    }


def count_entry_semantic_elements(entry: DictionaryEntry | Mapping[str, Any]) -> dict[str, int]:
    data = entry.model_dump() if isinstance(entry, DictionaryEntry) else dict(entry)
    senses = _as_list(data.get("senses"))
    phrases = _as_list(data.get("phrases"))
    idioms = _as_list(data.get("idioms"))
    collocations = _as_list(data.get("collocations"))
    related_terms = _as_list(data.get("related_terms"))
    forms = _as_list(data.get("forms"))
    top_examples = _as_list(data.get("examples"))
    top_definitions = _as_list(data.get("definitions"))
    audio = _as_list(data.get("audio")) + _as_list(data.get("pronunciations"))

    sense_definitions = sum(len(_as_list(sense.get("definitions"))) for sense in senses)
    sense_examples = sum(len(_as_list(sense.get("examples"))) for sense in senses)
    sense_collocations = sum(
        len(_as_list(sense.get("collocations"))) for sense in senses
    )
    sense_related = sum(len(_as_list(sense.get("related_terms"))) for sense in senses)
    phrase_examples = sum(
        len(_as_list(phrase.get("examples")))
        for phrase in [*phrases, *idioms, *collocations]
    )
    phrase_definitions = sum(
        len(_as_list(phrase.get("definitions")))
        for phrase in [*phrases, *idioms, *collocations]
    )

    return {
        "definitions": len(top_definitions) + sense_definitions + phrase_definitions,
        "examples": len(top_examples) + sense_examples + phrase_examples,
        "audio_links": len(audio),
        "forms_inflections": len(forms),
        "collocations": len(collocations) + sense_collocations,
        "phrase_idiom_blocks": len(phrases) + len(idioms),
        "related_cross_reference_links": len(related_terms) + sense_related,
    }


def build_coverage_report(
    *,
    source_id: str,
    word: str,
    source_kind: str,
    source_counts: Mapping[str, int],
    entry_counts: Mapping[str, int],
    thresholds: Mapping[str, float] | None = None,
    exclusions: Mapping[str, str] | None = None,
    metadata: Mapping[str, Any] | None = None,
) -> CoverageReport:
    thresholds = thresholds or {}
    exclusions = exclusions or {}
    metrics: list[CoverageMetric] = []
    for name, source_count in source_counts.items():
        if name in exclusions:
            metrics.append(
                CoverageMetric(
                    name=name,
                    source_count=int(source_count),
                    entry_count=int(entry_counts.get(name, 0)),
                    threshold=float(thresholds.get(name, 1.0)),
                    passed=True,
                    reason=exclusions[name],
                )
            )
            continue

        threshold = float(thresholds.get(name, 1.0))
        entry_count = int(entry_counts.get(name, 0))
        required = int(source_count * threshold)
        metrics.append(
            CoverageMetric(
                name=name,
                source_count=int(source_count),
                entry_count=entry_count,
                threshold=threshold,
                passed=entry_count >= required,
            )
        )

    return CoverageReport(
        source_id=source_id,
        word=word,
        source_kind=source_kind,  # type: ignore[arg-type]
        metrics=metrics,
        exclusions=dict(exclusions),
        metadata=dict(metadata or {}),
    )


def build_html_coverage_report(
    *,
    source_id: str,
    word: str,
    html: str,
    entry: DictionaryEntry | Mapping[str, Any],
    extracted_html: str | None = None,
    text_threshold: float = 0.85,
    thresholds: Mapping[str, float] | None = None,
    exclusions: Mapping[str, str] | None = None,
) -> CoverageReport:
    return build_coverage_report(
        source_id=source_id,
        word=word,
        source_kind="html",
        source_counts=count_html_semantic_elements(html),
        entry_counts=count_entry_semantic_elements(entry),
        thresholds=thresholds,
        exclusions=exclusions,
        metadata={
            "html_text_completeness": build_html_text_completeness_report(
                source_html=html,
                extracted_html=html if extracted_html is None else extracted_html,
                threshold=text_threshold,
            )
        },
    )


def build_html_text_completeness_report(
    *,
    source_html: str,
    extracted_html: str,
    threshold: float = 0.85,
) -> dict[str, Any]:
    source_text = _normalize_html_text(source_html)
    extracted_text = _normalize_html_text(extracted_html)
    source_length = len(source_text)
    extracted_length = len(extracted_text)
    retained_text_ratio = (
        1.0
        if source_length == 0
        else min(1.0, extracted_length / source_length)
    )
    suspicious_empty_entry = source_length > 0 and extracted_length == 0
    return {
        "source_html_length": len(source_html or ""),
        "extracted_html_length": len(extracted_html or ""),
        "source_text_length": source_length,
        "extracted_text_length": extracted_length,
        "retained_text_ratio": retained_text_ratio,
        "threshold": threshold,
        "passed": (retained_text_ratio >= threshold and not suspicious_empty_entry),
        "suspicious_empty_entry": suspicious_empty_entry,
        "source_text_hash": _sha256_text(source_text),
        "extracted_text_hash": _sha256_text(extracted_text),
    }


def _normalize_html_text(html: str) -> str:
    soup = BeautifulSoup(html or "", "lxml")
    text = " ".join(soup.stripped_strings)
    if text:
        return " ".join(text.split())
    return " ".join((html or "").split())


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []
