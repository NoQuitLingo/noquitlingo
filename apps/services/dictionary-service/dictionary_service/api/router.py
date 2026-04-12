from fastapi import APIRouter

from .routers.dictionary import router as dictionary_router


api_router = APIRouter()
api_router.include_router(dictionary_router)
