from sqlalchemy import CheckConstraint, UniqueConstraint

from app.models.orm import ContentActivityDaily, ContentProgress, ContentProgressCursor


def _unique_columns(model):
    table = model.__table__
    return {
        tuple(constraint.columns.keys())
        for constraint in table.constraints
        if isinstance(constraint, UniqueConstraint)
    }


def test_content_progress_has_unit_unique_constraint():
    assert (
        "user_id",
        "source_type",
        "source_id",
    ) in _unique_columns(ContentProgress)


def test_content_activity_daily_has_daily_mode_unique_constraint():
    assert (
        "user_id",
        "source_type",
        "source_id",
        "mode",
        "local_date",
    ) in _unique_columns(ContentActivityDaily)


def _check_names(model):
    return {
        constraint.name
        for constraint in model.__table__.constraints
        if isinstance(constraint, CheckConstraint)
    }


def test_content_progress_has_integrity_checks():
    assert "ck_content_progress_anchor_kind" in _check_names(ContentProgress)
    assert "ck_content_progress_anchor_index" in _check_names(ContentProgress)


def test_content_activity_daily_has_integrity_checks():
    assert "ck_content_activity_daily_mode" in _check_names(ContentActivityDaily)
    assert "ck_content_activity_daily_active_seconds" in _check_names(
        ContentActivityDaily
    )


def test_content_progress_cursor_timestamps_are_timezone_aware():
    assert ContentProgressCursor.__table__.c.created_at.type.timezone is True
    assert ContentProgressCursor.__table__.c.updated_at.type.timezone is True
