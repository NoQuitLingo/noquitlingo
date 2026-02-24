from fastapi import APIRouter

from .auth import router as auth_router
from .stats import router as stats_router
from .verify import router as verify_router

router = APIRouter()
router.include_router(auth_router)
router.include_router(stats_router)
router.include_router(verify_router)

__all__ = ["router"]
