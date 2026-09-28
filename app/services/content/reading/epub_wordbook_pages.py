"""Disk-backed full-text membership with separately admitted wordbook pages.

Only the requested article is indexed, never a whole book or shared account
cache. Each SQL page applies the domain's current mastery/sequence policy. An ID
high-water bounds enumeration against concurrent inserts; it is NOT a durable
inventory revision or a cross-session transaction snapshot. Content admission and
its final recheck remain with the response owner.
"""

from contextlib import AsyncExitStack, asynccontextmanager, closing

from sqlalchemy import func, select

from app.core.db import open_async_session
from app.models.orm import WordBookEntry
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    discard_reader_failure_frames,
    read_reader_rows,
)
from app.services.content.reading import epub_prepared_read as preparation
from app.services.content_providers.epub.artifact_codec import EpubArtifactCodecError
from app.services.content_providers.epub.fragment_index import CanonicalFragmentIndex
from app.services.learning.word_list_service import wordbook_entries_statement
from app.services.learning.wordbook_token_index import (
    match_wordbook_token_index,
    measure_wordbook_tokens,
    write_wordbook_token_index,
)

_PAGE_ROWS = 128
_MATCH_RAM = 2 * 1024**2  # One 1 MiB SQLite cache and fixed token/candidate buffers.


def _token_operation(raw, scratch, maximum, operation, **kwargs):
    with CanonicalFragmentIndex(
        raw / "article", scratch / "article.sqlite", max_index_bytes=maximum
    ) as index:
        text = index.field(index.root, "full_text")
        if text is not None and text.kind == "null":
            return operation((), **kwargs)
        if text is None or text.kind != "string":
            raise EpubArtifactCodecError("invalid managed EPUB wordbook text")
        with closing(index.string_chunks(text)) as chunks:
            return operation(chunks, **kwargs)


@asynccontextmanager
async def _prepare_tokens(files, inputs):
    """No native handle crosses worker returns, SQL, or workspace teardown."""
    maximum = inputs.sizes[2].index_bytes
    async with AsyncExitStack() as output:
        async with files.workspaces.acquire(maximum) as scratch:
            with files.read_cache.reserve(preparation._PROJECT_RAM):
                sizing = await files.work.run(
                    _token_operation,
                    inputs.raw,
                    scratch.root,
                    maximum,
                    measure_wordbook_tokens,
                )
                workspace = await output.enter_async_context(
                    files.workspaces.acquire(
                        sizing.index_bytes + sizing.peak_text_bytes
                    )
                )
                database, text = (
                    workspace.root / "tokens.sqlite",
                    workspace.root / "tokens",
                )
                await files.work.run(
                    _token_operation,
                    inputs.raw,
                    scratch.root,
                    maximum,
                    write_wordbook_token_index,
                    database=database,
                    text=text,
                    sizing=sizing,
                )
        yield database, text


def _match_page(database, text, candidates):
    matches = match_wordbook_token_index(
        database=database, text=text, candidates=[row[1] for row in candidates.rows]
    )
    # Match values are lowercase ASCII. Retain ample space for all later bundle
    # models/encoding/list copies, independently of the now-discardable SQL page.
    charge = sum(1280 + len(word) * 256 for word in matches)
    return matches, charge


async def read_paged_wordbook_highlights(
    files,
    inputs,
    *,
    book_id,
    user_id,
    session_factory,
    owners,
    min_sequence=None,
    max_sequence=None,
):
    """Retain only hits across bounded, byte-gated keyset pages.

    A count is not a byte bound. Only pre-hydration admission may halve the page;
    a one-row refusal, changed preflight, failed worker or corrupt index escapes
    to the caller's all-or-nothing optional policy. No partial list is published.
    Selected result memory remains charged through serialization/final send.
    """
    async with open_async_session(session_factory) as db:
        high_water = await db.scalar(
            select(func.max(WordBookEntry.id)).where(WordBookEntry.book_id == book_id)
        )
    if high_water is None:
        return []
    highlights = []
    async with _prepare_tokens(files, inputs) as (database, text):
        with files.read_cache.reserve(_MATCH_RAM):
            owners.enter_context(files.read_cache.reserve(64 * 1024))
            after, page_size = None, _PAGE_ROWS
            while True:
                statement = (
                    wordbook_entries_statement(
                        book_id,
                        user_id,
                        min_sequence=min_sequence,
                        max_sequence=max_sequence,
                    )
                    .with_only_columns(WordBookEntry.id, WordBookEntry.word)
                    .where(WordBookEntry.id <= high_water)
                    .order_by(WordBookEntry.id)
                    .limit(page_size)
                )
                if after is not None:
                    statement = statement.where(WordBookEntry.id > after)
                async with AsyncExitStack() as page:
                    candidates = matches = None
                    try:
                        try:
                            async with open_async_session(session_factory) as db:
                                candidates = await read_reader_rows(
                                    db,
                                    statement,
                                    read_cache=files.read_cache,
                                    owners=page,
                                )
                        except ReaderSqlAdmissionError as exc:
                            if page_size == 1:
                                raise
                            discard_reader_failure_frames(exc)
                            page_size = max(1, page_size // 2)
                            continue
                        if not candidates.rows:
                            return highlights
                        # The guarded outer SQL projection need not preserve
                        # the ordered/limited inner query's result ordering.
                        after = max(row[0] for row in candidates.rows)
                        matches, charge = await files.work.run(
                            _match_page, database, text, candidates
                        )
                        if matches:
                            owners.enter_context(files.read_cache.reserve(charge))
                            highlights.extend(matches)
                    except BaseException:
                        # Keep the page charge until the outer optional owner
                        # clears drained failure frames. A Future can otherwise
                        # retain its SQL arguments after this scope unwinds.
                        owners.push_async_callback(page.pop_all().aclose)
                        raise
                    finally:
                        candidates = matches = None
