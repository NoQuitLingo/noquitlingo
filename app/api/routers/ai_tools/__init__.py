from fastapi import APIRouter

from .context_router import router as context_router_router
from .images import router as images_router
from .inspect import router as inspect_router
from .negotiation import router as negotiation_router

router = APIRouter()
router.include_router(negotiation_router)
router.include_router(context_router_router)
router.include_router(inspect_router)
router.include_router(images_router)

__all__ = ["router"]
