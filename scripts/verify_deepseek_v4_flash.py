from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from typing import Any, Awaitable, Callable

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

sys.path.append(str(Path(__file__).parent.parent))

from app.services.core.llm import llm_service


TARGET_MODEL = "deepseek-v4-flash"


def _print_result(name: str, ok: bool, details: dict[str, Any]) -> None:
    status = "PASS" if ok else "FAIL"
    print(f"[{status}] {name}")
    print(json.dumps(details, ensure_ascii=False, indent=2))


def _learning_card_tools() -> list[dict[str, Any]]:
    return [
        {
            "type": "function",
            "function": {
                "name": "extract_learning_card",
                "description": "Extract a compact English-learning card from a sentence.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "word": {"type": "string"},
                        "meaning_zh": {"type": "string"},
                        "cefr_level": {
                            "type": "string",
                            "enum": ["A1", "A2", "B1", "B2", "C1", "C2"],
                        },
                        "example": {"type": "string"},
                        "is_image_suitable": {"type": "boolean"},
                    },
                    "required": [
                        "word",
                        "meaning_zh",
                        "cefr_level",
                        "example",
                        "is_image_suitable",
                    ],
                    "additionalProperties": False,
                },
            },
        }
    ]


async def _run_case(
    name: str,
    func: Callable[[], Awaitable[dict[str, Any]]],
) -> tuple[str, bool]:
    try:
        details = await func()
        ok = bool(details.pop("ok"))
        _print_result(name, ok, details)
        return name, ok
    except Exception as exc:
        _print_result(name, False, {"error": f"{type(exc).__name__}: {exc}"})
        return name, False


async def verify_json_mode(*, thinking: str) -> dict[str, Any]:
    content = await llm_service.create_primary_json_completion(
        model=TARGET_MODEL,
        messages=[
            {
                "role": "system",
                "content": (
                    "Return only valid json. Extract a learning card with keys "
                    "word, meaning_zh, cefr_level, example, is_image_suitable."
                ),
            },
            {
                "role": "user",
                "content": (
                    "Sentence: The museum's archive contains abundant records "
                    "from the nineteenth century. Target word: abundant."
                ),
            },
        ],
        max_tokens=800,
        extra_body={"thinking": {"type": thinking}},
        empty_content_retries=1,
    )
    parsed = json.loads(content)
    required_keys = {
        "word",
        "meaning_zh",
        "cefr_level",
        "example",
        "is_image_suitable",
    }
    return {
        "ok": required_keys.issubset(parsed.keys()),
        "thinking": thinking,
        "content_length": len(content),
        "parsed": parsed,
    }


async def verify_tool_call(*, thinking: str, tool_choice_mode: str) -> dict[str, Any]:
    client = llm_service.get_async_client()
    if client is None:
        raise RuntimeError("Primary LLM client is not configured")

    system_prompt = "Use the provided function to return the structured result."
    if tool_choice_mode == "auto":
        system_prompt = (
            "You must call extract_learning_card to return the structured result. "
            "Do not answer in plain text."
        )

    kwargs: dict[str, Any] = {
        "model": TARGET_MODEL,
        "messages": [
            {
                "role": "system",
                "content": system_prompt,
            },
            {
                "role": "user",
                "content": (
                    "Sentence: The museum's archive contains abundant records "
                    "from the nineteenth century. Target word: abundant."
                ),
            },
        ],
        "tools": _learning_card_tools(),
        "max_tokens": 800,
        "extra_body": {"thinking": {"type": thinking}},
    }
    if tool_choice_mode == "named":
        kwargs["tool_choice"] = {
            "type": "function",
            "function": {"name": "extract_learning_card"},
        }
    elif tool_choice_mode == "required":
        kwargs["tool_choice"] = "required"
    elif tool_choice_mode != "auto":
        raise ValueError(f"Unsupported tool choice mode: {tool_choice_mode}")

    if thinking == "enabled":
        kwargs["reasoning_effort"] = "high"

    response = await client.chat.completions.create(**kwargs)
    message = response.choices[0].message
    tool_calls = message.tool_calls or []
    if not tool_calls:
        return {
            "ok": False,
            "thinking": thinking,
            "tool_choice_mode": tool_choice_mode,
            "content": message.content,
            "reasoning_present": bool(getattr(message, "reasoning_content", None)),
            "tool_call_count": 0,
        }

    arguments = tool_calls[0].function.arguments
    parsed = json.loads(arguments)
    required_keys = {
        "word",
        "meaning_zh",
        "cefr_level",
        "example",
        "is_image_suitable",
    }
    return {
        "ok": required_keys.issubset(parsed.keys()),
        "thinking": thinking,
        "tool_choice_mode": tool_choice_mode,
        "finish_reason": response.choices[0].finish_reason,
        "reasoning_present": bool(getattr(message, "reasoning_content", None)),
        "content_length": len(message.content or ""),
        "tool_call_count": len(tool_calls),
        "arguments_length": len(arguments),
        "parsed": parsed,
    }


async def verify_thinking_tool_choice_behavior(tool_choice_mode: str) -> dict[str, Any]:
    try:
        details = await verify_tool_call(
            thinking="enabled", tool_choice_mode=tool_choice_mode
        )
        details["explicit_tool_choice_supported"] = True
        return details
    except Exception as exc:
        message = f"{type(exc).__name__}: {exc}"
        is_expected_rejection = (
            "Thinking mode does not support this tool_choice" in message
        )
        return {
            "ok": is_expected_rejection,
            "thinking": "enabled",
            "tool_choice_mode": tool_choice_mode,
            "explicit_tool_choice_supported": False,
            "error": message,
        }


async def verify_small_stream(*, thinking: str) -> dict[str, Any]:
    stream = await llm_service.create_primary_chat_completion(
        model=TARGET_MODEL,
        messages=[
            {
                "role": "user",
                "content": "In one short sentence, define 'abundant' for an English learner.",
            }
        ],
        max_tokens=150,
        stream=True,
        extra_body={"thinking": {"type": thinking}},
    )

    reasoning_text = ""
    content_text = ""
    async for chunk in stream:
        if not chunk.choices:
            continue
        delta = chunk.choices[0].delta
        reasoning_text += getattr(delta, "reasoning_content", None) or ""
        content_text += getattr(delta, "content", None) or ""

    return {
        "ok": bool(content_text.strip()),
        "thinking": thinking,
        "reasoning_length": len(reasoning_text),
        "content_length": len(content_text),
        "content_preview": content_text[:200],
    }


async def main() -> int:
    if llm_service.get_async_client() is None:
        print("Primary LLM client is not configured. Check env configuration.")
        return 2

    print(f"Verifying DeepSeek model: {TARGET_MODEL}")
    cases = [
        ("json_mode_thinking_disabled", lambda: verify_json_mode(thinking="disabled")),
        ("json_mode_thinking_enabled", lambda: verify_json_mode(thinking="enabled")),
        (
            "tool_call_thinking_disabled_named",
            lambda: verify_tool_call(thinking="disabled", tool_choice_mode="named"),
        ),
        (
            "tool_call_thinking_enabled_auto",
            lambda: verify_tool_call(thinking="enabled", tool_choice_mode="auto"),
        ),
        (
            "tool_call_thinking_enabled_required_behavior",
            lambda: verify_thinking_tool_choice_behavior("required"),
        ),
        (
            "tool_call_thinking_enabled_named_behavior",
            lambda: verify_thinking_tool_choice_behavior("named"),
        ),
        (
            "small_stream_thinking_disabled",
            lambda: verify_small_stream(thinking="disabled"),
        ),
        (
            "small_stream_thinking_enabled",
            lambda: verify_small_stream(thinking="enabled"),
        ),
    ]

    results = []
    for name, func in cases:
        results.append(await _run_case(name, func))

    failed = [name for name, ok in results if not ok]
    if failed:
        print(f"Failed cases: {', '.join(failed)}")
        return 1

    print("All DeepSeek V4 Flash verification cases passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
