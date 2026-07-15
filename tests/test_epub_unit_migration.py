from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.api.routers.learning import content_review as content_review_router
from app.api.routers.learning import review as review_router
from app.core.datetime_utils import utc_now
from app.models.orm import (
    ContentProgress,
    ContentProgressCursor,
    ContentReviewItem,
    ContentReviewSignal,
    ContentSource,
    ReviewItem,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.reading.epub_unit_migration import (
    EpubUnitReferenceMigrationStats,
    build_epub_unit_alias_payload,
    ensure_epub_reindex_review_references_safe,
    migrate_epub_progress_records,
    migrate_epub_review_records,
    migrate_epub_unit_references,
    resolve_epub_unit_alias,
)
from app.services.content.reading.epub_review_backfill import (
    backfill_epub_review_references,
    build_epub_review_alias_chain,
    load_epub_index_snapshot,
    validate_epub_review_backfill,
)


def _unit(
    source_id: str,
    unit_index: int,
    *,
    document_path: str,
    start: int,
    end: int,
    title: str = "Chapter",
) -> dict:
    return {
        "source_id": source_id,
        "source_type": "epub",
        "unit_index": unit_index,
        "title": title,
        "progress_unit": "sentence",
        "progress_total": end - start,
        "detail_json": {
            "document_path": document_path,
            "href": document_path,
            "physical_sentence_start": start,
            "physical_sentence_end": end,
        },
    }


def test_aliases_map_split_and_reordered_units_by_physical_sentence():
    old = [_unit("epub:book@u2:4", 4, document_path="Text/a.xhtml", start=0, end=100)]
    new = [
        _unit("epub:book@u3:9", 9, document_path="Text/a.xhtml", start=40, end=100),
        _unit("epub:book@u3:8", 8, document_path="Text/a.xhtml", start=0, end=40),
    ]

    payload = build_epub_unit_alias_payload(old, new)

    first = resolve_epub_unit_alias(payload, "epub:book@u2:4", 12)
    second = resolve_epub_unit_alias(payload, "epub:book@u2:4", 70)
    default = resolve_epub_unit_alias(payload, "epub:book@u2:4")
    assert first is not None
    assert first.source_id == "epub:book@u3:8"
    assert first.anchor_index == 12
    assert first.physical_sentence_index == 12
    assert second is not None
    assert second.source_id == "epub:book@u3:9"
    assert second.anchor_index == 30
    assert second.physical_sentence_index == 70
    assert default is not None
    assert default.source_id == "epub:book@u3:9"
    assert default.anchor_index == 0
    assert payload["stats"] == {
        "old_units": 1,
        "mapped_units": 1,
        "unmapped_units": 0,
        "mapped_sentence_anchors": 100,
        "total_sentence_anchors": 100,
    }


def test_aliases_never_fall_back_to_same_ordinal_for_different_content():
    old = [
        _unit(
            "epub:book@u2:0",
            0,
            document_path="Text/a.xhtml",
            start=0,
            end=20,
            title="A",
        )
    ]
    new = [
        _unit(
            "epub:book@u3:0",
            0,
            document_path="Text/b.xhtml",
            start=0,
            end=20,
            title="B",
        )
    ]

    payload = build_epub_unit_alias_payload(old, new)

    assert resolve_epub_unit_alias(payload, "epub:book@u2:0", 5) is None
    assert payload["unmapped_source_ids"] == ["epub:book@u2:0"]


def test_aliases_map_each_old_spine_document_into_a_merged_unit():
    old = [
        _unit("epub:book@u3:4", 4, document_path="Text/part_000.xhtml", start=0, end=3),
        _unit("epub:book@u3:5", 5, document_path="Text/part_001.xhtml", start=0, end=4),
    ]
    merged = _unit(
        "epub:book@u4:2",
        2,
        document_path="Text/part_000.xhtml",
        start=0,
        end=7,
    )
    merged["detail_json"]["document_spans"] = [
        {
            "document_path": "Text/part_000.xhtml",
            "physical_start": 0,
            "physical_end": 3,
            "logical_start": 0,
            "logical_end": 3,
        },
        {
            "document_path": "Text/part_001.xhtml",
            "physical_start": 0,
            "physical_end": 4,
            "logical_start": 3,
            "logical_end": 7,
        },
    ]

    payload = build_epub_unit_alias_payload(old, [merged])

    first = resolve_epub_unit_alias(payload, "epub:book@u3:4", 2)
    second = resolve_epub_unit_alias(payload, "epub:book@u3:5", 2)
    assert first is not None
    assert first.source_id == "epub:book@u4:2"
    assert first.anchor_index == 2
    assert second is not None
    assert second.source_id == "epub:book@u4:2"
    assert second.anchor_index == 5
    assert second.physical_sentence_index == 2
    assert second.locator_context["document_path"] == "Text/part_001.xhtml"


@pytest.mark.parametrize(
    "stats",
    [
        EpubUnitReferenceMigrationStats(unmapped_review_items=1),
        EpubUnitReferenceMigrationStats(unmapped_content_review_items=1),
    ],
)
def test_automatic_reindex_rejects_unmapped_review_references(stats):
    with pytest.raises(RuntimeError, match="Review reference migration"):
        ensure_epub_reindex_review_references_safe(stats)


@pytest.mark.asyncio
async def test_epub_reindex_keeps_sentence_and_reading_reviews_visible(db_session):
    old = [_unit("epub:book@u2:4", 4, document_path="Text/a.xhtml", start=0, end=100)]
    new = [
        _unit("epub:book@u4:8", 8, document_path="Text/a.xhtml", start=0, end=40),
        _unit("epub:book@u4:9", 9, document_path="Text/a.xhtml", start=40, end=100),
    ]
    aliases = build_epub_unit_alias_payload(old, new)
    source = ContentSource(
        source_id="local-book:test",
        source_type="epub",
        title="Test Book",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    source_item = SourceItem(
        source_db_id=source.id,
        item_id="book",
        title="Test Book",
        item_type="book",
        status="active",
        detail_json={},
    )
    db_session.add(source_item)
    await db_session.flush()
    db_session.add_all(
        [
            SourceItemUnit(
                source_item_id=source_item.id,
                source_id=unit["source_id"],
                source_type="epub",
                unit_index=unit["unit_index"],
                title=unit["title"],
                progress_unit="sentence",
                progress_total=unit["progress_total"],
                status="active",
                detail_json=unit["detail_json"],
            )
            for unit in new
        ]
    )
    now = utc_now()
    db_session.add(
        ReviewItem(
            user_id="u1",
            source_id="epub:book@u2:4",
            sentence_index=70,
            sentence_text="Target sentence.",
            next_review_at=now,
        )
    )
    db_session.add(
        ContentReviewItem(
            user_id="u1",
            review_type="reading_chapter",
            source_type="epub",
            content_scope_id="epub:book@u2:4",
            title="Legacy chapter",
            status="active",
            current_stage=0,
            next_due_at=now,
            metadata_json={},
        )
    )
    await db_session.flush()

    stats = await migrate_epub_unit_references(db_session, aliases)
    await db_session.flush()
    sentence_queue = await review_router.get_review_queue(
        user_id="u1",
        limit=20,
        db=db_session,
    )
    reading_queue = await content_review_router.get_reading_content_review_queue(
        user_id="u1",
        limit=20,
        db=db_session,
    )

    assert stats.migrated_review_items == 1
    assert stats.migrated_content_review_items == 1
    assert sentence_queue.count == 1
    assert sentence_queue.items[0].source_id == "epub:book@u4:9"
    assert sentence_queue.items[0].sentence_index == 30
    assert reading_queue.due_count == 1
    assert reading_queue.items[0].content_scope_id == "epub:book@u4:9"


@pytest.mark.asyncio
async def test_review_backfill_follows_history_and_requires_exact_unresolved_count(
    db_session,
):
    legacy = [
        _unit("epub:book@u2:0", 0, document_path="Text/a.xhtml", start=0, end=20),
        _unit(
            "epub:book@u2:1",
            1,
            document_path="Text/removed.xhtml",
            start=0,
            end=7,
            title="Removed",
        ),
    ]
    reconstructed_v2 = [
        _unit("epub:book@u2:5", 5, document_path="Text/a.xhtml", start=0, end=20),
        _unit(
            "epub:book@u2:6",
            6,
            document_path="Text/removed.xhtml",
            start=0,
            end=7,
            title="Removed",
        ),
    ]
    reconstructed_v3 = [
        _unit("epub:book@u3:2", 2, document_path="Text/a.xhtml", start=0, end=20),
        _unit(
            "epub:book@u3:3",
            3,
            document_path="Text/removed.xhtml",
            start=0,
            end=7,
            title="Removed",
        ),
    ]
    current = [
        _unit("epub:book@u4:9", 9, document_path="Text/a.xhtml", start=0, end=20)
    ]
    payloads = build_epub_review_alias_chain(
        [legacy, reconstructed_v2, reconstructed_v3, current],
        item_ids={"book"},
    )
    now = utc_now()
    db_session.add(
        ReviewItem(
            user_id="u1",
            source_id="epub:book@u2:0",
            sentence_index=5,
            sentence_text="Target sentence.",
            next_review_at=now,
        )
    )
    db_session.add_all(
        [
            ContentReviewItem(
                user_id="u1",
                review_type="reading_chapter",
                source_type="epub",
                content_scope_id=source_id,
                title="Legacy chapter",
                status="active",
                current_stage=0,
                next_due_at=now,
                metadata_json={},
            )
            for source_id in (
                "epub:book@u1:99",
                "epub:book@u2:0",
                "epub:book@u2:1",
            )
        ]
    )
    await db_session.flush()

    summary = await backfill_epub_review_references(
        db_session,
        alias_payloads=payloads,
        current_source_ids={"epub:book@u4:9"},
    )
    await db_session.flush()

    assert summary.migrated_review_items == 3
    assert summary.migrated_content_review_items == 5
    assert summary.conflicted_review_items == 0
    assert summary.conflicted_content_review_items == 0, summary.stage_stats
    assert summary.tracked_review_items == 1
    assert summary.readable_review_items == 1
    assert summary.unresolved_review_items == 0
    assert summary.tracked_content_review_items == 3
    assert summary.readable_content_review_items == 1
    assert summary.unresolved_content_review_items == 2
    validate_epub_review_backfill(
        summary,
        expected_unresolved_content_review_items=2,
    )
    with pytest.raises(ValueError, match="unresolved_content_review_items"):
        validate_epub_review_backfill(summary)

    review = await db_session.scalar(select(ReviewItem))
    content_reviews = list((await db_session.scalars(select(ContentReviewItem))).all())
    assert review is not None
    assert review.source_id == "epub:book@u4:9"
    assert {row.content_scope_id for row in content_reviews} == {
        "epub:book@u1:99",
        "epub:book@u3:3",
        "epub:book@u4:9",
    }

    second = await backfill_epub_review_references(
        db_session,
        alias_payloads=payloads,
        current_source_ids={"epub:book@u4:9"},
    )
    assert second.migrated_review_items == 0
    assert second.migrated_content_review_items == 0


def test_load_epub_index_snapshot_uses_only_successful_book_rows(tmp_path):
    snapshot_path = tmp_path / "snapshot.jsonl"
    snapshot_path.write_text(
        "\n".join(
            [
                '{"kind":"book","index_entries":[{"source_id":"epub:book@u3:2",'
                '"source_type":"epub","unit_index":2,"title":"Chapter",'
                '"detail_json":{"document_path":"Text/a.xhtml",'
                '"sentence_count":20}}]}',
                '{"kind":"completed","success_count":1}',
            ]
        ),
        encoding="utf-8",
    )

    units = load_epub_index_snapshot(snapshot_path)

    assert units == [
        {
            "source_id": "epub:book@u3:2",
            "source_type": "epub",
            "unit_index": 2,
            "title": "Chapter",
            "progress_unit": "sentence",
            "progress_total": 20,
            "detail_json": {
                "document_path": "Text/a.xhtml",
                "sentence_count": 20,
            },
        }
    ]


@pytest.mark.asyncio
async def test_review_migration_preserves_canonical_conflicts(db_session):
    old = [_unit("epub:book@u3:2", 2, document_path="Text/a.xhtml", start=0, end=20)]
    current = [
        _unit("epub:book@u4:9", 9, document_path="Text/a.xhtml", start=0, end=20)
    ]
    aliases = build_epub_unit_alias_payload(old, current)
    now = utc_now()
    db_session.add_all(
        [
            ReviewItem(
                user_id="u1",
                source_id=source_id,
                sentence_index=5,
                sentence_text="Target sentence.",
                next_review_at=now,
            )
            for source_id in ("epub:book@u3:2", "epub:book@u4:9")
        ]
    )
    db_session.add_all(
        [
            ContentReviewItem(
                user_id="u1",
                review_type="reading_chapter",
                source_type="epub",
                content_scope_id=source_id,
                title="Chapter",
                status="active",
                current_stage=0,
                next_due_at=now,
                metadata_json={},
            )
            for source_id in ("epub:book@u3:2", "epub:book@u4:9")
        ]
    )
    await db_session.flush()

    legacy_content_review = await db_session.scalar(
        select(ContentReviewItem).where(
            ContentReviewItem.content_scope_id == "epub:book@u3:2"
        )
    )
    assert legacy_content_review is not None
    db_session.add(
        ContentReviewSignal(
            review_item_id=legacy_content_review.id,
            user_id="u1",
            signal_type="unclear",
            signal_key="sentence:5",
            sentence_index=5,
            sentence_text="Target sentence.",
            mark_count=1,
            review_fail_count=0,
            metadata_json={},
        )
    )
    await db_session.flush()

    default_stats = await migrate_epub_review_records(db_session, aliases)
    await db_session.flush()

    assert default_stats.merged_content_review_items == 0
    assert default_stats.conflicted_content_review_items == 1

    stats = await migrate_epub_review_records(
        db_session,
        aliases,
        merge_pristine_content_review_conflicts=True,
    )
    await db_session.flush()

    review_ids = set((await db_session.scalars(select(ReviewItem.source_id))).all())
    content_review_ids = set(
        (await db_session.scalars(select(ContentReviewItem.content_scope_id))).all()
    )
    assert stats.migrated_review_items == 0
    assert stats.conflicted_review_items == 1
    assert stats.migrated_content_review_items == 0
    assert stats.merged_content_review_items == 0
    assert stats.conflicted_content_review_items == 1
    assert review_ids == {"epub:book@u3:2", "epub:book@u4:9"}
    assert content_review_ids == {"epub:book@u3:2", "epub:book@u4:9"}


@pytest.mark.asyncio
async def test_review_backfill_merges_only_pristine_reading_conflicts(db_session):
    old = [
        _unit("epub:book@u3:4", 4, document_path="Text/a.xhtml", start=0, end=3),
        _unit("epub:book@u3:5", 5, document_path="Text/b.xhtml", start=0, end=4),
    ]
    merged = _unit("epub:book@u4:2", 2, document_path="Text/a.xhtml", start=0, end=7)
    merged["detail_json"]["document_spans"] = [
        {
            "document_path": "Text/a.xhtml",
            "physical_start": 0,
            "physical_end": 3,
            "logical_start": 0,
            "logical_end": 3,
        },
        {
            "document_path": "Text/b.xhtml",
            "physical_start": 0,
            "physical_end": 4,
            "logical_start": 3,
            "logical_end": 7,
        },
    ]
    aliases = build_epub_unit_alias_payload(old, [merged])
    now = utc_now()
    db_session.add_all(
        [
            ContentReviewItem(
                user_id="u1",
                review_type="reading_chapter",
                source_type="epub",
                content_scope_id=source_id,
                title="Legacy chapter",
                status="active",
                current_stage=0,
                next_due_at=next_due_at,
                metadata_json={},
            )
            for source_id, next_due_at in (
                ("epub:book@u3:4", now),
                ("epub:book@u3:5", now + timedelta(days=1)),
            )
        ]
    )
    await db_session.flush()

    stats = await migrate_epub_review_records(
        db_session,
        aliases,
        merge_pristine_content_review_conflicts=True,
    )
    await db_session.flush()
    rows = list((await db_session.scalars(select(ContentReviewItem))).all())

    assert stats.migrated_content_review_items == 1
    assert stats.merged_content_review_items == 1
    assert stats.conflicted_content_review_items == 0
    assert len(rows) == 1
    assert rows[0].content_scope_id == "epub:book@u4:2"
    assert rows[0].next_due_at == now.replace(tzinfo=None)


@pytest.mark.asyncio
async def test_review_backfill_keeps_canonical_row_when_legacy_due_is_earlier(
    db_session,
):
    old = [_unit("epub:book@u3:4", 4, document_path="Text/a.xhtml", start=0, end=3)]
    current = [_unit("epub:book@u4:2", 2, document_path="Text/a.xhtml", start=0, end=3)]
    aliases = build_epub_unit_alias_payload(old, current)
    now = utc_now()
    canonical = ContentReviewItem(
        user_id="u1",
        review_type="reading_chapter",
        source_type="epub",
        content_scope_id="epub:book@u4:2",
        title="Current chapter",
        status="active",
        current_stage=0,
        next_due_at=now + timedelta(days=1),
        metadata_json={},
    )
    legacy = ContentReviewItem(
        user_id="u1",
        review_type="reading_chapter",
        source_type="epub",
        content_scope_id="epub:book@u3:4",
        title="Legacy chapter",
        status="active",
        current_stage=0,
        next_due_at=now,
        metadata_json={},
    )
    db_session.add_all([canonical, legacy])
    await db_session.flush()
    canonical_id = canonical.id

    stats = await migrate_epub_review_records(
        db_session,
        aliases,
        merge_pristine_content_review_conflicts=True,
    )
    await db_session.flush()
    rows = list((await db_session.scalars(select(ContentReviewItem))).all())

    assert stats.migrated_content_review_items == 0
    assert stats.merged_content_review_items == 1
    assert stats.conflicted_content_review_items == 0
    assert len(rows) == 1
    assert rows[0].id == canonical_id
    assert rows[0].content_scope_id == "epub:book@u4:2"
    assert rows[0].next_due_at == now


@pytest.mark.asyncio
async def test_review_backfill_does_not_partially_merge_non_pristine_group(
    db_session,
):
    old = [
        _unit("epub:book@u3:4", 4, document_path="Text/a.xhtml", start=0, end=3),
        _unit("epub:book@u3:5", 5, document_path="Text/b.xhtml", start=0, end=3),
        _unit("epub:book@u3:6", 6, document_path="Text/c.xhtml", start=0, end=3),
    ]
    merged = _unit("epub:book@u4:2", 2, document_path="Text/a.xhtml", start=0, end=9)
    merged["detail_json"]["document_spans"] = [
        {
            "document_path": document_path,
            "physical_start": 0,
            "physical_end": 3,
            "logical_start": logical_start,
            "logical_end": logical_start + 3,
        }
        for document_path, logical_start in (
            ("Text/a.xhtml", 0),
            ("Text/b.xhtml", 3),
            ("Text/c.xhtml", 6),
        )
    ]
    aliases = build_epub_unit_alias_payload(old, [merged])
    now = utc_now()
    rows = [
        ContentReviewItem(
            user_id="u1",
            review_type="reading_chapter",
            source_type="epub",
            content_scope_id=source_id,
            title="Legacy chapter",
            status="active",
            current_stage=0,
            next_due_at=now + timedelta(days=offset),
            metadata_json={},
        )
        for offset, source_id in enumerate(
            ("epub:book@u3:4", "epub:book@u3:5", "epub:book@u3:6")
        )
    ]
    db_session.add_all(rows)
    await db_session.flush()
    db_session.add(
        ContentReviewSignal(
            review_item_id=rows[1].id,
            user_id="u1",
            signal_type="unclear",
            signal_key="sentence:1",
            sentence_index=1,
            sentence_text="Target sentence.",
            mark_count=1,
            review_fail_count=0,
            metadata_json={},
        )
    )
    await db_session.flush()

    stats = await migrate_epub_review_records(
        db_session,
        aliases,
        merge_pristine_content_review_conflicts=True,
    )
    await db_session.flush()
    remaining_ids = set(
        (await db_session.scalars(select(ContentReviewItem.content_scope_id))).all()
    )

    assert stats.migrated_content_review_items == 0
    assert stats.merged_content_review_items == 0
    assert stats.conflicted_content_review_items == 2
    assert remaining_ids == {
        "epub:book@u3:4",
        "epub:book@u3:5",
        "epub:book@u3:6",
    }


@pytest.mark.asyncio
async def test_review_migration_does_not_clamp_removed_sentence_anchor(db_session):
    old = [_unit("epub:book@u3:2", 2, document_path="Text/a.xhtml", start=0, end=100)]
    current = [
        _unit("epub:book@u4:9", 9, document_path="Text/a.xhtml", start=0, end=40)
    ]
    aliases = build_epub_unit_alias_payload(old, current)
    db_session.add(
        ReviewItem(
            user_id="u1",
            source_id="epub:book@u3:2",
            sentence_index=70,
            sentence_text="Removed sentence.",
            next_review_at=utc_now(),
        )
    )
    await db_session.flush()

    stats = await migrate_epub_review_records(db_session, aliases)
    review = await db_session.scalar(select(ReviewItem))

    assert stats.migrated_review_items == 0
    assert stats.unmapped_review_items == 1
    assert review is not None
    assert review.source_id == "epub:book@u3:2"
    assert review.sentence_index == 70


@pytest.mark.asyncio
async def test_progress_and_cursor_migrate_through_split_unit(db_session):
    old = [_unit("epub:book@u2:4", 4, document_path="Text/a.xhtml", start=0, end=100)]
    new = [
        _unit("epub:book@u3:8", 8, document_path="Text/a.xhtml", start=0, end=40),
        _unit("epub:book@u3:9", 9, document_path="Text/a.xhtml", start=40, end=100),
    ]
    aliases = build_epub_unit_alias_payload(old, new)
    now = datetime(2026, 7, 13, tzinfo=UTC)
    db_session.add(
        ContentProgress(
            user_id="u1",
            source_type="epub",
            source_id="epub:book@u2:4",
            anchor_kind="sentence",
            anchor_index=70,
            word_counted_anchor_index=65,
            word_counted_total=300,
            is_completed=False,
            created_at=now,
            updated_at=now,
        )
    )
    db_session.add(
        ContentProgressCursor(
            user_id="u1",
            source_type="epub",
            content_id="epub:book@u2:4",
            track_index=0,
            position_seconds=71,
            duration_seconds=100,
            is_finished=False,
            last_mode="reading",
            locator={
                "kind": "sentence",
                "source_id": "epub:book@u2:4",
                "sentence_index": 70,
                "total_sentences": 100,
            },
            created_at=now,
            updated_at=now,
        )
    )
    await db_session.flush()

    stats = await migrate_epub_progress_records(db_session, aliases)
    await db_session.flush()

    progress = await db_session.scalar(select(ContentProgress))
    cursor = await db_session.scalar(select(ContentProgressCursor))
    assert stats.migrated_progress == 1
    assert stats.migrated_cursors == 1
    assert stats.unmapped_progress == 0
    assert stats.unmapped_cursors == 0
    assert progress is not None
    assert progress.source_id == "epub:book@u3:9"
    assert progress.anchor_index == 30
    assert progress.word_counted_anchor_index == 25
    assert cursor is not None
    assert cursor.content_id == "epub:book@u3:9"
    assert cursor.position_seconds == 31
    assert cursor.duration_seconds == 60
    assert cursor.locator == {
        "kind": "sentence",
        "source_id": "epub:book@u3:9",
        "sentence_index": 30,
        "total_sentences": 60,
        "document_path": "Text/a.xhtml",
        "href": "Text/a.xhtml",
        "physical_sentence_index": 70,
    }


@pytest.mark.asyncio
async def test_progress_migration_merges_multiple_old_units_into_one_target(db_session):
    old = [
        _unit("epub:book@u3:4", 4, document_path="Text/a.xhtml", start=0, end=3),
        _unit("epub:book@u3:5", 5, document_path="Text/b.xhtml", start=0, end=4),
    ]
    new = _unit("epub:book@u4:2", 2, document_path="Text/a.xhtml", start=0, end=7)
    new["detail_json"]["document_spans"] = [
        {
            "document_path": "Text/a.xhtml",
            "physical_start": 0,
            "physical_end": 3,
            "logical_start": 0,
            "logical_end": 3,
        },
        {
            "document_path": "Text/b.xhtml",
            "physical_start": 0,
            "physical_end": 4,
            "logical_start": 3,
            "logical_end": 7,
        },
    ]
    aliases = build_epub_unit_alias_payload(old, [new])
    now = datetime(2026, 7, 13, tzinfo=UTC)
    for source_id, anchor in [(old[0]["source_id"], 2), (old[1]["source_id"], 3)]:
        db_session.add(
            ContentProgress(
                user_id="u1",
                source_type="epub",
                source_id=source_id,
                anchor_kind="sentence",
                anchor_index=anchor,
                word_counted_total=0,
                is_completed=False,
                created_at=now,
                updated_at=now,
            )
        )
    await db_session.flush()

    stats = await migrate_epub_progress_records(db_session, aliases)
    await db_session.flush()
    rows = list((await db_session.scalars(select(ContentProgress))).all())

    assert len(rows) == 1
    assert rows[0].source_id == "epub:book@u4:2"
    assert rows[0].anchor_index == 6
    assert stats.merged_progress == 1


@pytest.mark.asyncio
async def test_unmapped_progress_is_preserved_and_reported(db_session):
    old = [
        _unit(
            "epub:book@u2:0",
            0,
            document_path="Text/missing.xhtml",
            start=0,
            end=20,
            title="Missing",
        )
    ]
    new = [
        _unit(
            "epub:book@u3:0",
            0,
            document_path="Text/different.xhtml",
            start=0,
            end=20,
            title="Different",
        )
    ]
    aliases = build_epub_unit_alias_payload(old, new)
    db_session.add(
        ContentProgress(
            user_id="u1",
            source_type="epub",
            source_id="epub:book@u2:0",
            anchor_kind="sentence",
            anchor_index=10,
            word_counted_total=0,
            is_completed=False,
        )
    )
    await db_session.flush()

    stats = await migrate_epub_progress_records(db_session, aliases)
    progress = await db_session.scalar(select(ContentProgress))

    assert stats.unmapped_progress == 1
    assert progress is not None
    assert progress.source_id == "epub:book@u2:0"
    assert progress.anchor_index == 10
