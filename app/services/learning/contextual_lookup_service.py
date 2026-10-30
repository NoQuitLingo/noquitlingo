from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, AsyncIterator

from app.models.learning.contextual_lookup_schemas import ContextualLookupTurnRequest
from app.services.core.llm import llm_service
from app.services.core.observability import ApplicationError, get_request_id
from app.services.usage.errors import usage_error_event
from app.services.learning.contextual_lookup_evidence import (
    DictionaryEvidenceProvider,
    contextual_lookup_evidence_provider,
)
from app.services.learning.contextual_lookup_prompts import (
    build_contextual_lookup_messages,
)

logger = logging.getLogger(__name__)

ContextualLookupEvent = dict[str, Any]


class ContextualLookupService:
    def __init__(
        self,
        *,
        llm: Any = llm_service,
        evidence_provider: DictionaryEvidenceProvider = contextual_lookup_evidence_provider,
    ) -> None:
        self.llm = llm
        self.evidence_provider = evidence_provider

    async def stream_follow_up(
        self,
        request: ContextualLookupTurnRequest,
    ) -> AsyncIterator[ContextualLookupEvent]:
        started = time.perf_counter()
        response_chars = 0
        error_code: str | None = None
        turn_count = sum(1 for message in request.history if message.role == "user") + 1

        try:
            try:
                evidence = await self.evidence_provider.collect(
                    target_text=request.context.target.text,
                    key_word=request.context.target.key_word,
                    requested_source_ids=request.dictionary_source_ids,
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                evidence = []
                logger.warning(
                    "contextual_lookup_evidence_failed scene_kind=%s error_type=%s",
                    request.context.scene.kind,
                    type(exc).__name__,
                )

            messages = build_contextual_lookup_messages(request, evidence)
            stream = await self.llm.create_primary_chat_completion(
                model=self.llm.model_name,
                messages=messages,
                max_tokens=800,
                temperature=0.25,
                stream=True,
                # This flow may contain target text, questions, scene snippets,
                # and licensed evidence; keep only message roles/lengths in logs.
                log_message_content=False,
            )

            async for chunk in stream:
                content = _extract_stream_content(chunk)
                if not content:
                    continue
                response_chars += len(content)
                yield {"type": "chunk", "content": content}

            if response_chars == 0:
                error_code = "empty_response"
                yield _error_event(
                    code=error_code,
                    message="AI follow-up returned no content. Please try again.",
                    retryable=True,
                )
        except asyncio.CancelledError:
            logger.info(
                "contextual_lookup_cancelled scene_kind=%s turn_count=%s duration_ms=%s response_chars=%s",
                request.context.scene.kind,
                turn_count,
                _elapsed_ms(started),
                response_chars,
            )
            raise
        except (asyncio.TimeoutError, TimeoutError):
            error_code = "provider_timeout"
            yield _error_event(
                code=error_code,
                message="AI follow-up timed out. Please try again.",
                retryable=True,
            )
        except ApplicationError as exc:
            error_code = exc.code
            yield usage_error_event(exc)
        except Exception as exc:
            error_code, message, retryable = _map_provider_error(exc)
            yield _error_event(
                code=error_code,
                message=message,
                retryable=retryable,
            )

        logger.info(
            "contextual_lookup_completed scene_kind=%s turn_count=%s duration_ms=%s response_chars=%s error_code=%s",
            request.context.scene.kind,
            turn_count,
            _elapsed_ms(started),
            response_chars,
            error_code or "none",
        )
        yield {"type": "done"}


def _extract_stream_content(chunk: Any) -> str:
    choices = getattr(chunk, "choices", None)
    if not choices:
        return ""
    delta = getattr(choices[0], "delta", None)
    content = getattr(delta, "content", None) if delta is not None else None
    return str(content) if content else ""


def _map_provider_error(exc: Exception) -> tuple[str, str, bool]:
    type_name = type(exc).__name__.lower()
    if "timeout" in type_name:
        return (
            "provider_timeout",
            "AI follow-up timed out. Please try again.",
            True,
        )
    if isinstance(exc, RuntimeError) and any(
        marker in str(exc).lower()
        for marker in ("not configured", "api key missing", "client is not configured")
    ):
        # Provider configuration exceptions originate in the shared LLM service.
        # Do not expose their raw text to clients or logs.
        return (
            "provider_unavailable",
            "AI follow-up is unavailable in this runtime.",
            False,
        )
    return (
        "upstream_error",
        "AI follow-up failed. Please try again.",
        True,
    )


def _error_event(*, code: str, message: str, retryable: bool) -> dict[str, Any]:
    return {
        "type": "error",
        "code": code,
        "message": message,
        "params": {},
        "retryable": retryable,
        "request_id": get_request_id(),
    }


def _elapsed_ms(started: float) -> int:
    return max(0, round((time.perf_counter() - started) * 1000))


contextual_lookup_service = ContextualLookupService()
