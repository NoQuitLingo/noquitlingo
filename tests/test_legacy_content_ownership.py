import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest
from sqlalchemy import text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.models.auth.user_orm import User
from app.models.content.content_orm import SourceItem
from app.models.content.library_entry_orm import LibraryEntry
from app.services.content.core.legacy_ownership import (
    LegacyOwnershipAdoption,
    OwnershipAdoptionError,
)
from scripts.adopt_legacy_content_ownership import parse_args
from tests.helpers.legacy_ownership import ELIGIBLE_IDS, seed_inventory, snapshot


@pytest.fixture
async def inventory(tmp_path):
    path = tmp_path / "adoption.db"
    url = f"sqlite+aiosqlite:///{path.as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    sessions = await seed_inventory(engine)
    try:
        yield engine, sessions, url
    finally:
        await engine.dispose()


async def owners(engine):
    async with engine.connect() as conn:
        return dict(
            (
                await conn.execute(
                    text(
                        "SELECT i.id, e.user_id FROM source_items i LEFT JOIN library_entries e ON e.source_item_id=i.id"
                    )
                )
            ).all()
        )


async def preview(sessions):
    return await LegacyOwnershipAdoption(sessions).run(owner_user_id=1)


async def apply(sessions, report, *, owner=1):
    return await LegacyOwnershipAdoption(sessions).run(
        owner_user_id=owner, apply=True, expected_fingerprint=report.fingerprint
    )


async def test_preview_is_read_only_and_redacts_inventory(inventory):
    engine, sessions, _ = inventory
    before = await snapshot(engine, include_ownership=True)
    report = await preview(sessions)
    assert not report.applied
    assert report.assigned == 0
    assert report.counts.total == 10
    assert report.counts.to_assign == 4
    assert report.counts.excluded == 6
    assert report.counts.conflicts == 0
    assert await snapshot(engine, include_ownership=True) == before
    output = json.dumps(report.to_dict())
    assert "Private fixture title" not in output
    assert "private.epub" not in output
    assert "legacy-epub" not in output


async def test_apply_changes_only_ownership_and_identical_rerun_is_noop(
    inventory, tmp_path
):
    engine, sessions, _ = inventory
    source = tmp_path / "untouched.epub"
    source.write_bytes(b"original local bytes")
    before = await snapshot(engine)
    report = await preview(sessions)
    result = await apply(sessions, report)
    assert result.applied and result.assigned == 4
    assert await owners(engine) == {
        key: "1" if key in ELIGIBLE_IDS else None
        for key in (11, 12, 13, 14, 15, 16, 17, 21, 22, 31, 41)
    }
    assert await snapshot(engine) == before
    assert source.read_bytes() == b"original local bytes"
    after = await snapshot(engine, include_ownership=True)
    await engine.dispose()
    result = await apply(sessions, report)
    assert result.assigned == 0
    assert result.counts.already_owned == 4
    assert (await preview(sessions)).fingerprint == report.fingerprint
    assert await snapshot(engine, include_ownership=True) == after


async def test_adoption_never_revives_removed_entries_or_accepts_a_stale_preview(
    inventory,
):
    from app.core.datetime_utils import utc_now

    engine, sessions, _ = inventory
    approved = await preview(sessions)
    await apply(sessions, approved)
    async with sessions() as db:
        entry = await db.get(LibraryEntry, ("1", 11))
        entry.status, entry.removed_at = "removed", utc_now()
        await db.commit()
    before = await snapshot(engine, include_ownership=True)
    with pytest.raises(OwnershipAdoptionError, match="ownership.inventory_changed"):
        await apply(sessions, approved)
    current = await preview(sessions)
    assert current.counts.already_owned == 4
    assert (await apply(sessions, current)).assigned == 0
    assert await snapshot(engine, include_ownership=True) == before


@pytest.mark.parametrize("location", ["entry", "detail_owner", "detail_user"])
async def test_any_ownership_conflict_refuses_the_entire_apply(inventory, location):
    engine, sessions, _ = inventory
    async with sessions() as db:
        if location == "entry":
            db.add(LibraryEntry(user_id="2", source_item_id=11, status="active"))
        else:
            field = "owner_user_id" if location == "detail_owner" else "user_id"
            await db.execute(
                update(SourceItem)
                .where(SourceItem.id == 11)
                .values(detail_json={field: "2"})
            )
        await db.commit()
    before = await snapshot(engine, include_ownership=True)
    report = await preview(sessions)
    assert report.counts.conflicts == 1
    with pytest.raises(OwnershipAdoptionError, match="ownership.conflict"):
        await apply(sessions, report)
    assert await snapshot(engine, include_ownership=True) == before


@pytest.mark.parametrize("owner", [0, -1, 999, 3])
async def test_target_account_must_exist_and_be_active(inventory, owner):
    engine, sessions, _ = inventory
    before = await snapshot(engine, include_ownership=True)
    with pytest.raises(OwnershipAdoptionError):
        await LegacyOwnershipAdoption(sessions).run(owner_user_id=owner)
    assert await snapshot(engine, include_ownership=True) == before


async def test_target_deactivation_invalidates_apply(inventory):
    engine, sessions, _ = inventory
    report = await preview(sessions)
    async with sessions() as db:
        await db.execute(update(User).where(User.id == 1).values(is_active=False))
        await db.commit()
    with pytest.raises(OwnershipAdoptionError, match="ownership.account_unavailable"):
        await apply(sessions, report)
    assert all(owner is None for owner in (await owners(engine)).values())


async def test_deleted_account_is_rejected(inventory):
    _, sessions, _ = inventory
    async with sessions() as db:
        await db.execute(
            text("UPDATE users SET deleted_at=CURRENT_TIMESTAMP WHERE id=1")
        )
        await db.commit()
    with pytest.raises(OwnershipAdoptionError, match="ownership.account_unavailable"):
        await preview(sessions)


@pytest.mark.parametrize(
    "change",
    ["new_item", "changed_revision", "changed_identity", "managed_publication"],
)
async def test_changed_inventory_requires_a_fresh_preview(inventory, change):
    engine, sessions, _ = inventory
    report = await preview(sessions)
    async with sessions() as db:
        if change == "new_item":
            db.add(
                SourceItem(
                    id=99, source_db_id=1, item_id="new", title="New", item_type="book"
                )
            )
        else:
            values = {
                "changed_revision": {"checksum": "replacement"},
                "changed_identity": {"item_id": "new-identity"},
                "managed_publication": {
                    "detail_json": {"ingest_origin": "user_upload"}
                },
            }[change]
            await db.execute(
                update(SourceItem).where(SourceItem.id == 11).values(**values)
            )
        await db.commit()
    before = await snapshot(engine, include_ownership=True)
    with pytest.raises(OwnershipAdoptionError, match="ownership.inventory_changed"):
        await apply(sessions, report)
    assert await snapshot(engine, include_ownership=True) == before


async def test_preview_is_bound_to_explicit_target_and_apply_requires_it(inventory):
    engine, sessions, _ = inventory
    report = await preview(sessions)
    with pytest.raises(OwnershipAdoptionError, match="ownership.preview_required"):
        await LegacyOwnershipAdoption(sessions).run(owner_user_id=1, apply=True)
    with pytest.raises(OwnershipAdoptionError, match="ownership.inventory_changed"):
        await apply(sessions, report, owner=2)
    assert all(owner is None for owner in (await owners(engine)).values())


async def test_existing_index_publication_preserves_adoption_without_assigning_new_items(
    inventory,
):
    from app.models.orm import ContentIndexState
    from app.services.content.audiobook.audiobook_content_indexer import (
        AudiobookIndexScan,
        index_audiobook_content,
    )
    from sqlalchemy import select

    engine, sessions, _ = inventory
    await apply(sessions, await preview(sessions))
    async with engine.begin() as conn:
        await conn.run_sync(ContentIndexState.__table__.create)
    scan = AudiobookIndexScan(
        books=[
            ({"id": "operator-audio", "title": "Refreshed title"}, []),
            ({"id": "new-operator-audio", "title": "New title"}, []),
        ],
        items=2,
        skipped=0,
        capabilities={},
    )
    async with sessions() as db:
        await index_audiobook_content(db, generation=1, scan=scan)
        await db.commit()
    async with sessions() as db:
        existing = await db.get(SourceItem, 21)
        new = await db.scalar(
            select(SourceItem).where(SourceItem.item_id == "new-operator-audio")
        )
        assert await db.get(LibraryEntry, ("1", existing.id)) is not None
        assert existing.title == "Refreshed title"
        assert await db.get(LibraryEntry, ("1", new.id)) is None


async def test_commit_failure_rolls_back_every_assignment(inventory):
    engine, sessions, _ = inventory
    report = await preview(sessions)
    before = await snapshot(engine, include_ownership=True)

    class FailingSession(AsyncSession):
        async def commit(self):
            raise RuntimeError("injected commit failure")

    failing = async_sessionmaker(engine, class_=FailingSession, expire_on_commit=False)
    with pytest.raises(RuntimeError, match="injected"):
        await apply(failing, report)
    assert await snapshot(engine, include_ownership=True) == before


async def test_two_independent_sqlite_applies_converge(inventory):
    engine, sessions, _ = inventory
    report = await preview(sessions)
    results = await asyncio.gather(apply(sessions, report), apply(sessions, report))
    assert sorted(result.assigned for result in results) == [0, 4]
    assert {owner for owner in (await owners(engine)).values()} == {None, "1"}


def run_cli(url, *args):
    environment = {**os.environ, "DATABASE_URL": url, "SQL_ECHO": "false"}
    result = subprocess.run(
        [
            sys.executable,
            str(
                Path(__file__).parents[1]
                / "scripts"
                / "adopt_legacy_content_ownership.py"
            ),
            "--owner-user-id",
            "1",
            *args,
        ],
        cwd=Path(__file__).parents[1],
        env=environment,
        capture_output=True,
        text=True,
        timeout=40,
    )
    assert not result.stderr
    return result.returncode, json.loads(result.stdout)


async def test_cli_defaults_to_preview_then_applies_the_reviewed_inventory(inventory):
    engine, _, url = inventory
    before = await snapshot(engine)
    code, report = await asyncio.to_thread(run_cli, url)
    assert code == 0 and report["mode"] == "dry-run"
    assert all(owner is None for owner in (await owners(engine)).values())
    code, applied = await asyncio.to_thread(
        run_cli,
        url,
        "--apply",
        "--expected-fingerprint",
        report["report"]["fingerprint"],
    )
    assert code == 0 and applied["report"]["assigned"] == 4
    assert await snapshot(engine) == before


async def test_cli_rejects_pre_upgrade_schema_without_upgrading_it(inventory):
    engine, _, url = inventory
    async with engine.begin() as conn:
        await conn.execute(text("DROP TABLE library_entries"))
    code, result = await asyncio.to_thread(run_cli, url)
    assert code == 1 and result["code"] == "ownership.schema_upgrade_required"
    async with engine.connect() as conn:
        assert not await conn.scalar(
            text("SELECT name FROM sqlite_master WHERE name='library_entries'")
        )


def test_cli_does_not_create_an_uninitialized_database(tmp_path):
    path = tmp_path / "must-not-create.db"
    code, result = run_cli(f"sqlite+aiosqlite:///{path.as_posix()}")
    assert code == 1 and result["code"] == "ownership.database_not_initialized"
    assert not path.exists()


def test_apply_cli_needs_explicit_preview_confirmation():
    with pytest.raises(SystemExit):
        parse_args(["--owner-user-id", "1", "--apply"])
