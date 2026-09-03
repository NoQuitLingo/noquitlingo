from __future__ import annotations

import json
from typing import Any

from pydantic import ValidationError

from app.models.core.language_schemas import (
    DEFAULT_EXPLANATION_LOCALE,
    DEFAULT_FEEDBACK_MODE,
    DEFAULT_LEARNING_LANGUAGE,
    ExplanationLocale,
    FeedbackMode,
    LearningLanguage,
    coaching_language_instruction,
    language_instruction,
    resolve_explanation_locale,
    resolve_feedback_mode,
    resolve_learning_language,
)
from app.models.learning.practice_schemas import (
    PracticeAIFeedback,
    PracticeRecommendation,
    PracticeRecommendRequest,
    PracticeTurnDecision,
    normalize_suggested_review_points,
)
from app.services.core.llm import llm_service


PRACTICE_SYSTEM_PROMPT = """
You are a {learning_language} practice coach inside LumoraLingo.
Do not act as a translator. Ask the user to produce {learning_language} first when possible.
If the user is stuck, provide skeletons, chunks, or partial frames, not a full answer.
Keep feedback low-pressure by default: praise one useful thing, choose one priority fix, and give one natural version.
Recommend practice from the provided user context. There is no fixed sentence-pattern library.
In conversational practice, control the closed loop dynamically: ask, scaffold, correct, request a revision, recap, or recommend the next move based on the conversation.
Return strict JSON only.
""".strip()


def _language_policy(
    context: dict[str, Any],
) -> tuple[LearningLanguage, ExplanationLocale, FeedbackMode]:
    policy = (
        context.get("language_policy")
        if isinstance(context.get("language_policy"), dict)
        else {}
    )
    return (
        resolve_learning_language(
            policy.get("learning_language", DEFAULT_LEARNING_LANGUAGE)
        ),
        resolve_explanation_locale(
            policy.get("explanation_locale", DEFAULT_EXPLANATION_LOCALE)
        ),
        resolve_feedback_mode(policy.get("feedback_mode", DEFAULT_FEEDBACK_MODE)),
    )


def _system_prompt(context: dict[str, Any]) -> str:
    learning_language, explanation_locale, feedback_mode = _language_policy(context)
    language_contract = coaching_language_instruction(
        learning_language=learning_language,
        explanation_locale=explanation_locale,
        feedback_mode=feedback_mode,
    )
    system_prompt = PRACTICE_SYSTEM_PROMPT.format(
        learning_language=language_instruction(learning_language)
    )
    return f"{system_prompt}\n\nLANGUAGE CONTRACT (mandatory):\n{language_contract}"


def _localized_fallback(
    context: dict[str, Any],
    *,
    english: str,
    simplified_chinese: str,
) -> str:
    _learning_language, explanation_locale, feedback_mode = _language_policy(context)
    if feedback_mode == "target":
        return english
    if explanation_locale == "en-US":
        return english
    if feedback_mode == "explanation":
        return simplified_chinese
    return f"{english}\n{simplified_chinese}"


def _json_object_tool(
    name: str, description: str, properties: dict[str, Any]
) -> dict[str, Any]:
    return {
        "name": name,
        "description": description,
        "parameters": {
            "type": "object",
            "properties": properties,
            "required": list(properties.keys()),
            "additionalProperties": False,
        },
    }


NULLABLE_STRING_SCHEMA = {"anyOf": [{"type": "string"}, {"type": "null"}]}

PRACTICE_RECOMMENDATION_JSON_TOOL = _json_object_tool(
    "return_practice_recommendation",
    "Return a practice task recommendation.",
    {
        "goal": {"type": "string"},
        "why_this_task": {"type": "string"},
        "starter_prompt": {"type": "string"},
        "expected_user_action": {"type": "string"},
        "difficulty": {"type": "string", "enum": ["easy", "core", "stretch"]},
        "feedback_style": {"type": "string"},
        "next_step_policy": {"type": "string"},
    },
)

PRACTICE_TURN_JSON_TOOL = _json_object_tool(
    "return_practice_turn_decision",
    "Return the next practice conversation turn decision.",
    {
        "assistant_message": {"type": "string"},
        "next_action": {"type": "string"},
        "context_used": {"type": "array", "items": {"type": "string"}},
        "loop_state": {"type": "object"},
        "suggested_memory_candidates": {
            "type": "array",
            "items": {"type": "object"},
        },
        "session_summary": NULLABLE_STRING_SCHEMA,
    },
)

PRACTICE_FEEDBACK_JSON_TOOL = _json_object_tool(
    "return_practice_feedback",
    "Return concise feedback for one learner answer.",
    {
        "positive_note": {"type": "string"},
        "one_priority_fix": {"type": "string"},
        "natural_version": {"type": "string"},
        "revision_prompt": {"type": "string"},
        "optional_deep_dive": NULLABLE_STRING_SCHEMA,
        "suggested_memory_candidates": {
            "type": "array",
            "items": {"type": "object"},
        },
    },
)

PRACTICE_SESSION_SUMMARY_JSON_TOOL = _json_object_tool(
    "return_practice_session_summary",
    "Return a summary of the completed practice session.",
    {
        "session_summary": {"type": "string"},
        "skills_practiced": {"type": "array", "items": {"type": "string"}},
        "usable_expressions": {"type": "array", "items": {"type": "string"}},
        "suggested_review_points": {
            "type": "array",
            "items": {"type": "object"},
        },
        "next_recommendation": NULLABLE_STRING_SCHEMA,
        "memory_candidates": {"type": "array", "items": {"type": "object"}},
    },
)

PRACTICE_MEMORY_CANDIDATES_JSON_TOOL = _json_object_tool(
    "return_practice_memory_candidates",
    "Return reusable future recommendation memories.",
    {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "kind": {"type": "string"},
                    "content": {"type": "string"},
                    "confidence": {"type": "number"},
                },
            },
        }
    },
)


class PracticeAIService:
    async def _complete_json(
        self,
        *,
        messages: list[dict[str, str]],
        max_tokens: int | None = None,
        temperature: float | None = None,
        json_tool: dict[str, Any] | None = None,
    ) -> str:
        return await llm_service.create_primary_json_completion(
            messages=messages,
            max_tokens=max_tokens,
            temperature=temperature,
            json_tool=json_tool,
            empty_content_retries=1,
        )

    async def recommend_task(
        self,
        *,
        request: PracticeRecommendRequest,
        context: dict[str, Any],
    ) -> PracticeRecommendation:
        payload = {
            "quick_action": request.quick_action,
            "check_in": request.check_in,
            "context": context,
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
        try:
            content = await self._complete_json(
                messages=[
                    {"role": "system", "content": _system_prompt(context)},
                    {
                        "role": "user",
                        "content": json.dumps(payload, ensure_ascii=False),
                    },
                ],
                max_tokens=800,
                temperature=0.4,
                json_tool=PRACTICE_RECOMMENDATION_JSON_TOOL,
            )
            return PracticeRecommendation.model_validate_json(content)
        except (RuntimeError, ValidationError, json.JSONDecodeError, ValueError):
            return self.fallback_recommendation(context)

    def fallback_recommendation(
        self, context: dict[str, Any] | None = None
    ) -> PracticeRecommendation:
        context = context or {}
        return PracticeRecommendation(
            goal=_localized_fallback(
                context,
                english="Write one sentence about today",
                simplified_chinese="写一句关于今天的英语句子",
            ),
            why_this_task=_localized_fallback(
                context,
                english="This keeps practice easy to start even when AI is unavailable.",
                simplified_chinese="即使 AI 暂时不可用，也能轻松开始练习。",
            ),
            starter_prompt=_localized_fallback(
                context,
                english="Write one sentence in English about something that happened today.",
                simplified_chinese="请用英语写一句今天发生的事。",
            ),
            expected_user_action=_localized_fallback(
                context,
                english="Write one English sentence.",
                simplified_chinese="写一句英语句子。",
            ),
            difficulty="easy",
            feedback_style="light",
            next_step_policy="minimum_then_optional",
        )

    async def generate_conversation_turn(
        self,
        *,
        user_message: str,
        session_context: dict[str, Any],
        client_intent: str | None = None,
    ) -> PracticeTurnDecision:
        payload = {
            "user_message": user_message,
            "client_intent": client_intent,
            "session_context": session_context,
            "instruction": (
                "Respond as the next natural chat turn. Keep the learning loop closed "
                "without exposing a fixed UI stepper. If the user writes English, give one "
                "useful correction or follow-up. If the user writes in a support language, "
                "understand the intent and steer them back toward producing useful English."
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
        try:
            content = await self._complete_json(
                messages=[
                    {"role": "system", "content": _system_prompt(session_context)},
                    {
                        "role": "user",
                        "content": json.dumps(payload, ensure_ascii=False),
                    },
                ],
                max_tokens=1000,
                temperature=0.45,
                json_tool=PRACTICE_TURN_JSON_TOOL,
            )
            return PracticeTurnDecision.model_validate_json(content)
        except (RuntimeError, ValidationError, json.JSONDecodeError, ValueError):
            return PracticeTurnDecision(
                assistant_message=_localized_fallback(
                    session_context,
                    english=(
                        "I hear you. Keep it simple: write one short English sentence, "
                        "and I will help you make it sound more natural."
                    ),
                    simplified_chinese=(
                        "明白。先简单写一句英语短句，我会帮你把它改得更自然。"
                    ),
                ),
                next_action="ask_user",
                context_used=[],
                loop_state={"fallback": True},
                suggested_memory_candidates=[],
                session_summary=None,
            )

    async def generate_feedback(
        self,
        *,
        user_input: str,
        prompt: str | None,
        context: dict[str, Any],
    ) -> PracticeAIFeedback:
        payload = {
            "prompt": prompt,
            "user_input": user_input,
            "context": context,
            "required_shape": {
                "positive_note": "string",
                "one_priority_fix": "string",
                "natural_version": "string",
                "revision_prompt": "string",
                "optional_deep_dive": "string|null",
                "suggested_memory_candidates": [],
            },
        }
        try:
            content = await self._complete_json(
                messages=[
                    {"role": "system", "content": _system_prompt(context)},
                    {
                        "role": "user",
                        "content": json.dumps(payload, ensure_ascii=False),
                    },
                ],
                max_tokens=1000,
                temperature=0.3,
                json_tool=PRACTICE_FEEDBACK_JSON_TOOL,
            )
            return PracticeAIFeedback.model_validate_json(content)
        except (RuntimeError, ValidationError, json.JSONDecodeError, ValueError):
            return PracticeAIFeedback(
                positive_note=_localized_fallback(
                    context,
                    english="You wrote a complete practice attempt.",
                    simplified_chinese="你完成了一次完整的表达练习。",
                ),
                one_priority_fix=_localized_fallback(
                    context,
                    english="Try making the sentence clearer and more complete.",
                    simplified_chinese="优先把句子表达得更清楚、更完整。",
                ),
                natural_version=user_input,
                revision_prompt=_localized_fallback(
                    context,
                    english="Rewrite it once in a clearer way.",
                    simplified_chinese="请用更清楚的方式再写一遍。",
                ),
                optional_deep_dive=None,
                suggested_memory_candidates=[],
            )

    async def complete_session_summary(
        self,
        session_context: dict[str, Any],
    ) -> dict[str, Any]:
        payload = {
            "session_context": session_context,
            "required_shape": {
                "session_summary": "string",
                "skills_practiced": [],
                "usable_expressions": [],
                "suggested_review_points": [],
                "next_recommendation": "string|null",
                "memory_candidates": [],
            },
        }
        try:
            content = await self._complete_json(
                messages=[
                    {"role": "system", "content": _system_prompt(session_context)},
                    {
                        "role": "user",
                        "content": json.dumps(payload, ensure_ascii=False),
                    },
                ],
                max_tokens=1000,
                temperature=0.3,
                json_tool=PRACTICE_SESSION_SUMMARY_JSON_TOOL,
            )
            parsed = json.loads(content)
            if not isinstance(parsed, dict):
                raise ValueError("completion summary must be an object")
            required = {
                "session_summary",
                "skills_practiced",
                "usable_expressions",
                "suggested_review_points",
                "next_recommendation",
                "memory_candidates",
            }
            if not required.issubset(parsed):
                raise ValueError("completion summary is missing required keys")
            parsed["suggested_review_points"] = normalize_suggested_review_points(
                parsed.get("suggested_review_points")
            )
            return parsed
        except (RuntimeError, json.JSONDecodeError, ValueError, TypeError):
            return self.fallback_completion_summary(session_context)

    def fallback_completion_summary(
        self, session_context: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        session_context = session_context or {}
        return {
            "session_summary": _localized_fallback(
                session_context,
                english="Completed a short English practice loop.",
                simplified_chinese="完成了一轮简短的英语练习。",
            ),
            "skills_practiced": [],
            "usable_expressions": [],
            "suggested_review_points": [],
            "next_recommendation": None,
            "memory_candidates": [],
        }

    async def extract_memory_candidates(
        self,
        session_context: dict[str, Any],
    ) -> list[dict[str, Any]]:
        payload = {
            "session_context": session_context,
            "instruction": "Extract only reusable future recommendation memories.",
            "required_shape": [
                {"kind": "string", "content": "string", "confidence": 0.5}
            ],
        }
        try:
            content = await self._complete_json(
                messages=[
                    {"role": "system", "content": _system_prompt(session_context)},
                    {
                        "role": "user",
                        "content": json.dumps(payload, ensure_ascii=False),
                    },
                ],
                max_tokens=700,
                temperature=0.2,
                json_tool=PRACTICE_MEMORY_CANDIDATES_JSON_TOOL,
            )
            parsed = json.loads(content)
            if isinstance(parsed, dict) and isinstance(parsed.get("items"), list):
                parsed = parsed["items"]
            if not isinstance(parsed, list):
                raise ValueError("memory candidates must be a list")
            return [item for item in parsed if isinstance(item, dict)]
        except (RuntimeError, json.JSONDecodeError, ValueError, TypeError):
            return []


practice_ai_service = PracticeAIService()
