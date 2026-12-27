from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import unquote
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.api.deps.auth import get_current_user_id
from app.config import settings
from app.core.db import get_db
from app.models.core.language_schemas import LearningLanguage
from app.models.learning.wordbook_schemas import (
    WordbookActiveEntriesResponse,
    WordbookImportResponse,
    WordbookListResponse,
    WordbookSetActiveRequest,
    WordbookSetActiveResponse,
    WordbookSummary,
    LocalWordbookCommand,
    LocalWordbookResult,
    WordbookDeleteResponse,
    WordbookEntriesPage,
)
from app.services.core.cache_invalidation import invalidate_highlight_state
from app.services.core.observability import ApplicationError
from app.services.policy import wordbook_limits
from app.services.learning.wordbook_parser import (
    WordbookParseError,
    parse_wordbook_upload,
)
from app.services.learning.wordbook_settings_service import (
    WordbookCounts,
    WordbookDatabaseBusyError,
    WordbookQuotaError,
    active_entries_etag,
    run_wordbook_command,
    wordbook_settings_service,
)


router = APIRouter(prefix="/api/settings/wordbooks", tags=["wordbooks"])
_CHUNK_BYTES = 1024 * 1024


def _to_summary(book, counts: WordbookCounts) -> WordbookSummary:
    return WordbookSummary(
        id=book.id,
        learning_language=book.learning_language,
        lifetime_id=book.lifetime_id,
        name=book.name,
        is_active=book.is_active,
        word_count=counts.words,
        phrase_count=counts.phrases,
        entry_count=counts.total,
        created_at=book.created_at,
        updated_at=book.updated_at,
    )


async def _read_bounded(file: UploadFile) -> bytes:
    content = bytearray()
    while len(content) <= settings.WORD_BOOK_MAX_UPLOAD_BYTES:
        chunk = await file.read(
            min(_CHUNK_BYTES, settings.WORD_BOOK_MAX_UPLOAD_BYTES + 1 - len(content))
        )
        if not chunk:
            return bytes(content)
        content.extend(chunk)
    raise ApplicationError(
        code="wordbook.upload_too_large",
        status_code=413,
        safe_message="The wordbook file is too large.",
        safe_params={"max_bytes": settings.WORD_BOOK_MAX_UPLOAD_BYTES},
    )


@router.get("", response_model=WordbookListResponse)
async def list_wordbooks(
    learning_language: LearningLanguage,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    rows = await wordbook_settings_service.list_wordbooks_with_counts(
        db, user_id, learning_language
    )
    return WordbookListResponse(
        learning_language=learning_language,
        items=[_to_summary(book, counts) for book, counts in rows],
    )


@router.post("/import", response_model=WordbookImportResponse)
async def import_wordbook_file(
    request: Request,
    learning_language: Annotated[LearningLanguage, Form()],
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
    filename_encoding: Annotated[
        Literal["percent-utf8"] | None,
        Header(alias="X-NoQuitLingo-Wordbook-Filename-Encoding"),
    ] = None,
):
    filename = file.filename or ""
    content = await _read_bounded(file)
    try:
        parsed = await run_in_threadpool(
            parse_wordbook_upload,
            filename,
            content,
            learning_language=learning_language,
            max_entry_length=settings.WORD_BOOK_MAX_ENTRY_LENGTH,
        )
        # Only the marked multipart transport encodes filenames. An unmarked
        # name (including any literal percent escapes) is already the real name.
        stem = Path(filename).stem
        if filename_encoding == "percent-utf8":
            stem = unquote(stem, errors="strict")
        limits = wordbook_limits(
            request, user_id, learning_language, wordbook_settings_service.defaults
        )
        result = await run_wordbook_command(
            db,
            lambda command_db: wordbook_settings_service.import_upload(
                command_db, user_id, stem.strip(), parsed, limits=limits
            ),
        )
    except WordbookQuotaError as exc:
        await db.rollback()
        raise ApplicationError(
            code=exc.code,
            status_code=422,
            safe_message="The wordbook limit was reached.",
        ) from exc
    except (WordbookParseError, ValueError) as exc:
        await db.rollback()
        raise ApplicationError(
            code="wordbook.file_invalid",
            status_code=422,
            safe_message="The wordbook file could not be imported.",
        ) from exc
    except IntegrityError as exc:
        await db.rollback()
        raise ApplicationError(
            code="wordbook.write_conflict",
            status_code=409,
            safe_message="The wordbook changed before it could be saved.",
            retryable=True,
        ) from exc
    except WordbookDatabaseBusyError as exc:
        raise ApplicationError(
            code="wordbook.database_busy",
            status_code=503,
            safe_message="Wordbook storage is busy. Try again shortly.",
            retryable=True,
        ) from exc
    await invalidate_highlight_state(user_id)
    return WordbookImportResponse(
        item=_to_summary(result.book, result.counts),
        created=result.created,
        imported_count=result.imported_count,
        duplicate_count=result.duplicate_count,
        skipped_count=result.skipped_count,
        total_count=result.counts.total,
    )


@router.post("/local-command", response_model=LocalWordbookResult)
async def replay_wordbook_command(
    payload: LocalWordbookCommand,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        result = await run_wordbook_command(
            db,
            lambda command_db: wordbook_settings_service.replay_local_command(
                command_db, user_id, payload
            ),
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="wordbook_unavailable") from exc
    except WordbookDatabaseBusyError as exc:
        raise HTTPException(status_code=503, detail="wordbook_busy") from exc
    await invalidate_highlight_state(user_id)
    return result


@router.get("/{book_id}/entries", response_model=WordbookEntriesPage)
async def get_wordbook_entries(
    book_id: int,
    learning_language: LearningLanguage,
    book_lifetime_id: UUID = Query(...),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=200, ge=1, le=200),
    revision: str | None = Query(default=None, max_length=200),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        current_revision, rows = await wordbook_settings_service.get_entries_page(
            db,
            user_id,
            book_id,
            str(book_lifetime_id),
            offset,
            limit,
            revision,
            learning_language=learning_language,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="wordbook_unavailable") from exc
    return WordbookEntriesPage(
        learning_language=learning_language,
        book_id=book_id,
        book_lifetime_id=book_lifetime_id,
        revision=current_revision,
        words=[value for kind, value in rows[:limit] if kind == "word"],
        phrases=[value for kind, value in rows[:limit] if kind == "phrase"],
        next_offset=offset + limit if len(rows) > limit else None,
    )


@router.patch("/{book_id}/active", response_model=WordbookSetActiveResponse)
async def set_wordbook_active(
    book_id: int,
    payload: WordbookSetActiveRequest,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        book, counts = await run_wordbook_command(
            db,
            lambda command_db: wordbook_settings_service.set_wordbook_active(
                command_db,
                user_id,
                book_id,
                str(payload.book_lifetime_id),
                payload.is_active,
                learning_language=payload.learning_language,
            ),
        )
    except LookupError as exc:
        await db.rollback()
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except WordbookDatabaseBusyError as exc:
        raise ApplicationError(
            code="wordbook.database_busy",
            status_code=503,
            safe_message="Wordbook storage is busy. Try again shortly.",
            retryable=True,
        ) from exc
    await invalidate_highlight_state(user_id)
    return WordbookSetActiveResponse(item=_to_summary(book, counts))


@router.delete("/{book_id}", response_model=WordbookDeleteResponse)
async def delete_wordbook(
    book_id: int,
    learning_language: LearningLanguage,
    book_lifetime_id: UUID = Query(...),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        await run_wordbook_command(
            db,
            lambda command_db: wordbook_settings_service.delete_wordbook(
                command_db,
                user_id,
                book_id,
                str(book_lifetime_id),
                learning_language=learning_language,
            ),
        )
    except LookupError as exc:
        await db.rollback()
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except WordbookDatabaseBusyError as exc:
        raise ApplicationError(
            code="wordbook.database_busy",
            status_code=503,
            safe_message="Wordbook storage is busy. Try again shortly.",
            retryable=True,
        ) from exc
    await invalidate_highlight_state(user_id)
    return WordbookDeleteResponse(
        status="ok",
        book_id=book_id,
        book_lifetime_id=book_lifetime_id,
        learning_language=learning_language,
    )


@router.get("/active-entries", response_model=WordbookActiveEntriesResponse)
async def get_active_wordbook_entries(
    response: Response,
    learning_language: LearningLanguage,
    if_none_match: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    words, phrases = await wordbook_settings_service.get_active_entries(
        db, user_id, learning_language
    )
    etag = active_entries_etag(words, phrases, learning_language)
    headers = {
        "Cache-Control": "private, no-cache",
        "Vary": "Authorization, Accept-Encoding",
        "ETag": etag,
    }
    if if_none_match == etag:
        return Response(status_code=304, headers=headers)
    for name, value in headers.items():
        response.headers[name] = value
    return WordbookActiveEntriesResponse(
        learning_language=learning_language,
        words=words,
        phrases=phrases,
        total=len(words) + len(phrases),
    )
