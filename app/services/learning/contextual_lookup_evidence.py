from __future__ import annotations

import html
import logging
import re
from typing import Any

from app.language_core import canonicalize_text, resolve_language_context
from app.models.core.language_schemas import LearningLanguage
from app.services.dictionary.query_service import dictionary_query_service
from app.services.dictionary.source_registry_service import dictionary_source_service

logger = logging.getLogger(__name__)

_HTML_TAG_RE = re.compile(r"<[^>]+>")
_URL_RE = re.compile(r"(?:https?://|www\.)\S+", flags=re.IGNORECASE)
_WHITESPACE_RE = re.compile(r"\s+")


class DictionaryEvidenceProvider:
    def __init__(
        self,
        *,
        source_service: Any = dictionary_source_service,
        query_service: Any = dictionary_query_service,
        text_budget: int = 2000,
    ) -> None:
        self._source_service = source_service
        self._query_service = query_service
        self._text_budget = max(0, int(text_budget))

    async def collect(
        self,
        *,
        learning_language: LearningLanguage,
        target_text: str,
        key_word: str | None,
        requested_source_ids: list[str],
    ) -> list[dict[str, Any]]:
        requested = list(dict.fromkeys(requested_source_ids))[:4]
        if not requested or self._text_budget <= 0:
            return []

        source_list = await self._source_service.list_sources()
        allowed_ids = self._select_allowed_source_ids(
            source_list, requested, learning_language
        )
        if not allowed_ids:
            return []

        results = await self._query_service.lookup_sources(
            target_text, allowed_ids, learning_language=learning_language
        )
        evidence = self._compress_results(
            results,
            query=target_text,
            allowed_ids=allowed_ids,
            key_word_fallback=False,
        )
        fallback = (key_word or "").strip()
        if (
            evidence
            or not fallback
            or canonicalize_text(fallback, learning_language)
            == canonicalize_text(target_text, learning_language)
        ):
            return evidence

        fallback_results = await self._query_service.lookup_sources(
            fallback, allowed_ids, learning_language=learning_language
        )
        return self._compress_results(
            fallback_results,
            query=fallback,
            allowed_ids=allowed_ids,
            key_word_fallback=True,
        )

    @staticmethod
    def _select_allowed_source_ids(
        source_list: Any,
        requested_source_ids: list[str],
        learning_language: LearningLanguage,
    ) -> list[str]:
        allowed = set()
        for source in _get(source_list, "items", []) or []:
            source_id = str(_get(source, "source_id", "") or "").strip()
            # Legacy English manifests did not expose a headword language.
            # Body and translation languages never qualify a source for lookup.
            headword = resolve_language_context(_get(source, "headword_language", "en"))
            if (
                source_id in requested_source_ids
                and headword.content_language != "und"
                and headword.learning_language == learning_language
                and _get(source, "status", None) == "ready"
                and not _get(source, "is_synthetic", False)
                and "entry" in (_get(source, "capabilities", []) or [])
                and _get(_get(source, "license", None), "redistributable", False)
            ):
                allowed.add(source_id)
        return [
            source_id for source_id in requested_source_ids if source_id in allowed
        ][:2]

    def _compress_results(
        self,
        results: Any,
        *,
        query: str,
        allowed_ids: list[str],
        key_word_fallback: bool,
    ) -> list[dict[str, Any]]:
        remaining = self._text_budget
        output: list[dict[str, Any]] = []
        result_by_source = {
            str(_get(result, "source_id", "") or ""): result
            for result in (results or [])
        }

        for source_id in allowed_ids:
            result = result_by_source.get(source_id)
            if not result or not bool(_get(result, "found", False)):
                continue
            entry = _get(result, "entry", None)
            if entry is None:
                continue

            source_text, remaining = _take_text(source_id, remaining, 128)
            query_text, remaining = _take_text(query, remaining, 200)
            headword, remaining = _take_text(
                _get(entry, "headword", None) or _get(entry, "word", None),
                remaining,
                200,
            )
            if not source_text or not headword:
                continue

            compact: dict[str, Any] = {
                "source_id": source_text,
                "query": query_text,
                "headword": headword,
                "key_word_fallback": key_word_fallback,
                "senses": [],
            }
            senses, remaining = self._compact_senses(entry, remaining)
            if not senses:
                continue
            compact["senses"] = senses
            output.append(compact)
            if remaining <= 0 or len(output) >= 2:
                break

        return output

    @staticmethod
    def _compact_senses(
        entry: Any,
        remaining: int,
    ) -> tuple[list[dict[str, str]], int]:
        compact_senses: list[dict[str, str]] = []
        senses = list(_get(entry, "senses", []) or [])

        for sense in senses:
            part_of_speech = _get(sense, "part_of_speech", None)
            definitions = list(_get(sense, "definitions", []) or [])
            examples = list(_get(sense, "examples", []) or [])
            for definition in definitions:
                compact, remaining = _compact_definition(
                    definition,
                    part_of_speech=part_of_speech,
                    example=examples[0] if examples else None,
                    remaining=remaining,
                )
                if compact:
                    compact_senses.append(compact)
                if len(compact_senses) >= 2 or remaining <= 0:
                    return compact_senses, remaining

        definitions = list(_get(entry, "definitions", []) or [])
        examples = list(_get(entry, "examples", []) or [])
        for index, definition in enumerate(definitions):
            compact, remaining = _compact_definition(
                definition,
                part_of_speech=None,
                example=examples[index] if index < len(examples) else None,
                remaining=remaining,
            )
            if compact:
                compact_senses.append(compact)
            if len(compact_senses) >= 2 or remaining <= 0:
                break

        return compact_senses, remaining


def _compact_definition(
    definition: Any,
    *,
    part_of_speech: Any,
    example: Any,
    remaining: int,
) -> tuple[dict[str, str] | None, int]:
    definition_text = _get(
        definition, "text", definition if isinstance(definition, str) else None
    )
    cleaned_definition, remaining = _take_text(definition_text, remaining, 420)
    if not cleaned_definition:
        return None, remaining

    result = {"definition": cleaned_definition}
    pos, remaining = _take_text(part_of_speech, remaining, 80)
    if pos:
        result["part_of_speech"] = pos
    translation, remaining = _take_text(
        _get(definition, "translation", None), remaining, 300
    )
    if translation:
        result["translation"] = translation
    example_text, remaining = _take_text(
        _get(example, "text", example if isinstance(example, str) else None),
        remaining,
        360,
    )
    if example_text:
        result["example"] = example_text
    return result, remaining


def _get(value: Any, key: str, default: Any = None) -> Any:
    if isinstance(value, dict):
        return value.get(key, default)
    return getattr(value, key, default)


def _clean_plain_text(value: Any) -> str:
    text = html.unescape(str(value or ""))
    text = _HTML_TAG_RE.sub(" ", text)
    text = _URL_RE.sub(" ", text)
    return _WHITESPACE_RE.sub(" ", text).strip()


def _take_text(value: Any, remaining: int, field_limit: int) -> tuple[str, int]:
    if remaining <= 0:
        return "", 0
    text = _clean_plain_text(value)
    if not text:
        return "", remaining
    limit = min(max(0, field_limit), remaining)
    if len(text) > limit:
        text = text[: max(0, limit - 1)].rstrip() + "…" if limit > 0 else ""
    return text, max(0, remaining - len(text))


contextual_lookup_evidence_provider = DictionaryEvidenceProvider()
