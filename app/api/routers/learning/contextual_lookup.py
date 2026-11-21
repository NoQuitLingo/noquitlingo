from __future__ import annotations

import json

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse

from app.api.deps.ai_consent import ai_consent_scope
from app.api.deps.auth import get_current_user_id
from app.models.learning.contextual_lookup_schemas import ContextualLookupTurnRequest
from app.services.learning.contextual_lookup_service import contextual_lookup_service

router = APIRouter(prefix="/api/contextual-lookup", tags=["contextual-lookup"])


@router.post("/follow-up", dependencies=[ai_consent_scope("phrase")])
async def contextual_lookup_follow_up(
    request: ContextualLookupTurnRequest,
    user_id: str = Depends(get_current_user_id),
) -> StreamingResponse:
    _ = user_id

    async def generate():
        async for event in contextual_lookup_service.stream_follow_up(request):
            payload = json.dumps(
                event,
                ensure_ascii=False,
                separators=(",", ":"),
            )
            yield f"data: {payload}\n\n"

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
