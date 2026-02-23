from fastapi import APIRouter

from app.api.routers.auth import router as auth_router
from app.api.routers.voice import router as voice_router
from app.api.routers.dictionary import router as dictionary_router
from app.api.routers.content import router as content_router
from app.api.routers.content_player import router as content_player_router
from app.api.routers.stats import router as stats_router
from app.api.routers.voice_lab import router as voice_lab_router
from app.api.routers.deepgram import router as deepgram_router
from app.api.routers.aui_debug import router as aui_debug_router
from app.api.routers.aui_input import router as aui_input_router
from app.api.routers.aui_websocket import router as aui_websocket_router
from app.api.routers.context_router import router as context_router_router
from app.api.routers.tts import router as tts_router
from app.api.routers.negotiation import router as negotiation_router
from app.api.routers.books import router as books_router
from app.api.routers.inspect import router as inspect_router
from app.api.routers.reading import router as reading_router
from app.api.routers.proficiency import router as proficiency_router
from app.api.routers.sentence_study import router as sentence_study_router
from app.api.routers.voice_session import router as voice_session_router
from app.api.routers.review import router as review_router
from app.api.routers.verify import router as verify_router
from app.api.routers.images import router as images_router
from app.api.routers.podcast import router as podcast_router
from app.api.routers.vocabulary import router as vocabulary_router
from app.api.routers.audiobook import router as audiobook_router
from app.api.routers.transcription import router as transcription_router
from app.api.routers.study_basket import router as study_basket_router

api_router = APIRouter()

api_router.include_router(auth_router)
api_router.include_router(voice_router)
api_router.include_router(dictionary_router)
api_router.include_router(content_router)
api_router.include_router(content_player_router)
api_router.include_router(stats_router)
api_router.include_router(voice_lab_router)
api_router.include_router(deepgram_router, tags=["websocket"])
api_router.include_router(aui_debug_router)
api_router.include_router(aui_input_router, prefix="/api/aui", tags=["AUI Input"])
api_router.include_router(aui_websocket_router, tags=["AUI WebSocket"])
api_router.include_router(context_router_router)
api_router.include_router(tts_router)
api_router.include_router(negotiation_router)
api_router.include_router(books_router, prefix="/api")
api_router.include_router(inspect_router)
api_router.include_router(reading_router)
api_router.include_router(proficiency_router)
api_router.include_router(sentence_study_router)
api_router.include_router(voice_session_router)
api_router.include_router(review_router)
api_router.include_router(verify_router)
api_router.include_router(images_router)
api_router.include_router(podcast_router)
api_router.include_router(vocabulary_router)
api_router.include_router(audiobook_router)
api_router.include_router(transcription_router)
api_router.include_router(study_basket_router)
