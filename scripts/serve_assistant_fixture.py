"""Loopback-only Assistant Lab with a selectable live connection and a separate scripted demo.

    uv run python scripts/serve_assistant_fixture.py --port 18082

All lab sockets authenticate normally. Scripted demos use synthetic data; the live Lab uses the learner's records. Only the live
socket accepts microphone PCM. Camera input requires the separate local development
gate and a provider-specific sharing grant. The scripted receiver never contacts a provider.
"""

import argparse
import asyncio
from datetime import date, datetime, timedelta
from pathlib import Path
import os
import re
import sys
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
if __name__ == "__main__":
    # Expose lab sockets here, never the product V2 socket/query.
    os.environ["LIVE_ASSISTANT_DEV_ENABLED"] = "false"  # before importing app settings
from app.models import assistant as m
from app.services.assistant.provider import Cancelled, Requested
from app.services.voice.realtime_conversation.models import (
    ConversationAudioChunk,
    ConversationResponseTerminal,
    ConversationTranscriptDelta,
)


async def lab_server_tool(action, _user):
    """Synthetic records for the scripted and typed demos, not the live Lab."""
    if isinstance(action, m.FindHighlight):
        target = m.Passage(
            kind="passage",
            source_id="epub:lab:harbor",
            revision="lab-v1",
            sentence_index=1,
            quote="The harbor lights shimmered on the water.",
        )
        entries = (
            [m.Evidence(term="harbor", provenance="saved_review", target=target)]
            if action.query.strip().lower() in target.quote.lower()
            else []
        )
        data = m.SearchResult(name=action.name, coverage="complete", entries=entries)
    elif isinstance(action, m.StudyTime):
        try:
            today = datetime.now(ZoneInfo(action.timezone)).date()
            start, end = (
                date.fromisoformat(action.start_date),
                date.fromisoformat(action.end_date),
            )
            if not start <= end <= today or (end - start).days > 30:
                raise ValueError
        except (ValueError, ZoneInfoNotFoundError):
            return m.Failure(status="failed", code="invalid_arguments")
        target = m.Statistics(
            kind="statistics",
            start_date=action.start_date,
            end_date=action.end_date,
            timezone=action.timezone,
        )
        data = m.RecordedTime(
            name=action.name,
            target=target,
            recorded_seconds=180 * ((end - start).days + 1),
            coverage="recorded_activity_only",
        )
    else:
        return m.Failure(status="unsupported", code="not_available")
    return m.Success(status="succeeded", data=data)


class FixtureSession:
    def __init__(self):
        self.out = asyncio.Queue()
        self.camera_frames = self.camera_bytes = 0
        self.snapshot = None
        self.segment = None
        self.mode = None
        self.last_request = None

    @classmethod
    async def open(cls, user, tools):
        return cls()

    def call(self, name, **args):
        self.last_request = Requested(uuid4().hex, name, args)
        self.out.put_nowait(self.last_request)

    def finish(self, text):
        self.out.put_nowait(ConversationTranscriptDelta("assistant", text))
        self.out.put_nowait(ConversationResponseTerminal("completed"))

    async def send_text(self, text):
        text = text.strip().lower()
        if "replay" in text or ("explain" in text and "sentence" in text):
            self.mode = "replay"
            self.call("read_context")
        elif "highlight" in text:
            self.mode = "open"
            before, _, after = text.partition("highlight")
            query = re.sub(
                r"^(?:find |open |show )?(?:my |the |a )?", "", before
            ).strip()
            topic = re.match(r"\s+(?:about|for|on)\s+([\w-]+)", after)
            self.call("find_highlight", query=topic[1] if topic else query)
        elif "seek" in text or "speed" in text:
            value = re.search(r"\d+(?:\.\d+)?", text)
            if not value or not self.snapshot or not self.snapshot.player:
                self.finish(
                    "Try “seek to 20 seconds” or “set speed to 0.8” in the listening scene."
                )
                return
            self.mode = "adjust"
            source = self.snapshot.player.source_id
            if "seek" in text:
                self.call("seek", source_id=source, position_sec=float(value.group()))
            else:
                self.call("set_speed", source_id=source, speed=float(value.group()))
        elif "statistic" in text or "study time" in text:
            self.mode = "stats"
            zone = self.snapshot.timezone if self.snapshot else "UTC"
            today = datetime.now(ZoneInfo(zone)).date()
            self.call(
                "recorded_study_time",
                timezone=zone,
                start_date=(today - timedelta(days=today.weekday())).isoformat(),
                end_date=today.isoformat(),
            )
        elif text == "camera status":
            self.finish(
                f"Scripted receiver: {self.camera_frames} JPEG frames, {self.camera_bytes} bytes."
            )
        elif text == "probe speech":
            # Long enough to observe the native output queue and clear it mid-playback.
            for _ in range(20):
                self.out.put_nowait(ConversationAudioChunk(bytes(9600)))
            self.finish("Synthetic output queued.")
        elif text == "probe delay":
            self.mode = "probe"
            self.call("read_context")
            self.out.put_nowait(ConversationAudioChunk(bytes(960)))
        elif text == "probe duplicate" and self.last_request:
            self.out.put_nowait(self.last_request)
        elif text == "probe cancel" and self.last_request:
            self.out.put_nowait(Cancelled((self.last_request.id,)))
        elif text == "probe deny":
            self.mode = "probe"
            self.call("not_in_catalog")
        else:
            self.finish(
                "Hello! I can replay the station clock sentence, find a highlight, or show study time. Choose Gemini for open-ended chat."
            )

    async def submit(self, request, result):
        if not isinstance(result, m.Success):
            self.finish(f"Not confirmed: {result.status}.")
            return
        data = result.data
        if self.mode == "probe":
            self.finish(f"Probe receipt: {request.id}.")
        elif isinstance(data, m.ContextWindow):
            p = data.snapshot.player
            if not p or not p.segment:
                self.finish(data.snapshot.sentence or "No visible current segment.")
                return
            self.segment = p.segment
            self.call(
                "set_speed",
                source_id=p.source_id,
                speed=max(0.5, round(p.speed - 0.2, 2)),
            )
        elif isinstance(data, m.AppliedSpeed) and self.mode == "replay":
            self.call("repeat_segment", segment=self.segment.model_dump())
        elif isinstance(data, (m.AppliedSpeed, m.AppliedSeek)):
            self.finish("Updated the simulated player.")
        elif isinstance(data, m.PlayedSegment):
            self.finish(
                f"Confirmed replay of {data.segment.text} at {data.applied_speed:g} times speed."
            )
        elif isinstance(data, m.SearchResult):
            if data.entries:
                self.call(
                    "open_destination", target=data.entries[0].target.model_dump()
                )
            else:
                self.finish("No verified highlight.")
        elif isinstance(data, m.RecordedTime):
            self.call("open_destination", target=data.target.model_dump())
        elif isinstance(data, m.Opened):
            self.finish("Confirmed opening the exact " + data.target.kind + ".")

    async def append_context(self, snapshot):
        self.snapshot = snapshot

    async def replace_tools(self, revision, tools):
        pass

    async def send_audio(self, data):
        pass

    async def send_image(self, jpeg):
        self.camera_frames += 1
        self.camera_bytes += len(jpeg)

    async def finish_input(self):
        pass

    async def close(self):
        pass

    async def events(self):
        while True:
            yield await self.out.get()


if __name__ == "__main__":
    import logging
    import uvicorn

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True, type=int)
    args = parser.parse_args()
    logging.disable(logging.CRITICAL)
    from app.config import settings

    if settings.USAGE_ENFORCEMENT != "self_hosted":
        parser.error("Assistant Lab requires self-hosted mode.")

    from app.api.routers.voice_interfaces import live_assistant
    from app.main import app
    from app.api.deps.auth import get_current_user_id
    from fastapi import APIRouter, Depends, Request
    from app.services.assistant.queries import bind_learning_queries

    checks = APIRouter()
    checks.add_api_route(
        "/_fixture/assistant/v2/providers",
        live_assistant.providers,
        methods=["GET"],
        include_in_schema=False,
    )

    checks.add_api_route(
        "/_fixture/assistant/v2/renew",
        live_assistant.renew_lab_access,
        methods=["POST"],
        include_in_schema=False,
    )

    @checks.post("/_fixture/assistant/v2/query", response_model=m.Success | m.Failure)
    async def local_query(
        action: m.ServerAction,
        request: Request,
        user: str = Depends(get_current_user_id),
    ):
        headers = {
            k: request.headers[k]
            for k in ("authorization", "cookie")
            if k in request.headers
        }
        return await bind_learning_queries(app, headers)(action, user)

    app.router.routes[0:0] = checks.routes

    from starlette.responses import JSONResponse
    from starlette.routing import Route, WebSocketRoute

    async def fixture_identity(_request):
        return JSONResponse({"provider": "scripted"})

    # The product app has a catch-all Web mount. Keep this loopback fixture
    # marker ahead of it to identify the scripted receiver (not the live route).
    app.router.routes.insert(0, Route("/_fixture/assistant-provider", fixture_identity))

    # The route owns the mode; only the live socket accepts all configured providers.
    async def scripted_lab(ws):
        await live_assistant.serve_socket(
            ws,
            provider_factory=FixtureSession.open,
            scope="lab-scripted",
            camera_enabled=settings.LIVE_ASSISTANT_CAMERA_DEV_ENABLED,
            server_executor=lab_server_tool,
            audio_enabled=False,
        )

    async def gemini_chat(ws):
        # Text-only Gemini with synthetic server data is isolated from the live route.
        await live_assistant.serve_socket(
            ws,
            scope="lab-chat",
            camera_enabled=False,
            server_executor=lab_server_tool,
            audio_enabled=False,
        )

    async def live(ws):
        await live_assistant.serve_socket(
            ws,
            scope="lab-live",
            camera_enabled=settings.LIVE_ASSISTANT_CAMERA_DEV_ENABLED,
            audio_enabled=True,
        )

    app.router.routes.insert(0, WebSocketRoute("/_fixture/assistant/v2/live", live))
    app.router.routes.insert(
        0, WebSocketRoute("/_fixture/assistant/v2/ws", scripted_lab)
    )
    app.router.routes.insert(
        0, WebSocketRoute("/_fixture/assistant/v2/chat", gemini_chat)
    )
    uvicorn.run(
        app, host="127.0.0.1", port=args.port, access_log=False, log_level="critical"
    )
