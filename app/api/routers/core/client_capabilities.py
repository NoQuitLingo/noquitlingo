"""Single private discovery read for an account or Desktop Local-Only profile."""

from fastapi import APIRouter, Depends, Header, Request, Response
from fastapi.concurrency import run_in_threadpool

from app.api.deps.auth import AuthenticatedPrincipal, get_current_user
from app.api.routers.voice_interfaces.realtime_caption import (
    get_realtime_caption_profile_resolver,
)
from app.api.routers.voice_interfaces.speech_synthesis import (
    get_speech_synthesis_service,
)
from app.api.security.auth_deps import LOCAL_PROFILE_ID_HEADER, get_current_user_id
from app.models.core.client_capabilities_schemas import ClientCapabilitiesResponse
from app.services.core.client_capabilities import AccessScope, client_capabilities
from app.services.core.observability import ApplicationError
from app.services.voice.realtime_caption.configured import (
    ConfiguredRealtimeCaptionProfileResolver,
)
from app.services.voice.speech_synthesis.service import SpeechSynthesisService

router = APIRouter(prefix="/api/client-capabilities", tags=["client-capabilities"])


@router.get("", response_model=ClientCapabilitiesResponse)
async def get_client_capabilities(
    request: Request,
    response: Response,
    principal: AuthenticatedPrincipal | None = Depends(get_current_user),
    local_profile_id: str | None = Header(None, alias=LOCAL_PROFILE_ID_HEADER),
    speech: SpeechSynthesisService = Depends(get_speech_synthesis_service),
    captions: ConfiguredRealtimeCaptionProfileResolver = Depends(
        get_realtime_caption_profile_resolver
    ),
) -> ClientCapabilitiesResponse:
    response.headers["Cache-Control"] = "private, no-store"
    try:
        user_id = await get_current_user_id(principal, local_profile_id)
        access: AccessScope = "account" if principal is not None else "local"
    except ApplicationError as error:
        # A real account can still send feedback from the verification screen.
        if principal is None or error.code != "auth.email.verification.required":
            raise
        user_id = str(principal.user_id)
        access = "verification_only"

    # Local executable lookups must not stall unrelated requests, including /me.
    return await run_in_threadpool(
        client_capabilities,
        user_id,
        access=access,
        fixture=bool(getattr(request.app.state, "assistant_fixture", False)),
        speech=speech,
        captions=captions,
    )
