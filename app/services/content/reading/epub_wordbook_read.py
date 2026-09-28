"""Optional wordbook highlights from raw full-text spans and admitted SQL rows.

Keep wordbook/mastery/sequence policy with its domain owner. This removes chapter
size from matching memory, not the separate account/wordbook admission contract.
"""

from contextlib import AsyncExitStack, closing
import logging

from sqlalchemy import select

from app.core.db import open_async_session
from app.models.orm import WordBook
from app.services.content.core.reader_sql_snapshot import (
    discard_reader_failure_frames,
    read_reader_rows,
)
from app.services.content.reading import epub_prepared_read as preparation
from app.services.content_providers.epub.artifact_codec import EpubArtifactCodecError
from app.services.content_providers.epub.fragment_index import CanonicalFragmentIndex
from app.services.core.managed_storage import StorageError
from app.services.core.observability import log_event
from app.services.learning.word_list_service import wordbook_entries_statement
from app.services.learning.wordbook_text import identify_wordbook_words

logger = logging.getLogger(__name__)


def _match(raw, scratch, maximum, candidates):
    with CanonicalFragmentIndex(
        raw / "article", scratch / "article.sqlite", max_index_bytes=maximum
    ) as index:
        text = index.field(index.root, "full_text")
        # Bundle facts have already validated this field. A nullable full_text
        # has the ordinary route's `full_text or ''` highlighting behavior.
        if text is not None and text.kind == "null":
            return []
        if text is None or text.kind != "string":
            raise EpubArtifactCodecError("invalid managed EPUB wordbook text")
        with closing(index.string_chunks(text)) as chunks:
            return identify_wordbook_words(
                chunks, [row[0] for row in candidates.decode()]
            )


async def read_epub_wordbook_highlights(
    files,
    inputs,
    *,
    book_code,
    user_id,
    session_factory,
    owners,
    min_sequence=None,
    max_sequence=None,
):
    """Caller owns live admission, final recheck and optional-overlay failure policy.

    Select only the numeric book ID, never its potentially large name/description.
    Word rows have a gated UTF-8 reservation before they reach the driver. No SQL
    session or ORM entity crosses full-text indexing/matching. Retain the result
    reservation through bundle serialization and final send.
    """
    async with open_async_session(session_factory) as db:
        book_id = await db.scalar(select(WordBook.id).where(WordBook.code == book_code))
        if book_id is None:
            return []
        candidates = await read_reader_rows(
            db,
            wordbook_entries_statement(
                book_id,
                user_id,
                min_sequence=min_sequence,
                max_sequence=max_sequence,
            ),
            read_cache=files.read_cache,
            owners=owners,
        )
    if not candidates.rows:
        return []
    size = inputs.sizes[2].index_bytes
    async with files.workspaces.acquire(size) as scratch:
        with files.read_cache.reserve(preparation._PROJECT_RAM):
            return await files.work.run(
                _match, inputs.raw, scratch.root, size, candidates
            )


async def optional_epub_wordbook_highlights(files, inputs, *, owners, **kwargs):
    """Preserve optional highlighting failures without masking corrupt content."""
    async with AsyncExitStack() as optional:
        highlights = None
        try:
            highlights = await read_epub_wordbook_highlights(
                files, inputs, owners=optional, **kwargs
            )
            owners.push_async_callback(optional.pop_all().aclose)
            return highlights
        except EpubArtifactCodecError:
            raise
        except Exception as exc:
            if isinstance(exc, StorageError) and exc.code == "storage.integrity_failed":
                raise
            highlights = None
            discard_reader_failure_frames(exc)
            log_event(
                logger,
                "content.highlight_identification.unavailable",
                level=logging.WARNING,
            )
        # Inner workers/file/SQL contexts have drained. Drop their traceback
        # references BEFORE optional RAM reservations become available again.
    return []
