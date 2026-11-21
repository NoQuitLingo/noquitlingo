from fastapi import Depends

from app.api.deps.auth import get_current_user_id
from app.core.db import AsyncSessionFactory, get_async_session_factory
from app.models.core.ai_consent_schemas import AiConsentFeature
from app.services.core.ai_consent import bind_consent, capture_consent


def ai_consent_scope(feature: AiConsentFeature):
    """Bind authenticated authority for both the handler and its streaming body."""

    async def dependency(
        user_id: str = Depends(get_current_user_id),
        session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    ):
        consent = await capture_consent(feature, user_id, session_factory)
        with bind_consent(consent):
            yield

    return Depends(dependency, scope="request")
