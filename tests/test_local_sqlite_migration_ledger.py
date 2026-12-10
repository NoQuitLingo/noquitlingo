import pytest
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import local_schema
from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas


def _engine(path):
    url = f"sqlite+aiosqlite:///{path.as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    return engine


async def _history(conn):
    return [
        tuple(row)
        for row in await conn.execute(
            text(
                "SELECT revision, name, applied_at FROM local_schema_migrations ORDER BY revision"
            )
        )
    ]


@pytest.mark.asyncio
async def test_revision_39_preserves_global_review_and_receipt_then_allows_episode_scopes(
    tmp_path,
):
    from sqlalchemy.exc import IntegrityError
    from app.db.podcast_review_scope_v1 import downgrade_podcast_review_scope_v1

    engine = _engine(tmp_path / "v38-review-upgrade.db")
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as conn:
            await conn.run_sync(downgrade_podcast_review_scope_v1)
            await conn.execute(
                text("DELETE FROM local_schema_migrations WHERE revision >= 39")
            )
            await conn.execute(
                text(
                    "INSERT INTO podcast_review_sessions (id,user_id,queue_kind,status) VALUES (7,'owner','new','active')"
                )
            )
            await conn.execute(
                text(
                    "INSERT INTO local_command_receipts (user_id,operation_id,domain,payload_hash,result,created_at) VALUES ('owner','original-operation','podcast-clip','original-digest',:result,CURRENT_TIMESTAMP)"
                ),
                {"result": '{"session_id":7}'},
            )
            original = await _history(conn)
        await local_schema.ensure_local_sqlite_schema(engine)
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as conn:
            assert (await _history(conn))[: len(original)] == original
            assert (
                await conn.execute(
                    text("SELECT id,scope_key,status FROM podcast_review_sessions")
                )
            ).one() == (7, "global", "active")
            assert (
                await conn.execute(
                    text(
                        "SELECT operation_id,payload_hash,result FROM local_command_receipts"
                    )
                )
            ).one() == ("original-operation", "original-digest", '{"session_id":7}')
            await conn.execute(
                text(
                    "INSERT INTO podcast_review_sessions (user_id,queue_kind,scope_key,status) VALUES ('owner','new','episode:1','active'),('owner','new','episode:2','active')"
                )
            )
        async with engine.begin() as conn:
            with pytest.raises(IntegrityError):
                await conn.execute(
                    text(
                        "INSERT INTO podcast_review_sessions (user_id,queue_kind,scope_key,status) VALUES ('owner','new','episode:1','active')"
                    )
                )
        async with engine.connect() as conn:
            assert await conn.scalar(text("PRAGMA integrity_check")) == "ok"
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_revision_41_does_not_backfill_client_playback_duration(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(
        local_schema,
        "LOCAL_SCHEMA_REVISIONS",
        tuple(row for row in local_schema.LOCAL_SCHEMA_REVISIONS if row[0] <= 41),
    )
    engine = _engine(tmp_path / "v40-podcast-duration.db")
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as conn:
            await conn.execute(
                text("ALTER TABLE podcast_episodes DROP COLUMN rss_duration_seconds")
            )
            await conn.execute(
                text("DELETE FROM local_schema_migrations WHERE revision = 41")
            )
            await conn.execute(
                text(
                    "INSERT INTO podcast_feeds (id,rss_url,title) VALUES (1,'https://example.com/feed','Feed')"
                )
            )
            await conn.execute(
                text(
                    "INSERT INTO podcast_episodes (id,feed_id,guid,title,audio_url,duration_seconds,transcript_status) "
                    "VALUES (1,1,'item','Episode','https://example.com/audio.mp3',15,'none')"
                )
            )
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            assert (
                await conn.execute(
                    text(
                        "SELECT duration_seconds,rss_duration_seconds FROM podcast_episodes"
                    )
                )
            ).one() == (15, None)
            assert (await _history(conn))[-1][:2] == (41, "podcast-rss-duration-v1")
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_revision_six_preserves_historical_ocr_jobs_with_unknown_document(
    tmp_path,
):
    engine = _engine(tmp_path / "v5-upgrade.db")
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as conn:
            await conn.execute(
                text("ALTER TABLE content_ocr_jobs DROP COLUMN document_revision")
            )
            await conn.execute(
                text("DELETE FROM local_schema_migrations WHERE revision>=6")
            )
            await conn.execute(
                text(
                    "INSERT INTO content_ocr_jobs (id, user_id, source_type, source_id, target_scope, trigger, status, total_targets, processed_targets, ready_targets, no_text_targets, failed_targets, force_rescan) VALUES (1, 'owner', 'comic', 'comic:book:0', 'item', 'manual_item_batch', 'completed', 12, 12, 12, 0, 0, 0)"
                )
            )
            original = await _history(conn)
        await local_schema.ensure_local_sqlite_schema(engine)
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            assert (await _history(conn))[:5] == original
            assert (
                await conn.execute(
                    text(
                        "SELECT status, processed_targets, document_revision FROM content_ocr_jobs"
                    )
                )
            ).one() == ("completed", 12, None)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_revision_seven_adds_content_upload_tables_without_rebuilding_data(
    tmp_path,
):
    engine = _engine(tmp_path / "v6-upload-upgrade.db")
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as conn:
            await conn.execute(text("DROP TABLE content_upload_claims"))
            await conn.execute(text("DROP TABLE content_upload_assets"))
            await conn.execute(
                text("DELETE FROM local_schema_migrations WHERE revision>=7")
            )
            await conn.execute(text("CREATE TABLE retained_upload_test (body TEXT)"))
            await conn.execute(
                text("INSERT INTO retained_upload_test VALUES ('retained')")
            )
            original = await _history(conn)

        await local_schema.ensure_local_sqlite_schema(engine)
        await local_schema.ensure_local_sqlite_schema(engine)

        async with engine.begin() as conn:
            assert (await _history(conn))[:6] == original
            assert len(await _history(conn)) == len(local_schema.LOCAL_SCHEMA_REVISIONS)
            assert (
                await conn.scalar(text("SELECT body FROM retained_upload_test"))
                == "retained"
            )
            await conn.execute(
                text(
                    "INSERT INTO content_upload_assets "
                    "(id, sha256, format, media_type, size_bytes, status, "
                    "error_retryable, created_at, updated_at) VALUES "
                    "('asset', :sha256, 'epub', 'application/epub+zip', 10, "
                    "'queued', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                ),
                {"sha256": "c" * 64},
            )
            await conn.execute(
                text(
                    "INSERT INTO content_upload_claims "
                    "(id, asset_id, user_id, original_filename, created_at, updated_at) "
                    "VALUES ('claim', 'asset', 'local:test', 'book.epub', "
                    "CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                )
            )
            assert (
                await conn.scalar(text("SELECT COUNT(*) FROM content_upload_claims"))
                == 1
            )
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_revision_nine_adds_rss_and_versioned_basket_state_without_data_loss(
    tmp_path,
):
    engine = _engine(tmp_path / "v8-audiobook-upgrade.db")
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    "INSERT INTO study_basket_states "
                    "(user_id, source_type, content_id, lookup_items, "
                    "bookmarked_sentences, unclear_marks) VALUES "
                    "('owner', 'audiobook', 'legacy-book', '[]', "
                    "'[{\"key\":\"legacy\"}]', '[]')"
                )
            )
            for table in (
                "audiobook_prepared_transcripts",
                "audiobook_subscriptions",
                "audiobook_feed_aliases",
                "audiobook_feeds",
                "audiobook_progress_mutations",
            ):
                await conn.execute(text(f"DROP TABLE {table}"))
            for column in (
                "track_id",
                "media_revision",
                "source_kind",
            ):
                await conn.execute(
                    text(
                        f"ALTER TABLE audiobook_transcription_jobs DROP COLUMN {column}"
                    )
                )
            for column in ("version", "tombstones", "applied_mutation_ids"):
                await conn.execute(
                    text(f"ALTER TABLE study_basket_states DROP COLUMN {column}")
                )
            await conn.execute(
                text("DELETE FROM local_schema_migrations WHERE revision>=9")
            )
            original = await _history(conn)

        await local_schema.ensure_local_sqlite_schema(engine)
        await local_schema.ensure_local_sqlite_schema(engine)

        async with engine.connect() as conn:
            assert (await _history(conn))[:8] == original
            assert [
                row[1]
                for row in await conn.execute(
                    text("PRAGMA table_info(study_basket_states)")
                )
            ][-3:] == ["version", "tombstones", "applied_mutation_ids"]
            retained = (
                await conn.execute(
                    text(
                        "SELECT content_id, bookmarked_sentences, version, "
                        "tombstones, applied_mutation_ids "
                        "FROM study_basket_states"
                    )
                )
            ).one()
            assert retained == (
                "legacy-book",
                '[{"key":"legacy"}]',
                0,
                "{}",
                "[]",
            )
            assert await conn.scalar(text("SELECT COUNT(*) FROM audiobook_feeds")) == 0
            tables = {
                row[0]
                for row in await conn.execute(
                    text("SELECT name FROM sqlite_master WHERE type='table'")
                )
            }
            assert "audiobook_audio_assets" not in tables
            assert "audiobook_audio_sources" not in tables
            transcript_columns = {
                row[1]
                for row in await conn.execute(
                    text("PRAGMA table_info(audiobook_prepared_transcripts)")
                )
            }
            assert "source_revision" in transcript_columns
            assert "audio_asset_id" not in transcript_columns
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("fail_before_ledger", [False, True])
async def test_revision_ten_preserves_inventory_and_atomically_records_ownership_schema(
    tmp_path,
    fail_before_ledger,
    monkeypatch,
):
    from tests.helpers.legacy_ownership import seed_inventory, snapshot

    # Pin the historical target; the full entry conversion later removes this
    # preparatory column and has its own non-empty preservation/reopen coverage.
    monkeypatch.setattr(
        local_schema, "LOCAL_SCHEMA_REVISIONS", local_schema.LOCAL_SCHEMA_REVISIONS[:10]
    )
    engine = _engine(tmp_path / "v9-ownership.db")
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        await seed_inventory(engine)
        async with engine.begin() as conn:
            await conn.execute(text("DROP INDEX idx_source_items_owner_source"))
            await conn.execute(
                text("ALTER TABLE source_items DROP COLUMN owner_user_id")
            )
            await conn.execute(
                text("DELETE FROM local_schema_migrations WHERE revision>=10")
            )
            original_history = await _history(conn)
        before = await snapshot(engine)

        if fail_before_ledger:

            def reject_ledger(
                _conn, _cursor, statement, _parameters, _context, _executemany
            ):
                if "INSERT INTO local_schema_migrations" in statement:
                    raise RuntimeError("injected ownership ledger failure")

            event.listen(engine.sync_engine, "before_cursor_execute", reject_ledger)
            try:
                with pytest.raises(RuntimeError, match="injected"):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                event.remove(engine.sync_engine, "before_cursor_execute", reject_ledger)
            await engine.dispose()
            async with engine.connect() as conn:
                assert await _history(conn) == original_history
                columns = {
                    row[1]
                    for row in await conn.execute(
                        text("PRAGMA table_info(source_items)")
                    )
                }
                assert "owner_user_id" not in columns
                assert (
                    await conn.scalar(
                        text(
                            "SELECT count(*) FROM sqlite_master WHERE name='idx_source_items_owner_source'"
                        )
                    )
                    == 0
                )
            assert await snapshot(engine) == before

        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        assert await snapshot(engine) == before
        async with engine.connect() as conn:
            assert (await _history(conn))[:9] == original_history
            assert len(await _history(conn)) == len(local_schema.LOCAL_SCHEMA_REVISIONS)
            assert (
                await conn.scalar(
                    text(
                        "SELECT count(*) FROM source_items WHERE owner_user_id IS NOT NULL"
                    )
                )
                == 0
            )
            assert await conn.scalar(text("PRAGMA quick_check")) == "ok"
            assert (
                await conn.execute(text("PRAGMA foreign_key_check"))
            ).first() is None
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_reopen_does_not_repeat_migrations_or_rewrite_ledger(
    tmp_path, monkeypatch
):
    engine = _engine(tmp_path / "repeat.db")
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            original = await _history(conn)
        assert [row[:2] for row in original] == list(
            local_schema.LOCAL_SCHEMA_REVISIONS
        )
        await engine.dispose()

        async def must_not_run(_):
            raise AssertionError("A recorded migration must not run again")

        monkeypatch.setattr(
            local_schema, "_migrate_legacy_sentence_review", must_not_run
        )
        monkeypatch.setattr(
            local_schema, "_migrate_legacy_reading_review", must_not_run
        )
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            assert await _history(conn) == original
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_revision_four_upgrades_recorded_v3_without_rebuilding_business_data(
    tmp_path,
):
    engine = _engine(tmp_path / "v3-upgrade.db")
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as conn:
            await conn.execute(text("DROP TABLE audiobook_transcription_jobs"))
            await conn.execute(
                text("DELETE FROM local_schema_migrations WHERE revision>=4")
            )
            await conn.execute(text("CREATE TABLE retained (body TEXT NOT NULL)"))
            await conn.execute(text("INSERT INTO retained VALUES ('my note')"))
            original = await _history(conn)
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            assert (await _history(conn))[:3] == original
            assert len(await _history(conn)) == len(local_schema.LOCAL_SCHEMA_REVISIONS)
            assert await conn.scalar(text("SELECT body FROM retained")) == "my note"
            assert (
                await conn.scalar(
                    text("SELECT COUNT(*) FROM audiobook_transcription_jobs")
                )
                == 0
            )
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_revision_five_stamps_legacy_transcript_without_rewriting_payload(
    tmp_path,
):
    engine = _engine(tmp_path / "v4-upgrade.db")
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as conn:
            await conn.execute(
                text("ALTER TABLE podcast_episodes DROP COLUMN transcript_revision")
            )
            await conn.execute(
                text("DELETE FROM local_schema_migrations WHERE revision>=5")
            )
            await conn.execute(
                text(
                    "INSERT INTO podcast_feeds (id, rss_url, title) VALUES (1, 'https://fixture.invalid/feed', 'Retained feed')"
                )
            )
            payloads = [
                None,
                "null",
                "[]",
                "[ ]",
                '[{"text":"Retained transcript","start_time":0,"end_time":1}]',
            ]
            for episode_id, payload in enumerate(payloads, 1):
                await conn.execute(
                    text(
                        "INSERT INTO podcast_episodes (id, feed_id, guid, title, audio_url, transcript_status, transcript_segments) VALUES (:id, 1, :guid, 'Retained episode', 'https://fixture.invalid/audio', 'processing', :payload)"
                    ),
                    {"id": episode_id, "guid": str(episode_id), "payload": payload},
                )
            original = await _history(conn)
        await local_schema.ensure_local_sqlite_schema(engine)
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            rows = (
                await conn.execute(
                    text(
                        "SELECT transcript_segments, transcript_revision FROM podcast_episodes ORDER BY id"
                    )
                )
            ).all()
            assert [row[0] for row in rows] == payloads
            assert [row[1] for row in rows] == ["missing"] * 4 + ["legacy"]
            assert (await _history(conn))[:4] == original
            assert len(await _history(conn)) == len(local_schema.LOCAL_SCHEMA_REVISIONS)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_failure_rolls_back_ddl_data_and_all_versions_before_successful_rerun(
    tmp_path, monkeypatch
):
    engine = _engine(tmp_path / "failure.db")
    original_conversion = local_schema._migrate_legacy_reading_review
    try:
        async with engine.begin() as conn:
            await conn.execute(text("CREATE TABLE authored (body TEXT NOT NULL)"))
            await conn.execute(
                text("INSERT INTO authored VALUES ('retained user text')")
            )
            await conn.execute(
                text(
                    "CREATE TABLE local_schema_metadata "
                    "(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)"
                )
            )
            await conn.execute(
                text(
                    "INSERT INTO local_schema_metadata VALUES "
                    "('schema_marker', 'desktop-local-sqlite-v3', '2026-08-01T00:00:00Z')"
                )
            )

        async def fail_after_changes(conn):
            # A failure after earlier revisions and destructive DDL must not
            # leave the schema partially advanced, even after closing/reopening.
            await conn.execute(text("DROP TABLE authored"))
            await conn.execute(text("CREATE TABLE interrupted (id INTEGER)"))
            raise RuntimeError("injected migration failure")

        monkeypatch.setattr(
            local_schema, "_migrate_legacy_reading_review", fail_after_changes
        )
        with pytest.raises(RuntimeError, match="injected"):
            await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        async with engine.connect() as conn:
            assert (
                await conn.scalar(text("SELECT body FROM authored"))
                == "retained user text"
            )
            tables = set(
                (
                    await conn.execute(
                        text("SELECT name FROM sqlite_master WHERE type='table'")
                    )
                ).scalars()
            )
            assert tables == {"authored", "local_schema_metadata"}
            assert (
                await conn.scalar(text("SELECT value FROM local_schema_metadata"))
                == "desktop-local-sqlite-v3"
            )

        monkeypatch.setattr(
            local_schema, "_migrate_legacy_reading_review", original_conversion
        )
        await local_schema.ensure_local_sqlite_schema(engine)
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            assert len(await _history(conn)) == len(local_schema.LOCAL_SCHEMA_REVISIONS)
            assert (
                await conn.scalar(text("SELECT body FROM authored"))
                == "retained user text"
            )
            assert await conn.scalar(text("PRAGMA quick_check")) == "ok"
    finally:
        await engine.dispose()


@pytest.mark.parametrize(
    "tamper",
    [
        "INSERT INTO local_schema_migrations VALUES (999, 'future', 'future')",
        "DELETE FROM local_schema_migrations WHERE revision=2",
        "UPDATE local_schema_migrations SET name='changed' WHERE revision=2",
        "UPDATE local_schema_metadata SET value='desktop-local-sqlite-v99'",
    ],
)
@pytest.mark.asyncio
async def test_unknown_or_non_prefix_history_fails_without_modifying_state(
    tmp_path, tamper
):
    engine = _engine(tmp_path / "unsupported.db")
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as conn:
            await conn.execute(text(tamper))
            before = await _history(conn)
        with pytest.raises(RuntimeError, match="newer release|migration history"):
            await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            assert await _history(conn) == before
    finally:
        await engine.dispose()
