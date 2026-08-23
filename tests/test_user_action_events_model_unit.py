from app.models.orm import UserActionEvent


def test_user_action_event_table_shape_and_constraints():
    assert UserActionEvent.__tablename__ == "user_action_events"

    columns = UserActionEvent.__table__.columns
    for name in (
        "user_id",
        "event_name",
        "module",
        "action",
        "source",
        "source_id",
        "occurred_at",
        "dedupe_key",
        "attributes",
    ):
        assert name in columns

    constraints = {c.name for c in UserActionEvent.__table__.constraints if c.name}
    assert "uq_user_action_events_user_dedupe" in constraints


def test_user_action_event_indexes_exist():
    indexes = {idx.name for idx in UserActionEvent.__table__.indexes}
    assert "idx_user_action_events_user_time" in indexes
    assert "idx_user_action_events_user_module_time" in indexes
    assert "idx_user_action_events_name_time" in indexes
    assert "idx_user_action_events_content_time" in indexes
