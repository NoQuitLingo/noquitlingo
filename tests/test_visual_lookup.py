import pytest
from fastapi import HTTPException
from sqlalchemy import select, update

from app.api.routers.learning.vocabulary import log_vocabulary_lookup
from app.models.content.library_entry_orm import LibraryEntry
from app.models.learning.vocabulary_schemas import VocabularyLogRequest
from app.models.orm import SourceItem, SourceItemUnit, VocabLearningLog
from app.services.content.comic.comic_content_indexer import index_comic_content
from app.services.learning.source_admission import check_source_language
from app.services.learning.visual_lookup import visual_lookup_language
from tests.helpers.reading_indexer_fixtures import (
    create_book_item,
    create_reading_source,
)

REVISION = "sha256:" + "a" * 64
OLD = "sha256:" + "b" * 64


@pytest.fixture(params=["pdf", "comic"])
async def document(db_session, request):
    kind = request.param
    if kind == "comic":
        await index_comic_content(
            db_session,
            generation=1,
            books=[
                {
                    "id": "volume",
                    "filename": "comic.cbz",
                    "page_count": 2,
                    "metadata": {"language": "en"},
                    "document_revision": REVISION,
                }
            ],
        )
        item = await db_session.scalar(select(SourceItem))
        item.checksum = OLD  # Not the scanned archive's document revision.
    else:
        item = await create_book_item(
            db_session,
            await create_reading_source(db_session),
            item_id="volume",
            detail={
                "source_format": "pdf",
                "index_status": "indexed",
                "indexed_pdf_revision": REVISION,
                "content_language": "es",
                "language_revision": OLD,
            },
        )
        item.checksum = REVISION
        db_session.add(
            SourceItemUnit(
                source_item_id=item.id,
                source_id="pdf:volume:0",
                source_type="pdf",
                title="Volume",
                unit_index=0,
                progress_unit="page",
                progress_total=2,
                detail_json={
                    "document_revision": REVISION,
                    "content_language": "en",
                    "language_revision": REVISION,
                },
            )
        )
    db_session.add(LibraryEntry(user_id="reader", source_item_id=item.id))
    await db_session.flush()
    # useWordExplainer logs the resourceId for a PDF selection or a Comic
    # OCR token. Page/region belong only to the contextual lookup session.
    return VocabularyLogRequest(
        operation_id="visual-lookup",
        word="house",
        item_type="word",
        context_sentence="The blue house.",
        source_type=kind,
        source_id=f"{kind}:volume:0",
        learning_language="en",
        content_language="en",
        content_revision=REVISION,
    )


async def _language(db, request, *, user="reader"):
    return await visual_lookup_language(
        db,
        user_id=user,
        source_id=request.source_id,
        source_type=request.source_type,
        revision=request.content_revision,
    )


async def test_lookup_uses_current_document_language_and_live_access(
    db_session, document
):
    assert await _language(db_session, document) == "en"
    with pytest.raises(HTTPException, match="learning_source_unavailable"):
        await _language(db_session, document, user="another-reader")
    receipt = await log_vocabulary_lookup(document, db=db_session, user_id="reader")
    stored = await db_session.get(VocabLearningLog, receipt.id)
    assert (stored.source_type, stored.source_id) == (
        document.source_type,
        document.source_id,
    )


async def test_lookup_ignores_stale_language_but_not_current_unsupported_material(
    db_session, document
):
    detail = {"document_revision": REVISION, "content_language": "es"}
    for revision in (OLD, REVISION):
        await db_session.execute(
            update(SourceItemUnit).values(
                detail_json={**detail, "language_revision": revision}
            )
        )
        language = await _language(db_session, document)
        if revision == OLD:
            assert language == ("en" if document.source_type == "comic" else "und")
        else:
            with pytest.raises(
                HTTPException, match="learning_source_language_conflict"
            ):
                check_source_language(language, document.learning_language)


async def test_managed_index_without_live_publication_is_not_admitted(
    db_session, document
):
    detail = await db_session.scalar(select(SourceItem.detail_json))
    await db_session.execute(
        update(SourceItem).values(detail_json={**detail, "storage_mode": "managed"})
    )
    with pytest.raises(HTTPException, match="learning_source_revision_conflict"):
        await _language(db_session, document)


async def test_lookup_rejects_stale_revision_and_mismatched_unit(db_session, document):
    with pytest.raises(HTTPException, match="learning_source_revision_conflict"):
        await _language(
            db_session, document.model_copy(update={"content_revision": OLD})
        )
    await db_session.execute(
        update(SourceItemUnit).values(detail_json={"document_revision": OLD})
    )
    with pytest.raises(HTTPException, match="learning_source_revision_conflict"):
        await _language(db_session, document)


@pytest.mark.parametrize(
    "source_id",
    [
        "pdf:volume:0:page:1",
        "comic:volume:0:page:1:region:r1",
        "pdf:volume:00",
        "comic:volume:1",
    ],
)
async def test_context_locator_is_not_a_vocabulary_resource(db_session, source_id):
    with pytest.raises(HTTPException, match="learning_source_revision_conflict"):
        await visual_lookup_language(
            db_session,
            user_id="reader",
            source_type=source_id.partition(":")[0],
            source_id=source_id,
            revision=REVISION,
        )
