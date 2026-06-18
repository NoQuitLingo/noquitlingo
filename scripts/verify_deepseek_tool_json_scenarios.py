from __future__ import annotations

import asyncio
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Awaitable, Callable

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

sys.path.append(str(Path(__file__).parent.parent))

from app.api.routers.learning.dictionary import (
    DICTIONARY_CONTEXT_JSON_TOOL,
    DictionaryContextRequest,
)
from app.models.learning.practice_schemas import (
    PracticeAIFeedback,
    PracticeRecommendation,
    PracticeRecommendRequest,
    PracticeTurnDecision,
    normalize_suggested_review_points,
)
from app.services.content.subscription.library_collection_service import (
    LIBRARY_COLLECTIONS_JSON_TOOL,
    _spec_to_json,
    _validate_llm_groups,
)
from app.services.core.llm import llm_service
from app.services.learning.practice_ai_service import (
    PRACTICE_FEEDBACK_JSON_TOOL,
    PRACTICE_MEMORY_CANDIDATES_JSON_TOOL,
    PRACTICE_RECOMMENDATION_JSON_TOOL,
    PRACTICE_SESSION_SUMMARY_JSON_TOOL,
    PRACTICE_SYSTEM_PROMPT,
    PRACTICE_TURN_JSON_TOOL,
)
from app.services.learning.sentence_study_prompts import (
    COLLOCATION_PROMPT,
    IMAGE_DETECTION_PROMPT,
)
from app.services.learning.sentence_study_service import (
    COLLOCATION_JSON_TOOL,
    IMAGE_SUITABILITY_JSON_TOOL,
    SentenceStudyService,
)


TARGET_MODEL = "deepseek-v4-flash"
THINKING_DISABLED = {"thinking": {"type": "disabled"}}


@dataclass(frozen=True)
class Scenario:
    name: str
    messages: list[dict[str, str]]
    max_tokens: int
    temperature: float | None
    json_tool: dict[str, Any]
    validate_json_mode: Callable[[Any], dict[str, Any]]
    validate_tool_args: Callable[[dict[str, Any]], dict[str, Any]]


def _required_object(properties: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": properties,
        "required": list(properties.keys()),
        "additionalProperties": False,
    }


def _nullable_string() -> dict[str, Any]:
    return {"anyOf": [{"type": "string"}, {"type": "null"}]}


def _validate_keys(value: Any, required: set[str]) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError("expected object")
    missing = sorted(required.difference(value))
    if missing:
        raise ValueError(f"missing keys: {missing}")
    return value


def _summarize(value: Any) -> Any:
    if isinstance(value, dict):
        return {key: _summarize(value[key]) for key in list(value.keys())[:6]}
    if isinstance(value, list):
        return [_summarize(item) for item in value[:3]]
    if isinstance(value, str):
        return value[:160]
    return value


def _practice_recommendation_validator(value: Any) -> dict[str, Any]:
    return PracticeRecommendation.model_validate(value).model_dump(mode="json")


def _practice_turn_validator(value: Any) -> dict[str, Any]:
    return PracticeTurnDecision.model_validate(value).model_dump(mode="json")


def _practice_feedback_validator(value: Any) -> dict[str, Any]:
    return PracticeAIFeedback.model_validate(value).model_dump(mode="json")


def _session_summary_validator(value: Any) -> dict[str, Any]:
    parsed = _validate_keys(
        value,
        {
            "session_summary",
            "skills_practiced",
            "usable_expressions",
            "suggested_review_points",
            "next_recommendation",
            "memory_candidates",
        },
    )
    if not isinstance(parsed["skills_practiced"], list):
        raise ValueError("skills_practiced must be a list")
    if not isinstance(parsed["usable_expressions"], list):
        raise ValueError("usable_expressions must be a list")
    if not isinstance(parsed["memory_candidates"], list):
        raise ValueError("memory_candidates must be a list")
    parsed["suggested_review_points"] = normalize_suggested_review_points(
        parsed.get("suggested_review_points")
    )
    return parsed


def _memory_candidates_json_validator(value: Any) -> dict[str, Any]:
    if not isinstance(value, list):
        raise ValueError("expected root list")
    if any(not isinstance(item, dict) for item in value):
        raise ValueError("all memory candidates must be objects")
    return {"items": value}


def _memory_candidates_tool_validator(value: dict[str, Any]) -> dict[str, Any]:
    items = value.get("items")
    if not isinstance(items, list):
        raise ValueError("items must be a list")
    if any(not isinstance(item, dict) for item in items):
        raise ValueError("all memory candidates must be objects")
    return {"items": items}


def _dictionary_context_validator(value: Any) -> dict[str, Any]:
    parsed = _validate_keys(value, {"explanation", "needs_image", "image_prompt"})
    if not isinstance(parsed["needs_image"], bool):
        raise ValueError("needs_image must be boolean")
    return parsed


def _library_collection_validator(
    folder_keys: tuple[str, ...],
) -> Callable[[Any], dict[str, Any]]:
    def validate(value: Any) -> dict[str, Any]:
        parsed = _validate_keys(value, {"collections"})
        specs = _validate_llm_groups(parsed.get("collections"), folder_keys)
        if not specs:
            raise ValueError("no valid library collection specs")
        return {"collections": [_spec_to_json(spec) for spec in specs]}

    return validate


def _image_detection_validator(value: Any) -> dict[str, Any]:
    parsed = _validate_keys(value, {"reasoning", "suitable", "image_prompt"})
    if not isinstance(parsed["suitable"], bool):
        raise ValueError("suitable must be boolean")
    return parsed


def _collocation_validator(value: Any) -> dict[str, Any]:
    service = SentenceStudyService()
    parsed = service._parse_collocation_payload(json.dumps(value, ensure_ascii=False))
    if parsed is None:
        raise ValueError("collocation payload did not parse")
    sentence = (
        "She made a difficult decision after taking into account all the evidence."
    )
    normalized = service._normalize_collocation_list(
        parsed, service._tokenize_sentence_words(sentence)
    )
    return {"collocations": normalized}


async def _json_mode_call(scenario: Scenario) -> dict[str, Any]:
    content = await llm_service.create_primary_json_completion(
        model=TARGET_MODEL,
        messages=scenario.messages,
        max_tokens=scenario.max_tokens,
        temperature=scenario.temperature,
        extra_body=THINKING_DISABLED,
        empty_content_retries=1,
    )
    parsed = json.loads(content)
    validated = scenario.validate_json_mode(parsed)
    return {
        "content_length": len(content),
        "validated": validated,
    }


async def _tool_call(scenario: Scenario) -> dict[str, Any]:
    arguments = await llm_service.create_primary_json_completion(
        model=TARGET_MODEL,
        messages=scenario.messages,
        max_tokens=scenario.max_tokens,
        temperature=scenario.temperature,
        json_tool=scenario.json_tool,
        empty_content_retries=1,
    )
    parsed = json.loads(arguments)
    validated = scenario.validate_tool_args(parsed)
    return {
        "finish_reason": "tool_calls",
        "content_length": 0,
        "arguments_length": len(arguments),
        "validated": validated,
    }


async def _run_path(
    label: str,
    func: Callable[[Scenario], Awaitable[dict[str, Any]]],
    scenario: Scenario,
) -> tuple[bool, dict[str, Any]]:
    try:
        result = await func(scenario)
        return True, result
    except Exception as exc:
        return False, {"error": f"{type(exc).__name__}: {exc}"}


async def _run_scenario(scenario: Scenario) -> bool:
    print(f"\n=== {scenario.name} ===")
    json_ok, json_result = await _run_path("json_mode", _json_mode_call, scenario)
    tool_ok, tool_result = await _run_path("tool_call", _tool_call, scenario)
    payload = {
        "json_mode": {
            "ok": json_ok,
            **(
                {"preview": _summarize(json_result.get("validated"))}
                if json_ok
                else json_result
            ),
            **(
                {"content_length": json_result.get("content_length")} if json_ok else {}
            ),
        },
        "tool_call": {
            "ok": tool_ok,
            **(
                {"preview": _summarize(tool_result.get("validated"))}
                if tool_ok
                else tool_result
            ),
            **(
                {
                    "finish_reason": tool_result.get("finish_reason"),
                    "content_length": tool_result.get("content_length"),
                    "arguments_length": tool_result.get("arguments_length"),
                }
                if tool_ok
                else {}
            ),
        },
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return json_ok and tool_ok


def _practice_messages(payload: dict[str, Any]) -> list[dict[str, str]]:
    return [
        {"role": "system", "content": PRACTICE_SYSTEM_PROMPT},
        {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
    ]


def _build_scenarios() -> list[Scenario]:
    practice_context = {
        "recent_focus": ["past tense", "daily narration"],
        "weak_points": ["verb tense consistency", "natural collocations"],
        "last_session_summary": "The learner practiced describing a museum visit.",
    }
    recommendation_payload = {
        "quick_action": PracticeRecommendRequest(
            quick_action="daily_sentence"
        ).quick_action,
        "check_in": "I want something quick and useful.",
        "context": practice_context,
        "required_shape": {
            "goal": "string",
            "why_this_task": "string",
            "starter_prompt": "string",
            "expected_user_action": "string",
            "difficulty": "easy|core|stretch",
            "feedback_style": "light",
            "next_step_policy": "minimum_then_optional",
        },
    }
    conversation_payload = {
        "user_message": "Yesterday I go to a museum and see many old painting.",
        "client_intent": "practice_revision",
        "session_context": {
            "goal": "Describe a recent activity naturally.",
            "turns": [
                {"role": "assistant", "content": "Write one sentence about yesterday."}
            ],
        },
        "instruction": (
            "Respond as the next natural chat turn. Keep the learning loop closed "
            "without exposing a fixed UI stepper."
        ),
        "required_shape": {
            "assistant_message": "string",
            "next_action": "ask_user|give_feedback|request_revision|scaffold|recap|recommend_next|complete_session",
            "context_used": ["string"],
            "loop_state": {},
            "suggested_memory_candidates": [],
            "session_summary": "string|null",
        },
    }
    feedback_payload = {
        "prompt": "Describe a recent activity in one English sentence.",
        "user_input": "Yesterday I go to a museum and see many old painting.",
        "context": practice_context,
        "required_shape": {
            "positive_note": "string",
            "one_priority_fix": "string",
            "natural_version": "string",
            "revision_prompt": "string",
            "optional_deep_dive": "string|null",
            "suggested_memory_candidates": [],
        },
    }
    summary_payload = {
        "session_context": {
            "goal": "Past-tense narration",
            "steps": [
                {
                    "prompt": "Describe yesterday.",
                    "user_input": "Yesterday I go to a museum.",
                    "feedback": "Use went instead of go.",
                }
            ],
        },
        "required_shape": {
            "session_summary": "string",
            "skills_practiced": [],
            "usable_expressions": [],
            "suggested_review_points": [],
            "next_recommendation": "string|null",
            "memory_candidates": [],
        },
    }
    memory_payload = {
        "session_context": {
            "learner_patterns": [
                "often uses present tense for past events",
                "likes travel and museum examples",
            ],
            "recent_feedback": "Practice went/saw/visited in short narratives.",
        },
        "instruction": "Extract only reusable future recommendation memories.",
        "required_shape": [{"kind": "string", "content": "string", "confidence": 0.5}],
    }

    dictionary_payload = DictionaryContextRequest(
        word="abundant",
        sentence="The museum's archive contains abundant records from the nineteenth century.",
    )
    dictionary_prompt = f"""
You are an English tutor. Analyze the following word/phrase in the context of the sentence.

Word: "{dictionary_payload.word}"
Sentence: "{dictionary_payload.sentence}"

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

    folder_keys = (
        "economist/2024/issue-01",
        "economist/2024/issue-02",
        "new-yorker/fiction/short-stories",
        "new-yorker/essays/culture",
        "science/astronomy",
        "science/biology",
    )
    library_messages = [
        {
            "role": "system",
            "content": (
                "You group local ebook library folder paths into user-facing collections. "
                "Return strict JSON only. Prefer meaningful series, source, or topic folders. "
                "Use folder_prefixes for shared parent paths and folder_keys for exact single folders."
            ),
        },
        {
            "role": "user",
            "content": json.dumps(
                {
                    "schema": {
                        "collections": [
                            {
                                "title": "short display title",
                                "folder_prefixes": ["optional shared parent path"],
                                "folder_keys": ["optional exact folder path"],
                            }
                        ]
                    },
                    "folders": list(folder_keys),
                },
                ensure_ascii=False,
            ),
        },
    ]

    image_prompt = IMAGE_DETECTION_PROMPT.format(
        word="eruption",
        sentence="The volcanic eruption covered the village in ash.",
        context="The mountain had been quiet for decades. The volcanic eruption covered the village in ash.",
    )

    collocation_service = SentenceStudyService()
    collocation_sentence = (
        "She made a difficult decision after taking into account all the evidence."
    )
    word_entries = collocation_service._get_english_word_entries(
        collocation_service._tokenize_sentence_words(collocation_sentence)
    )
    collocation_prompt = COLLOCATION_PROMPT.format(
        sentence=" ".join(word for _, word in word_entries),
        word_list="\n".join([f"{idx}: {word}" for idx, word in word_entries]),
    )

    return [
        Scenario(
            name="practice.recommend_task",
            messages=_practice_messages(recommendation_payload),
            max_tokens=800,
            temperature=0.4,
            json_tool=PRACTICE_RECOMMENDATION_JSON_TOOL,
            validate_json_mode=_practice_recommendation_validator,
            validate_tool_args=_practice_recommendation_validator,
        ),
        Scenario(
            name="practice.generate_conversation_turn",
            messages=_practice_messages(conversation_payload),
            max_tokens=1000,
            temperature=0.45,
            json_tool=PRACTICE_TURN_JSON_TOOL,
            validate_json_mode=_practice_turn_validator,
            validate_tool_args=_practice_turn_validator,
        ),
        Scenario(
            name="practice.generate_feedback",
            messages=_practice_messages(feedback_payload),
            max_tokens=1000,
            temperature=0.3,
            json_tool=PRACTICE_FEEDBACK_JSON_TOOL,
            validate_json_mode=_practice_feedback_validator,
            validate_tool_args=_practice_feedback_validator,
        ),
        Scenario(
            name="practice.complete_session_summary",
            messages=_practice_messages(summary_payload),
            max_tokens=1000,
            temperature=0.3,
            json_tool=PRACTICE_SESSION_SUMMARY_JSON_TOOL,
            validate_json_mode=_session_summary_validator,
            validate_tool_args=_session_summary_validator,
        ),
        Scenario(
            name="practice.extract_memory_candidates",
            messages=_practice_messages(memory_payload),
            max_tokens=700,
            temperature=0.2,
            json_tool=PRACTICE_MEMORY_CANDIDATES_JSON_TOOL,
            validate_json_mode=_memory_candidates_json_validator,
            validate_tool_args=_memory_candidates_tool_validator,
        ),
        Scenario(
            name="dictionary.context_fallback",
            messages=[{"role": "user", "content": dictionary_prompt}],
            max_tokens=800,
            temperature=0.3,
            json_tool=DICTIONARY_CONTEXT_JSON_TOOL,
            validate_json_mode=_dictionary_context_validator,
            validate_tool_args=_dictionary_context_validator,
        ),
        Scenario(
            name="library_collection.generate_specs",
            messages=library_messages,
            max_tokens=3000,
            temperature=0,
            json_tool=LIBRARY_COLLECTIONS_JSON_TOOL,
            validate_json_mode=_library_collection_validator(folder_keys),
            validate_tool_args=_library_collection_validator(folder_keys),
        ),
        Scenario(
            name="sentence_study.detect_image_suitability",
            messages=[{"role": "user", "content": image_prompt}],
            max_tokens=200,
            temperature=0.1,
            json_tool=IMAGE_SUITABILITY_JSON_TOOL,
            validate_json_mode=_image_detection_validator,
            validate_tool_args=_image_detection_validator,
        ),
        Scenario(
            name="sentence_study.detect_collocations",
            messages=[{"role": "user", "content": collocation_prompt}],
            max_tokens=1800,
            temperature=0.1,
            json_tool=COLLOCATION_JSON_TOOL,
            validate_json_mode=_collocation_validator,
            validate_tool_args=_collocation_validator,
        ),
    ]


async def main() -> int:
    if llm_service.get_async_client() is None:
        print("Primary LLM client is not configured. Check env configuration.")
        return 2

    print(f"Verifying DeepSeek structured scenarios with model: {TARGET_MODEL}")
    print("Mode A: response_format json_object + thinking disabled")
    print("Mode B: named tool_choice + thinking disabled")
    results = []
    for scenario in _build_scenarios():
        ok = await _run_scenario(scenario)
        results.append((scenario.name, ok))

    failed = [name for name, ok in results if not ok]
    print("\n=== Summary ===")
    print(
        json.dumps(
            {"total": len(results), "failed": failed}, ensure_ascii=False, indent=2
        )
    )
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
