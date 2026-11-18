"""Optional wordbook highlights from raw full-text spans and admitted SQL rows.

Keep wordbook/mastery/sequence policy with its domain owner. The fast snapshot
lane falls back on pre-hydration RAM refusal to disk tokens and byte-gated SQL
pages. Required result memory still has separate response-lifetime ownership.
"""

from contextlib import AsyncExitStack, closing
import logging

from sqlalchemy import select

from app.core.db import open_async_session
from app.models.orm import WordBook
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    discard_reader_failure_frames,
    read_reader_rows,
)
from app.services.content.reading import epub_prepared_read as preparation
from app.services.content.reading.epub_wordbook_pages import (
    read_paged_wordbook_highlights,
)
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
    snapshot = await owners.enter_async_context(AsyncExitStack())
    async with AsyncExitStack() as working:
        try:
            async with open_async_session(session_factory) as db:
                book_id = await db.scalar(
                    select(WordBook.id).where(WordBook.code == book_code)
                )
                if book_id is None:
                    return []
                # Leave room for the actual matcher before admitting its inputs.
                # This is synchronous RAM admission, not a queue/file wait in SQL.
                working.enter_context(
                    files.read_cache.reserve(preparation._PROJECT_RAM)
                )
                candidates = await read_reader_rows(
                    db,
                    wordbook_entries_statement(
                        book_id,
                        user_id,
                        min_sequence=min_sequence,
                        max_sequence=max_sequence,
                    ),
                    read_cache=files.read_cache,
                    owners=snapshot,
                )
        except ReaderSqlAdmissionError as exc:
            # No payload has reached the driver. Do not switch lanes on a raced
            # data query, worker/integrity failure, or cancellation.
            discard_reader_failure_frames(exc)
        else:
            if not candidates.rows:
                return []
            size = inputs.sizes[2].index_bytes
            scratch = await working.enter_async_context(files.workspaces.acquire(size))
            return await files.work.run(
                _match, inputs.raw, scratch.root, size, candidates
            )
    await snapshot.aclose()
    return await read_paged_wordbook_highlights(
        files,
        inputs,
        book_id=book_id,
        user_id=user_id,
        session_factory=session_factory,
        owners=owners,
        min_sequence=min_sequence,
        max_sequence=max_sequence,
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
        except BaseException as exc:
            highlights = None
            discard_reader_failure_frames(exc)
            # StorageWork has drained even a repeatedly canceled worker. Its
            # failed Future can remain in CancelledError's hidden context chain;
            # retire those inputs before releasing optional RAM, then preserve
            # cancellation/integrity semantics rather than turning them empty.
            if (
                not isinstance(exc, Exception)
                or isinstance(exc, EpubArtifactCodecError)
                or isinstance(exc, StorageError)
                and exc.code == "storage.integrity_failed"
            ):
                raise
            log_event(
                logger,
                "content.highlight_identification.unavailable",
                level=logging.WARNING,
            )
        # Inner workers/file/SQL contexts have drained. Drop their traceback
        # references BEFORE optional RAM reservations become available again.
    return []
