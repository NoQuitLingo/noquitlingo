from fastapi import APIRouter

from .context_router import router as context_router_router
from .inspect import router as inspect_router

router = APIRouter()
router.include_router(context_router_router)
router.include_router(inspect_router)

__all__ = ["router"]
