from fastapi import Depends

from app.api.deps.auth import get_current_user_id
from app.core.db import AsyncSessionFactory, get_async_session_factory
from app.models.core.ai_consent_schemas import AiConsentFeature
from app.services.core.ai_consent import bind_consent, capture_consent
from app.services.core.observability import ApplicationError


def ai_consent_scope(feature: AiConsentFeature, *, allow_cached: bool = False):
    """Bind the initiating grant, or explicitly admit only cache reads."""

    async def dependency(
        user_id: str = Depends(get_current_user_id),
        session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    ):
        try:
            consent = await capture_consent(feature, user_id, session_factory)
        except ApplicationError as exc:
            if not allow_cached or exc.code not in {
                "ai.consent.required",
                "ai.consent.unavailable",
            }:
                raise
            yield False
            return
        with bind_consent(consent):
            yield True

    return Depends(dependency, scope="request")
