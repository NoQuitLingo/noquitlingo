"""Live, separately admitted account state for an already inspected EPUB unit.

Chapter text/TOC never enter this module. Domain owners retain normalization,
mastery, aliases, progress and neighbor policy. SQL returns byte-gated raw scalar
snapshots; blocking decoding/projection happens only after each session closes.
"""

from app.core.db import open_async_session
from app.services.content.core import (
    content_bundle_overlay_service as overlays,
    reading_bootstrap_service as bootstrap,
)
from app.services.content.core.reader_sql_snapshot import read_reader_rows
from app.services.content.reading.managed_epub_read import recheck_managed_epub_read
from app.services.core.cache_service import cache_service
from app.services.core.managed_storage import StorageError
from app.services.learning.lexical_mastery_service import (
    mastered_lexical_keys_statement,
    project_mastered_lexical_keys,
)

_MASTERY_KEYS_PER_QUERY = 128


def _project_study(snapshots):
    return overlays.project_study_overlay(*(rows.decode() for rows in snapshots))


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
    Large account values/SQL titles still need sufficient shared read admission;
    no fixed number of rows is treated as a byte bound.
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

    alias_statement = overlays.lookup_alias_statement(read.source_id)
    if alias_statement is not None:
        async with open_async_session(session_factory) as db:
            await recheck_managed_epub_read(db, user_id=user_id, read=read)
            aliases = await snapshot(db, alias_statement, (0,))
        lookup_ids = await files.work.run(
            lambda: overlays.project_lookup_source_ids(aliases.decode(), read.source_id)
        )
    else:
        lookup_ids = {read.source_id}

    statements = overlays.study_overlay_statements(user_id, read.source_id, lookup_ids)
    async with open_async_session(session_factory) as db:
        await recheck_managed_epub_read(db, user_id=user_id, read=read)
        records = [
            await snapshot(db, statement, json_columns)
            for statement, json_columns in zip(
                statements, ((0, 1), (), (3,)), strict=True
            )
        ]
    overlay = await files.work.run(_project_study, records)
    del records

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
