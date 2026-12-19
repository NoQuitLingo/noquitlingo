"""Opt-in, billable provider probe. Synthetic input only; no devices or learner data."""

import argparse
import asyncio
from contextlib import suppress
import json
import logging
import secrets
import sys
from importlib.metadata import version
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
logging.disable(logging.CRITICAL)

from app.assistant_config import MODEL_PROFILES  # noqa: E402


def contains_phrase(spoken: str, phrase: str) -> bool:
    words = " ".join("".join(c if c.isalpha() else " " for c in spoken.lower()).split())
    return f" {phrase} " in f" {words} "


async def run(*, model_id, resume=False):
    from app.models import assistant as m
    from app.services.assistant.catalog import CATALOG
    from app.services.assistant.configured import (
        PROFILES,
        available_models,
        open_live_session,
    )
    from app.services.assistant.provider import Requested
    from app.services.voice.realtime_conversation.models import (
        ConversationAudioChunk,
        ConversationResponseTerminal,
        ConversationTranscriptDelta,
        ConversationUsage,
    )

    snapshot = m.Snapshot(
        revision=1,
        observed_ms=1,
        scene="reading",
        sentence=None,
        selection=None,
        player=None,
        source_id="synthetic",
        timezone="UTC",
        actions=["read_context"],
    )
    phrase = " ".join(
        secrets.SystemRandom().sample(
            ["velvet", "marble", "sunset", "garden", "pebble", "willow"], 3
        )
    )
    provider = MODEL_PROFILES[model_id].provider
    duplex = PROFILES[provider].conversation_mode == "full_duplex"
    models = available_models("synthetic").get(model_id)
    receipt = {
        "provider": provider,
        "model": models.voice if models else None,
        "backend_model": models.backend if models else None,
        "calls": 0,
        "audio_bytes": 0,
        "echo": False,
        "closed": False,
    }
    if duplex:
        receipt.update(finalized=False, duration_ms=None)
    else:
        receipt.update(turn_complete=False, usage=None)
    if provider == "gemini":
        receipt.update(sdk=version("google-genai"), api="v1beta", thinking="omitted")
    session = reader = None
    completed = asyncio.Queue()

    async def listen():
        spoken = ""
        async for event in session.events():
            if isinstance(event, Requested):
                receipt["calls"] += 1
                if (
                    receipt["calls"] != 1
                    or not event.id
                    or event.name != "read_context"
                    or event.arguments != {}
                ):
                    raise ValueError("call_mismatch")
                await session.submit(
                    event,
                    m.Success(
                        status="succeeded",
                        data=m.ContextWindow(
                            name="read_context",
                            snapshot=snapshot.model_copy(update={"sentence": phrase}),
                            segments=[],
                        ),
                    ),
                )
            elif isinstance(event, ConversationUsage) and not duplex:
                receipt["usage"] = (receipt["usage"] or 0) + 1
            elif isinstance(event, ConversationResponseTerminal) and not duplex:
                completed.put_nowait(
                    (event.status == "completed", contains_phrase(spoken, phrase))
                )
                spoken = ""
            elif not receipt["calls"]:
                # Neither a spoken preamble nor continuous PCM proves tool use.
                continue
            elif isinstance(event, ConversationAudioChunk):
                # A continuous stream can carry nothing but silence.
                if not duplex or any(event.pcm16_24khz_mono):
                    receipt["audio_bytes"] += len(event.pcm16_24khz_mono)
            elif (
                isinstance(event, ConversationTranscriptDelta)
                and event.role == "assistant"
            ):
                spoken += event.text
                if duplex:
                    # Only GPT-Live's spoken captions, not the delegate's text.
                    receipt["echo"] = contains_phrase(spoken, phrase)
            if duplex and receipt["echo"] and receipt["audio_bytes"]:
                return  # Continuous speech has no response or speech terminal.
        raise ConnectionError("provider_stream_ended")

    try:
        async with asyncio.timeout(95 if resume else 50):
            if models is None:
                raise ValueError("provider_unavailable")
            session = await open_live_session(
                provider,
                "synthetic",
                {"set_speed": CATALOG["set_speed"]},
                models=models,
            )
            await session.replace_tools(1, {"read_context": CATALOG["read_context"]})
            await session.append_context(snapshot)
            reader = asyncio.create_task(listen())
            await session.send_text(
                "Call read_context now, then say only the three words from the returned sentence in order."
            )
            if duplex:
                await reader
            else:
                receipt["turn_complete"], receipt["echo"] = await completed.get()
            if resume:
                # Give the provider an ordinary post-tool observation while idle. A
                # handle preceding the tool result is never safe to resume from.
                if not session.idle_checkpoint.is_set():
                    await session.append_context(
                        snapshot.model_copy(update={"revision": 2})
                    )
                try:
                    await asyncio.wait_for(session.idle_checkpoint.wait(), 65)
                except TimeoutError:
                    receipt["checkpoint"] = "no_post_tool_idle_handle"
                    raise
                receipt["checkpoint"] = "provider_acknowledged_idle"
                receipt["resumed"] = await session.renew_if_idle()
                if not receipt["resumed"]:
                    raise ValueError("no_idle_checkpoint")
                await session.send_text(
                    "Without calling any tools, repeat the three words you just said, in the same order."
                )
                done, echoed = await completed.get()
                receipt["restored_memory"] = done and echoed
    except Exception as exc:
        receipt["error_type"] = type(exc).__name__
        if isinstance(getattr(exc, "code", None), int):
            receipt["provider_code"] = exc.code
    finally:
        if reader:
            reader.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await reader
        if session:
            try:
                # Leave a separate budget for session.closed, even on probe timeout.
                async with asyncio.timeout(20):
                    await session.close()
                receipt["closed"] = True
                if duplex:
                    receipt["finalized"] = session.finalized
                    for key in (
                        "duration_ms",
                        "backend_input_tokens",
                        "backend_output_tokens",
                    ):
                        if key in session.usage:
                            receipt[key] = session.usage[key]
            except Exception as exc:
                receipt["close_error_type"] = type(exc).__name__
    print(json.dumps(receipt))
    confirmed = (
        receipt["finalized"] and receipt["duration_ms"] is not None
        if duplex
        else receipt["turn_complete"] and receipt["usage"]
    )
    return bool(
        confirmed
        and "error_type" not in receipt
        and "close_error_type" not in receipt
        and receipt["calls"] == 1
        and receipt["echo"]
        and receipt["closed"]
        and receipt["audio_bytes"]
        and (not resume or receipt.get("restored_memory"))
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    p.add_argument("--send-synthetic", action="store_true", required=True)
    p.add_argument("--model", choices=list(MODEL_PROFILES), required=True)
    p.add_argument(
        "--resume",
        action="store_true",
        help="Rotate at a provider-acknowledged idle checkpoint and verify the same synthetic conversation.",
    )
    args = p.parse_args()
    if args.resume and MODEL_PROFILES[args.model].provider != "gemini":
        p.error("--resume requires Gemini's idle checkpoint")
    raise SystemExit(
        0 if asyncio.run(run(model_id=args.model, resume=args.resume)) else 1
    )
