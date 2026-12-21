from fastapi import APIRouter

from .auth import router as auth_router
from .extension_auth import router as extension_auth_router
from .social_login import router as social_login_router
from .desktop_local import router as desktop_local_router
from .preferences import router as preferences_router
from .ai_consent import router as ai_consent_router
from .client_capabilities import router as client_capabilities_router
from .updates import router as updates_router
from .readiness import router as readiness_router
from .deployment import router as deployment_router
from .operations import router as operations_router
from .preview_diagnostics import router as preview_diagnostics_router
from .feedback import router as feedback_router
from .stats import router as stats_router
from .verify import router as verify_router
from .usage import router as usage_router

router = APIRouter()
router.include_router(auth_router)
router.include_router(social_login_router)
router.include_router(extension_auth_router)
router.include_router(desktop_local_router)
router.include_router(preferences_router)
router.include_router(ai_consent_router)
router.include_router(client_capabilities_router)
router.include_router(updates_router)
router.include_router(readiness_router)
router.include_router(deployment_router)
router.include_router(operations_router)
router.include_router(preview_diagnostics_router)
router.include_router(feedback_router)
router.include_router(stats_router)
router.include_router(verify_router)
router.include_router(usage_router)

__all__ = ["router"]
