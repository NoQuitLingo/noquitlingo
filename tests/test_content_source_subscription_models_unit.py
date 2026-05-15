from app.models.orm import (
    ContentIndexState,
    ContentSource,
    DownloadRecord,
    SourceItem,
    SourceItemUnit,
    UserSourceSubscription,
)


def test_subscription_model_table_names_and_constraints():
    assert ContentSource.__tablename__ == "content_sources"
    assert UserSourceSubscription.__tablename__ == "user_source_subscriptions"
    assert SourceItem.__tablename__ == "source_items"
    assert DownloadRecord.__tablename__ == "download_records"

    source_constraints = {c.name for c in ContentSource.__table__.constraints if c.name}
    user_constraints = {
        c.name for c in UserSourceSubscription.__table__.constraints if c.name
    }
    item_constraints = {c.name for c in SourceItem.__table__.constraints if c.name}
    download_constraints = {
        c.name for c in DownloadRecord.__table__.constraints if c.name
    }

    assert "uq_content_sources_source_id" in source_constraints
    assert "uq_user_source_subscriptions_user_source" in user_constraints
    assert "uq_source_items_scope_item" in item_constraints
    assert "uq_download_records_scope" in download_constraints


def test_download_record_has_expected_columns():
    columns = DownloadRecord.__table__.columns

    assert "storage_backend" in columns
    assert "local_path" in columns
    assert "status" in columns
    assert "progress_bytes" in columns
    assert "last_verified_at" in columns


def test_source_item_unit_model_table_and_constraints():
    assert SourceItemUnit.__tablename__ == "source_item_units"
    constraints = {c.name for c in SourceItemUnit.__table__.constraints if c.name}
    indexes = {i.name for i in SourceItemUnit.__table__.indexes}

    assert "uq_source_item_units_item_index" in constraints
    assert "idx_source_item_units_source_id" in indexes
    assert "idx_source_item_units_item_status" in indexes


def test_content_index_state_model_table_and_constraints():
    assert ContentIndexState.__tablename__ == "content_index_states"
    constraints = {c.name for c in ContentIndexState.__table__.constraints if c.name}

    assert "uq_content_index_states_scope" in constraints
