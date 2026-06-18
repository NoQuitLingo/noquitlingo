from __future__ import annotations

import argparse
import asyncio
import json
import sys
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

sys.path.append(str(Path(__file__).parent.parent))

from sqlalchemy import desc, select

from app.api.routers.learning.dictionary import DICTIONARY_CONTEXT_JSON_TOOL
from app.api.routers.learning.dictionary import _should_suppress_dictionary_image
from app.core.db import AsyncSessionLocal
from app.models.ai_tools.cache_orm import (
    ContextExplanationCache,
    GeneratedImage,
    SentenceCollocationCache,
)
from app.models.learning.learning_orm import PracticeStep
from app.services.core.llm import llm_service
from app.services.learning.practice_ai_service import (
    PRACTICE_FEEDBACK_JSON_TOOL,
    PRACTICE_SYSTEM_PROMPT,
)
from app.services.learning.sentence_study_prompts import (
    COLLOCATION_PROMPT,
    IMAGE_DETECTION_PROMPT,
)
from app.services.learning.sentence_study_service import SentenceStudyService
from scripts.verify_deepseek_tool_json_scenarios import (
    TARGET_MODEL,
    Scenario,
    _build_scenarios,
    _collocation_validator,
    _dictionary_context_validator,
    _image_detection_validator,
    _json_mode_call,
    _practice_feedback_validator,
    _summarize,
    _tool_call,
)


@dataclass(frozen=True)
class EvalCase:
    scenario: Scenario
    sample_id: str
    source: str
    historical: dict[str, Any] | None = None


def _normalize_phrase(value: Any) -> str:
    return " ".join(str(value or "").lower().strip().split())


def _as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def _count_changed(before: int, after: int) -> str:
    if before == after:
        return "same"
    return "increased" if after > before else "decreased"


def _compare_boolean_field(
    field: str, old: dict[str, Any], new: dict[str, Any]
) -> dict[str, Any] | None:
    if field not in old or field not in new:
        return None
    return {
        "field": field,
        "old": old.get(field),
        "new": new.get(field),
        "changed": old.get(field) != new.get(field),
    }


def _compare_collocations(old: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    old_items = _as_list(old.get("collocations"))
    new_items = _as_list(new.get("collocations"))
    old_texts = {
        _normalize_phrase(item.get("text"))
        for item in old_items
        if isinstance(item, dict)
    }
    new_texts = {
        _normalize_phrase(item.get("text"))
        for item in new_items
        if isinstance(item, dict)
    }
    old_texts.discard("")
    new_texts.discard("")
    overlap = sorted(old_texts & new_texts)
    return {
        "old_count": len(old_items),
        "new_count": len(new_items),
        "count_change": _count_changed(len(old_items), len(new_items)),
        "overlap_count": len(overlap),
        "overlap": overlap[:8],
        "missing_from_new": sorted(old_texts - new_texts)[:8],
        "extra_in_new": sorted(new_texts - old_texts)[:8],
    }


def _compare_collections(old: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    old_items = _as_list(old.get("collections"))
    new_items = _as_list(new.get("collections"))
    old_titles = {
        _normalize_phrase(item.get("title"))
        for item in old_items
        if isinstance(item, dict)
    }
    new_titles = {
        _normalize_phrase(item.get("title"))
        for item in new_items
        if isinstance(item, dict)
    }
    old_titles.discard("")
    new_titles.discard("")
    return {
        "old_count": len(old_items),
        "new_count": len(new_items),
        "count_change": _count_changed(len(old_items), len(new_items)),
        "same_titles": sorted(old_titles & new_titles)[:8],
        "missing_titles": sorted(old_titles - new_titles)[:8],
        "extra_titles": sorted(new_titles - old_titles)[:8],
    }


def _compare_practice(old: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    fields = ["difficulty", "next_action", "next_step_policy"]
    changed = {
        field: {"old": old.get(field), "new": new.get(field)}
        for field in fields
        if field in old or field in new
        if old.get(field) != new.get(field)
    }
    old_items = _as_list(old.get("items"))
    new_items = _as_list(new.get("items"))
    old_mem = _as_list(old.get("suggested_memory_candidates")) or _as_list(
        old.get("memory_candidates")
    )
    new_mem = _as_list(new.get("suggested_memory_candidates")) or _as_list(
        new.get("memory_candidates")
    )
    result: dict[str, Any] = {"changed_fields": changed}
    if old_items or new_items:
        result["item_count"] = {
            "old": len(old_items),
            "new": len(new_items),
            "change": _count_changed(len(old_items), len(new_items)),
        }
    if old_mem or new_mem:
        result["memory_candidate_count"] = {
            "old": len(old_mem),
            "new": len(new_mem),
            "change": _count_changed(len(old_mem), len(new_mem)),
        }
    return result


def _compare_outputs(
    case: EvalCase, old: dict[str, Any], new: dict[str, Any]
) -> dict[str, Any]:
    name = case.scenario.name
    if "collocation" in name:
        diff = _compare_collocations(old, new)
    elif "library_collection" in name:
        diff = _compare_collections(old, new)
    elif "dictionary" in name:
        diff = _compare_boolean_field("needs_image", old, new) or {}
    elif "image_suitability" in name:
        diff = _compare_boolean_field("suitable", old, new) or {}
    elif "practice" in name:
        diff = _compare_practice(old, new)
    else:
        diff = {"note": "no scenario-specific comparator"}

    if case.historical:
        diff["historical"] = _compare_historical(case, new)
    return diff


def _compare_historical(case: EvalCase, new: dict[str, Any]) -> dict[str, Any]:
    historical = case.historical or {}
    name = case.scenario.name
    if "collocation" in name:
        return _compare_collocations(
            {"collocations": historical.get("collocations") or []}, new
        )
    if "image_suitability" in name:
        return {
            "historical_suitable": historical.get("suitable"),
            "new_suitable": new.get("suitable"),
            "changed": historical.get("suitable") != new.get("suitable"),
        }
    return {"available": True, "preview": _summarize(historical)}


async def _run_case(case: EvalCase) -> dict[str, Any]:
    old_ok = True
    new_ok = True
    try:
        old_result = await _json_mode_call(case.scenario)
        old_validated = _apply_dictionary_postprocess(case, old_result["validated"])
    except Exception as exc:
        old_ok = False
        old_result = {"error": f"{type(exc).__name__}: {exc}"}
        old_validated = {}

    try:
        new_result = await _tool_call(case.scenario)
        new_validated = _apply_dictionary_postprocess(case, new_result["validated"])
    except Exception as exc:
        new_ok = False
        new_result = {"error": f"{type(exc).__name__}: {exc}"}
        new_validated = {}

    comparison = (
        _compare_outputs(case, old_validated, new_validated)
        if old_ok and new_ok
        else {}
    )
    risk_flags = _risk_flags(case, comparison)
    if not old_ok:
        risk_flags.append("old_json_invalid")
    if not new_ok:
        risk_flags.append("new_tool_invalid")
    return {
        "scenario": case.scenario.name,
        "sample_id": case.sample_id,
        "source": case.source,
        "ok": new_ok,
        "old_json": {
            "ok": old_ok,
            "preview": _summarize(old_validated) if old_ok else old_result,
        },
        "new_tool": {
            "ok": new_ok,
            "preview": _summarize(new_validated) if new_ok else new_result,
        },
        "comparison": comparison,
        "risk_flags": risk_flags,
    }


def _apply_dictionary_postprocess(
    case: EvalCase, value: dict[str, Any]
) -> dict[str, Any]:
    if "dictionary" not in case.scenario.name or not isinstance(value, dict):
        return value
    word, sentence = _extract_dictionary_prompt_fields(case.scenario.messages)
    if value.get("needs_image") and _should_suppress_dictionary_image(word, sentence):
        result = dict(value)
        result["needs_image"] = False
        result["image_prompt"] = None
        return result
    if not value.get("needs_image"):
        result = dict(value)
        result["image_prompt"] = None
        return result
    return value


def _extract_dictionary_prompt_fields(
    messages: list[dict[str, str]],
) -> tuple[str, str]:
    content = "\n".join(message.get("content", "") for message in messages)
    word = ""
    sentence = ""
    for line in content.splitlines():
        stripped = line.strip()
        if stripped.startswith("Word:"):
            word = stripped.partition(":")[2].strip().strip('"')
        elif stripped.startswith("Sentence:"):
            sentence = stripped.partition(":")[2].strip().strip('"')
    return word, sentence


def _risk_flags(case: EvalCase, comparison: dict[str, Any]) -> list[str]:
    flags: list[str] = []
    name = case.scenario.name
    if "dictionary" in name and comparison.get("changed"):
        flags.append("needs_image_changed")
    if "image_suitability" in name and comparison.get("changed"):
        flags.append("suitable_changed")
    if "collocation" in name:
        old_count = int(comparison.get("old_count") or 0)
        new_count = int(comparison.get("new_count") or 0)
        if old_count != new_count:
            flags.append("collocation_count_changed")
        if old_count and not comparison.get("overlap_count"):
            flags.append("collocation_no_overlap")
    if "library_collection" in name and comparison.get("missing_titles"):
        flags.append("collection_titles_changed")
    return flags


def _dictionary_prompt(word: str, sentence: str) -> str:
    return f"""
You are an English tutor. Analyze the following word/phrase in the context of the sentence.

Word: "{word}"
Sentence: "{sentence}"

1. Provide a brief explanation of the meaning in this context (in Chinese, max 2 sentences).
2. Determine if this word/phrase is suitable for visual illustration (concrete nouns, action verbs, physical descriptions).
3. If suitable, write a specific English image prompt (max 50 words) to visualize it. If NOT suitable, "image_prompt" should be null.

Return strictly valid JSON:
{{
    "explanation": "中文解释...",
    "needs_image": true/false,
    "image_prompt": "A detailed illustration of..." (or null)
}}
"""


def _practice_messages(payload: dict[str, Any]) -> list[dict[str, str]]:
    return [
        {"role": "system", "content": PRACTICE_SYSTEM_PROMPT},
        {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
    ]


def _collocation_case_from_sentence(
    sample_id: str, sentence: str, historical: dict[str, Any] | None = None
) -> EvalCase | None:
    service = SentenceStudyService()
    words = service._tokenize_sentence_words(sentence)
    entries = service._get_english_word_entries(words)
    if not entries:
        return None
    prompt = COLLOCATION_PROMPT.format(
        sentence=" ".join(word for _, word in entries),
        word_list="\n".join([f"{idx}: {word}" for idx, word in entries]),
    )
    scenario = Scenario(
        name="sentence_study.detect_collocations.local",
        messages=[{"role": "user", "content": prompt}],
        max_tokens=1800,
        temperature=0.1,
        json_tool=__import__(
            "app.services.learning.sentence_study_service",
            fromlist=["COLLOCATION_JSON_TOOL"],
        ).COLLOCATION_JSON_TOOL,
        validate_json_mode=_collocation_validator,
        validate_tool_args=_collocation_validator,
    )
    return EvalCase(
        scenario=scenario, sample_id=sample_id, source="local_db", historical=historical
    )


async def _load_local_cases(limit: int) -> tuple[list[EvalCase], list[str]]:
    warnings: list[str] = []
    cases: list[EvalCase] = []
    if limit <= 0:
        return cases, warnings

    try:
        async with AsyncSessionLocal() as db:
            collocation_rows = (
                await db.execute(
                    select(SentenceCollocationCache)
                    .order_by(desc(SentenceCollocationCache.created_at))
                    .limit(limit)
                )
            ).scalars()
            for row in collocation_rows:
                case = _collocation_case_from_sentence(
                    f"cache:{row.id}",
                    row.sentence_preview,
                    {"collocations": row.collocations or []},
                )
                if case:
                    cases.append(case)

            image_rows = (
                await db.execute(
                    select(GeneratedImage)
                    .order_by(desc(GeneratedImage.created_at))
                    .limit(limit)
                )
            ).scalars()
            for row in image_rows:
                prompt = IMAGE_DETECTION_PROMPT.format(
                    word=row.word,
                    sentence=row.sentence,
                    context=row.sentence,
                )
                cases.append(
                    EvalCase(
                        scenario=Scenario(
                            name="sentence_study.detect_image_suitability.local",
                            messages=[{"role": "user", "content": prompt}],
                            max_tokens=200,
                            temperature=0.1,
                            json_tool=__import__(
                                "app.services.learning.sentence_study_service",
                                fromlist=["IMAGE_SUITABILITY_JSON_TOOL"],
                            ).IMAGE_SUITABILITY_JSON_TOOL,
                            validate_json_mode=_image_detection_validator,
                            validate_tool_args=_image_detection_validator,
                        ),
                        sample_id=f"generated_image:{row.id}",
                        source="local_db",
                        historical={"suitable": True, "image_prompt": row.image_prompt},
                    )
                )

            explanation_rows = (
                await db.execute(
                    select(ContextExplanationCache)
                    .order_by(desc(ContextExplanationCache.created_at))
                    .limit(limit)
                )
            ).scalars()
            for row in explanation_rows:
                cases.append(
                    EvalCase(
                        scenario=Scenario(
                            name="dictionary.context_fallback.local",
                            messages=[
                                {
                                    "role": "user",
                                    "content": _dictionary_prompt(
                                        row.text, row.sentence_preview
                                    ),
                                }
                            ],
                            max_tokens=800,
                            temperature=0.3,
                            json_tool=DICTIONARY_CONTEXT_JSON_TOOL,
                            validate_json_mode=_dictionary_context_validator,
                            validate_tool_args=_dictionary_context_validator,
                        ),
                        sample_id=f"context_explanation:{row.id}",
                        source="local_db",
                    )
                )

            practice_rows = (
                await db.execute(
                    select(PracticeStep)
                    .where(PracticeStep.user_input.is_not(None))
                    .order_by(desc(PracticeStep.created_at))
                    .limit(limit)
                )
            ).scalars()
            for row in practice_rows:
                payload = {
                    "prompt": row.prompt,
                    "user_input": row.user_input,
                    "context": {"metadata": row.metadata_json or {}},
                    "required_shape": {
                        "positive_note": "string",
                        "one_priority_fix": "string",
                        "natural_version": "string",
                        "revision_prompt": "string",
                        "optional_deep_dive": "string|null",
                        "suggested_memory_candidates": [],
                    },
                }
                cases.append(
                    EvalCase(
                        scenario=Scenario(
                            name="practice.generate_feedback.local",
                            messages=_practice_messages(payload),
                            max_tokens=1000,
                            temperature=0.3,
                            json_tool=PRACTICE_FEEDBACK_JSON_TOOL,
                            validate_json_mode=_practice_feedback_validator,
                            validate_tool_args=_practice_feedback_validator,
                        ),
                        sample_id=f"practice_step:{row.id}",
                        source="local_db",
                    )
                )
    except Exception as exc:
        warnings.append(f"local_db_unavailable: {type(exc).__name__}: {exc}")

    return cases, warnings


def _base_cases() -> list[EvalCase]:
    return [
        EvalCase(
            scenario=replace(scenario, name=scenario.name + ".representative"),
            sample_id="representative",
            source="fixture",
        )
        for scenario in _build_scenarios()
    ]


async def main() -> int:
    parser = argparse.ArgumentParser(
        description="Compare DeepSeek JSON mode outputs with named tool-call outputs."
    )
    parser.add_argument("--max-local", type=int, default=2)
    parser.add_argument("--only-local", action="store_true")
    args = parser.parse_args()

    if llm_service.get_async_client() is None:
        print("Primary LLM client is not configured. Check env configuration.")
        return 2

    local_cases, warnings = await _load_local_cases(args.max_local)
    cases = local_cases if args.only_local else [*_base_cases(), *local_cases]

    print(
        json.dumps(
            {
                "model": TARGET_MODEL,
                "case_count": len(cases),
                "local_case_count": len(local_cases),
                "warnings": warnings,
            },
            ensure_ascii=False,
            indent=2,
        )
    )

    results: list[dict[str, Any]] = []
    for case in cases:
        result = await _run_case(case)
        results.append(result)
        print(json.dumps(_compact_result(result), ensure_ascii=False, indent=2))

    failed = [r for r in results if not r["ok"]]
    risk_counts: dict[str, int] = {}
    for result in results:
        for flag in result.get("risk_flags") or []:
            risk_counts[flag] = risk_counts.get(flag, 0) + 1
    print(
        json.dumps(
            {
                "summary": {
                    "total": len(results),
                    "failed": len(failed),
                    "risk_counts": risk_counts,
                    "failed_cases": [
                        f"{r['scenario']}#{r['sample_id']}" for r in failed
                    ],
                }
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 1 if failed else 0


def _compact_result(result: dict[str, Any]) -> dict[str, Any]:
    return {
        "scenario": result["scenario"],
        "sample_id": result["sample_id"],
        "source": result["source"],
        "ok": result["ok"],
        "comparison": result.get("comparison"),
        "risk_flags": result.get("risk_flags"),
        "old_preview": result.get("old_json", {}).get("preview"),
        "new_preview": result.get("new_tool", {}).get("preview"),
    }


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
