"""Demand-only lookup equivalence when complete alias controls cannot fit.

Read only paths referenced by this account's lookup history. Resolver policy stays
in epub_unit_migration; no new persistent alias index or legacy serving layer is
introduced. Short SQL phases never span decoding or path resolution.
"""

from collections.abc import Mapping
from contextlib import AsyncExitStack

from app.core.db import open_async_session
from app.services.content.core import content_bundle_overlay_service as overlays
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    discard_reader_failure_frames,
    read_reader_control_rows,
)
from app.services.content.reading.epub_lookup_selection import (
    LookupSourceSelectionBuilder,
)
from app.services.content.reading.epub_unit_migration import (
    EPUB_UNIT_ALIAS_SCHEMA_VERSION,
    _EPUB_UNIT_ALIAS_MAX_HOPS,
    resolve_epub_unit_alias,
)
from app.services.content.reading.managed_epub_read import recheck_managed_epub_read
from app.services.core.managed_storage import StorageError

_CANDIDATES_PER_PAGE = 128


def _busy():
    return StorageError("storage.busy", retryable=True)


def _id_charge(values):
    return sum(1024 + len(value) * 8 for value in values)


def _ordered_candidates(snapshot):
    # The driver's guarded outer SELECT need not preserve the inner ordering.
    return tuple(sorted(snapshot.rows, key=lambda row: row[1]))


def _extend_paths(graph, snapshot, checked, candidates, source_id):
    rows = snapshot.decode()
    payload = rows[0][0] if rows else None
    if not isinstance(payload, Mapping):
        if graph is not None:
            raise _busy()
        return None, set(), {source_id}, {source_id}.intersection(candidates)
    # Preserve the authoritative version/type failure before accessing aliases.
    if int(payload.get("schema_version") or 0) != EPUB_UNIT_ALIAS_SCHEMA_VERSION:
        if graph is not None:
            raise _busy()
        return None, set(), {source_id}, {source_id}.intersection(candidates)
    if graph is None:
        graph = {
            "schema_version": payload.get("schema_version"),
            "aliases": {},
            "unmapped_source_ids": set(),
        }
    elif payload.get("schema_version") != graph["schema_version"]:
        raise _busy()
    graph["aliases"].update(dict(payload.get("aliases") or {}))
    graph["unmapped_source_ids"].update(
        str(value) for value in payload.get("unmapped_source_ids") or []
    )
    resolutions = {
        value: resolve_epub_unit_alias(graph, value)
        for value in (source_id, *candidates)
    }
    pending = {
        result.source_id
        for result in resolutions.values()
        if result is not None and result.source_id not in checked
    }
    canonical = resolutions[source_id]
    canonical_id = canonical.source_id if canonical is not None else source_id
    direct = {source_id, canonical_id}
    matching = {
        value
        for value in candidates
        if value
        and value == value.strip()
        and (
            value in direct
            or (
                resolutions[value] is not None
                and resolutions[value].source_id == canonical_id
            )
        )
    }
    return graph, pending, direct, matching


async def _resolve_batch(files, read, candidates, *, user_id, session_factory, owners):
    """Finish selected paths, including the final missing/blocked-hop check."""
    async with AsyncExitStack() as inputs:
        graph = snapshot = result = direct = matching = selected = None
        checked = set()
        pending = {read.source_id, *candidates}
        try:
            for _ in range(_EPUB_UNIT_ALIAS_MAX_HOPS + 1):
                selected = tuple(sorted(pending))
                statement = overlays.lookup_alias_statement(
                    read.source_id,
                    user_id=user_id,
                    item_id=read.indexed.managed_item_id,
                    selected_ids=selected,
                )
                async with open_async_session(session_factory) as db:
                    await recheck_managed_epub_read(db, user_id=user_id, read=read)
                    snapshot = await read_reader_control_rows(
                        db,
                        statement,
                        read_cache=files.read_cache,
                        owners=inputs,
                        json_columns=(0,),
                    )
                checked.update(selected)
                result = await files.work.run(
                    _extend_paths, graph, snapshot, checked, candidates, read.source_id
                )
                graph, pending, direct, matching = result
                snapshot = result = None
                if not pending:
                    owners.enter_context(
                        files.read_cache.reserve(
                            64 * 1024 + _id_charge(direct | matching)
                        )
                    )
                    graph = checked = pending = selected = None
                    return direct, matching
            raise _busy()
        except BaseException as exc:
            graph = snapshot = result = direct = matching = selected = None
            checked = pending = None
            discard_reader_failure_frames(exc)
            raise


async def _matching_page(
    files, read, candidates, *, direct_ids, user_id, session_factory, owners
):
    pending = [candidates]
    matched = set()
    while pending:
        batch = pending.pop()
        try:
            direct, selected = await _resolve_batch(
                files,
                read,
                batch,
                user_id=user_id,
                session_factory=session_factory,
                owners=owners,
            )
        except ReaderSqlAdmissionError as exc:
            discard_reader_failure_frames(exc)
            if len(batch) <= 1:
                raise
            midpoint = len(batch) // 2
            pending.extend((batch[midpoint:], batch[:midpoint]))
            continue
        if direct != direct_ids:
            raise _busy()
        matched.update(selected)
    return matched


async def read_history_lookup_ids(files, read, *, user_id, session_factory, owners):
    """Resolve referenced paths, then leave latest-row selection to its SQL owner.

    Source IDs are stable across repeat lookups; timestamps are not. Inspect every
    candidate page and charge every matching ID instead of prematurely pruning
    sources by their observed latest row. The final ordinary query still chooses
    the global latest 3000 matching rows, including concurrent timestamp changes
    and deletions. Newly introduced sources behind the cursor await the next read.
    Matching IDs survive as one byte-admitted SQL membership bind, not an expanded
    parameter list or Python set. No candidate count is used as a row-window cap.
    """
    direct_ids, _ = await _resolve_batch(
        files, read, (), user_id=user_id, session_factory=session_factory, owners=owners
    )
    selection = LookupSourceSelectionBuilder(files, owners)
    after = snapshot = rows = candidates = selected = None
    cursor_owner = AsyncExitStack()
    try:
        await selection.append(tuple(sorted(direct_ids)))
        while True:
            page = AsyncExitStack()
            try:
                statement = overlays.lookup_alias_candidates_statement(
                    read.source_id,
                    user_id=user_id,
                    item_id=read.indexed.managed_item_id,
                    direct_ids=tuple(sorted(direct_ids)),
                    after=after,
                    maximum=_CANDIDATES_PER_PAGE,
                )
                async with open_async_session(session_factory) as db:
                    await recheck_managed_epub_read(db, user_id=user_id, read=read)
                    snapshot = await read_reader_control_rows(
                        db, statement, read_cache=files.read_cache, owners=page
                    )
                rows = await files.work.run(_ordered_candidates, snapshot)
                if not rows:
                    break
                candidates = tuple(row[0] for row in rows)
                selected = await _matching_page(
                    files,
                    read,
                    candidates,
                    direct_ids=direct_ids,
                    user_id=user_id,
                    session_factory=session_factory,
                    owners=page,
                )
                # The stable source cursor supplies each candidate once. Direct
                # IDs already have membership, and SQL IN tolerates duplicates.
                await selection.append(
                    tuple(value for value in candidates if value in selected)
                )
                if rows[-1][0] == after:
                    raise _busy()
                next_cursor = AsyncExitStack()
                next_cursor.enter_context(
                    files.read_cache.reserve(64 * 1024 + _id_charge((rows[-1][0],)))
                )
                after = rows[-1][0]
                snapshot = rows = candidates = selected = None
                await cursor_owner.aclose()
                cursor_owner = next_cursor
            except BaseException as exc:
                snapshot = rows = candidates = selected = None
                discard_reader_failure_frames(exc)
                raise
            finally:
                snapshot = rows = candidates = selected = None
                await page.aclose()
        return await selection.finish()
    except BaseException as exc:
        after = snapshot = rows = candidates = selected = None
        discard_reader_failure_frames(exc)
        raise
    finally:
        after = snapshot = rows = candidates = selected = None
        selection.discard()
        await cursor_owner.aclose()
