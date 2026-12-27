"""Opt-in, billable provider probe. Synthetic input only; no devices or learner data."""

import argparse
import asyncio
from contextlib import suppress
import json
import logging
import secrets
import sys
import wave
from importlib.metadata import version
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    logging.disable(logging.CRITICAL)

from app.assistant_config import MODEL_PROFILES  # noqa: E402

FRAME_BYTES = 1_280  # 40 ms of 16 kHz mono PCM16
PROMPT = "Call read_context now, then say only the three words from the returned sentence in order."
SPEECH_HELP = (
    "For gemini-live-duplex-1 only, supply a local, non-silent synthetic speech "
    "WAV (16 kHz mono PCM16, up to 15 seconds and 512 KiB). Never use learner audio. "
    f'Synthesize this request: "{PROMPT.replace("read_context", "read context")}"'
)


def read_speech(path: Path) -> bytes:
    if not path.is_file() or path.stat().st_size > 512 * 1024:
        raise ValueError
    with wave.open(str(path), "rb") as source:
        frames = source.getnframes()
        if (
            source.getcomptype() != "NONE"
            or source.getnchannels() != 1
            or source.getsampwidth() != 2
            or source.getframerate() != 16_000
            or not 0 < frames <= 15 * 16_000
        ):
            raise ValueError
        pcm = source.readframes(frames + 1)
    if len(pcm) != frames * 2 or not any(pcm):
        raise ValueError
    return pcm


def contains_phrase(spoken: str, phrase: str) -> bool:
    words = " ".join("".join(c if c.isalpha() else " " for c in spoken.lower()).split())
    return f" {phrase} " in f" {words} "


async def run(*, model_id, resume=False, pcm=None):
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
    profile = PROFILES[model_id]
    duplex = profile.conversation_mode == "full_duplex"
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
        receipt["duration_ms"] = None
        if provider == "openai_live":
            receipt["finalized"] = False
    else:
        receipt.update(turn_complete=False, usage=None)
    if provider == "gemini" and duplex:
        receipt["api"] = (
            "v1beta/interactions/live"  # Direct WebSocket, not google-genai.
        )
    elif provider == "gemini":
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
                    # Only assistant speech, not input captions or delegate text.
                    receipt["echo"] = contains_phrase(spoken, phrase)
            if duplex and receipt["echo"] and receipt["audio_bytes"]:
                return  # Continuous speech has no response or speech terminal.
        raise ConnectionError("provider_stream_ended")

    try:
        async with asyncio.timeout(95 if resume else 50):
            if models is None:
                raise ValueError("provider_unavailable")
            if not profile.supports_text and (not pcm or resume):
                raise ValueError("voice_only")
            tool = "set_speed" if profile.supports_text else "read_context"
            session = await open_live_session(
                provider, "synthetic", {tool: CATALOG[tool]}, models=models
            )
            if profile.supports_text:
                await session.replace_tools(
                    1, {"read_context": CATALOG["read_context"]}
                )
                await session.append_context(snapshot)
            reader = asyncio.create_task(listen())
            if profile.supports_text:
                await session.send_text(PROMPT)
            else:
                # A continuous microphone sends 40 ms packets, then silence. No
                # text context turn, input commit or response terminal on Duplex.
                offset = 0
                while not reader.done():
                    frame = pcm[offset : offset + FRAME_BYTES]
                    await session.send_audio(frame.ljust(FRAME_BYTES, b"\0"))
                    offset += FRAME_BYTES
                    await asyncio.sleep(0.04)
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
                    usage = await session.close()
                receipt["closed"] = True
                if provider == "openai_live":
                    receipt["finalized"] = session.finalized
                    for key in (
                        "duration_ms",
                        "backend_input_tokens",
                        "backend_output_tokens",
                    ):
                        if key in session.usage:
                            receipt[key] = session.usage[key]
                elif duplex:
                    receipt["duration_ms"] = (usage or {}).get("duration_ms")
            except Exception as exc:
                receipt["close_error_type"] = type(exc).__name__
    print(json.dumps(receipt))
    confirmed = (
        receipt["duration_ms"] is not None and receipt.get("finalized", True)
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


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    p.add_argument(
        "--send-synthetic",
        action="store_true",
        required=True,
        help="Authorize a billable provider probe using synthetic input.",
    )
    p.add_argument("--model", choices=list(MODEL_PROFILES), required=True)
    p.add_argument(
        "--resume",
        action="store_true",
        help="Gemini 4 Live only: rotate at an idle checkpoint and verify the same synthetic conversation.",
    )
    p.add_argument(
        "--synthetic-speech-wav", type=Path, metavar="PATH", help=SPEECH_HELP
    )
    args = p.parse_args(argv)
    if args.resume and args.model != "gemini-4-live":
        p.error("--resume requires gemini-4-live's idle checkpoint")
    pcm = None
    if args.model == "gemini-live-duplex-1":
        if args.synthetic_speech_wav is None:
            p.error(f"--synthetic-speech-wav PATH is required. {SPEECH_HELP}")
        try:
            pcm = read_speech(args.synthetic_speech_wav)
        except (OSError, EOFError, ValueError, RuntimeError, wave.Error):
            p.error(f"Invalid --synthetic-speech-wav. {SPEECH_HELP}")
    elif args.synthetic_speech_wav is not None:
        p.error("--synthetic-speech-wav requires gemini-live-duplex-1")
    success = asyncio.run(run(model_id=args.model, resume=args.resume, pcm=pcm))
    return 0 if success else 1


if __name__ == "__main__":
    raise SystemExit(main())
