from contextlib import closing
import io
import json
from pathlib import Path
import sqlite3
import struct
import subprocess
import sys
import zipfile

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import local_recovery_archive as recovery
from app.db import local_recovery_coordinator as coordinator
from app.db.local_recovery_lock import recovery_worker_lock
from app.db.local_schema import LOCAL_SCHEMA_REVISIONS, ensure_local_sqlite_schema
from app.db.pragmas import install_sqlite_pragmas
from app.models.content.content_orm import ContentNote
from app.models.core.local_sync_orm import DesktopLocalMutation


@pytest.fixture
async def recovery_source(tmp_path):
    business = tmp_path / "business.sqlite"
    url = f"sqlite+aiosqlite:///{business.as_posix()}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        await ensure_local_sqlite_schema(engine)
        async with async_sessionmaker(engine)() as db:
            db.add(
                ContentNote(
                    id="55555555-5555-4555-8555-555555555555",
                    user_id="local:profile_fixture",
                    source_type="epub",
                    source_id="epub:book:0",
                    item_id="book",
                    body="Private authored note",
                    quote="A source sentence",
                    locator={
                        "kind": "sentence",
                        "version": 1,
                        "sentence_index": 1,
                        "total_sentences": 5,
                        "sentence_text": "A source sentence",
                    },
                    version=1,
                )
            )
            db.add(
                DesktopLocalMutation(
                    user_id="local:profile_fixture",
                    client_mutation_id="pending-note",
                    mutation_class="versioned_user_authored_record",
                    domain="content",
                    entity_type="note",
                    entity_id="note-1",
                    operation="create",
                    payload_json={"body": "Pending local note"},
                    merge_rule="version_or_updated_at_conflict_detection",
                    upload_policy="mergeable",
                    sync_state="pending",
                )
            )
            await db.commit()
    finally:
        await engine.dispose()
    profile = tmp_path / "profile.sqlite"
    with closing(sqlite3.connect(profile)) as db:
        db.execute(
            "CREATE TABLE local_profiles (local_profile_id TEXT PRIMARY KEY, device_id TEXT NOT NULL, "
            "display_name TEXT NOT NULL, cloud_account_id TEXT, binding_state TEXT NOT NULL, "
            "created_at TEXT NOT NULL, updated_at TEXT NOT NULL)"
        )
        db.execute(
            "CREATE TABLE local_store_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)"
        )
        db.execute(
            "INSERT INTO local_profiles VALUES ('profile_fixture', 'device_fixture', 'My local identity', "
            "NULL, 'local_only', '2026-09-07T00:00:00Z', '2026-09-07T00:00:00Z')"
        )
        db.commit()
    content = tmp_path / "content"
    content.mkdir()
    (content / "book.epub").write_bytes(b"owned original content")
    dictionary = tmp_path / "dictionary"
    dictionary.mkdir()
    (dictionary / "manifest.json").write_bytes(b'{"owned":true}')
    staging = tmp_path / "staging"
    staging.mkdir()
    return {
        "business_database": business,
        "profile_database": profile,
        "roots": {"content": content, "dictionary": dictionary},
        "destination": tmp_path / "backup.noquitlingo-recovery",
        "expected_profile_id": "profile_fixture",
    }, staging


def _rewrite_archive(path, edit):
    with zipfile.ZipFile(path) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    edit(entries)
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_STORED) as archive:
        for name, value in entries.items():
            archive.writestr(name, value)


@pytest.mark.asyncio
async def test_full_archive_retains_profile_note_outbox_and_actual_content(
    recovery_source,
):
    source, parent = recovery_source
    result = recovery.create_recovery_archive(**source)
    assert result["profile"]["local_profile_id"] == "profile_fixture"
    assert result["profile"]["device_id"] == "device_fixture"
    assert result["file_count"] == 4
    staged = recovery.stage_recovery_archive(source["destination"], parent)
    directory = Path(staged["staging_path"])
    with closing(sqlite3.connect(directory / "databases/business.sqlite")) as db:
        assert db.execute("SELECT user_id, body FROM content_notes").fetchone() == (
            "local:profile_fixture",
            "Private authored note",
        )
        user, payload = db.execute(
            "SELECT user_id, payload_json FROM desktop_local_mutations"
        ).fetchone()
        assert user == "local:profile_fixture"
        assert json.loads(payload)["body"] == "Pending local note"
    assert (
        directory / "files/content/book.epub"
    ).read_bytes() == b"owned original content"
    assert (
        directory / "files/dictionary/manifest.json"
    ).read_bytes() == b'{"owned":true}'
    assert staged["manifest"]["roots"]["content"]["original_path"] == str(
        source["roots"]["content"]
    )
    assert source[
        "business_database"
    ].exists()  # Staging never installs/deletes active data.
    assert not list(source["destination"].parent.glob(".noquitlingo-recovery-*"))


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["modified", "extra", "missing", "view"])
async def test_recovery_requires_exact_current_write_protection_triggers(
    recovery_source, case
):
    source, _ = recovery_source
    with closing(sqlite3.connect(source["business_database"])) as db:
        if case in {"modified", "missing"}:
            db.execute("DROP TRIGGER account_guard_content_notes_insert")
        if case == "modified":
            db.execute(
                "CREATE TRIGGER account_guard_content_notes_insert "
                "BEFORE INSERT ON content_notes BEGIN SELECT 1; END"
            )
        elif case == "extra":
            db.execute(
                "CREATE TRIGGER fixture_extra AFTER UPDATE ON source_items "
                "BEGIN SELECT 1; END"
            )
        elif case == "view":
            db.execute("CREATE VIEW fixture_view AS SELECT 1")
        db.commit()
    with pytest.raises(
        recovery.RecoveryArchiveError, match="recovery.invalid_database"
    ):
        recovery.create_recovery_archive(**source)
    assert not source["destination"].exists()


@pytest.mark.parametrize(
    "case",
    [
        "checksum",
        "profile",
        "future",
        "traversal",
        "missing_database",
        "extra_member",
        "bad_root",
    ],
)
@pytest.mark.asyncio
async def test_tampered_archive_is_rejected_and_private_staging_is_removed(
    recovery_source, case
):
    source, parent = recovery_source
    recovery.create_recovery_archive(**source)

    def edit(entries):
        manifest = json.loads(entries["manifest.json"])
        if case == "checksum":
            entries["files/content/book.epub"] = b"bad content"
            for item in manifest["files"]:
                if item["path"] == "files/content/book.epub":
                    item["byte_size"] = len(b"bad content")
        elif case == "profile":
            manifest["profile"]["local_profile_id"] = "another_profile"
        elif case == "future":
            manifest["version"] = 99
        elif case == "traversal":
            entries["../outside"] = b"must not escape"
        elif case == "missing_database":
            del entries["databases/profile.sqlite"]
        elif case == "extra_member":
            entries["files/content/unlisted.exe"] = b"unlisted"
        elif case == "bad_root":
            manifest["roots"]["content"] = {"path_style": "posix", "original_path": "/"}
        entries["manifest.json"] = json.dumps(manifest).encode()

    _rewrite_archive(source["destination"], edit)
    with pytest.raises(recovery.RecoveryArchiveError):
        recovery.stage_recovery_archive(source["destination"], parent)
    assert list(parent.iterdir()) == []
    assert not (parent.parent / "outside").exists()


@pytest.mark.asyncio
async def test_changed_source_or_wrong_profile_cannot_publish(
    recovery_source, monkeypatch
):
    source, _ = recovery_source
    with pytest.raises(recovery.RecoveryArchiveError, match="profile_changed"):
        recovery.create_recovery_archive(
            **{**source, "expected_profile_id": "wrong_profile"}
        )
    assert not source["destination"].exists()
    original = recovery._copy_member

    def copy_and_change(archive, name, file, check):
        result = original(archive, name, file, check)
        if name == "files/content/book.epub":
            file.path.write_bytes(b"changed while backup was running")
        return result

    monkeypatch.setattr(recovery, "_copy_member", copy_and_change)
    with pytest.raises(recovery.RecoveryArchiveError, match="source_changed"):
        recovery.create_recovery_archive(**source)
    assert not source["destination"].exists()


@pytest.mark.asyncio
async def test_destination_scope_and_live_sqlite_tree_are_rejected(recovery_source):
    source, _ = recovery_source
    with pytest.raises(
        recovery.RecoveryArchiveError, match="destination_inside_content"
    ):
        recovery.create_recovery_archive(
            **{**source, "destination": source["roots"]["content"] / "recursive.zip"}
        )
    artifact = source["roots"]["dictionary"] / "artifact.sqlite"
    with closing(sqlite3.connect(artifact)) as db:
        db.execute("CREATE TABLE words (word TEXT)")
        db.commit()
    artifact.with_name("artifact.sqlite-wal").write_bytes(b"live SQLite side file")
    with pytest.raises(recovery.RecoveryArchiveError, match="source_busy"):
        recovery.create_recovery_archive(**source)
    assert not source["destination"].exists()


def test_oversized_zip64_directory_is_rejected_before_allocating_zip_members():
    count = recovery.MAX_FILES + 1
    record = struct.pack(
        "<4sQ2H2I4Q", b"PK\x06\x06", 44, 45, 45, 0, 0, count, count, 0, 0
    )
    locator = struct.pack("<4sIQI", b"PK\x06\x07", 0, 0, 1)
    end = struct.pack("<4s4H2IH", b"PK\x05\x06", 0, 0, 0xFFFF, 0xFFFF, 0, 0, 0)
    with pytest.raises(recovery.RecoveryArchiveError, match="archive_too_large"):
        recovery._check_zip_directory(io.BytesIO(record + locator + end))


def _record_older_schema(database, revision):
    """Restore the known additive boundaries, only on this test's fresh DB."""
    with closing(sqlite3.connect(database)) as db:
        if revision < 4:
            db.execute("DROP TABLE audiobook_transcription_jobs")
        if revision < 5:
            db.execute("ALTER TABLE podcast_episodes DROP COLUMN transcript_revision")
        if revision < 6:
            db.execute("ALTER TABLE content_ocr_jobs DROP COLUMN document_revision")
        if revision < 50:
            db.execute(
                "ALTER TABLE content_upload_claims DROP COLUMN quota_pending_month"
            )
            db.execute("ALTER TABLE content_upload_claims DROP COLUMN quota_used_month")
            db.execute("ALTER TABLE content_upload_sessions DROP COLUMN quota_month")
            db.execute(
                "ALTER TABLE content_upload_sessions DROP COLUMN quota_max_bytes"
            )
        if revision < 7:
            db.execute("DROP TABLE content_upload_claims")
            db.execute("DROP TABLE content_upload_assets")
        if revision < 49:
            db.execute(
                "ALTER TABLE social_login_attempts DROP COLUMN invitation_digest"
            )
        if revision < 48:
            for column in ("surface", "flow", "client_id", "redirect_uri"):
                db.execute(f"ALTER TABLE social_login_attempts DROP COLUMN {column}")
        if revision <= 45:
            db.execute("DROP TABLE signup_invites")
        if revision == 45:
            db.execute(
                "CREATE TABLE signup_invites (email_digest VARCHAR(64) NOT NULL PRIMARY KEY, "
                "code_digest VARCHAR(64) NOT NULL UNIQUE, expires_at DATETIME NOT NULL)"
            )
            db.execute(
                "INSERT INTO signup_invites VALUES (?, ?, datetime('now', '+1 day'))",
                ("e" * 64, "a" * 64),
            )
        if revision < 44:
            from app.db.podcast_episode_import_v1 import EPISODE_IMPORT_COLUMNS

            db.execute("DROP INDEX idx_podcast_feed_episode_import_due")
            for column in EPISODE_IMPORT_COLUMNS:
                db.execute(f"ALTER TABLE podcast_feeds DROP COLUMN {column}")
        db.execute(
            "INSERT INTO podcast_feeds (id, rss_url, title) "
            "VALUES (71, 'https://example.test/feed.xml', 'Retained podcast')"
        )
        if revision < 34:
            db.execute("DROP TABLE extension_pairing_requests")
            db.execute("DROP TABLE extension_sessions")
        if revision < 33:
            db.execute("ALTER TABLE source_items DROP COLUMN catalog_metadata_json")
        if revision < 32:
            db.execute("DROP TABLE content_parse_reports")
        if revision < 31:
            from app.db.signup_verification_v2 import SIGNUP_VERIFICATION_COLUMNS

            db.execute("DROP TABLE auth_retry_limits")
            for column in SIGNUP_VERIFICATION_COLUMNS:
                db.execute(f"ALTER TABLE users DROP COLUMN {column}")
        if revision < 30:
            from app.db.email_verification_v1 import EMAIL_VERIFICATION_COLUMNS

            for column in EMAIL_VERIFICATION_COLUMNS:
                db.execute(f"ALTER TABLE users DROP COLUMN {column}")
        if revision < 29:
            for column in (
                "source_format",
                "index_status",
                "local_book_id",
                "plain_text_owner_user_id",
                "library_folder_key",
            ):
                db.execute(f"ALTER TABLE source_items DROP COLUMN {column}")
        db.execute(
            "INSERT INTO content_sources (id, source_id, source_type, title, detail_json, status) "
            "VALUES (901, 'builtin:reading:local', 'reading', 'Local', '{}', 'active')"
        )
        db.execute(
            "INSERT INTO source_items (id, source_db_id, item_id, title, item_type, detail_json, "
            "status, capabilities_json, resources_json) "
            "VALUES (902, 901, 'retained-book', 'Retained book', 'book', ?, 'active', '{}', '{}')",
            (json.dumps({"source_format": "epub", "local_book_id": "retained-book"}),),
        )
        db.execute(
            "INSERT INTO source_item_units (id, source_item_id, source_id, source_type, unit_index, "
            "title, progress_unit, progress_total, word_count, capabilities_json, detail_json, status, indexed_generation) "
            "VALUES (903, 902, 'epub:retained-book:0', 'epub', 0, 'Retained unit', "
            "'sentence', 20, 100, '{}', '{}', 'active', 1)"
        )
        db.execute(
            "DELETE FROM local_schema_migrations WHERE revision > ?", (revision,)
        )
        db.execute(
            "INSERT INTO content_ocr_jobs (id, user_id, source_type, source_id, "
            "target_scope, trigger, status, total_targets, processed_targets, "
            "ready_targets, no_text_targets, failed_targets, force_rescan) "
            "VALUES (1, 'local:profile_fixture', 'comic', 'comic:book:0', 'item', "
            "'manual_item_batch', 'completed', 12, 12, 12, 0, 0, 0)"
        )
        db.commit()
        return db.execute(
            "SELECT revision, name, applied_at FROM local_schema_migrations ORDER BY revision"
        ).fetchall()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "revision",
    [
        3,
        4,
        5,
        28,
        29,
        30,
        31,
        32,
        33,
        34,
        43,
        44,
        45,
        47,
        48,
        49,
        LOCAL_SCHEMA_REVISIONS[-1][0],
    ],
)
async def test_coordinator_installs_identity_notes_outbox_and_owned_content(
    recovery_source,
    revision,
):
    source, parent = recovery_source
    original_history = _record_older_schema(source["business_database"], revision)
    recovery.create_recovery_archive(**source)
    user_data = parent / "device"
    user_data.mkdir()
    (user_data / "local").mkdir()
    (user_data / "local/noquitlingo.sqlite").write_bytes(
        b"old business retained in safety bank"
    )
    (user_data / "noquitlingo.sqlite").write_bytes(
        b"old profile retained in safety bank"
    )
    (user_data / "desktop-settings.json").write_text(
        json.dumps(
            {
                "desktopRuntimeMode": "local-only",
                "uiLocalePreference": "zh-CN",
                "backendOverrideEnabled": True,
                "backendBaseUrl": "https://example.test",
                "unchangedSetting": "retained",
            }
        )
    )
    preview = coordinator.stage_local_recovery(user_data, source["destination"])
    result = coordinator.install_local_recovery(user_data, preview["stage_id"])
    assert result["state"] == "committed"
    assert result["profile"]["local_profile_id"] == "profile_fixture"
    # The actual restored DB goes through the same bootstrap as a restarted
    # Local-Only owner, not a replacement DB or a rewritten migration ledger.
    restored = user_data / "local/noquitlingo.sqlite"
    url = f"sqlite+aiosqlite:///{restored.as_posix()}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        await ensure_local_sqlite_schema(engine)
    finally:
        await engine.dispose()
    with closing(sqlite3.connect(user_data / "noquitlingo.sqlite")) as db:
        assert db.execute(
            "SELECT local_profile_id, device_id FROM local_profiles"
        ).fetchone() == (
            "profile_fixture",
            "device_fixture",
        )
    with closing(sqlite3.connect(user_data / "local/noquitlingo.sqlite")) as db:
        history = db.execute(
            "SELECT revision, name, applied_at FROM local_schema_migrations ORDER BY revision"
        ).fetchall()
        assert history[: len(original_history)] == original_history
        assert [tuple(row[:2]) for row in history] == list(LOCAL_SCHEMA_REVISIONS)
        assert {
            "surface",
            "flow",
            "client_id",
            "redirect_uri",
            "invitation_digest",
        } <= {row[1] for row in db.execute("PRAGMA table_info(social_login_attempts)")}
        assert db.execute("SELECT count(*) FROM signup_invites").fetchone() == (0,)
        assert [
            (row[1], row[5]) for row in db.execute("PRAGMA table_info(signup_invites)")
        ] == [("code_digest", 1), ("expires_at", 0)]
        assert db.execute(
            "SELECT title, episode_import_status FROM podcast_feeds WHERE id=71"
        ).fetchone() == ("Retained podcast", "ready")
        assert db.execute(
            "SELECT status, processed_targets, document_revision FROM content_ocr_jobs"
        ).fetchone() == ("completed", 12, None)
        assert db.execute(
            "SELECT id, source_format, local_book_id FROM source_items"
        ).fetchone() == (902, "epub", "retained-book")
        db.execute("PRAGMA trusted_schema=OFF")
        projected = json.loads(
            db.execute("SELECT catalog_metadata_json FROM source_items").fetchone()[0]
        )
        assert projected["local_book_id"] == "retained-book"
        assert projected["source_format"] == "epub"
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
        assert db.execute(
            "SELECT id, source_item_id, source_id FROM source_item_units"
        ).fetchone() == (903, 902, "epub:retained-book:0")
        assert db.execute("SELECT user_id, body FROM content_notes").fetchone() == (
            "local:profile_fixture",
            "Private authored note",
        )
        assert db.execute(
            "SELECT sync_state FROM desktop_local_mutations"
        ).fetchone() == ("pending",)
    settings = json.loads((user_data / "desktop-settings.json").read_text())
    content = Path(settings["desktopContentDownloadDir"])
    assert content.is_relative_to(user_data / "local/recovered")
    assert (content / "book.epub").read_bytes() == b"owned original content"
    assert (
        source["roots"]["content"] / "book.epub"
    ).read_bytes() == b"owned original content"
    assert settings["desktopRuntimeMode"] == "local-only"
    assert settings["backendOverrideEnabled"] is False
    assert settings["backendBaseUrl"] == ""
    assert settings["uiLocalePreference"] == "zh-CN"
    assert settings["unchangedSetting"] == "retained"
    history = user_data / "local/recovery-history" / result["recovery_id"]
    assert (
        history / "originals/business"
    ).read_bytes() == b"old business retained in safety bank"
    assert list((user_data / "local/recovery-staging").iterdir()) == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "case", ["empty", "gap", "renamed", "future", "missing_column", "false_latest"]
)
async def test_old_archive_compatibility_does_not_relax_schema_validation(
    recovery_source, case
):
    source, _ = recovery_source
    _record_older_schema(source["business_database"], 5)
    with closing(sqlite3.connect(source["business_database"])) as db:
        if case == "empty":
            db.execute("DELETE FROM local_schema_migrations")
        elif case == "gap":
            db.execute("DELETE FROM local_schema_migrations WHERE revision = 2")
        elif case == "renamed":
            db.execute(
                "UPDATE local_schema_migrations SET name = 'unknown' WHERE revision = 5"
            )
        elif case == "future":
            db.execute(
                "INSERT INTO local_schema_migrations VALUES (99, 'future', '2026-09-09')"
            )
        elif case == "missing_column":
            db.execute("ALTER TABLE content_notes DROP COLUMN body")
        else:
            db.execute(
                "INSERT INTO local_schema_migrations VALUES (6, 'comic-ocr-job-revision-v1', '2026-09-09')"
            )
        db.commit()
    before = source["business_database"].read_bytes()
    with pytest.raises(recovery.RecoveryArchiveError):
        recovery.create_recovery_archive(**source)
    assert not source["destination"].exists()
    assert source["business_database"].read_bytes() == before


@pytest.mark.asyncio
async def test_changed_preview_is_rejected_before_active_files_change(recovery_source):
    source, parent = recovery_source
    recovery.create_recovery_archive(**source)
    user_data = parent / "device"
    user_data.mkdir()
    preview = coordinator.stage_local_recovery(user_data, source["destination"])
    stage = user_data / "local/recovery-staging" / preview["stage_id"]
    (stage / "files/content/book.epub").write_bytes(b"changed after dialog opened")
    with pytest.raises(recovery.RecoveryArchiveError, match="checksum_mismatch"):
        coordinator.install_local_recovery(user_data, preview["stage_id"])
    assert not (user_data / "noquitlingo.sqlite").exists()
    coordinator.discard_local_recovery(user_data, preview["stage_id"])
    assert list((user_data / "local/recovery-staging").iterdir()) == []


@pytest.mark.parametrize("table", ["content_notes", "signup_invites"])
@pytest.mark.asyncio
async def test_ledger_does_not_hide_missing_business_tables(recovery_source, table):
    source, _ = recovery_source
    with closing(sqlite3.connect(source["business_database"])) as db:
        db.execute(f"DROP TABLE {table}")
        db.commit()
    with pytest.raises(recovery.RecoveryArchiveError, match="invalid_database"):
        recovery.create_recovery_archive(**source)
    assert not source["destination"].exists()


@pytest.mark.asyncio
async def test_dictionary_references_cannot_escape_the_archive(recovery_source):
    source, _ = recovery_source
    root = source["roots"]["dictionary"]
    (root / "manifest.json").write_text(
        json.dumps(
            {
                "source_id": "local_test",
                "artifact_file": "../outside.db",
            }
        )
    )
    with pytest.raises(recovery.RecoveryArchiveError):
        coordinator._dictionary_references(root, lambda: None)


def test_recovery_cli_is_bounded_and_does_not_boot_http_server(tmp_path):
    script = Path(__file__).resolve().parents[1] / "scripts/desktop_sidecar_backend.py"
    result = subprocess.run(
        [sys.executable, "-m", "scripts.desktop_sidecar_backend", "--local-recovery"],
        cwd=script.parent.parent,
        input=json.dumps({"operation": "recover", "user_data": str(tmp_path)}),
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {"ok": True, "result": {"state": "none"}}
    invalid = subprocess.run(
        [sys.executable, "-m", "scripts.desktop_sidecar_backend", "--local-recovery"],
        cwd=script.parent.parent,
        input='{"secret": "must not echo"}' + "x" * 1024 * 1024,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert invalid.returncode == 1
    assert json.loads(invalid.stdout) == {
        "ok": False,
        "code": "recovery.invalid_request",
    }
    assert "must not echo" not in invalid.stdout + invalid.stderr


@pytest.mark.parametrize(
    "style,original",
    [("windows", "C:\\old-device\\content"), ("posix", "/old-device/content")],
)
def test_legacy_content_path_rebase_does_not_rewrite_authored_text(
    tmp_path, style, original
):
    new_root = tmp_path / "new-content"
    (new_root / "library/books").mkdir(parents=True)
    (new_root / "library/books/book.epub").write_bytes(b"the actual book")
    path_type = (
        recovery.PureWindowsPath if style == "windows" else recovery.PurePosixPath
    )
    old_file = str(path_type(original) / "library/books/book.epub")
    db_path = tmp_path / "snapshot.sqlite"
    detail = {
        "source_path": old_file,
        "full_text": old_file,
        "source_id": "epub:stable:0",
        "cover": {"document_revision": "exact-revision"},
    }
    with closing(sqlite3.connect(db_path)) as db:
        db.execute(
            "CREATE TABLE source_items (id INTEGER PRIMARY KEY, detail_json TEXT)"
        )
        db.execute("CREATE TABLE content_notes (body TEXT)")
        db.execute("INSERT INTO source_items VALUES (1, ?)", (json.dumps(detail),))
        db.execute("INSERT INTO content_notes VALUES (?)", (old_file,))
        db.commit()
    coordinator._rebase_content_metadata(
        db_path, {"path_style": style, "original_path": original}, new_root
    )
    with closing(sqlite3.connect(db_path)) as db:
        restored = json.loads(
            db.execute("SELECT detail_json FROM source_items").fetchone()[0]
        )
        assert restored == {
            **detail,
            "source_path": str(new_root / "library/books/book.epub"),
        }
        assert db.execute("SELECT body FROM content_notes").fetchone() == (old_file,)


def test_external_source_reference_is_rejected_without_changing_snapshot(tmp_path):
    db_path = tmp_path / "snapshot.sqlite"
    detail = {"source_path": "/outside/private-book.epub"}
    with closing(sqlite3.connect(db_path)) as db:
        db.execute(
            "CREATE TABLE source_items (id INTEGER PRIMARY KEY, detail_json TEXT)"
        )
        db.execute("INSERT INTO source_items VALUES (1, ?)", (json.dumps(detail),))
        db.commit()
    with pytest.raises(recovery.RecoveryArchiveError, match="external_content"):
        coordinator._rebase_content_metadata(
            db_path,
            {"path_style": "posix", "original_path": "/previous/content"},
            tmp_path / "restored",
        )
    with closing(sqlite3.connect(db_path)) as db:
        assert (
            json.loads(db.execute("SELECT detail_json FROM source_items").fetchone()[0])
            == detail
        )


def test_startup_cannot_recover_while_previous_worker_holds_lock(tmp_path):
    script_root = Path(__file__).resolve().parents[1]
    with recovery_worker_lock(tmp_path):
        result = subprocess.run(
            [
                sys.executable,
                "-m",
                "scripts.desktop_sidecar_backend",
                "--local-recovery",
            ],
            input=json.dumps({"operation": "recover", "user_data": str(tmp_path)}),
            cwd=script_root,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
    assert result.returncode == 1
    assert json.loads(result.stdout) == {"ok": False, "code": "recovery.worker_busy"}
    assert coordinator.run_recovery_operation(
        {"operation": "recover", "user_data": str(tmp_path)}
    ) == {"state": "none"}


def test_startup_cancels_delayed_install_before_it_acquires_lock(tmp_path):
    (tmp_path / "local").mkdir()
    identifier = "a" * 32
    intent = tmp_path / "local/recovery-install-intent.json"
    intent.write_text(json.dumps({"id": identifier}))
    coordinator.run_recovery_operation(
        {"operation": "recover", "user_data": str(tmp_path)}
    )
    assert not intent.exists()
    with pytest.raises(recovery.RecoveryArchiveError, match="install_cancelled"):
        coordinator.run_recovery_operation(
            {
                "operation": "install",
                "user_data": str(tmp_path),
                "stage_id": "local-recovery-stage-abcdefgh",
                "intent_id": identifier,
            }
        )
    assert not (tmp_path / "local/noquitlingo.sqlite").exists()
