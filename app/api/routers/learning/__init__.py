from fastapi import APIRouter

from .dictionary import router as dictionary_router
from .analytics import router as analytics_router
from .content_review import router as content_review_router
from .contextual_lookup import router as contextual_lookup_router
from .practice import router as practice_router
from .highlight_state import router as highlight_state_router
from .lexical_mastery import router as lexical_mastery_router
from .local_learning import router as local_learning_router
from .review import router as review_router
from .review_workspace import router as review_workspace_router
from .reading_context import router as reading_context_router
from .reading_review import router as reading_review_router
from .podcast_review import router as podcast_review_router
from .sentence_study import router as sentence_study_router
from .study_basket import router as study_basket_router
from .wordbooks import router as wordbooks_router
from .vocabulary import router as vocabulary_router

router = APIRouter()
router.include_router(analytics_router)
router.include_router(content_review_router)
router.include_router(contextual_lookup_router)
router.include_router(dictionary_router)
router.include_router(practice_router)
router.include_router(highlight_state_router)
router.include_router(lexical_mastery_router)
router.include_router(local_learning_router)
router.include_router(sentence_study_router)
router.include_router(review_router)
router.include_router(review_workspace_router)
router.include_router(reading_context_router)
router.include_router(reading_review_router)
router.include_router(podcast_review_router)
router.include_router(vocabulary_router)
router.include_router(study_basket_router)
router.include_router(wordbooks_router)

__all__ = ["router"]
