from fastapi import APIRouter, Response, HTTPException, Query, Depends
from pydantic import BaseModel
import asyncio
import os
from pathlib import Path
import mimetypes
from app.services.dictionary.resource_service import dictionary_resource_service
from app.services.core.llm import llm_service
from lumoralingo_dictionary.schemas.collins import CollinsWord
from lumoralingo_dictionary.schemas.ldoce import LDOCEWord
from typing import Literal, Union
from app.api.deps.auth import get_current_user_id
from app.services.dictionary.query_service import dictionary_query_service
import logging

logger = logging.getLogger(__name__)

router = APIRouter()


class DictionaryLookupRequest(BaseModel):
    word: str


class DictionaryContextRequest(BaseModel):
    word: str
    sentence: str


@router.get("/dict-assets/{file_path:path}")
async def get_dict_asset(file_path: str):
    """
    Unified endpoint for dictionary assets (CSS, JS, Images).
    """
    # Security: Prevent path traversal
    base_dir = Path("resources/dictionaries").resolve()
    # If base_dir doesn't exist (e.g. in test envs), we might still want to proceed safely
    # but resolve() usually handles non-existent paths by making them absolute.
    # To be safe, let's assume if it exists we check against it, otherwise we check strict path containment.

    # Note: resolve() on non-existent paths on Linux works fine.

    requested_path = (base_dir / file_path).resolve()

    if not requested_path.is_relative_to(base_dir):
        # Log this security event?
        logger.warning(f"Potential path traversal attempt: {file_path}")
        raise HTTPException(status_code=403, detail="Access denied")

    # 1. Check disk
    if requested_path.exists() and requested_path.is_file():
        media_type, _ = mimetypes.guess_type(requested_path)
        with open(requested_path, "rb") as f:
            content = f.read()
        return Response(
            content=content, media_type=media_type or "application/octet-stream"
        )

    # 2. Check MDD (Fallback)
    filename = os.path.basename(file_path)

    # Try exact match first
    content, media_type = await dictionary_resource_service.get_resource(file_path)
    if content:
        return Response(content=content, media_type=media_type)

    # Try basename match
    if filename != file_path:
        content, media_type = await dictionary_resource_service.get_resource(filename)
        if content:
            return Response(content=content, media_type=media_type)

    raise HTTPException(status_code=404, detail="Asset not found")


@router.get("/dict/resource")
async def get_resource_legacy(path: str):
    content, media_type = await dictionary_resource_service.get_resource(path)
    if not content:
        raise HTTPException(status_code=404, detail="Resource not found")

    return Response(content=content, media_type=media_type)


@router.post("/api/dictionary/lookup")
async def api_dict_lookup(payload: DictionaryLookupRequest):
    async def _lookup_result(source: str):
        try:
            if source == "collins":
                result = await dictionary_query_service.lookup_collins(
                    payload.word, include_raw_html=True
                )
                label = "Collins COBUILD"
            else:
                result = await dictionary_query_service.lookup_ldoce(
                    payload.word, include_raw_html=True
                )
                label = "Longman LDOCE"
        except Exception:
            logger.exception("Dictionary lookup adapter source failed: %s", source)
            return None

        if not getattr(result, "found", False) or not getattr(result, "raw_html", None):
            return None

        return {
            "dictionary": label,
            "entry": payload.word,
            "definition": result.raw_html,
            "source_dir": source,
        }

    collins_result, ldoce_result = await asyncio.gather(
        _lookup_result("collins"),
        _lookup_result("ldoce"),
    )

    results = [
        result for result in (collins_result, ldoce_result) if result is not None
    ]
    if results:
        return {"results": results}
    return {"results": [], "error": "No dictionary entries found."}


@router.post("/api/dictionary/context")
async def api_dict_context(
    payload: DictionaryContextRequest,
    user_id: str = Depends(get_current_user_id),
):
    _ = user_id
    try:
        if not llm_service.async_client:
            return {"explanation": "AI client is not configured (API Key missing)."}

        prompt = f"""
        You are an English tutor. Analyze the following word/phrase in the context of the sentence.

        Word: "{payload.word}"
        Sentence: "{payload.sentence}"

        1. Provide a brief explanation of the meaning in this context (in Chinese, max 2 sentences).
        2. Determine if this word/phrase is suitable for visual illustration (concrete nouns, action verbs, physical descriptions).
           - Suitable: deforestation, sprint, glossy, stumble, volcano
           - Unsuitable: democracy, however, realize, very, abstract concepts, grammar words
        3. If suitable, write a specific English image prompt (max 50 words) to visualize it. If NOT suitable, "image_prompt" should be null.

        Return strictly valid JSON:
        {{
            "explanation": "中文解释...",
            "needs_image": true/false,
            "image_prompt": "A detailed illustration of..." (or null)
        }}
        """

        content = await llm_service.create_primary_json_completion(
            model=llm_service.model_name,
            messages=[{"role": "user", "content": prompt}],
            temperature=0.3,
            empty_content_retries=1,
        )

        # Parse JSON
        import json

        try:
            data = json.loads(content)
            return {
                "explanation": data.get("explanation", content),
                "needs_image": data.get("needs_image", False),
                "image_prompt": data.get("image_prompt"),
            }
        except json.JSONDecodeError:
            # Fallback if model returns raw text despite instructions
            return {"explanation": content, "needs_image": False, "image_prompt": None}
    except Exception:
        logger.exception("AI Error")
        return {"explanation": "An error occurred while generating explanation."}


@router.get("/api/dictionary/collins/{word}", response_model=CollinsWord)
async def get_collins_word(
    word: str,
    include_raw_html: bool = Query(False, description="Include raw HTML for debugging"),
):
    """
    Get structured dictionary data for a word from Collins COBUILD.

    Returns parsed data including:
    - Headword, pronunciations (UK/US IPA), audio URLs
    - Word frequency (1-5)
    - Inflections (forms like simmers, simmered, etc.)
    - Senses with definitions, examples, translations
    - Synonyms, phrasal verbs

    If the word is a cross-reference (e.g., "unequivocally" -> "unequivocal"),
    automatically follows the reference and returns the base word's definition.

    Example: GET /api/dictionary/collins/simmer
    """
    return await dictionary_query_service.lookup_collins(word, include_raw_html)


@router.get("/api/dictionary/ldoce/{word}", response_model=LDOCEWord)
async def get_ldoce_word(
    word: str,
    include_raw_html: bool = Query(False, description="Include raw HTML for debugging"),
):
    """
    Get structured dictionary data for a word from Longman LDOCE.

    Returns parsed data including:
    - Headword, pronunciations (BrE/AmE), audio URLs
    - Multiple entries (verb, noun, etc.)
    - Senses with definitions, examples, translations
    - Collocations, phrasal verbs

    Example: GET /api/dictionary/ldoce/simmer
    """
    return await dictionary_query_service.lookup_ldoce(word, include_raw_html)


@router.get("/api/dictionary/{source}/{word}")
async def get_dictionary_word(
    source: Literal["collins", "ldoce"],
    word: str,
    include_raw_html: bool = Query(False, description="Include raw HTML for debugging"),
) -> Union[CollinsWord, LDOCEWord]:
    """
    Unified dictionary lookup endpoint.

    Args:
        source: Dictionary source - "collins" or "ldoce"
        word: Word to lookup
        include_raw_html: Include raw HTML for debugging

    Returns:
        Structured dictionary data from the specified source.

    Examples:
        GET /api/dictionary/collins/simmer
        GET /api/dictionary/ldoce/simmer
    """
    if source == "collins":
        return await get_collins_word(word, include_raw_html)
    elif source == "ldoce":
        return await get_ldoce_word(word, include_raw_html)
    else:
        # This shouldn't happen due to Literal type validation
        return CollinsWord(word=word, found=False)
