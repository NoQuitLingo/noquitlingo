"""Deprecated API for the legacy Web /voice practice flow."""

import logging
from fastapi import APIRouter, HTTPException, Depends
from typing import List, Optional
from pydantic import BaseModel
from app.models.ai_tools.voice_practice_schemas import (
    VoicePracticeRequest,
    VoicePracticeResponse,
    ContextRequest,
    ContextResponse,
)
from app.services.ai_tools.voice_practice_service import voice_practice_service
from app.services.content.core.content_feeder import content_feeder, FeedContent
from app.services.learning.proficiency_service import proficiency_service
from app.core.utils import validate_input
from app.api.deps.auth import get_current_user_id

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/voice-practice", tags=["voice-practice"])


class WordProficiencyResponse(BaseModel):
    word: str
    exposure_count: int
    huh_count: int
    difficulty_score: float
    status: str


@router.post("/interact", response_model=VoicePracticeResponse, deprecated=True)
async def interact(
    request: VoicePracticeRequest, user_id: str = Depends(get_current_user_id)
):
    """
    Handle user interaction in the recursive voice practice loop.
    User sends intention (CONTINUE / HUH), and Server returns the next step and audio.
    """
    _ = user_id
    try:
        response = await voice_practice_service.handle_request(request)
        return response
    except HTTPException:
        raise
    except Exception:
        # In production log this
        logger.exception("VoicePractice Error")
        raise HTTPException(status_code=500, detail="Internal Server Error")


@router.get("/next-content", response_model=FeedContent, deprecated=True)
async def get_next_content(
    word: Optional[str] = None,
    book: Optional[str] = None,
    book_start: Optional[int] = None,
    book_end: Optional[int] = None,
    exclude: Optional[str] = None,
    rss_url: Optional[str] = None,
    epub_file: Optional[str] = None,
    article_idx: Optional[int] = None,
    sentence_idx: Optional[int] = None,
    user_id: str = Depends(get_current_user_id),
):
    """
    Get the next piece of content from the content feeder.

    Args:
        word: Optional specific word to look up.
        book: Optional book code (e.g. 'cet4', 'coca') to select words from.
        book_start: Optional min sequence number (inclusive)
        book_end: Optional max sequence number (inclusive)
        exclude: Optional word to exclude (for SKIP functionality)
        rss_url: Optional RSS feed URL (for Reading Mode)
        epub_file: Optional EPUB filename (for EPUB Mode)
        article_idx: Optional article index for sequential reading
        sentence_idx: Optional sentence index within article

    Returns:
        FeedContent with a real dictionary example.
    """
    _ = user_id
    try:
        content = await content_feeder.get_next_content(
            word,
            source_book=book,
            min_sequence=book_start,
            max_sequence=book_end,
            exclude_word=exclude,
            rss_url=rss_url,
            epub_file=epub_file,
            article_idx=article_idx,
            sentence_idx=sentence_idx,
        )
        if content:
            return content
        raise HTTPException(status_code=404, detail="No content available")
    except HTTPException:
        raise
    except Exception:
        logger.exception("ContentFeeder Error")
        raise HTTPException(status_code=500, detail="Internal Server Error")


@router.get(
    "/difficult-words",
    response_model=List[WordProficiencyResponse],
    deprecated=True,
)
async def get_difficult_words(
    limit: int = 20, user_id: str = Depends(get_current_user_id)
):
    """
    Get the user's most difficult words (highest HUH? rate).

    Returns:
        List of words sorted by difficulty score.
    """
    _ = user_id
    try:
        words = await proficiency_service.get_difficult_words(limit=limit)
        return [
            WordProficiencyResponse(
                word=w.word,
                exposure_count=w.exposure_count,
                huh_count=w.huh_count,
                difficulty_score=w.difficulty_score,
                status=w.status,
            )
            for w in words
        ]
    except HTTPException:
        raise
    except Exception:
        logger.exception("Proficiency Error")
        raise HTTPException(status_code=500, detail="Internal Server Error")


@router.get("/word-examples", deprecated=True)
async def get_word_examples(word: str, user_id: str = Depends(get_current_user_id)):
    """
    Get ALL examples for a word, grouped by sense.

    Args:
        word: The word to look up.

    Returns:
        WordExampleSet with all senses and examples.
    """
    _ = user_id
    validate_input(word, "Word", max_length=100)

    try:
        result = await content_feeder.get_all_examples(word)
        if result:
            return result
        raise HTTPException(status_code=404, detail=f"No examples found for '{word}'")
    except HTTPException:
        raise
    except Exception:
        logger.exception("WordExamples Error")
        raise HTTPException(status_code=500, detail="Internal Server Error")


@router.post("/context", response_model=ContextResponse, deprecated=True)
async def generate_context(
    request: ContextRequest, user_id: str = Depends(get_current_user_id)
):
    """
    Generate a micro-scenario for a given word/example.
    """
    _ = user_id
    from app.models.ai_tools.voice_practice_schemas import ContextResponse

    try:
        scenario = await voice_practice_service.generate_micro_scenario(
            word=request.word,
            definition=request.definition,
            target_sentence=request.target_sentence,
        )
        return ContextResponse(scenario=scenario)
    except HTTPException:
        raise
    except Exception:
        logger.exception("Context Generation Error")
        raise HTTPException(status_code=500, detail="Internal Server Error")
