"""Opt-in provider-only integration probe. Synthetic text only, no device or learner data."""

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


async def run(*, provider, resume=False):
    from app.models import assistant as m
    from app.services.assistant.catalog import CATALOG
    from app.services.assistant.configured import available_models, open_live_session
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
    receipt = {
        "provider": provider,
        "model": available_models().get(provider),
        "calls": 0,
        "audio_bytes": 0,
        "usage": None,
        "echo": False,
        "turn_complete": False,
        "closed": False,
    }
    if provider == "gemini":
        receipt.update(sdk=version("google-genai"), api="v1beta", thinking="omitted")
    session = reader = None
    completed = asyncio.Queue()

    async def listen():
        spoken = ""
        async for event in session.events():
            if isinstance(event, Requested):
                if not event.id or event.name != "read_context" or event.arguments:
                    raise ValueError("call_mismatch")
                receipt["calls"] += 1
                await asyncio.sleep(0.2)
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
            elif isinstance(event, ConversationAudioChunk):
                receipt["audio_bytes"] += len(event.pcm16_24khz_mono)
            elif (
                isinstance(event, ConversationTranscriptDelta)
                and event.role == "assistant"
            ):
                spoken += event.text
            elif isinstance(event, ConversationUsage):
                receipt["usage"] = (receipt["usage"] or 0) + 1
            elif isinstance(event, ConversationResponseTerminal):
                words = " ".join(
                    "".join(c if c.isalpha() else " " for c in spoken.lower()).split()
                )
                completed.put_nowait((event.status == "completed", phrase in words))
                spoken = ""

    try:
        async with asyncio.timeout(95 if resume else 50):
            session = await open_live_session(
                provider, "synthetic", {"set_speed": CATALOG["set_speed"]}
            )
            await session.replace_tools(1, {"read_context": CATALOG["read_context"]})
            await session.append_context(snapshot)
            reader = asyncio.create_task(listen())
            await session.send_text(
                "Call read_context now, then say only the three words from the returned sentence in order."
            )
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
            await session.close()
            receipt["closed"] = True
    print(json.dumps(receipt))
    return bool(
        receipt["calls"] == 1
        and receipt["echo"]
        and receipt["turn_complete"]
        and receipt["usage"]
        and receipt["closed"]
        and receipt["audio_bytes"]
        and (not resume or receipt.get("restored_memory"))
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--send-synthetic", action="store_true", required=True)
    p.add_argument("--provider", choices=["gemini", "openai"], required=True)
    p.add_argument(
        "--resume",
        action="store_true",
        help="Rotate at a provider-acknowledged idle checkpoint and verify the same synthetic conversation.",
    )
    args = p.parse_args()
    if args.resume and args.provider != "gemini":
        p.error("--resume requires Gemini's idle checkpoint")
    raise SystemExit(
        0 if asyncio.run(run(provider=args.provider, resume=args.resume)) else 1
    )
