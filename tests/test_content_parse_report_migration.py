# ruff: noqa: F811 -- shared isolated SQL fixture
import json

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import local_schema
from app.db.content_parse_reports_v1 import (
    downgrade_content_parse_reports_v1,
    upgrade_content_parse_reports_v1,
)
from app.db.pragmas import install_sqlite_pragmas
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_parse_report_orm import ContentParseReport
from tests.helpers.library_runtime import library_database, seed_runtime  # noqa: F401


@pytest.mark.asyncio
async def test_extract_reports_losslessly_without_changing_identity_or_learning(
    library_database,
):
    engine, sessions = library_database
    ids = await seed_runtime(engine, sessions)
    current = {
        "quality_status": "degraded",
        "warnings": ["missing image"],
        "text": "诊断",
    }
    failed = {"quality_status": "failed", "metrics": {"useful_unit_count": 0}}
    historical = {"quality_status": "ok", "warnings": []}
    async with sessions() as db:
        item = await db.get(SourceItem, ids[0])
        item.active_epub_artifact_key = "a" * 64
        item.detail_json = {
            "source_format": "epub",
            "index_status": "indexed",
            "epub_unit_aliases": {"aliases": {"old": "new"}},
            "epub_parse_report": current,
            "epub_artifact_candidate": {"status": "failed", "parse_report": failed},
        }
        unit = await db.scalar(sa.select(SourceItemUnit))
        unit.detail_json = {"artifact_key": "b" * 64, "epub_parse_report": historical}
        await db.commit()
    async with engine.begin() as conn:
        before_item = (
            (
                await conn.execute(
                    sa.select(SourceItem.__table__).order_by(SourceItem.id)
                )
            )
            .mappings()
            .all()
        )
        before_units = (
            (
                await conn.execute(
                    sa.select(SourceItemUnit.__table__).order_by(SourceItemUnit.id)
                )
            )
            .mappings()
            .all()
        )
        learning = (
            await conn.execute(
                sa.text("SELECT * FROM retained_learning ORDER BY user_id")
            )
        ).all()
        await conn.run_sync(upgrade_content_parse_reports_v1)
        first = (
            (
                await conn.execute(
                    sa.select(ContentParseReport.__table__).order_by(
                        ContentParseReport.id
                    )
                )
            )
            .mappings()
            .all()
        )
        await conn.run_sync(upgrade_content_parse_reports_v1)
        assert (
            await conn.execute(
                sa.select(ContentParseReport.__table__).order_by(ContentParseReport.id)
            )
        ).mappings().all() == first
        assert len(first) == 3
        assert {r["operation_key"]: r["report_json"] for r in first} == {
            "retained:index": current,
            "retained:candidate": failed,
            "retained:unit": historical,
        }
        after_item = (
            (
                await conn.execute(
                    sa.select(SourceItem.__table__).order_by(SourceItem.id)
                )
            )
            .mappings()
            .all()
        )
        after_units = (
            (
                await conn.execute(
                    sa.select(SourceItemUnit.__table__).order_by(SourceItemUnit.id)
                )
            )
            .mappings()
            .all()
        )
        by_id = {r["id"]: r for r in first}
        for before, after in zip(before_item, after_item, strict=True):
            derived = {"detail_json", "catalog_metadata_json"}
            assert {k: v for k, v in before.items() if k not in derived} == {
                k: v for k, v in after.items() if k not in derived
            }
        detail = after_item[0]["detail_json"]
        assert "epub_parse_report" not in detail
        assert detail["epub_parse_warning_count"] == 1
        assert (
            detail["epub_unit_aliases"]
            == before_item[0]["detail_json"]["epub_unit_aliases"]
        )
        assert by_id[detail["epub_parse_report_id"]]["report_json"] == current
        assert by_id[detail["epub_parse_report_id"]]["document_revision"] == "a" * 64
        candidate = detail["epub_artifact_candidate"]
        assert "parse_report" not in candidate
        assert by_id[candidate["parse_report_id"]]["report_json"] == failed
        for before, after in zip(before_units, after_units, strict=True):
            expected = dict(before)
            expected["detail_json"] = {"artifact_key": "b" * 64}
            assert dict(after) == expected
        assert (
            await conn.execute(
                sa.text("SELECT * FROM retained_learning ORDER BY user_id")
            )
        ).all() == learning
        with pytest.raises(RuntimeError, match="backup recovery"):
            await conn.run_sync(downgrade_content_parse_reports_v1)


@pytest.mark.asyncio
@pytest.mark.parametrize("interrupt", [False, True])
async def test_local_revision_32_rolls_back_then_reopens_without_losing_report(
    tmp_path, monkeypatch, interrupt
):
    url = f"sqlite+aiosqlite:///{tmp_path / 'desktop.db'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        with monkeypatch.context() as previous:
            previous.setattr(
                local_schema,
                "LOCAL_SCHEMA_REVISIONS",
                tuple(
                    row for row in local_schema.LOCAL_SCHEMA_REVISIONS if row[0] <= 31
                ),
            )
            await local_schema.ensure_local_sqlite_schema(engine)
        report = {"quality_status": "failed", "warnings": ["empty"]}
        async with engine.begin() as conn:
            # Fresh baseline models include additive tables even at an old test
            # ledger; remove it to model an actual retained revision-31 file.
            await conn.execute(sa.text("DROP TABLE content_parse_reports"))
            await conn.execute(
                sa.text(
                    "INSERT INTO content_sources (id, source_id, source_type, title, status, detail_json) VALUES (17, 'builtin:reading:local', 'reading', 'Books', 'active', '{}')"
                )
            )
            await conn.execute(
                sa.text(
                    "INSERT INTO source_items (id, source_db_id, item_id, item_type, title, status, capabilities_json, resources_json, detail_json) VALUES (23, 17, 'stable', 'book', 'Book', 'active', '{}', '{}', :detail)"
                ),
                {"detail": json.dumps({"epub_parse_report": report})},
            )
        if interrupt:

            def fail(_conn, _cursor, statement, _parameters, _context, _many):
                if "INSERT INTO local_schema_migrations" in statement:
                    raise RuntimeError("injected ledger failure")

            sa.event.listen(engine.sync_engine, "before_cursor_execute", fail)
            try:
                with pytest.raises(RuntimeError, match="injected ledger"):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                sa.event.remove(engine.sync_engine, "before_cursor_execute", fail)
            await engine.dispose()
            async with engine.connect() as conn:
                assert (
                    await conn.scalar(
                        sa.text("SELECT max(revision) FROM local_schema_migrations")
                    )
                    == 31
                )
                assert "content_parse_reports" not in await conn.run_sync(
                    lambda c: sa.inspect(c).get_table_names()
                )
                assert (
                    json.loads(
                        await conn.scalar(
                            sa.text("SELECT detail_json FROM source_items WHERE id=23")
                        )
                    )["epub_parse_report"]
                    == report
                )
        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            assert (
                await conn.scalar(
                    sa.text("SELECT max(revision) FROM local_schema_migrations")
                )
                == local_schema.LOCAL_SCHEMA_REVISIONS[-1][0]
            )
            assert (
                await conn.execute(sa.select(ContentParseReport.report_json))
            ).scalar_one() == report
            assert not (await conn.execute(sa.text("PRAGMA foreign_key_check"))).first()
    finally:
        await engine.dispose()
