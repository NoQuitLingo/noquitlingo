"""Empty-state rollback mechanics; not proof of absent client-held commands."""

import pytest
import sqlalchemy as sa

from app.db.local_commands_v1 import receipt_table
from app.db.wordbook_lifetime_v1 import (
    downgrade_wordbook_lifetime_v1,
    upgrade_wordbook_lifetime_v1,
)


@pytest.fixture
def migration_connection():
    engine = sa.create_engine("sqlite://")
    try:
        with engine.begin() as connection:
            connection.exec_driver_sql(
                "CREATE TABLE user_wordbooks (id INTEGER PRIMARY KEY, name TEXT NOT NULL)"
            )
            receipt_table().create(connection)
            yield connection
    finally:
        engine.dispose()


def _add_receipt(connection, domain):
    connection.execute(
        sa.text(
            "INSERT INTO local_command_receipts "
            "(user_id, operation_id, domain, payload_hash, result, created_at) "
            "VALUES ('owner', 'operation', :domain, :hash, '{}', '2026-01-01 00:00:00')"
        ),
        {"domain": domain, "hash": "a" * 64},
    )


@pytest.mark.parametrize("receipt_domain", [None, "preferences"])
def test_empty_wordbook_schema_can_upgrade_downgrade_and_upgrade(
    migration_connection, receipt_domain
):
    connection = migration_connection
    if receipt_domain is not None:
        _add_receipt(connection, receipt_domain)

    upgrade_wordbook_lifetime_v1(connection)
    downgrade_wordbook_lifetime_v1(connection)

    inspector = sa.inspect(connection)
    assert {c["name"] for c in inspector.get_columns("user_wordbooks")} == {
        "id",
        "name",
    }
    assert inspector.get_indexes("user_wordbooks") == []
    assert connection.execute(sa.text("SELECT * FROM user_wordbooks")).all() == []
    assert connection.execute(
        sa.text("SELECT domain FROM local_command_receipts")
    ).all() == ([] if receipt_domain is None else [("preferences",)])

    upgrade_wordbook_lifetime_v1(connection)
    inspector = sa.inspect(connection)
    lifetime = next(
        c for c in inspector.get_columns("user_wordbooks") if c["name"] == "lifetime_id"
    )
    assert not lifetime["nullable"]
    assert any(
        index["name"] == "uq_user_wordbooks_lifetime" and index["unique"]
        for index in inspector.get_indexes("user_wordbooks")
    )


@pytest.mark.parametrize("retained_state", ["wordbook", "deleted_wordbook_receipt"])
def test_downgrade_refuses_retained_wordbook_state_before_ddl(
    migration_connection, retained_state
):
    connection = migration_connection
    upgrade_wordbook_lifetime_v1(connection)
    lifetime = "00000000-0000-4000-8000-000000000001"
    if retained_state == "wordbook":
        connection.execute(
            sa.text(
                "INSERT INTO user_wordbooks (id, name, lifetime_id) "
                "VALUES (7, 'Retained', :lifetime)"
            ),
            {"lifetime": lifetime},
        )
    else:
        # Deleting the last Wordbook does not retire its exact command receipt.
        _add_receipt(connection, "wordbooks")

    with pytest.raises(RuntimeError, match="Restore a coordinated backup"):
        downgrade_wordbook_lifetime_v1(connection)

    assert connection.execute(
        sa.text("SELECT id, name, lifetime_id FROM user_wordbooks")
    ).all() == ([(7, "Retained", lifetime)] if retained_state == "wordbook" else [])
    assert connection.execute(
        sa.text("SELECT domain FROM local_command_receipts")
    ).all() == ([] if retained_state == "wordbook" else [("wordbooks",)])
    assert any(
        index["name"] == "uq_user_wordbooks_lifetime" and index["unique"]
        for index in sa.inspect(connection).get_indexes("user_wordbooks")
    )
