from fastapi import APIRouter, Response, HTTPException, Depends, Query
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel
import os
from pathlib import Path
import mimetypes
from app.services.dictionary.resource_service import dictionary_resource_service
from app.services.core.llm import llm_service
from lumoralingo_dictionary.artifacts import (
    DictionarySourceCapabilityError,
    DictionarySourceNotFoundError,
)
from lumoralingo_dictionary.schemas.artifact import (
    DictionaryHtmlLookupResponse,
    DictionaryLookupResponse,
    DictionaryMultiLookupResponse,
    DictionarySourceDetail,
    DictionarySourceListResponse,
    is_valid_source_id,
)
from lumoralingo_dictionary.schemas.collins import CollinsWord
from lumoralingo_dictionary.schemas.ldoce import LDOCEWord
from typing import Any, Literal, Union
from app.api.deps.auth import get_current_user_id
from app.services.dictionary.query_service import dictionary_query_service
from app.services.dictionary.source_registry_service import dictionary_source_service
import logging

logger = logging.getLogger(__name__)

router = APIRouter()


class DictionaryContextRequest(BaseModel):
    word: str
    sentence: str


DICTIONARY_CONTEXT_JSON_TOOL: dict[str, Any] = {
    "name": "return_dictionary_context",
    "description": "Return contextual dictionary explanation and image suitability.",
    "parameters": {
        "type": "object",
        "properties": {
            "explanation": {"type": "string"},
            "needs_image": {"type": "boolean"},
            "image_prompt": {"anyOf": [{"type": "string"}, {"type": "null"}]},
        },
        "required": ["explanation", "needs_image", "image_prompt"],
        "additionalProperties": False,
    },
}

ABSTRACT_IMAGE_PHRASE_MARKERS = (
    "feel judged",
    "feels judged",
    "felt judged",
    "feeling judged",
    "mental shortcut",
    "reaching for that big number",
    "big number",
)
ABSTRACT_IMAGE_SINGLE_WORDS = {
    "abundant",
    "democracy",
    "however",
    "realize",
    "very",
}


def _should_suppress_dictionary_image(word: str, sentence: str) -> bool:
    target = " ".join(str(word or "").lower().split())
    context = " ".join(str(sentence or "").lower().split())
    if not target:
        return True
    if target in ABSTRACT_IMAGE_SINGLE_WORDS:
        return True
    return any(
        marker in target or marker in context
        for marker in ABSTRACT_IMAGE_PHRASE_MARKERS
    )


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
        content = await run_in_threadpool(requested_path.read_bytes)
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
            json_tool=DICTIONARY_CONTEXT_JSON_TOOL,
            empty_content_retries=1,
        )

        # Parse JSON
        import json

        try:
            data = json.loads(content)
            needs_image = bool(data.get("needs_image", False))
            image_prompt = data.get("image_prompt")
            if needs_image and _should_suppress_dictionary_image(
                payload.word, payload.sentence
            ):
                needs_image = False
                image_prompt = None
            return {
                "explanation": data.get("explanation", content),
                "needs_image": needs_image,
                "image_prompt": image_prompt if needs_image else None,
            }
        except json.JSONDecodeError:
            # Fallback if model returns raw text despite instructions
            return {"explanation": content, "needs_image": False, "image_prompt": None}
    except Exception:
        logger.exception("AI Error")
        return {"explanation": "An error occurred while generating explanation."}


@router.get("/api/dictionary/sources", response_model=DictionarySourceListResponse)
async def list_dictionary_sources() -> DictionarySourceListResponse:
    return await dictionary_source_service.list_sources()


@router.get(
    "/api/dictionary/sources/lookup/{word}",
    response_model=DictionaryMultiLookupResponse,
)
async def lookup_dictionary_sources(
    word: str,
    source_id: list[str] | None = Query(default=None),
) -> DictionaryMultiLookupResponse:
    source_ids = _validate_optional_source_ids_or_422(source_id)
    results = await dictionary_query_service.lookup_sources(word, source_ids)
    return DictionaryMultiLookupResponse(
        word=word,
        found=any(result.found for result in results),
        results=results,
    )


@router.get(
    "/api/dictionary/sources/{source_id}",
    response_model=DictionarySourceDetail,
)
async def get_dictionary_source(source_id: str) -> DictionarySourceDetail:
    _validate_source_id_or_422(source_id)
    try:
        return await dictionary_source_service.get_source(source_id)
    except DictionarySourceNotFoundError:
        raise HTTPException(status_code=404, detail="Dictionary source not found")


@router.get(
    "/api/dictionary/sources/{source_id}/lookup/{word}",
    response_model=DictionaryLookupResponse,
)
async def lookup_dictionary_source(
    source_id: str,
    word: str,
) -> DictionaryLookupResponse:
    _validate_source_id_or_422(source_id)
    try:
        return await dictionary_source_service.lookup(source_id, word)
    except DictionarySourceNotFoundError:
        raise HTTPException(status_code=404, detail="Dictionary source not found")


@router.get(
    "/api/dictionary/sources/{source_id}/html/{word}",
    response_model=DictionaryHtmlLookupResponse,
)
async def lookup_dictionary_source_html(
    source_id: str,
    word: str,
) -> DictionaryHtmlLookupResponse:
    _validate_source_id_or_422(source_id)
    try:
        source = await dictionary_source_service.get_source(source_id)
        _ensure_local_html_source(source)
        return await dictionary_source_service.lookup_html(source_id, word)
    except DictionarySourceNotFoundError:
        raise HTTPException(status_code=404, detail="Dictionary source not found")
    except DictionarySourceCapabilityError:
        raise HTTPException(status_code=404, detail="HTML lookup is not available")


@router.get("/api/dictionary/sources/{source_id}/assets/{resource_path:path}")
async def get_dictionary_source_asset(
    source_id: str,
    resource_path: str,
) -> Response:
    _validate_source_id_or_422(source_id)
    try:
        source = await dictionary_source_service.get_source(source_id)
        _ensure_local_asset_source(source)
        resource = await dictionary_source_service.lookup_resource(
            source_id, resource_path
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except DictionarySourceNotFoundError:
        raise HTTPException(
            status_code=404, detail="Dictionary source or resource not found"
        )
    except DictionarySourceCapabilityError:
        raise HTTPException(status_code=404, detail="Dictionary asset is not available")

    if not resource.found or resource.content is None:
        raise HTTPException(status_code=404, detail="Dictionary resource not found")

    headers = {"X-Content-Type-Options": "nosniff"}
    if resource.content_hash:
        headers["X-Dictionary-Resource-Hash"] = resource.content_hash
    return Response(
        content=resource.content,
        media_type=resource.media_type or "application/octet-stream",
        headers=headers,
    )


@router.get("/api/dictionary/collins/{word}", response_model=CollinsWord)
async def get_collins_word(word: str):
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
    return await dictionary_query_service.lookup_collins(word)


@router.get("/api/dictionary/ldoce/{word}", response_model=LDOCEWord)
async def get_ldoce_word(word: str):
    """
    Get structured dictionary data for a word from Longman LDOCE.

    Returns parsed data including:
    - Headword, pronunciations (BrE/AmE), audio URLs
    - Multiple entries (verb, noun, etc.)
    - Senses with definitions, examples, translations
    - Collocations, phrasal verbs

    Example: GET /api/dictionary/ldoce/simmer
    """
    return await dictionary_query_service.lookup_ldoce(word)


@router.get("/api/dictionary/{source}/{word}")
async def get_dictionary_word(
    source: Literal["collins", "ldoce"],
    word: str,
) -> Union[CollinsWord, LDOCEWord]:
    """
    Unified dictionary lookup endpoint.

    Args:
        source: Dictionary source - "collins" or "ldoce"
        word: Word to lookup
    Returns:
        Structured dictionary data from the specified source.

    Examples:
        GET /api/dictionary/collins/simmer
        GET /api/dictionary/ldoce/simmer
    """
    if source == "collins":
        return await get_collins_word(word)
    elif source == "ldoce":
        return await get_ldoce_word(word)
    else:
        # This shouldn't happen due to Literal type validation
        return CollinsWord(word=word, found=False)


def _validate_source_id_or_422(source_id: str) -> None:
    if not is_valid_source_id(source_id):
        raise HTTPException(status_code=422, detail="Invalid dictionary source_id")


def _validate_optional_source_ids_or_422(
    source_ids: list[str] | None,
) -> list[str] | None:
    if source_ids is None:
        return None
    cleaned = [source_id.strip() for source_id in source_ids if source_id.strip()]
    for source_id in cleaned:
        _validate_source_id_or_422(source_id)
    return cleaned or None


def _ensure_local_html_source(source: DictionarySourceDetail) -> None:
    if source.kind not in {"local", "custom"} or "html" not in source.capabilities:
        raise DictionarySourceCapabilityError(source.source_id)


def _ensure_local_asset_source(source: DictionarySourceDetail) -> None:
    if source.kind not in {"local", "custom"}:
        raise DictionarySourceCapabilityError(source.source_id)
    if "html" not in source.capabilities and "assets" not in source.capabilities:
        raise DictionarySourceCapabilityError(source.source_id)
