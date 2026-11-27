from fastapi import APIRouter, Depends, Response

from app.api.deps.auth import get_current_user_id
from app.config import settings
from app.models.core.client_policy_schemas import (
    BetaPolicy,
    ClientPolicyResponse,
    PodcastAudioPolicy,
    PodcastRssPolicy,
)


router = APIRouter(prefix="/api/client-policy", tags=["client-policy"])


@router.get(
    "",
    response_model=ClientPolicyResponse,
    dependencies=[Depends(get_current_user_id)],
)
async def get_client_policy(response: Response) -> ClientPolicyResponse:
    response.headers["Cache-Control"] = "private, no-store"
    return ClientPolicyResponse(
        podcast_audio=PodcastAudioPolicy(
            relay_allowed=settings.PODCAST_AUDIO_RELAY_ALLOWED
        ),
        podcast_rss=PodcastRssPolicy(fetch_mode="server"),
        beta=BetaPolicy(opt_in_available=settings.BETA_OPT_IN_AVAILABLE),
    )
