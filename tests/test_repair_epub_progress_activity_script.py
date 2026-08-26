from datetime import UTC, datetime

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from scripts.repair_epub_progress_activity import (
    apply_repair_plan,
    build_repair_plan,
)


def _aliases() -> dict:
    return {
        "schema_version": 1,
        "aliases": {
            "epub:book@u7:0": {
                "progress_unit": "sentence",
                "old_total": 8,
                "default_source_id": "epub:book@u8:0",
                "segments": [
                    {
                        "old_start": 0,
                        "old_end": 8,
                        "source_id": "epub:book@u8:0",
                        "new_start": 0,
                        "new_total": 8,
                    }
                ],
            }
        },
    }


def test_build_repair_plan_maps_backup_rows_and_guards_current_position():
    original_activity = datetime(2026, 5, 7, 8, 30, tzinfo=UTC)
    maintenance_at = datetime(2026, 8, 24, 8, 8, tzinfo=UTC)

    plan = build_repair_plan(
        backup_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u7:0",
                "anchor_index": 3,
                "is_completed": False,
                "updated_at": original_activity,
            }
        ],
        backup_cursor_rows=[
            {
                "user_id": "u1",
                "content_id": "epub:book@u7:0",
                "position_seconds": 4.0,
                "duration_seconds": 8.0,
                "is_finished": False,
                "locator": {"sentence_index": 3},
                "updated_at": original_activity,
            }
        ],
        current_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u8:0",
                "anchor_index": 3,
                "is_completed": False,
                "last_activity_at": maintenance_at,
                "updated_at": maintenance_at,
            }
        ],
        current_cursor_rows=[
            {
                "user_id": "u1",
                "content_id": "epub:book@u8:0",
                "position_seconds": 4.0,
                "duration_seconds": 8.0,
                "is_finished": False,
                "last_activity_at": maintenance_at,
                "updated_at": maintenance_at,
            }
        ],
        alias_payloads=[_aliases()],
        pollution_start=datetime(2026, 8, 24, 7, 45, tzinfo=UTC),
        pollution_end=datetime(2026, 8, 24, 8, 10, tzinfo=UTC),
    )

    assert plan["summary"] == {
        "content_progress": 1,
        "content_progress_cursors": 1,
        "skipped": 0,
    }
    assert [operation["table"] for operation in plan["operations"]] == [
        "content_progress",
        "content_progress_cursors",
    ]
    assert all(
        operation["desired_last_activity_at"] == original_activity.isoformat()
        for operation in plan["operations"]
    )
    assert plan["operations"][0]["expected_anchor_index"] == 3
    assert plan["operations"][1]["expected_position_seconds"] == 4.0


def test_build_repair_plan_skips_post_migration_user_progress():
    original_activity = datetime(2026, 5, 7, 8, 30, tzinfo=UTC)
    maintenance_at = datetime(2026, 8, 24, 8, 8, tzinfo=UTC)

    plan = build_repair_plan(
        backup_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u7:0",
                "anchor_index": 3,
                "is_completed": False,
                "updated_at": original_activity,
            }
        ],
        backup_cursor_rows=[],
        current_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u8:0",
                "anchor_index": 4,
                "is_completed": False,
                "last_activity_at": maintenance_at,
                "updated_at": maintenance_at,
            }
        ],
        current_cursor_rows=[],
        alias_payloads=[_aliases()],
        pollution_start=datetime(2026, 8, 24, 7, 45, tzinfo=UTC),
        pollution_end=datetime(2026, 8, 24, 8, 10, tzinfo=UTC),
    )

    assert plan["operations"] == []
    assert plan["summary"]["skipped"] == 1
    assert plan["skipped"][0]["reason"] == "current_progress_changed"


def test_build_repair_plan_skips_resave_when_only_paired_row_hits_marker():
    original_activity = datetime(2026, 5, 7, 8, 30, tzinfo=UTC)
    progress_resaved_at = datetime(2026, 8, 24, 8, 9, tzinfo=UTC)
    cursor_resaved_at = datetime(2026, 8, 24, 8, 9, 0, 500, tzinfo=UTC)

    plan = build_repair_plan(
        backup_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u7:0",
                "anchor_index": 3,
                "is_completed": False,
                "updated_at": original_activity,
            }
        ],
        backup_cursor_rows=[
            {
                "user_id": "u1",
                "content_id": "epub:book@u7:0",
                "position_seconds": 4.0,
                "duration_seconds": 8.0,
                "is_finished": False,
                "locator": {"sentence_index": 3},
                "updated_at": original_activity,
            }
        ],
        current_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u8:0",
                "anchor_index": 3,
                "is_completed": False,
                "last_activity_at": progress_resaved_at,
                "updated_at": progress_resaved_at,
            }
        ],
        current_cursor_rows=[
            {
                "user_id": "u1",
                "content_id": "epub:book@u8:0",
                "position_seconds": 4.0,
                "duration_seconds": 8.0,
                "is_finished": False,
                "last_activity_at": cursor_resaved_at,
                "updated_at": cursor_resaved_at,
            }
        ],
        alias_payloads=[_aliases()],
        pollution_start=datetime(2026, 8, 24, 7, 45, tzinfo=UTC),
        pollution_end=datetime(2026, 8, 24, 8, 10, tzinfo=UTC),
        pollution_markers=[cursor_resaved_at],
    )

    assert plan["operations"] == []
    assert plan["summary"]["skipped"] == 2
    assert {item["reason"] for item in plan["skipped"]} == {
        "uncorroborated_maintenance_timestamp"
    }


def test_build_repair_plan_reports_missing_aliases_as_skipped():
    original_activity = datetime(2026, 5, 7, 8, 30, tzinfo=UTC)

    plan = build_repair_plan(
        backup_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:unmapped@u7:0",
                "anchor_index": 3,
                "is_completed": False,
                "updated_at": original_activity,
            }
        ],
        backup_cursor_rows=[],
        current_progress_rows=[],
        current_cursor_rows=[],
        alias_payloads=[_aliases()],
        pollution_start=datetime(2026, 8, 24, 7, 45, tzinfo=UTC),
        pollution_end=datetime(2026, 8, 24, 8, 10, tzinfo=UTC),
    )

    assert plan["operations"] == []
    assert plan["summary"]["skipped"] == 1
    assert plan["skipped"] == [
        {
            "table": "content_progress",
            "user_id": "u1",
            "source_id": "epub:unmapped@u7:0",
            "reason": "alias_payload_missing",
        }
    ]


def test_build_repair_plan_can_use_exact_created_at_and_state_identity_fallback():
    created_at = datetime(2026, 5, 31, 3, 40, tzinfo=UTC)
    original_activity = datetime(2026, 6, 11, 10, 45, tzinfo=UTC)
    maintenance_at = datetime(2026, 8, 24, 8, 8, tzinfo=UTC)

    plan = build_repair_plan(
        backup_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u2:3",
                "anchor_index": 9,
                "is_completed": False,
                "created_at": created_at,
                "updated_at": original_activity,
            }
        ],
        backup_cursor_rows=[
            {
                "user_id": "u1",
                "content_id": "epub:book@u2:3",
                "position_seconds": 15.0,
                "duration_seconds": 142.0,
                "is_finished": False,
                "locator": {"sentence_index": 14},
                "created_at": created_at,
                "updated_at": original_activity,
            }
        ],
        current_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u8:3",
                "anchor_index": 9,
                "is_completed": False,
                "created_at": created_at,
                "last_activity_at": maintenance_at,
                "updated_at": maintenance_at,
            }
        ],
        current_cursor_rows=[
            {
                "user_id": "u1",
                "content_id": "epub:book@u8:3",
                "position_seconds": 15.0,
                "duration_seconds": 140.0,
                "is_finished": False,
                "created_at": created_at,
                "last_activity_at": maintenance_at,
                "updated_at": maintenance_at,
            }
        ],
        alias_payloads=[],
        pollution_start=datetime(2026, 8, 24, 7, 45, tzinfo=UTC),
        pollution_end=datetime(2026, 8, 24, 8, 10, tzinfo=UTC),
        allow_created_at_state_fallback=True,
    )

    assert plan["summary"] == {
        "content_progress": 1,
        "content_progress_cursors": 1,
        "skipped": 0,
    }
    assert {operation["mapping_method"] for operation in plan["operations"]} == {
        "created_at_state_identity"
    }
    assert plan["operations"][1]["expected_duration_seconds"] == 140.0


def test_created_at_identity_fallback_rejects_changed_progress_state():
    created_at = datetime(2026, 5, 31, 3, 40, tzinfo=UTC)
    original_activity = datetime(2026, 6, 11, 10, 45, tzinfo=UTC)
    maintenance_at = datetime(2026, 8, 24, 8, 8, tzinfo=UTC)

    plan = build_repair_plan(
        backup_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u2:3",
                "anchor_index": 9,
                "is_completed": False,
                "created_at": created_at,
                "updated_at": original_activity,
            }
        ],
        backup_cursor_rows=[],
        current_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u8:3",
                "anchor_index": 10,
                "is_completed": False,
                "created_at": created_at,
                "last_activity_at": maintenance_at,
                "updated_at": maintenance_at,
            }
        ],
        current_cursor_rows=[],
        alias_payloads=[],
        pollution_start=datetime(2026, 8, 24, 7, 45, tzinfo=UTC),
        pollution_end=datetime(2026, 8, 24, 8, 10, tzinfo=UTC),
        allow_created_at_state_fallback=True,
    )

    assert plan["operations"] == []
    assert plan["skipped"][0]["reason"] == "alias_payload_missing"


def test_created_at_identity_fallback_does_not_override_unresolved_alias():
    created_at = datetime(2026, 5, 31, 3, 40, tzinfo=UTC)
    original_activity = datetime(2026, 6, 11, 10, 45, tzinfo=UTC)
    maintenance_at = datetime(2026, 8, 24, 8, 8, tzinfo=UTC)
    aliases = _aliases()
    aliases["aliases"]["epub:book@u7:0"]["segments"][0]["old_end"] = 2

    plan = build_repair_plan(
        backup_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u7:0",
                "anchor_index": 3,
                "is_completed": False,
                "created_at": created_at,
                "updated_at": original_activity,
            }
        ],
        backup_cursor_rows=[],
        current_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u8:0",
                "anchor_index": 3,
                "is_completed": False,
                "created_at": created_at,
                "last_activity_at": maintenance_at,
                "updated_at": maintenance_at,
            }
        ],
        current_cursor_rows=[],
        alias_payloads=[aliases],
        pollution_start=datetime(2026, 8, 24, 7, 45, tzinfo=UTC),
        pollution_end=datetime(2026, 8, 24, 8, 10, tzinfo=UTC),
        allow_created_at_state_fallback=True,
    )

    assert plan["operations"] == []
    assert plan["skipped"][0]["reason"] == "alias_unresolved"


def test_created_at_identity_fallback_does_not_override_explicitly_unmapped_id():
    created_at = datetime(2026, 5, 31, 3, 40, tzinfo=UTC)
    original_activity = datetime(2026, 6, 11, 10, 45, tzinfo=UTC)
    maintenance_at = datetime(2026, 8, 24, 8, 8, tzinfo=UTC)
    aliases = _aliases()
    aliases["unmapped_source_ids"] = ["epub:book@u2:3"]

    plan = build_repair_plan(
        backup_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u2:3",
                "anchor_index": 9,
                "is_completed": False,
                "created_at": created_at,
                "updated_at": original_activity,
            }
        ],
        backup_cursor_rows=[],
        current_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u8:3",
                "anchor_index": 9,
                "is_completed": False,
                "created_at": created_at,
                "last_activity_at": maintenance_at,
                "updated_at": maintenance_at,
            }
        ],
        current_cursor_rows=[],
        alias_payloads=[aliases],
        pollution_start=datetime(2026, 8, 24, 7, 45, tzinfo=UTC),
        pollution_end=datetime(2026, 8, 24, 8, 10, tzinfo=UTC),
        allow_created_at_state_fallback=True,
    )

    assert plan["operations"] == []
    assert plan["skipped"][0]["reason"] == "alias_unresolved"


def test_created_at_identity_fallback_requires_unique_backup_identity():
    created_at = datetime(2026, 5, 31, 3, 40, tzinfo=UTC)
    maintenance_at = datetime(2026, 8, 24, 8, 8, tzinfo=UTC)
    backup_row = {
        "user_id": "u1",
        "anchor_index": 9,
        "is_completed": False,
        "created_at": created_at,
        "updated_at": datetime(2026, 6, 11, 10, 45, tzinfo=UTC),
    }

    plan = build_repair_plan(
        backup_progress_rows=[
            {**backup_row, "source_id": "epub:book:3"},
            {**backup_row, "source_id": "epub:book@u2:3"},
        ],
        backup_cursor_rows=[],
        current_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u8:3",
                "anchor_index": 9,
                "is_completed": False,
                "created_at": created_at,
                "last_activity_at": maintenance_at,
                "updated_at": maintenance_at,
            }
        ],
        current_cursor_rows=[],
        alias_payloads=[],
        pollution_start=datetime(2026, 8, 24, 7, 45, tzinfo=UTC),
        pollution_end=datetime(2026, 8, 24, 8, 10, tzinfo=UTC),
        allow_created_at_state_fallback=True,
    )

    assert plan["operations"] == []
    assert plan["summary"]["skipped"] == 2
    assert {item["reason"] for item in plan["skipped"]} == {"alias_payload_missing"}


def test_cursor_created_at_identity_fallback_requires_unique_backup_identity():
    created_at = datetime(2026, 5, 31, 3, 40, tzinfo=UTC)
    maintenance_at = datetime(2026, 8, 24, 8, 8, tzinfo=UTC)
    backup_row = {
        "user_id": "u1",
        "position_seconds": 15.0,
        "duration_seconds": 142.0,
        "is_finished": False,
        "locator": {"sentence_index": 14},
        "created_at": created_at,
        "updated_at": datetime(2026, 6, 11, 10, 45, tzinfo=UTC),
    }

    plan = build_repair_plan(
        backup_progress_rows=[],
        backup_cursor_rows=[
            {**backup_row, "content_id": "epub:book:3"},
            {**backup_row, "content_id": "epub:book@u2:3"},
        ],
        current_progress_rows=[],
        current_cursor_rows=[
            {
                "user_id": "u1",
                "content_id": "epub:book@u8:3",
                "position_seconds": 15.0,
                "duration_seconds": 140.0,
                "is_finished": False,
                "created_at": created_at,
                "last_activity_at": maintenance_at,
                "updated_at": maintenance_at,
            }
        ],
        alias_payloads=[],
        pollution_start=datetime(2026, 8, 24, 7, 45, tzinfo=UTC),
        pollution_end=datetime(2026, 8, 24, 8, 10, tzinfo=UTC),
        allow_created_at_state_fallback=True,
    )

    assert plan["operations"] == []
    assert plan["summary"]["skipped"] == 2
    assert {item["reason"] for item in plan["skipped"]} == {"alias_payload_missing"}


def test_identity_fallback_rejects_a_target_also_reached_by_an_alias():
    created_at = datetime(2026, 5, 31, 3, 40, tzinfo=UTC)
    maintenance_at = datetime(2026, 8, 24, 8, 8, tzinfo=UTC)

    plan = build_repair_plan(
        backup_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u7:0",
                "anchor_index": 3,
                "is_completed": False,
                "updated_at": datetime(2026, 5, 7, 8, 30, tzinfo=UTC),
            },
            {
                "user_id": "u1",
                "source_id": "epub:book@u2:0",
                "anchor_index": 3,
                "is_completed": False,
                "created_at": created_at,
                "updated_at": datetime(2026, 5, 8, 8, 30, tzinfo=UTC),
            },
        ],
        backup_cursor_rows=[],
        current_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u8:0",
                "anchor_index": 3,
                "is_completed": False,
                "created_at": created_at,
                "last_activity_at": maintenance_at,
                "updated_at": maintenance_at,
            }
        ],
        current_cursor_rows=[],
        alias_payloads=[_aliases()],
        pollution_start=datetime(2026, 8, 24, 7, 45, tzinfo=UTC),
        pollution_end=datetime(2026, 8, 24, 8, 10, tzinfo=UTC),
        allow_created_at_state_fallback=True,
    )

    assert plan["operations"] == []
    assert plan["summary"]["skipped"] == 2
    assert {item["reason"] for item in plan["skipped"]} == {
        "ambiguous_created_at_state_identity"
    }


def test_build_repair_plan_accepts_log_confirmed_standalone_progress_marker():
    original_activity = datetime(2026, 5, 7, 8, 30, tzinfo=UTC)
    maintenance_at = datetime(2026, 8, 24, 8, 8, tzinfo=UTC)

    plan = build_repair_plan(
        backup_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u7:0",
                "anchor_index": 3,
                "is_completed": False,
                "updated_at": original_activity,
            }
        ],
        backup_cursor_rows=[],
        current_progress_rows=[
            {
                "user_id": "u1",
                "source_id": "epub:book@u8:0",
                "anchor_index": 3,
                "is_completed": False,
                "last_activity_at": maintenance_at,
                "updated_at": maintenance_at,
            }
        ],
        current_cursor_rows=[],
        alias_payloads=[_aliases()],
        pollution_start=datetime(2026, 8, 24, 7, 45, tzinfo=UTC),
        pollution_end=datetime(2026, 8, 24, 8, 10, tzinfo=UTC),
        pollution_markers=[maintenance_at],
    )

    assert plan["summary"] == {
        "content_progress": 1,
        "content_progress_cursors": 0,
        "skipped": 0,
    }
    assert plan["pollution_window"]["markers"] == [maintenance_at.isoformat()]


@pytest.mark.asyncio
async def test_apply_repair_plan_rolls_back_without_yes_and_commits_with_yes():
    maintenance_at = datetime(2026, 8, 24, 8, 8, tzinfo=UTC)
    original_activity = datetime(2026, 5, 7, 8, 30, tzinfo=UTC)
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as connection:
            await connection.execute(
                text(
                    """
                    CREATE TABLE content_progress (
                        user_id TEXT NOT NULL,
                        source_type TEXT NOT NULL,
                        source_id TEXT NOT NULL,
                        anchor_index INTEGER NOT NULL,
                        is_completed BOOLEAN NOT NULL,
                        last_activity_at TIMESTAMP NOT NULL,
                        updated_at TIMESTAMP NOT NULL
                    )
                    """
                )
            )
            await connection.execute(
                text(
                    """
                    INSERT INTO content_progress (
                        user_id, source_type, source_id, anchor_index,
                        is_completed, last_activity_at, updated_at
                    ) VALUES (
                        'u1', 'epub', 'epub:book@u8:0', 3,
                        false, :maintenance_at, :maintenance_at
                    )
                    """
                ),
                {"maintenance_at": maintenance_at},
            )

        plan = {
            "schema_version": 1,
            "operations": [
                {
                    "table": "content_progress",
                    "user_id": "u1",
                    "source_id": "epub:book@u8:0",
                    "expected_anchor_index": 3,
                    "expected_is_completed": False,
                    "expected_last_activity_at": maintenance_at.isoformat(),
                    "expected_updated_at": maintenance_at.isoformat(),
                    "desired_last_activity_at": original_activity.isoformat(),
                }
            ],
        }

        assert await apply_repair_plan(engine, plan, commit=False) == 1
        async with engine.connect() as connection:
            value = await connection.scalar(
                text("SELECT last_activity_at FROM content_progress")
            )
        assert _as_utc(value) == maintenance_at

        assert await apply_repair_plan(engine, plan, commit=True) == 1
        async with engine.connect() as connection:
            value = await connection.scalar(
                text("SELECT last_activity_at FROM content_progress")
            )
        assert _as_utc(value) == original_activity
    finally:
        await engine.dispose()


def _as_utc(value) -> datetime:
    parsed = (
        value if isinstance(value, datetime) else datetime.fromisoformat(str(value))
    )
    return (
        parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed.astimezone(UTC)
    )
