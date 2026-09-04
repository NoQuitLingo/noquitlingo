# ruff: noqa: E402
"""Run real-model collocation prompt evaluations against a reviewed local corpus."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any, Sequence

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.services.learning.sentence_study_prompts import COLLOCATION_PROMPT
from app.services.learning.sentence_study_service import (
    DANGLING_TO_MODIFIERS,
    SentenceStudyService,
)


OUTPUT_DIRECTIVE = "FINAL CONTRACT\n"


def _normalize_phrase(value: Any) -> str:
    return " ".join(str(value or "").casefold().strip().split())


def _stable_sha256(value: Any) -> str:
    payload = json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def build_collocation_prompt(
    sentence: str,
    *,
    candidate_instructions: str = "",
) -> str:
    service = SentenceStudyService()
    words = service._tokenize_sentence_words(sentence)
    entries = service._get_english_word_entries(words)
    if not entries:
        raise ValueError("sentence has no English candidate tokens")

    prompt = COLLOCATION_PROMPT.format(
        sentence=" ".join(word for _, word in entries),
        word_list="\n".join(f"{idx}: {word}" for idx, word in entries),
    )
    instructions = candidate_instructions.strip()
    if not instructions:
        return prompt
    if OUTPUT_DIRECTIVE not in prompt:
        raise ValueError("collocation prompt output directive was not found")
    return prompt.replace(
        OUTPUT_DIRECTIVE,
        f"{instructions}\n\n{OUTPUT_DIRECTIVE}",
        1,
    )


def structural_flags(item: dict[str, Any]) -> list[str]:
    text = _normalize_phrase(item.get("text"))
    if not text:
        return ["empty_text"]
    tokens = [token.strip(".,!?;:\"'()[]{}") for token in text.split()]
    if len([token for token in tokens if token]) < 2:
        return ["single_token_text"]
    if len(tokens) >= 2 and tokens[-2] == "to" and tokens[-1] in DANGLING_TO_MODIFIERS:
        return ["ends_with_modifier"]
    return []


def evaluate_expectations(
    items: list[dict[str, Any]],
    *,
    observed_items: Sequence[dict[str, Any]] | None = None,
    must_include: Sequence[str] = (),
    must_include_any: Sequence[Sequence[str]] = (),
    must_exclude: Sequence[str] = (),
) -> dict[str, Any]:
    texts = {
        normalized
        for item in items
        if isinstance(item, dict)
        if (normalized := _normalize_phrase(item.get("text")))
    }
    observed_texts = (
        {
            normalized
            for item in observed_items
            if isinstance(item, dict)
            if (normalized := _normalize_phrase(item.get("text")))
        }
        if observed_items is not None
        else texts
    )
    required = [_normalize_phrase(value) for value in must_include]
    required_any = [
        [_normalize_phrase(value) for value in alternatives if _normalize_phrase(value)]
        for alternatives in must_include_any
    ]
    forbidden = [_normalize_phrase(value) for value in must_exclude]
    missing = [value for value in required if value and value not in texts]
    missing_any = [
        alternatives
        for alternatives in required_any
        if alternatives and not any(value in texts for value in alternatives)
    ]
    forbidden_hits = [value for value in forbidden if value and value in observed_texts]
    return {
        "required_total": len(required),
        "required_met": len(required) - len(missing),
        "missing": missing,
        "required_any_total": len(required_any),
        "required_any_met": len(required_any) - len(missing_any),
        "missing_any": missing_any,
        "forbidden_total": len(forbidden),
        "forbidden_hits": forbidden_hits,
        "passed": not missing and not missing_any and not forbidden_hits,
    }


def _load_corpus(path: Path) -> dict[str, Any]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict) or not isinstance(payload.get("cases"), list):
        raise ValueError("corpus must be a JSON object containing a cases array")

    seen_ids: set[str] = set()
    cases: list[dict[str, Any]] = []
    for index, raw_case in enumerate(payload["cases"]):
        if not isinstance(raw_case, dict):
            raise ValueError(f"case {index} must be an object")
        case_id = str(raw_case.get("id") or "").strip()
        sentence = str(raw_case.get("sentence") or "").strip()
        if not case_id or not sentence:
            raise ValueError(f"case {index} must include id and sentence")
        if case_id in seen_ids:
            raise ValueError(f"duplicate case id: {case_id}")
        seen_ids.add(case_id)
        cases.append(
            {
                "id": case_id,
                "source": str(raw_case.get("source") or "unspecified"),
                "sentence": sentence,
                "must_include": [
                    str(value) for value in raw_case.get("must_include") or []
                ],
                "must_include_any": [
                    [str(value) for value in alternatives]
                    for alternatives in raw_case.get("must_include_any") or []
                    if isinstance(alternatives, list)
                ],
                "must_exclude": [
                    str(value) for value in raw_case.get("must_exclude") or []
                ],
            }
        )
    return {"name": str(payload.get("name") or path.stem), "cases": cases}


async def _run_completion(
    *,
    service: SentenceStudyService,
    sentence: str,
    instructions: str,
    model: str,
) -> dict[str, Any]:
    prompt = build_collocation_prompt(
        sentence,
        candidate_instructions=instructions,
    )
    started = time.perf_counter()
    try:
        response = await service.llm.create_primary_chat_completion(
            messages=[{"role": "user", "content": prompt}],
            model=model,
            max_tokens=160,
            temperature=0.0,
            empty_content_retries=1,
        )
        if not getattr(response, "choices", None):
            raise ValueError("model returned no completion choice")
        raw = str(getattr(response.choices[0].message, "content", None) or "").strip()
        parsed = service._parse_compact_collocation_payload(raw)
        if parsed is None:
            parsed = service._parse_collocation_payload(raw)
        if parsed is None:
            raise ValueError("model returned an invalid collocation payload")
        raw_items = [item for item in parsed if isinstance(item, dict)]
        flags = [
            {"text": item.get("text"), "flags": item_flags}
            for item in raw_items
            if (item_flags := structural_flags(item))
        ]
        words = service._tokenize_sentence_words(sentence)
        items = service._normalize_collocation_list(parsed, words)
        return {
            "ok": True,
            "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
            "raw": raw,
            "raw_items": raw_items,
            "items": items,
            "structural_flags": flags,
        }
    except Exception as exc:
        return {
            "ok": False,
            "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
            "error": f"{type(exc).__name__}: {exc}",
            "raw_items": [],
            "items": [],
            "structural_flags": [],
        }


async def _evaluate_case(
    *,
    case: dict[str, Any],
    case_index: int,
    repetitions: int,
    variants: dict[str, str],
    model: str,
    semaphore: asyncio.Semaphore,
) -> dict[str, Any]:
    service = SentenceStudyService()
    runs: list[dict[str, Any]] = []
    variant_names = list(variants)
    for repetition in range(repetitions):
        order = (
            variant_names
            if (case_index + repetition) % 2 == 0
            else list(reversed(variant_names))
        )
        outputs: dict[str, Any] = {}
        for variant_name in order:
            async with semaphore:
                output = await _run_completion(
                    service=service,
                    sentence=case["sentence"],
                    instructions=variants[variant_name],
                    model=model,
                )
            output["expectations"] = evaluate_expectations(
                output["items"],
                observed_items=output["raw_items"],
                must_include=case["must_include"],
                must_include_any=case["must_include_any"],
                must_exclude=case["must_exclude"],
            )
            outputs[variant_name] = output
        runs.append(
            {
                "repetition": repetition + 1,
                "execution_order": order,
                "outputs": outputs,
            }
        )
    return {**case, "runs": runs}


def _summarize(
    case_results: list[dict[str, Any]], variants: Sequence[str]
) -> dict[str, Any]:
    summary: dict[str, Any] = {}
    for variant in variants:
        calls = []
        flag_counts: Counter[str] = Counter()
        for case in case_results:
            for run in case["runs"]:
                output = run["outputs"][variant]
                calls.append(output)
                for flagged_item in output["structural_flags"]:
                    flag_counts.update(flagged_item["flags"])

        required_total = sum(call["expectations"]["required_total"] for call in calls)
        required_met = sum(call["expectations"]["required_met"] for call in calls)
        required_any_total = sum(
            call["expectations"]["required_any_total"] for call in calls
        )
        required_any_met = sum(
            call["expectations"]["required_any_met"] for call in calls
        )
        forbidden_hits = sum(
            len(call["expectations"]["forbidden_hits"]) for call in calls
        )
        summary[variant] = {
            "calls": len(calls),
            "failed_calls": sum(not call["ok"] for call in calls),
            "item_count": sum(len(call["items"]) for call in calls),
            "required_total": required_total,
            "required_met": required_met,
            "required_any_total": required_any_total,
            "required_any_met": required_any_met,
            "forbidden_hits": forbidden_hits,
            "expectation_passes": sum(call["expectations"]["passed"] for call in calls),
            "structural_flag_counts": dict(sorted(flag_counts.items())),
        }
    return summary


def _has_quality_failures(summary: dict[str, dict[str, Any]]) -> bool:
    return any(
        metrics["failed_calls"] > 0
        or metrics["expectation_passes"] < metrics["calls"]
        or any(metrics["structural_flag_counts"].values())
        for metrics in summary.values()
    )


async def run(args: argparse.Namespace) -> int:
    corpus = _load_corpus(args.corpus)
    candidate_instructions = ""
    variants = {"baseline": ""}
    if args.candidate_instructions is not None:
        candidate_instructions = args.candidate_instructions.read_text(
            encoding="utf-8"
        ).strip()
        if not candidate_instructions:
            raise ValueError("candidate instructions file is empty")
        variants["candidate"] = candidate_instructions

    probe = SentenceStudyService()
    if probe.llm.get_async_client() is None:
        raise RuntimeError("Primary LLM client is not configured")
    model = args.model or probe.llm.model_name
    semaphore = asyncio.Semaphore(max(1, args.concurrency))
    case_results = await asyncio.gather(
        *[
            _evaluate_case(
                case=case,
                case_index=index,
                repetitions=max(1, args.repetitions),
                variants=variants,
                model=model,
                semaphore=semaphore,
            )
            for index, case in enumerate(corpus["cases"])
        ]
    )
    report = {
        "schema_version": 2,
        "corpus": {
            "name": corpus["name"],
            "case_count": len(corpus["cases"]),
            "fingerprint": _stable_sha256(corpus),
        },
        "model": model,
        "temperature": 0.0,
        "repetitions": max(1, args.repetitions),
        "assert_quality": bool(args.assert_quality),
        "prompt_template_sha256": _stable_sha256(COLLOCATION_PROMPT),
        "output_contract": "plain_text_csv3",
        "variants": {
            name: {
                "instructions_sha256": _stable_sha256(instructions),
                "instructions": instructions,
            }
            for name, instructions in variants.items()
        },
        "summary": _summarize(case_results, list(variants)),
        "cases": case_results,
    }

    rendered = json.dumps(report, ensure_ascii=False, indent=2)
    if args.output is not None:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered + "\n", encoding="utf-8")
        print(
            json.dumps(
                {
                    "output": str(args.output),
                    "summary": report["summary"],
                },
                ensure_ascii=False,
                indent=2,
            )
        )
    else:
        print(rendered)
    provider_failed = any(
        metrics["failed_calls"] > 0 for metrics in report["summary"].values()
    )
    quality_failed = args.assert_quality and _has_quality_failures(report["summary"])
    return 1 if provider_failed or quality_failed else 0


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Evaluate collocation prompt quality against a reviewed corpus."
    )
    parser.add_argument("--corpus", type=Path, required=True)
    parser.add_argument("--candidate-instructions", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--model")
    parser.add_argument("--concurrency", type=int, default=4)
    parser.add_argument("--repetitions", type=int, default=1)
    parser.add_argument(
        "--assert-quality",
        action="store_true",
        help="Exit non-zero for expectation misses or structural violations.",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    return asyncio.run(run(parse_args(argv)))


if __name__ == "__main__":
    raise SystemExit(main())
