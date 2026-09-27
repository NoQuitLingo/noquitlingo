from datetime import UTC, date, datetime
from typing import Any, cast

import pytest

from app.database import performance_aggregations
from app.models.orm import (
    ContentProgress,
    ContentSource,
    LibraryEntry,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core import continue_items_service


def _provider_boom(*_args, **_kwargs):
    raise AssertionError("provider scan must not run in continue path")


class _ScalarRows:
    def __init__(self, rows):
        self._rows = rows

    def all(self):
        return list(self._rows)


class _ExecResult:
    def __init__(self, rows):
        self._rows = list(rows)

    def scalars(self):
        return _ScalarRows(self._rows)

    def scalar_one_or_none(self):
        return self._rows[0] if self._rows else None

    def first(self):
        return self._rows[0] if self._rows else None

    def __iter__(self):
        return iter(self._rows)


class _FakeDb:
    def __init__(self, results):
        self._results = list(results)
        self.statements = []

    async def execute(self, stmt):
        self.statements.append(str(stmt))
        return self._results.pop(0)


@pytest.mark.asyncio
async def test_epub_continue_uses_content_progress_anchor(db_session, monkeypatch):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Indexed Reading",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    item = SourceItem(
        source_db_id=source.id,
        item_id="book.epub",
        title="Book",
        item_type="book",
        status="active",
        detail_json={},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="u1", source_item_id=item.id))

    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:book:2",
            source_type="epub",
            unit_index=2,
            title="Three",
            progress_unit="sentence",
            progress_total=9,
            content_profile="prose",
            status="active",
            detail_json={},
        )
    )

    updated_at = datetime(2026, 4, 30, 12, 0, tzinfo=UTC)
    db_session.add(
        ContentProgress(
            user_id="u1",
            source_type="epub",
            source_id="epub:book:2",
            anchor_kind="sentence",
            anchor_index=4,
            updated_at=updated_at,
        )
    )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service, "EpubProvider", _provider_boom, raising=False
    )

    items = await continue_items_service._build_epub_continue_items(
        db=db_session,
        user_id="u1",
    )

    assert len(items) == 1
    item = items[0]
    assert item["source_id"] == "epub:book:2"
    assert item["progress_percent"] == 56
    assert item["updated_at"] == updated_at.isoformat()
    assert item["path"] == "/reading?source_id=epub%3Abook%3A2"


@pytest.mark.asyncio
async def test_overall_totals_query_uses_content_activity_not_reading_sessions():
    db = _FakeDb([_ExecResult([(0, 0, 0, 0, 0, 0, 0, 0, 0, 0)])])

    await performance_aggregations.fetch_overall_totals(
        cast(Any, db),
        cutoff=datetime(2026, 4, 1, tzinfo=UTC),
        user_id="u1",
    )

    sql = " ".join(db.statements).lower()
    assert "content_activity_daily" in sql
    assert "reading_sessions" not in sql


@pytest.mark.asyncio
async def test_daily_study_data_buckets_content_activity_by_local_date():
    db = _FakeDb(
        [
            _ExecResult([(date(2026, 4, 29), 30)]),
            _ExecResult([(date(2026, 4, 30), 60)]),
            _ExecResult([(date(2026, 4, 30), 45)]),
            _ExecResult([(date(2026, 4, 30), 15)]),
            _ExecResult([]),
            _ExecResult([]),
            _ExecResult([]),
            _ExecResult([]),
            _ExecResult([]),
        ]
    )

    payload = await performance_aggregations.fetch_daily_study_data(
        cast(Any, db),
        cutoff=datetime(2026, 4, 1, tzinfo=UTC),
        user_id="u1",
        timezone="Pacific/Kiritimati",
    )

    assert payload["daily"] == [
        {
            "date": "2026-04-29",
            "sentence_study": 30,
            "reading": 0,
            "visual_reading": 0,
            "youtube": 0,
            "voice": 0,
            "sentence_review": 0,
            "article_review": 0,
            "review": 0,
            "podcast_normal": 0,
            "podcast_intensive": 0,
            "podcast": 0,
            "total": 30,
        },
        {
            "date": "2026-04-30",
            "sentence_study": 0,
            "reading": 60,
            "visual_reading": 45,
            "youtube": 15,
            "voice": 0,
            "sentence_review": 0,
            "article_review": 0,
            "review": 0,
            "podcast_normal": 0,
            "podcast_intensive": 0,
            "podcast": 0,
            "total": 120,
        },
    ]
    assert payload["meta"]["content_activity_date_source"] == "client_local_date"
