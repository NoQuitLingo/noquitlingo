"""Lifetime identity, not SQLite's recyclable routing key, owns a command."""

from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import install_sqlite_pragmas
from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from app.db.wordbook_lifetime_v1 import upgrade_wordbook_lifetime_v1
from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.orm import UserWordbook, UserWordbookEntry
from app.models.learning.wordbook_schemas import LocalWordbookCommand
from app.services.learning.wordbook_parser import parse_wordbook_upload
from app.services.learning.wordbook_settings_service import (
    WordbookSettingsService,
    run_wordbook_command,
)


@pytest.mark.asyncio
async def test_stale_command_cannot_target_recycled_id_and_exact_receipt_survives(
    tmp_path, monkeypatch
):
    url = f"sqlite+aiosqlite:///{tmp_path / 'books.sqlite'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    service = WordbookSettingsService(100, 10, 1000)

    async def no_outbox(*args, **kwargs):
        pass

    monkeypatch.setattr(service, "_append_outbox", no_outbox)
    try:
        async with engine.begin() as conn:
            for table in (
                UserWordbook.__table__,
                UserWordbookEntry.__table__,
                LocalCommandReceipt.__table__,
            ):
                await conn.run_sync(table.create)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with factory() as db:

            async def create(name):
                return await run_wordbook_command(
                    db,
                    lambda tx: service.import_upload(
                        tx,
                        "owner",
                        name,
                        parse_wordbook_upload(
                            "words.txt", b"alpha\nbeta", learning_language="en"
                        ),
                    ),
                )

            original = (await create("Original")).book
            with pytest.raises(HTTPException) as wrong_language:
                await service.get_entries_page(
                    db,
                    "owner",
                    original.id,
                    original.lifetime_id,
                    0,
                    1,
                    learning_language="es",
                )
            assert wrong_language.value.status_code == 409
            delete = LocalWordbookCommand(
                operation_id="delete-original",
                learning_language="en",
                book_id=original.id,
                book_lifetime_id=original.lifetime_id,
                action="delete",
            )
            ack = await run_wordbook_command(
                db, lambda tx: service.replay_local_command(tx, "owner", delete)
            )
            unacknowledged = delete.model_copy(
                update={"operation_id": "unknown-delete"}
            )
            with pytest.raises(HTTPException) as missing:
                await run_wordbook_command(
                    db,
                    lambda tx: service.replay_local_command(
                        tx, "owner", unacknowledged
                    ),
                )
            assert missing.value.status_code == 409
            assert missing.value.detail == "wordbook_lifetime_unavailable"
            replacement = (await create("Replacement")).book
            assert replacement.id == original.id  # Exercise actual SQLite reuse.
            assert replacement.lifetime_id != original.lifetime_id
            assert (
                await run_wordbook_command(
                    db, lambda tx: service.replay_local_command(tx, "owner", delete)
                )
                == ack
            )
            for action in ("delete", "active"):
                stale = delete.model_copy(
                    update={
                        "operation_id": f"stale-{action}",
                        "action": action,
                        "is_active": False,
                    }
                )
                with pytest.raises(HTTPException) as error:
                    await run_wordbook_command(
                        db, lambda tx: service.replay_local_command(tx, "owner", stale)
                    )
                assert error.value.status_code == 409
            async with factory() as check:
                saved = await check.get(UserWordbook, replacement.id)
                assert saved.lifetime_id == replacement.lifetime_id
                assert saved.is_active is True
                receipts = (await check.scalars(select(LocalCommandReceipt))).all()
                assert len(receipts) == 1
                assert receipts[0].result == ack
            with pytest.raises(HTTPException) as error:
                await service.get_entries_page(
                    db,
                    "owner",
                    original.id,
                    original.lifetime_id,
                    0,
                    200,
                    learning_language="en",
                )
            assert error.value.status_code == 409
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_lifetime_conversion_preserves_children_rolls_back_and_reopens(tmp_path):
    url = f"sqlite+aiosqlite:///{tmp_path / 'migration.sqlite'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    "CREATE TABLE user_wordbooks (id INTEGER PRIMARY KEY, name TEXT NOT NULL)"
                )
            )
            await conn.execute(
                text(
                    "CREATE TABLE user_wordbook_entries (id INTEGER PRIMARY KEY, book_id INTEGER REFERENCES user_wordbooks(id) ON DELETE CASCADE, value TEXT NOT NULL)"
                )
            )
            await conn.execute(
                text("INSERT INTO user_wordbooks VALUES (1, 'Existing')")
            )
            await conn.execute(
                text("INSERT INTO user_wordbook_entries VALUES (1, 1, 'alpha')")
            )
        with pytest.raises(RuntimeError, match="rollback probe"):
            async with sqlite_schema_transaction(engine) as conn:
                await conn.run_sync(upgrade_wordbook_lifetime_v1)
                raise RuntimeError("rollback probe")
        async with engine.connect() as conn:
            columns = (
                await conn.execute(text("PRAGMA table_info(user_wordbooks)"))
            ).all()
            assert "lifetime_id" not in [row[1] for row in columns]
            assert (await conn.execute(text("PRAGMA foreign_keys"))).scalar() == 1
        async with sqlite_schema_transaction(engine) as conn:
            await conn.run_sync(upgrade_wordbook_lifetime_v1)
            lifetime = (
                await conn.execute(text("SELECT lifetime_id FROM user_wordbooks"))
            ).scalar_one()
            assert str(UUID(lifetime)) == lifetime
        await engine.dispose()
        async with sqlite_schema_transaction(engine) as conn:
            await conn.run_sync(upgrade_wordbook_lifetime_v1)
            assert (
                await conn.execute(text("SELECT lifetime_id FROM user_wordbooks"))
            ).scalar_one() == lifetime
            assert (
                await conn.execute(
                    text("SELECT book_id, value FROM user_wordbook_entries")
                )
            ).one() == (1, "alpha")
            assert (await conn.execute(text("PRAGMA foreign_key_check"))).all() == []
        async with engine.connect() as conn:
            assert (await conn.execute(text("PRAGMA foreign_keys"))).scalar() == 1
    finally:
        await engine.dispose()
