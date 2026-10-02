"""Live, separately admitted account state for an already inspected EPUB unit.

Chapter text/TOC never enter this module. Domain owners retain normalization,
mastery, aliases, progress and neighbor policy. SQL returns byte-gated raw scalar
snapshots; blocking decoding/projection happens only after each session closes.
"""

from contextlib import AsyncExitStack

from app.core.db import open_async_session
from app.services.content.core import (
    content_bundle_overlay_service as overlays,
    reading_bootstrap_service as bootstrap,
)
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    discard_reader_failure_frames,
    read_reader_control_rows,
    read_reader_rows,
    read_reader_transport_rows,
)
from app.services.content.reading.epub_study_pages import prepare_paged_study_projection
from app.services.content.reading.epub_study_projection import (
    prepare_study_projection,
    read_study_projection,
)
from app.services.content.reading.managed_epub_read import recheck_managed_epub_read
from app.services.core.cache_service import cache_service
from app.services.core.managed_storage import StorageError
from app.services.learning.lexical_mastery_service import (
    mastered_lexical_keys_statement,
    project_mastered_lexical_keys,
)

_MASTERY_KEYS_PER_QUERY = 128


def _project_lookup_ids(aliases, source_id):
    lookup_ids = overlays.project_lookup_source_ids(aliases.decode(), source_id)
    # IDs are used as raw SQL parameters, not learning text. Include string
    # widening/copies, set capacity and later bind controls without encoding a
    # second complete inventory just to measure it.
    charge = 64 * 1024 + sum(1024 + len(value) * 8 for value in lookup_ids)
    return lookup_ids, charge


async def _read_lookup_ids(files, read, *, user_id, session_factory, owners):
    statement = overlays.lookup_alias_statement(
        read.source_id, user_id=user_id, item_id=read.indexed.managed_item_id
    )
    if statement is None:
        return {read.source_id}
    async with AsyncExitStack() as inputs:
        aliases = lookup_ids = None
        try:
            async with open_async_session(session_factory) as db:
                await recheck_managed_epub_read(db, user_id=user_id, read=read)
                aliases = await read_reader_control_rows(
                    db,
                    statement,
                    read_cache=files.read_cache,
                    owners=inputs,
                    json_columns=(0,),
                )
            lookup_ids, charge = await files.work.run(
                _project_lookup_ids, aliases, read.source_id
            )
            owners.enter_context(files.read_cache.reserve(charge))
            # Only admitted equivalent IDs survive into study SQL. The full
            # graph and all resolver temporaries retire before its RAM owner.
            aliases = None
            return lookup_ids
        except BaseException as exc:
            aliases = lookup_ids = None
            discard_reader_failure_frames(exc)
            raise


async def _read_study(files, read, statements, *, user_id, session_factory, owners):
    try:
        return await _read_complete_study(
            files,
            read,
            statements,
            user_id=user_id,
            session_factory=session_factory,
            owners=owners,
        )
    except ReaderSqlAdmissionError as exc:
        # Only untouched SQL preflight refusal changes the read plan. The inner
        # owner has drained/dropped any earlier snapshots before releasing RAM.
        discard_reader_failure_frames(exc)
    async with prepare_paged_study_projection(
        files, read, statements, user_id=user_id, session_factory=session_factory
    ) as prepared:
        return await read_study_projection(files, prepared, owners=owners)


async def _read_complete_study(
    files, read, statements, *, user_id, session_factory, owners
):
    # Complete the existing three selections in the same short SQL phase. Raw
    # strings and one expanded row per selection are charged independently of
    # the deduplicated output; no SQL session may span scratch/file work.
    async with AsyncExitStack() as inputs:
        records = None
        try:
            async with open_async_session(session_factory) as db:
                await recheck_managed_epub_read(db, user_id=user_id, read=read)
                records = [
                    await read_reader_transport_rows(
                        db,
                        statement,
                        read_cache=files.read_cache,
                        owners=inputs,
                        json_columns=json_columns,
                    )
                    for statement, json_columns in zip(
                        statements, ((0, 1), (), (3,)), strict=True
                    )
                ]
            async with prepare_study_projection(files, records) as prepared:
                # The prepared owner has also dropped its input references.
                # Retire transport/row charges before admitting reduced output.
                records = None
                await inputs.aclose()
                return await read_study_projection(files, prepared, owners=owners)
        except BaseException as exc:
            # Failed/canceled workers have drained. Hidden Future tracebacks
            # must not retain a raw history after its reservation is retired.
            records = None
            discard_reader_failure_frames(exc)
            raise


def _exclude_mastered(overlay, snapshots, candidate_keys):
    return overlays.exclude_mastered_study_highlights(
        overlay,
        project_mastered_lexical_keys(
            row for snapshot in snapshots for row in snapshot.decode()
        ),
        candidate_keys=candidate_keys,
    )


def _payload(read, facts, overlay, resume, navigation, content_version):
    navigation_rows = navigation.decode()
    indexed = bootstrap.project_indexed_reader_navigation(
        navigation_rows[0] if navigation_rows else None
    )
    # This is an indexed managed read. Missing indexed neighbors/current unit
    # cannot invite whole-TOC fallback or silently claim there are no neighbors.
    if indexed is None:
        raise StorageError("storage.invalid_reference")
    resume_rows = resume.decode()
    metadata = overlays.project_resume_overlay_metadata(
        resume_rows[0] if resume_rows else None, facts.progress_total
    )
    return {
        "id": read.source_id,
        "source_type": "epub",
        "metadata": {"artifact_key": facts.core_revision, **metadata},
        "study_highlights": overlay["study_highlights"],
        "unclear_sentences": overlay["unclear_sentences"],
        "reader_bootstrap": bootstrap.build_reader_bootstrap(
            payload={},
            source_id=read.source_id,
            core_revision=facts.core_revision,
            study_revision=f"content:{content_version}",
            lookup_count=overlay["lookup_count"],
            lookup_count_capped=overlay["lookup_count_capped"],
            indexed_navigation=indexed,
        ),
    }


async def read_epub_state_data(files, read, facts, *, user_id, session_factory, owners):
    """Read fresh account data; caller retains owners through response teardown.

    These snapshots deliberately bypass the unaccounted legacy overlay cache.
    Capacity failures are retryable and never become empty successful state.
    Repetitive histories reduce row-wise into private scratch before final output
    admission. If complete raw transport cannot fit, frozen membership and live
    guarded pages feed a sealed private spool. Individual rows, metadata inventory
    and final output still need shared capacity; no mandatory state is truncated.
    """
    if (
        facts.source_id != read.source_id
        or facts.core_revision != read.chapter.revision
    ):
        raise StorageError("storage.invalid_reference")

    async def snapshot(db, statement, json_columns=()):
        return await read_reader_rows(
            db,
            statement,
            read_cache=files.read_cache,
            owners=owners,
            json_columns=json_columns,
        )

    lookup_ids = await _read_lookup_ids(
        files, read, user_id=user_id, session_factory=session_factory, owners=owners
    )

    statements = overlays.study_overlay_statements(user_id, read.source_id, lookup_ids)
    overlay = await _read_study(
        files,
        read,
        statements,
        user_id=user_id,
        session_factory=session_factory,
        owners=owners,
    )

    candidate_keys = await files.work.run(
        overlays.study_highlight_lexical_keys, overlay
    )
    # Only exact keys that exclusion can consume are relevant. Bound SQL bind
    # count independently of bytes, and retain each guarded result reservation.
    # An unrelated giant mastery inventory must not become reader working data.
    mastered = []
    async with open_async_session(session_factory) as db:
        for offset in range(0, len(candidate_keys), _MASTERY_KEYS_PER_QUERY):
            mastered.append(
                await snapshot(
                    db,
                    mastered_lexical_keys_statement(
                        user_id,
                        keys=candidate_keys[offset : offset + _MASTERY_KEYS_PER_QUERY],
                    ),
                )
            )
        resume = await snapshot(
            db, overlays.resume_overlay_statement(user_id, read.source_id)
        )
        navigation = await snapshot(
            db, bootstrap.indexed_reader_navigation_statement(read.source_id)
        )
    if candidate_keys:
        await files.work.run(_exclude_mastered, overlay, mastered, candidate_keys)
    content_version = await cache_service.get_version("content", user_id)
    return await files.work.run(
        _payload, read, facts, overlay, resume, navigation, content_version
    )
