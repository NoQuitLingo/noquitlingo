from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.learning.wordbook_schemas import (
    WordbookActiveWordsResponse,
    WordbookCreateRequest,
    WordbookCreateResponse,
    WordbookImportResponse,
    WordbookListResponse,
    WordbookSetActiveRequest,
    WordbookSetActiveResponse,
    WordbookSummary,
)
from app.services.learning.wordbook_settings_service import wordbook_settings_service
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

router = APIRouter(prefix="/api/settings/wordbooks", tags=["wordbooks"])


def _to_summary(book, word_count: int) -> WordbookSummary:
    return WordbookSummary(
        id=book.id,
        name=book.name,
        is_active=book.is_active,
        word_count=word_count,
        created_at=book.created_at,
        updated_at=book.updated_at,
    )


@router.get("", response_model=WordbookListResponse)
async def list_wordbooks(
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    rows = await wordbook_settings_service.list_wordbooks_with_counts(db, user_id)
    return WordbookListResponse(
        items=[_to_summary(book, count) for book, count in rows]
    )


@router.post("", response_model=WordbookCreateResponse)
async def create_wordbook(
    payload: WordbookCreateRequest,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        book = await wordbook_settings_service.create_wordbook(
            db, user_id, payload.name
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    rows = await wordbook_settings_service.list_wordbooks_with_counts(db, user_id)
    matched = next((row for row in rows if row[0].id == book.id), None)
    if matched is None:
        summary = _to_summary(book, 0)
    else:
        summary = _to_summary(matched[0], matched[1])
    response = WordbookCreateResponse(item=summary)
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="versioned_user_authored_record",
        domain="learning",
        entity_type="wordbook",
        entity_id=str(summary.id),
        operation="create",
        payload=response.model_dump(mode="json"),
    )
    return response


@router.post("/{book_id}/import", response_model=WordbookImportResponse)
async def import_wordbook_file(
    book_id: int,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    content = await file.read()
    try:
        (
            imported_count,
            total_count,
        ) = await wordbook_settings_service.import_words_into_book(
            db,
            user_id,
            book_id,
            file.filename or "",
            content,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    response = WordbookImportResponse(
        book_id=book_id,
        imported_count=imported_count,
        total_count=total_count,
    )
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="versioned_user_authored_record",
        domain="learning",
        entity_type="wordbook",
        entity_id=str(book_id),
        operation="import_words",
        payload={
            **response.model_dump(mode="json"),
            "filename": file.filename or "",
        },
    )
    return response


@router.patch("/active", response_model=WordbookSetActiveResponse)
async def set_active_wordbooks(
    payload: WordbookSetActiveRequest,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        active_ids = await wordbook_settings_service.set_active_wordbooks(
            db,
            user_id,
            payload.book_ids,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    response = WordbookSetActiveResponse(active_book_ids=active_ids)
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="versioned_user_authored_record",
        domain="learning",
        entity_type="wordbook_active_selection",
        operation="set_active",
        payload=response.model_dump(mode="json"),
    )
    return response


@router.delete("/{book_id}")
async def delete_wordbook(
    book_id: int,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        await wordbook_settings_service.delete_wordbook(db, user_id, book_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    response = {"status": "ok", "book_id": book_id}
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="versioned_user_authored_record",
        domain="learning",
        entity_type="wordbook",
        entity_id=str(book_id),
        operation="delete",
        payload=response,
    )
    return response


@router.get("/active-words", response_model=WordbookActiveWordsResponse)
async def get_active_wordbook_words(
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    words = await wordbook_settings_service.get_active_words(db, user_id)
    return WordbookActiveWordsResponse(words=words, total=len(words))
