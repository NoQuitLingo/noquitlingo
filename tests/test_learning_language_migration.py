"""Shared PostgreSQL / desktop upgrade contract, with pre-language SQL writers."""

import hashlib
import json

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import learning_language_v1 as migration
from app.db.local_recovery_archive import _validate_database
from app.db.local_schema import ensure_local_sqlite_schema
from app.db.pragmas import install_sqlite_pragmas
from app.db.sqlite_schema_transaction import sqlite_schema_transaction


@pytest.mark.parametrize("deleted", [False, True])
def test_preflight_rejects_unreadable_legacy_basket_kind(deleted):
    from app.db.learning_keys_v1 import basket_values

    text = "ice\u00a0cream"
    key = f"word:{text}"
    row = {
        "lookup_items": [] if deleted else [{"key": key, "kind": "word", "text": text}],
        "tombstones": {json.dumps(["lookup_items", key]): 2} if deleted else {},
    }
    with pytest.raises(ValueError, match="conflicting basket classification"):
        basket_values(row)


def seed_legacy_learning(connection):
    for statement in (
        """INSERT INTO vocab_learning_logs
           (id,user_id,word,lookup_key,lookup_count,source_type,source_id,context_sentence,
            audio_timestamp,source_title_snapshot,first_looked_up_at,last_looked_up_at) VALUES
           (17,'u','Straße   CAFÉ','old-key',4,'rss',
            'https://Example.test/A/?z=1&utm_source=ads&a=2#top',' Une   Idée! ',
            14,'Title','2025-01-01','2025-03-01'),
           (21,'u','Straße   CAFÉ','other-context',2,'rss',NULL,'Other',
            NULL,NULL,'2025-02-01','2025-04-01')""",
        """INSERT INTO user_mastered_lexical_items (id,user_id,item_type,canonical_text)
           VALUES (12,'u','word','pivot')""",
        """INSERT INTO user_wordbooks (id,user_id,lifetime_id,name,comparison_name,is_active)
           VALUES (13,'u','2313bc42-f5ad-4d8e-b185-cc019d260487','My List','my list',false)""",
        """INSERT INTO user_wordbook_entries (id,book_id,kind,display_text,comparison_value)
           VALUES (23,13,'word','Pivot','pivot')""",
        """INSERT INTO review_schedules (id,status,due_at,fsrs_state,fsrs_stability)
           VALUES (30,'paused','2026-03-01','review',3.5)""",
        """INSERT INTO review_transitions
           (id,schedule_id,rating,answered_at,rating_mapper_version,scheduler_version)
           VALUES (32,30,'Hard','2026-01-01','v1','v2')""",
        """INSERT INTO reading_review_targets
           (id,user_id,schedule_id,source_id,source_type,sentence_index,sentence_text,
            material_status,kind,lexical_key,enrolled_at)
           VALUES ('41473728-5ec0-4784-b2b8-013db4163d82','u',30,'epub:book:0','epub',0,'Pivot now.',
                   'unresolved','word','pivot','2025-01-01')""",
        """INSERT INTO reading_review_target_attempts
           (id,user_id,target_id,cycle,content_revision,rating_mapper_version)
           VALUES ('attempt','u','41473728-5ec0-4784-b2b8-013db4163d82',2,'old','v1')""",
        """INSERT INTO reading_review_target_help
           (user_id,attempt_id,event_id,sequence,kind) VALUES ('u','attempt','help',1,'hint')""",
        """INSERT INTO sentence_learning_records
           (id,user_id,source_type,source_id,sentence_index,initial_response,
            word_clicks,phrase_clicks,dwell_time_ms,word_count,diagnosed_patterns,interaction_log,confidence)
           VALUES (36,'u','epub','epub:book:0',0,'unclear','["Pivot"]','[]',100,2,'[]','[]',0)""",
        """INSERT INTO practice_days
           (id,user_id,local_date,timezone,status,session_count,total_minutes)
           VALUES (40,'u','2025-01-01','UTC','completed',1,15)""",
        """INSERT INTO local_command_receipts
           (user_id,operation_id,domain,payload_hash,result,created_at)
           VALUES ('u','operation','learning','digest','{"id":17}','2025-01-01')""",
        """INSERT INTO podcast_feeds (id,rss_url,title) VALUES (9,'https://feed.test','Feed')""",
        """INSERT INTO podcast_episodes (id,feed_id,guid,title,audio_url,transcript_status,transcript_revision)
           VALUES (10,9,'item','Episode','https://feed.test/1.mp3','none','today')""",
        """INSERT INTO podcast_review_evidence
           (user_id,episode_id,session_key,evidence_key,kind,observed_at,metadata)
           VALUES ('u',10,'session','key','lookup','2025-01-01','{"transcript_revision":"original"}')""",
        """INSERT INTO podcast_review_clips
           (user_id,episode_id,origin,clip_key,candidate_key,start_seconds,end_seconds,transcript,reasons,score)
           VALUES ('u',10,'recent_capture','clip','candidate',0,10,'Pivot now.','[]',1)""",
        r"""INSERT INTO study_basket_states
           (id,user_id,source_type,content_id,lookup_items,bookmarked_sentences,unclear_marks,
            version,tombstones,applied_mutation_ids)
           VALUES (50,'u','podcast','10',
                   '[{"key":"word:pivot","text":"Pivot","kind":"word","count":3,"source_id":"podcast:10"}]',
                   '[]','[]',7,'{"[\"lookup_items\",\"phrase:lost time\"]":6}','["seen"]')""",
    ):
        connection.exec_driver_sql(statement)


def check_upgraded_learning(connection, before):
    report = migration.preflight_learning_language_v1(connection, verify=True)
    assert report["fingerprint"] == before["projected_fingerprint"]
    assert report["rows"] == before["rows"]
    assert before["vocabulary_by_version"] == {"v1": 2}
    assert report["vocabulary_by_version"] == {"v2": 2}
    assert report["vocabulary_by_source"] == {"rss": 2}
    assert report["lookup_count"] == 6
    assert report["unresolved_targets"] == 1
    sql = connection.exec_driver_sql
    expected = hashlib.sha256(
        '["v2","en","phrase","strasse café","rss","https://example.test/A?a=2&z=1","une idée!"]'.encode()
    ).hexdigest()
    assert sql(
        "SELECT word, learning_language, item_type, canonical_text, lookup_key, lookup_count, "
        "audio_timestamp, context_sentence FROM vocab_learning_logs WHERE id=17"
    ).one() == (
        "Straße   CAFÉ",
        "en",
        "phrase",
        "strasse café",
        expected,
        4,
        14,
        " Une   Idée! ",
    )
    assert sql(
        "SELECT t.id,t.learning_language,t.schedule_id,s.status,s.fsrs_stability,a.cycle,h.kind "
        "FROM reading_review_targets t JOIN review_schedules s ON s.id=t.schedule_id "
        "JOIN reading_review_target_attempts a ON a.target_id=t.id "
        "JOIN reading_review_target_help h ON h.attempt_id=a.id"
    ).one() == (
        "41473728-5ec0-4784-b2b8-013db4163d82",
        "en",
        30,
        "paused",
        3.5,
        2,
        "hint",
    )
    assert sql(
        "SELECT b.id,b.lifetime_id,b.is_active,b.learning_language,e.id,e.display_text "
        "FROM user_wordbooks b JOIN user_wordbook_entries e ON e.book_id=b.id"
    ).one() == (13, "2313bc42-f5ad-4d8e-b185-cc019d260487", False, "en", 23, "Pivot")
    assert sql(
        "SELECT learning_language,transcript_revision FROM podcast_review_evidence"
    ).one() == ("en", "original")
    assert sql(
        "SELECT learning_language,transcript_revision,timed_spans FROM podcast_review_clips"
    ).one() == ("en", None, None)
    items, deleted, version = sql(
        "SELECT lookup_items,tombstones,version FROM study_basket_states"
    ).one()
    if isinstance(items, str):
        items, deleted = json.loads(items), json.loads(deleted)
    assert items == [
        {
            "key": '["v2","en","word","pivot"]',
            "kind": "word",
            "learning_language": "en",
            "text": "Pivot",
            "canonical_text": "pivot",
            "count": 3,
            "source_id": "podcast:10",
        }
    ]
    assert deleted == {
        r'["lookup_items","[\"v2\",\"en\",\"phrase\",\"lost time\"]"]': 6
    }
    assert version == 7

    inspector = sa.inspect(connection)
    for table, fields in migration.ADDED_COLUMNS.items():
        columns = {c["name"]: c for c in inspector.get_columns(table)}
        for field in fields:
            assert columns[field]["nullable"] is (field == "transcript_revision")
            assert columns[field]["default"] is None
    assert migration.upgrade_learning_language_v1(connection) == report
    with pytest.raises(RuntimeError, match="backup recovery"):
        migration.downgrade_empty_learning_language_v1(connection)

    sql(
        "INSERT INTO user_mastered_lexical_items (user_id,learning_language,item_type,canonical_text) "
        "VALUES ('u','fr','word','pivot')"
    )
    sql(
        "INSERT INTO review_schedules (id,status,due_at,fsrs_state) "
        "VALUES (31,'active','2026-04-01','learning')"
    )
    sql(
        "INSERT INTO reading_review_targets "
        "(id,user_id,learning_language,schedule_id,source_id,source_type,sentence_index,sentence_text,kind,lexical_key,enrolled_at) "
        "VALUES ('another-target','u','fr',31,'epub:book:0','epub',0,'Pivot now.','word','pivot','2026-03-01')"
    )
    sql(
        "INSERT INTO user_wordbooks (user_id,learning_language,lifetime_id,name,comparison_name,is_active) "
        "VALUES ('u','fr','different','My List','my list',true)"
    )
    sql(
        "INSERT INTO user_wordbook_entries (book_id,kind,display_text,comparison_value) "
        "VALUES (13,'phrase','Pivot','pivot')"
    )
    for invalid in ("'en'", "'und'", "NULL"):
        with pytest.raises(sa.exc.IntegrityError), connection.begin_nested():
            sql(
                "INSERT INTO user_mastered_lexical_items (user_id,learning_language,item_type,canonical_text) "
                f"VALUES ('u',{invalid},'word','pivot')"
            )


@pytest.fixture
async def desktop(tmp_path):
    path = tmp_path / "v46.sqlite"
    url = f"sqlite+aiosqlite:///{path.as_posix()}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        await ensure_local_sqlite_schema(engine)
        async with sqlite_schema_transaction(engine) as connection:
            await connection.run_sync(migration.downgrade_empty_learning_language_v1)
            await connection.exec_driver_sql(
                "ALTER TABLE podcast_review_clips DROP COLUMN timed_spans"
            )
            await connection.exec_driver_sql(
                "DELETE FROM local_schema_migrations WHERE revision>=47"
            )
            await connection.run_sync(seed_legacy_learning)
        yield engine, path
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_revision_47_restores_reconciles_and_reopens_after_full_disk(desktop):
    engine, path = desktop
    _validate_database(path, lambda: None, business=True)
    async with engine.connect() as connection:
        before = await connection.run_sync(migration.preflight_learning_language_v1)

    # Equal row counts must not hide a changed scheduling decision.
    with pytest.raises(RuntimeError, match="preflight changed"):
        async with sqlite_schema_transaction(engine) as connection:
            await connection.exec_driver_sql(
                "UPDATE review_schedules SET status='active' WHERE id=30"
            )
            await connection.run_sync(
                migration.upgrade_learning_language_v1,
                expected_fingerprint=before["fingerprint"],
            )

    def full_disk(_conn, _cursor, statement, *_):
        if "INSERT INTO local_schema_migrations" in statement:
            raise OSError(28, "No space left on device")

    sa.event.listen(engine.sync_engine, "before_cursor_execute", full_disk)
    try:
        with pytest.raises(OSError, match="No space"):
            await ensure_local_sqlite_schema(engine)
    finally:
        sa.event.remove(engine.sync_engine, "before_cursor_execute", full_disk)
    async with engine.connect() as connection:
        assert (await connection.exec_driver_sql("PRAGMA foreign_keys")).scalar() == 1
        assert (
            await connection.exec_driver_sql(
                "SELECT max(revision) FROM local_schema_migrations"
            )
        ).scalar() == 46
        assert (
            await connection.run_sync(migration.preflight_learning_language_v1)
            == before
        )
    await ensure_local_sqlite_schema(engine)
    await ensure_local_sqlite_schema(engine)
    _validate_database(path, lambda: None, business=True)
    async with sqlite_schema_transaction(engine) as connection:
        assert (
            await connection.exec_driver_sql(
                "SELECT name FROM local_schema_migrations WHERE revision=47"
            )
        ).one() == ("learning-language-v1",)
        await connection.run_sync(check_upgraded_learning, before)
        plan = await connection.exec_driver_sql(
            "EXPLAIN QUERY PLAN SELECT id FROM vocab_learning_logs WHERE user_id='u' "
            "AND learning_language='en' AND item_type='phrase' AND canonical_text='strasse café'"
        )
        assert "idx_vocab_log_user_lexical" in plan.one()[-1]


@pytest.mark.asyncio
async def test_legacy_collision_stops_before_a_merge_or_ledger_advance(
    desktop, monkeypatch
):
    engine, _ = desktop
    monkeypatch.setattr(migration, "_BATCH", 1)
    async with engine.begin() as connection:
        await connection.exec_driver_sql(
            "INSERT INTO vocab_learning_logs (id,user_id,word,lookup_key,source_type,context_sentence) "
            "VALUES (22,'u','STRASSE café','last','rss','other')"
        )
    with pytest.raises(RuntimeError, match="log IDs 21, 22"):
        await ensure_local_sqlite_schema(engine)
    async with engine.connect() as connection:
        assert (
            await connection.exec_driver_sql(
                "SELECT id,lookup_key FROM vocab_learning_logs ORDER BY id"
            )
        ).all() == [(17, "old-key"), (21, "other-context"), (22, "last")]
        assert (
            await connection.exec_driver_sql(
                "SELECT max(revision) FROM local_schema_migrations"
            )
        ).scalar() == 46
