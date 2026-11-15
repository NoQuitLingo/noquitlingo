"""Frozen additive instrumentation marker; no identity/content schema changes."""

import sqlalchemy as sa


def upgrade_llm_operations(connection) -> None:
    columns = {
        column["name"]
        for column in sa.inspect(connection).get_columns("operations_producers")
    }
    if "llm_version" not in columns:
        connection.exec_driver_sql(
            "ALTER TABLE operations_producers ADD COLUMN llm_version INTEGER NOT NULL DEFAULT 0"
        )


def downgrade_llm_operations(connection) -> None:
    columns = {
        column["name"]
        for column in sa.inspect(connection).get_columns("operations_producers")
    }
    if "llm_version" in columns:
        connection.exec_driver_sql(
            "ALTER TABLE operations_producers DROP COLUMN llm_version"
        )
