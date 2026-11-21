from fastapi import APIRouter, Request, Response, HTTPException, Depends, Query, Header
from fastapi.responses import StreamingResponse
import json
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
import os
from pathlib import Path
import mimetypes
from app.services.dictionary.resource_service import dictionary_resource_service
from app.services.core.llm import llm_service
from app.models.core.language_schemas import (
    ExplanationLocale,
    LearningLanguage,
    language_instruction,
)
from app.services.core.observability import (
    ApplicationError,
    fingerprint_text,
    log_event,
)
from lumoralingo_dictionary.artifacts import (
    DictionarySourceCapabilityError,
    DictionarySourceNotFoundError,
)
from lumoralingo_dictionary.schemas.artifact import (
    DictionaryHtmlLookupResponse,
    DictionaryLookupResponse,
    DictionaryMultiLookupResponse,
    DictionaryRuntimeIssue,
    DictionaryRuntimeStatus,
    DictionarySourceDetail,
    DictionarySourceListResponse,
    is_valid_source_id,
)
from typing import Any, Literal
from app.api.deps.ai_consent import ai_consent_scope
from app.api.deps.auth import get_current_user_id
from app.services.core.ai_consent import has_bound_consent
from app.models.learning.standalone_lookup_schemas import (
    StandaloneLookupExplainRequest,
    StandaloneLookupExplainResponse,
)
from app.services.learning.standalone_lookup_service import (
    explain_selection,
    stream_selection,
)
from app.services.dictionary.query_service import dictionary_query_service
from app.services.dictionary.source_registry_service import (
    RemoteDictionarySourceRequestError,
    dictionary_source_service,
)
import logging

logger = logging.getLogger(__name__)

router = APIRouter()


class DictionaryContextRequest(BaseModel):
    word: str
    sentence: str
    learning_language: LearningLanguage
    explanation_locale: ExplanationLocale


LocalImportResourcePolicy = Literal["skip", "sidecar", "mdd-under-limit", "all"]
LocalImportJobStatus = Literal[
    "queued",
    "running",
    "cancelling",
    "succeeded",
    "completed_with_errors",
    "failed",
    "cancelled",
]


class LocalDictionaryImportPlanRequest(BaseModel):
    roots: list[str] | None = None


class LocalDictionaryImportJobRequest(LocalDictionaryImportPlanRequest):
    source_ids: list[str] | None = None
    words: list[str] | None = None
    limit: int | None = Field(default=None, ge=1)
    max_sources: int | None = Field(default=None, ge=1)
    resource_policy: LocalImportResourcePolicy = "mdd-under-limit"
    max_mdd_bytes: int = Field(default=50 * 1024 * 1024, ge=0)
    write_registry: bool = True
    output_root: str | None = None
    progress_every: int | None = Field(default=1000, ge=1)


class LocalDictionaryImportJobProgress(BaseModel):
    source_id: str | None = None
    entry_count: int = 0
    resource_count: int = 0
    import_error_count: int = 0
    elapsed_seconds: float = 0.0
    entries_per_second: float = 0.0


class LocalDictionaryImportJobResponse(BaseModel):
    job_id: str
    status: LocalImportJobStatus
    created_at: str
    started_at: str | None = None
    completed_at: str | None = None
    request: dict[str, Any]
    progress: LocalDictionaryImportJobProgress = Field(
        default_factory=LocalDictionaryImportJobProgress
    )
    roots: list[str] = Field(default_factory=list)
    plan_report_path: str | None = None
    compile_report_path: str | None = None
    cancel_requested_at: str | None = None
    retry_of_job_id: str | None = None
    report: dict[str, Any] | None = None
    error: str | None = None


class LocalDictionaryImportRootStatus(BaseModel):
    root: str
    exists: bool
    is_dir: bool


class LocalDictionaryImportCapabilitiesResponse(BaseModel):
    enabled: bool
    available: bool
    mode: Literal["server-side"] = "server-side"
    profile: str
    reason_code: str
    message: str
    allowed_roots_configured: bool
    allowed_roots: list[str] = Field(default_factory=list)
    root_statuses: list[LocalDictionaryImportRootStatus] = Field(default_factory=list)
    can_scan_server_paths: bool
    can_build_runtime_artifacts: bool
    artifact_dir: str
    output_root: str
    work_dir: str
    output_root_writable: bool
    work_dir_writable: bool
    max_concurrent_jobs: int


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
        log_event(
            logger,
            "dictionary.path_traversal_rejected",
            level=logging.WARNING,
            fields={
                "file_path_hash": fingerprint_text(file_path),
                "file_path_chars": len(file_path),
            },
        )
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


@router.post("/api/dictionary/context", dependencies=[ai_consent_scope("phrase")])
async def api_dict_context(
    payload: DictionaryContextRequest,
    user_id: str = Depends(get_current_user_id),
):
    _ = user_id
    try:
        if not llm_service.async_client:
            raise ApplicationError(
                code="dictionary.context_generation_unavailable",
                status_code=503,
                safe_message="Contextual explanation is currently unavailable.",
                retryable=True,
            )

        learning_language = language_instruction(payload.learning_language)
        explanation_language = language_instruction(payload.explanation_locale)
        visual_task = (
            "2. Do not propose illustrations. Return needs_image=false and image_prompt=null."
            if has_bound_consent()
            else """2. Determine if this word/phrase is suitable for visual illustration (concrete nouns, action verbs, physical descriptions).
           - Suitable: deforestation, sprint, glossy, stumble, volcano
           - Unsuitable: democracy, however, realize, very, abstract concepts, grammar words
        3. If suitable, write a specific English image prompt (max 50 words) to visualize it. If NOT suitable, "image_prompt" should be null."""
        )
        prompt = f"""
        You are a tutor for learners of {learning_language}. Analyze the following word/phrase in the context of the sentence.

        Word: "{payload.word}"
        Sentence: "{payload.sentence}"

        1. Provide a brief explanation of the meaning in this context in {explanation_language} (max 2 sentences).
        {visual_task}

        Return strictly valid JSON:
        {{
            "explanation": "contextual explanation in the required language",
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
            needs_image = not has_bound_consent() and bool(
                data.get("needs_image", False)
            )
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
    except ApplicationError:
        raise
    except Exception as exc:
        logger.exception("AI Error")
        raise ApplicationError(
            code="dictionary.context_generation_failed",
            status_code=503,
            safe_message="Contextual explanation could not be generated.",
            retryable=True,
        ) from exc


@router.post(
    "/api/dictionary/explain-selection",
    response_model=StandaloneLookupExplainResponse,
    dependencies=[ai_consent_scope("phrase")],
    responses={200: {"content": {"text/event-stream": {"schema": {"type": "string"}}}}},
)
async def explain_standalone_selection(
    payload: StandaloneLookupExplainRequest,
    response: Response,
    request: Request,
    user_id: str = Depends(get_current_user_id),
) -> StandaloneLookupExplainResponse | StreamingResponse:
    """Explain only the submitted selection, without retained history or cache."""
    _ = user_id
    response.headers["Cache-Control"] = "no-store"
    if "text/event-stream" in request.headers.get("accept", "").lower():

        async def generate():
            async for event in stream_selection(payload):
                yield (
                    "data: "
                    + json.dumps(event, ensure_ascii=False, separators=(",", ":"))
                    + "\n\n"
                )

        return StreamingResponse(
            generate(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )
    return await explain_selection(payload)


@router.post("/api/dictionary/lookup")
async def removed_api_dictionary_lookup_adapter():
    raise HTTPException(status_code=404, detail="Dictionary lookup adapter removed")


@router.get("/api/dictionary/sources", response_model=DictionarySourceListResponse)
async def list_dictionary_sources() -> DictionarySourceListResponse:
    try:
        return await dictionary_source_service.list_sources()
    except Exception as exc:
        logger.warning("dictionary_service_unavailable error=%s", exc)
        return DictionarySourceListResponse(
            items=[],
            runtime=DictionaryRuntimeStatus(
                state="unavailable",
                issues=[DictionaryRuntimeIssue(code="dictionary_service_unavailable")],
            ),
        )


@router.get(
    "/api/dictionary/sources/lookup/{word}",
    response_model=DictionaryMultiLookupResponse,
)
async def lookup_dictionary_sources(
    word: str,
    source_id: list[str] | None = Query(default=None),
    retained_result: bool = False,
    if_none_match: str | None = Header(default=None, alias="If-None-Match"),
):
    source_ids = _validate_optional_source_ids_or_422(source_id)
    results = await dictionary_query_service.lookup_sources(word, source_ids)
    payload = DictionaryMultiLookupResponse(
        word=word,
        found=any(result.found for result in results),
        results=results,
    )
    if retained_result:
        from app.services.dictionary.local_retention import (
            lookup_content_key,
            lookup_content_revision,
            may_retain_lookup,
        )
        from app.services.content.core.retained_json import retained_json_response

        # Source metadata controls reusable-copy permission. An unavailable
        # registry merely leaves this lookup on its ordinary temporary path.
        try:
            sources = await dictionary_source_service.list_sources()
        except Exception:
            sources = None
        if sources is not None and may_retain_lookup(results, sources.items):
            return await retained_json_response(
                payload.model_dump(mode="json"),
                key=lookup_content_key(word, source_ids),
                revision=lookup_content_revision(results),
                if_none_match=if_none_match,
            )
    return payload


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


@router.post("/api/dictionary/local-imports/plan")
async def plan_local_dictionary_import(
    request: LocalDictionaryImportPlanRequest,
) -> dict[str, Any]:
    return await _call_local_import_proxy(
        "plan_local_import",
        request.model_dump(mode="json"),
    )


@router.get(
    "/api/dictionary/local-imports/capabilities",
    response_model=LocalDictionaryImportCapabilitiesResponse,
)
async def get_local_dictionary_import_capabilities() -> (
    LocalDictionaryImportCapabilitiesResponse
):
    method = getattr(dictionary_source_service, "get_local_import_capabilities", None)
    if method is None:
        return LocalDictionaryImportCapabilitiesResponse(
            enabled=False,
            available=False,
            profile="unknown",
            reason_code="local_import_proxy_unavailable",
            message=(
                "Dictionary import is not available through this backend. "
                "Use Desktop local mode or a self-hosted dictionary service with "
                "server-side import enabled."
            ),
            allowed_roots_configured=False,
            can_scan_server_paths=False,
            can_build_runtime_artifacts=False,
            artifact_dir="",
            output_root="",
            work_dir="",
            output_root_writable=False,
            work_dir_writable=False,
            max_concurrent_jobs=0,
        )
    try:
        payload = await method()
        return LocalDictionaryImportCapabilitiesResponse.model_validate(payload)
    except RemoteDictionarySourceRequestError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)
    except Exception:
        logger.exception("dictionary_local_import_capabilities_failed")
        raise HTTPException(
            status_code=502,
            detail="Dictionary service local import capability request failed",
        )


@router.post(
    "/api/dictionary/local-imports/jobs",
    response_model=LocalDictionaryImportJobResponse,
)
async def start_local_dictionary_import_job(
    request: LocalDictionaryImportJobRequest,
) -> LocalDictionaryImportJobResponse:
    payload = await _call_local_import_proxy(
        "start_local_import_job",
        request.model_dump(mode="json"),
    )
    return LocalDictionaryImportJobResponse.model_validate(payload)


@router.get(
    "/api/dictionary/local-imports/jobs",
    response_model=list[LocalDictionaryImportJobResponse],
)
async def list_local_dictionary_import_jobs() -> list[LocalDictionaryImportJobResponse]:
    payload = await _call_local_import_proxy("list_local_import_jobs")
    if not isinstance(payload, list):
        raise HTTPException(status_code=502, detail="Invalid dictionary job list")
    return [LocalDictionaryImportJobResponse.model_validate(item) for item in payload]


@router.get(
    "/api/dictionary/local-imports/jobs/{job_id}",
    response_model=LocalDictionaryImportJobResponse,
)
async def get_local_dictionary_import_job(
    job_id: str,
) -> LocalDictionaryImportJobResponse:
    payload = await _call_local_import_proxy("get_local_import_job", job_id)
    return LocalDictionaryImportJobResponse.model_validate(payload)


@router.post(
    "/api/dictionary/local-imports/jobs/{job_id}/cancel",
    response_model=LocalDictionaryImportJobResponse,
)
async def cancel_local_dictionary_import_job(
    job_id: str,
) -> LocalDictionaryImportJobResponse:
    payload = await _call_local_import_proxy("cancel_local_import_job", job_id)
    return LocalDictionaryImportJobResponse.model_validate(payload)


@router.post(
    "/api/dictionary/local-imports/jobs/{job_id}/retry",
    response_model=LocalDictionaryImportJobResponse,
)
async def retry_local_dictionary_import_job(
    job_id: str,
) -> LocalDictionaryImportJobResponse:
    payload = await _call_local_import_proxy("retry_local_import_job", job_id)
    return LocalDictionaryImportJobResponse.model_validate(payload)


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


async def _call_local_import_proxy(method_name: str, *args: Any):
    method = getattr(dictionary_source_service, method_name, None)
    if method is None:
        raise HTTPException(
            status_code=403,
            detail=(
                "Local dictionary import is unavailable in this backend mode. "
                "Use the managed or remote dictionary service to build local sources."
            ),
        )
    try:
        return await method(*args)
    except RemoteDictionarySourceRequestError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)
    except Exception:
        logger.exception("dictionary_local_import_proxy_failed method=%s", method_name)
        raise HTTPException(
            status_code=502,
            detail="Dictionary service local import request failed",
        )
