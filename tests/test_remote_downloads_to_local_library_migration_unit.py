from pathlib import Path

import pytest

from app.models.orm import ContentSource, DownloadRecord, SourceItem, UserSourceSubscription
from app.services.content.reading.remote_download_local_library_migration import (
    collect_remote_reading_download_candidates,
    migrate_remote_downloads_to_local_library,
    plan_remote_download_import,
)


async def _add_download_fixture(
    db_session,
    *,
    user_id: str,
    source_id: str,
    source_type: str = "reading",
    item_id: str = "book.epub",
    item_type: str = "book",
    status: str = "completed",
    local_path: Path,
):
    source = ContentSource(
        source_id=source_id,
        source_type=source_type,
        title=f"Source {source_id}",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    subscription = UserSourceSubscription(
        user_id=user_id,
        source_db_id=source.id,
        status="active",
        pinned=False,
    )
    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title=f"Title {item_id}",
        item_type=item_type,
        status="active",
        detail_json={},
        capabilities_json={},
        resources_json={},
    )
    db_session.add_all([subscription, item])
    await db_session.flush()

    record = DownloadRecord(
        user_id=user_id,
        source_db_id=source.id,
        item_db_id=item.id,
        mode="reading",
        storage_backend="server_fs",
        local_path=str(local_path),
        status=status,
        progress_bytes=local_path.stat().st_size if local_path.exists() else 0,
        total_bytes=local_path.stat().st_size if local_path.exists() else None,
    )
    db_session.add(record)
    await db_session.flush()
    return source, subscription, item, record


@pytest.mark.asyncio
async def test_collects_completed_remote_reading_downloads(db_session, tmp_path):
    remote_file = tmp_path / "remote.epub"
    remote_file.write_bytes(b"remote epub")
    local_file = tmp_path / "local.epub"
    local_file.write_bytes(b"local epub")
    queued_file = tmp_path / "queued.epub"
    queued_file.write_bytes(b"queued epub")

    remote_source, remote_subscription, remote_item, _ = await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="reading:remote-fixture",
        item_id="remote.epub",
        local_path=remote_file,
    )
    await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="builtin:reading:local",
        item_id="local.epub",
        local_path=local_file,
    )
    await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="reading:queued-fixture",
        item_id="queued.epub",
        status="queued",
        local_path=queued_file,
    )

    candidates = await collect_remote_reading_download_candidates(db_session)

    assert len(candidates) == 1
    candidate = candidates[0]
    assert candidate.user_id == "user-1"
    assert candidate.subscription_id == remote_subscription.id
    assert candidate.source_db_id == remote_source.id
    assert candidate.source_id == "reading:remote-fixture"
    assert candidate.item_db_id == remote_item.id
    assert candidate.item_id == "remote.epub"
    assert candidate.local_path == remote_file


@pytest.mark.asyncio
async def test_collect_candidates_can_scope_to_user(db_session, tmp_path):
    first_file = tmp_path / "first.epub"
    first_file.write_bytes(b"first")
    second_file = tmp_path / "second.epub"
    second_file.write_bytes(b"second")

    await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="reading:first-fixture",
        item_id="first.epub",
        local_path=first_file,
    )
    await _add_download_fixture(
        db_session,
        user_id="user-2",
        source_id="reading:second-fixture",
        item_id="second.epub",
        local_path=second_file,
    )

    candidates = await collect_remote_reading_download_candidates(
        db_session,
        user_id="user-2",
    )

    assert [candidate.user_id for candidate in candidates] == ["user-2"]
    assert [candidate.item_id for candidate in candidates] == ["second.epub"]


@pytest.mark.asyncio
async def test_collect_candidates_excludes_shared_pseudo_users_by_default(
    db_session,
    tmp_path,
):
    shared_file = tmp_path / "shared.epub"
    shared_file.write_bytes(b"shared")
    await _add_download_fixture(
        db_session,
        user_id="__nce_shared_download__",
        source_id="reading:shared-fixture",
        item_id="shared.epub",
        local_path=shared_file,
    )

    candidates = await collect_remote_reading_download_candidates(db_session)

    assert candidates == []


@pytest.mark.asyncio
async def test_plan_marks_missing_source_file_as_skipped(db_session, tmp_path):
    missing_file = tmp_path / "missing.epub"
    await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="reading:missing-fixture",
        item_id="missing.epub",
        local_path=missing_file,
    )
    candidate = (await collect_remote_reading_download_candidates(db_session))[0]

    plan = plan_remote_download_import(
        candidate,
        local_books_root=tmp_path / "library" / "books",
    )

    assert plan.action == "skip"
    assert plan.reason == "missing_source_file"
    assert plan.destination_path is None


@pytest.mark.asyncio
async def test_plan_skips_existing_destination_with_same_size(db_session, tmp_path):
    source_file = tmp_path / "source.epub"
    source_file.write_bytes(b"same bytes")
    await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="reading:remote-fixture",
        item_id="source.epub",
        local_path=source_file,
    )
    local_books_root = tmp_path / "library" / "books"
    destination = local_books_root / "Imported" / "Source_reading_remote-fixture" / "Title_source.epub.epub"
    destination.parent.mkdir(parents=True)
    destination.write_bytes(b"same bytes")
    candidate = (await collect_remote_reading_download_candidates(db_session))[0]

    plan = plan_remote_download_import(candidate, local_books_root=local_books_root)

    assert plan.action == "skip"
    assert plan.reason == "already_imported"
    assert plan.destination_path == destination


@pytest.mark.asyncio
async def test_plan_uses_suffixed_destination_for_conflict(db_session, tmp_path):
    source_file = tmp_path / "source.epub"
    source_file.write_bytes(b"new bytes")
    await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="reading:remote-fixture",
        item_id="source.epub",
        local_path=source_file,
    )
    local_books_root = tmp_path / "library" / "books"
    destination = local_books_root / "Imported" / "Source_reading_remote-fixture" / "Title_source.epub.epub"
    destination.parent.mkdir(parents=True)
    destination.write_bytes(b"old bytes")
    candidate = (await collect_remote_reading_download_candidates(db_session))[0]

    plan = plan_remote_download_import(candidate, local_books_root=local_books_root)

    assert plan.action == "copy"
    assert plan.destination_path == destination.with_name("Title_source.epub-2.epub")


@pytest.mark.asyncio
async def test_plan_destination_stays_under_local_books_root(db_session, tmp_path):
    source_file = tmp_path / "source.epub"
    source_file.write_bytes(b"book")
    await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="reading:../../remote-fixture",
        item_id="../../source.epub",
        local_path=source_file,
    )
    local_books_root = tmp_path / "library" / "books"
    candidate = (await collect_remote_reading_download_candidates(db_session))[0]

    plan = plan_remote_download_import(candidate, local_books_root=local_books_root)

    assert plan.action == "copy"
    assert plan.destination_path is not None
    plan.destination_path.resolve().relative_to(local_books_root.resolve())


@pytest.mark.asyncio
async def test_migration_dry_run_does_not_copy_or_disable(db_session, tmp_path):
    source_file = tmp_path / "source.epub"
    source_file.write_bytes(b"book")
    _, subscription, _, _ = await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="reading:remote-fixture",
        item_id="source.epub",
        local_path=source_file,
    )
    local_books_root = tmp_path / "library" / "books"

    summary = await migrate_remote_downloads_to_local_library(
        db_session,
        local_books_root=local_books_root,
        dry_run=True,
        disable_remote_reading_subscriptions=True,
    )

    assert summary.scanned == 1
    assert summary.planned == 1
    assert summary.copied == 0
    assert len(summary.copied_paths) == 1
    assert not Path(summary.copied_paths[0]).exists()
    assert subscription.status == "active"


@pytest.mark.asyncio
async def test_migration_apply_copies_file(db_session, tmp_path):
    source_file = tmp_path / "source.epub"
    source_file.write_bytes(b"book")
    await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="reading:remote-fixture",
        item_id="source.epub",
        local_path=source_file,
    )
    local_books_root = tmp_path / "library" / "books"

    summary = await migrate_remote_downloads_to_local_library(
        db_session,
        local_books_root=local_books_root,
        dry_run=False,
    )

    assert summary.copied == 1
    copied_path = Path(summary.copied_paths[0])
    assert copied_path.read_bytes() == b"book"
    assert source_file.exists()


@pytest.mark.asyncio
async def test_migration_apply_is_idempotent(db_session, tmp_path):
    source_file = tmp_path / "source.epub"
    source_file.write_bytes(b"book")
    await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="reading:remote-fixture",
        item_id="source.epub",
        local_path=source_file,
    )
    local_books_root = tmp_path / "library" / "books"

    first = await migrate_remote_downloads_to_local_library(
        db_session,
        local_books_root=local_books_root,
        dry_run=False,
    )
    second = await migrate_remote_downloads_to_local_library(
        db_session,
        local_books_root=local_books_root,
        dry_run=False,
    )

    assert first.copied == 1
    assert second.copied == 0
    assert second.skipped == 1
    assert second.skipped_items[0]["reason"] == "already_imported"


@pytest.mark.asyncio
async def test_migration_can_disable_remote_reading_subscriptions(db_session, tmp_path):
    source_file = tmp_path / "source.epub"
    source_file.write_bytes(b"book")
    _, remote_subscription, _, _ = await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="reading:remote-fixture",
        item_id="source.epub",
        local_path=source_file,
    )
    local_file = tmp_path / "local.epub"
    local_file.write_bytes(b"local")
    _, local_subscription, _, _ = await _add_download_fixture(
        db_session,
        user_id="user-1",
        source_id="builtin:reading:local",
        item_id="local.epub",
        local_path=local_file,
    )

    summary = await migrate_remote_downloads_to_local_library(
        db_session,
        local_books_root=tmp_path / "library" / "books",
        dry_run=False,
        disable_remote_reading_subscriptions=True,
    )

    await db_session.refresh(remote_subscription)
    await db_session.refresh(local_subscription)
    assert summary.disabled_subscriptions == 1
    assert remote_subscription.status == "disabled"
    assert local_subscription.status == "active"
