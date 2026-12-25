from fastapi import APIRouter, Depends, HTTPException, Query, Response

from noquitlingo_dictionary.artifacts import (
    DictionarySourceCapabilityError,
    DictionarySourceNotFoundError,
)
from noquitlingo_dictionary.schemas.entry import DictionaryLanguage
from noquitlingo_dictionary.schemas.artifact import (
    DictionaryHtmlLookupResponse,
    DictionaryLookupResponse,
    DictionaryMultiLookupResponse,
    DictionaryRuntimeIssue,
    DictionaryRuntimeStatus,
    DictionarySourceDetail,
    DictionarySourceListResponse,
    is_valid_source_id,
)

from ...security import require_dictionary_service_key
from ...services.local_import_service import (
    LocalDictionaryImportService,
    LocalImportBuildToolchainUnavailableError,
    LocalImportBusyError,
    LocalImportJobConflictError,
    LocalImportCapabilitiesResponse,
    LocalImportDisabledError,
    LocalImportJobNotFoundError,
    LocalImportJobRequest,
    LocalImportJobResponse,
    LocalImportPlanRequest,
    LocalImportValidationError,
    local_dictionary_import_service,
)
from ...services.query_service import dictionary_query_service
from ...services.source_registry_service import dictionary_source_registry


router = APIRouter(
    prefix="/api/dictionary",
    tags=["dictionary-service"],
    dependencies=[Depends(require_dictionary_service_key)],
)


@router.get("/sources", response_model=DictionarySourceListResponse)
async def list_dictionary_sources(
    learning_language: DictionaryLanguage | None = None,
) -> DictionarySourceListResponse:
    try:
        sources = await dictionary_source_registry.list_sources()
        return (
            sources
            if learning_language is None
            else sources.for_language(learning_language)
        )
    except Exception:
        return DictionarySourceListResponse(
            items=[],
            runtime=DictionaryRuntimeStatus(
                state="invalid",
                issues=[DictionaryRuntimeIssue(code="dictionary_artifacts_invalid")],
            ),
        )


@router.get("/sources/lookup/{word}", response_model=DictionaryMultiLookupResponse)
async def lookup_dictionary_sources(
    word: str,
    source_id: list[str] | None = Query(default=None),
    learning_language: DictionaryLanguage = "en",
) -> DictionaryMultiLookupResponse:
    source_ids = _validate_optional_source_ids_or_422(source_id)
    results = await dictionary_query_service.lookup_sources(
        word, source_ids, learning_language=learning_language
    )
    return DictionaryMultiLookupResponse(
        word=word,
        found=any(result.found for result in results),
        results=results,
    )


@router.get("/sources/{source_id}", response_model=DictionarySourceDetail)
async def get_dictionary_source(source_id: str) -> DictionarySourceDetail:
    _validate_source_id_or_422(source_id)
    try:
        return await dictionary_source_registry.get_source(source_id)
    except DictionarySourceNotFoundError:
        raise HTTPException(status_code=404, detail="Dictionary source not found")


@router.get(
    "/sources/{source_id}/lookup/{word}",
    response_model=DictionaryLookupResponse,
)
async def lookup_dictionary_source(
    source_id: str,
    word: str,
    learning_language: DictionaryLanguage = "en",
) -> Response:
    _validate_source_id_or_422(source_id)
    try:
        if hasattr(dictionary_source_registry, "lookup_response_json_bytes"):
            payload = await dictionary_source_registry.lookup_response_json_bytes(
                source_id, word, learning_language=learning_language
            )
            return Response(content=payload, media_type="application/json")
        result = await dictionary_source_registry.lookup(
            source_id, word, learning_language=learning_language
        )
        return Response(
            content=result.model_dump_json(),
            media_type="application/json",
        )
    except DictionarySourceNotFoundError:
        raise HTTPException(status_code=404, detail="Dictionary source not found")


@router.get(
    "/sources/{source_id}/html/{word}",
    response_model=DictionaryHtmlLookupResponse,
)
async def lookup_dictionary_source_html(
    source_id: str,
    word: str,
    learning_language: DictionaryLanguage = "en",
) -> DictionaryHtmlLookupResponse:
    _validate_source_id_or_422(source_id)
    try:
        source = await dictionary_source_registry.get_source(source_id)
        _ensure_local_html_source(source)
        return await dictionary_source_registry.lookup_html(
            source_id, word, learning_language=learning_language
        )
    except DictionarySourceNotFoundError:
        raise HTTPException(status_code=404, detail="Dictionary source not found")
    except DictionarySourceCapabilityError:
        raise HTTPException(status_code=404, detail="HTML lookup is not available")


@router.get("/sources/{source_id}/assets/{resource_path:path}")
async def get_dictionary_source_asset(
    source_id: str,
    resource_path: str,
) -> Response:
    _validate_source_id_or_422(source_id)
    try:
        source = await dictionary_source_registry.get_source(source_id)
        _ensure_local_asset_source(source)
        resource = await dictionary_source_registry.lookup_resource(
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


@router.post("/local-imports/plan")
async def plan_local_dictionary_import(
    request: LocalImportPlanRequest,
    import_service: LocalDictionaryImportService = Depends(
        lambda: local_dictionary_import_service
    ),
):
    try:
        return import_service.build_plan(request)
    except LocalImportDisabledError:
        raise HTTPException(
            status_code=403, detail="Local dictionary import is disabled"
        )
    except LocalImportValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.get(
    "/local-imports/capabilities",
    response_model=LocalImportCapabilitiesResponse,
)
async def get_local_dictionary_import_capabilities(
    import_service: LocalDictionaryImportService = Depends(
        lambda: local_dictionary_import_service
    ),
) -> LocalImportCapabilitiesResponse:
    return import_service.get_capabilities()


@router.post("/local-imports/jobs", response_model=LocalImportJobResponse)
async def start_local_dictionary_import_job(
    request: LocalImportJobRequest,
    import_service: LocalDictionaryImportService = Depends(
        lambda: local_dictionary_import_service
    ),
) -> LocalImportJobResponse:
    try:
        return await import_service.start_job(request)
    except LocalImportDisabledError:
        raise HTTPException(
            status_code=403, detail="Local dictionary import is disabled"
        )
    except LocalImportBuildToolchainUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except LocalImportValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except LocalImportBusyError as exc:
        raise HTTPException(status_code=429, detail=str(exc))


@router.get("/local-imports/jobs", response_model=list[LocalImportJobResponse])
async def list_local_dictionary_import_jobs(
    import_service: LocalDictionaryImportService = Depends(
        lambda: local_dictionary_import_service
    ),
) -> list[LocalImportJobResponse]:
    return import_service.list_jobs()


@router.get("/local-imports/jobs/{job_id}", response_model=LocalImportJobResponse)
async def get_local_dictionary_import_job(
    job_id: str,
    import_service: LocalDictionaryImportService = Depends(
        lambda: local_dictionary_import_service
    ),
) -> LocalImportJobResponse:
    try:
        return import_service.get_job(job_id)
    except LocalImportJobNotFoundError:
        raise HTTPException(
            status_code=404, detail="Local dictionary import job not found"
        )


@router.post(
    "/local-imports/jobs/{job_id}/cancel",
    response_model=LocalImportJobResponse,
)
async def cancel_local_dictionary_import_job(
    job_id: str,
    import_service: LocalDictionaryImportService = Depends(
        lambda: local_dictionary_import_service
    ),
) -> LocalImportJobResponse:
    try:
        return await import_service.cancel_job(job_id)
    except LocalImportJobNotFoundError:
        raise HTTPException(
            status_code=404, detail="Local dictionary import job not found"
        )
    except LocalImportJobConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.post(
    "/local-imports/jobs/{job_id}/retry",
    response_model=LocalImportJobResponse,
)
async def retry_local_dictionary_import_job(
    job_id: str,
    import_service: LocalDictionaryImportService = Depends(
        lambda: local_dictionary_import_service
    ),
) -> LocalImportJobResponse:
    try:
        return await import_service.retry_job(job_id)
    except LocalImportDisabledError:
        raise HTTPException(
            status_code=403, detail="Local dictionary import is disabled"
        )
    except LocalImportBuildToolchainUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except LocalImportJobNotFoundError:
        raise HTTPException(
            status_code=404, detail="Local dictionary import job not found"
        )
    except LocalImportValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except LocalImportBusyError as exc:
        raise HTTPException(status_code=429, detail=str(exc))
    except LocalImportJobConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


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
