"""Rename practice feedback language to language-neutral feedback mode.

Revision ID: d4f8a1c2e703
Revises: a9c4e7f2b6d1
Create Date: 2026-09-02 12:00:00.000000
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "d4f8a1c2e703"
down_revision: Union[str, Sequence[str], None] = "a9c4e7f2b6d1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_FEEDBACK_MODES = {"en": "target", "zh": "explanation", "mixed": "bilingual"}


def _rows(connection, table, *conditions):
    """Bound memory even when historical sessions outnumber current settings."""
    last_id = 0
    while (
        rows := connection.execute(
            sa.select(table)
            .where(table.c.id > last_id, *conditions)
            .order_by(table.c.id)
            .limit(500)
        )
        .mappings()
        .all()
    ):
        yield from rows
        last_id = rows[-1]["id"]


def _backfill_explanation_locales(connection, metadata) -> None:
    settings = sa.Table("practice_settings", metadata, autoload_with=connection)
    preferences = sa.Table("user_preferences", metadata, autoload_with=connection)
    now = datetime.now(UTC)
    for setting in _rows(
        connection, settings, settings.c.feedback_language.in_(("zh", "mixed"))
    ):
        row = (
            connection.execute(
                sa.select(preferences).where(
                    preferences.c.user_id == setting["user_id"],
                    preferences.c.namespace == "default",
                )
            )
            .mappings()
            .first()
        )
        values = dict(row["preferences_json"] or {}) if row else {}
        if values.get("explanationLocale") is not None:
            continue  # Never replace an independently chosen support language.
        values["explanationLocale"] = "zh-CN"
        timestamps = dict(row["field_updated_at_json"] or {}) if row else {}
        timestamps["explanationLocale"] = now.isoformat()
        changes = {
            "preferences_json": values,
            "field_updated_at_json": timestamps,
            "revision": int(row["revision"] or 0) + 1 if row else 1,
            "updated_at": now,
        }
        if row:
            connection.execute(
                preferences.update()
                .where(preferences.c.id == row["id"])
                .values(**changes)
            )
        else:
            connection.execute(
                preferences.insert().values(
                    user_id=setting["user_id"],
                    namespace="default",
                    schema_version=1,
                    created_at=now,
                    **changes,
                )
            )


def _migrate_session_settings(connection, metadata, *, upgrading: bool) -> None:
    sessions = sa.Table("practice_sessions", metadata, autoload_with=connection)
    source_key = "feedback_language" if upgrading else "feedback_mode"
    target_key = "feedback_mode" if upgrading else "feedback_language"
    mapping = (
        _FEEDBACK_MODES if upgrading else {v: k for k, v in _FEEDBACK_MODES.items()}
    )
    for row in _rows(connection, sessions):
        snapshot = row["context_snapshot"]
        if not isinstance(snapshot, dict):
            continue
        settings = snapshot.get("settings")
        if not isinstance(settings, dict):
            continue
        legacy_value = settings.get(source_key)
        if not isinstance(legacy_value, str) or legacy_value not in mapping:
            continue
        updated_settings = dict(settings)
        updated_settings.pop(source_key)
        updated_settings.setdefault(target_key, mapping[legacy_value])
        updated = {**snapshot, "settings": updated_settings}
        if upgrading:
            policy = snapshot.get("language_policy")
            policy = dict(policy) if isinstance(policy, dict) else {}
            defaults = {
                "learning_language": "en",
                "explanation_locale": "en-US" if legacy_value == "en" else "zh-CN",
                "feedback_mode": updated_settings[target_key],
            }
            for key, value in defaults.items():
                if policy.get(key) is None:
                    policy[key] = value
            updated["language_policy"] = policy
        # Downgrade keeps the independent locale and frozen policy: deleting
        # them could erase a choice made after upgrade. Legacy readers ignore it.
        connection.execute(
            sessions.update()
            .where(sessions.c.id == row["id"])
            .values(context_snapshot=updated)
        )


def upgrade() -> None:
    connection = op.get_bind()
    metadata = sa.MetaData()
    _backfill_explanation_locales(connection, metadata)
    _migrate_session_settings(connection, metadata, upgrading=True)

    with op.batch_alter_table("practice_settings") as batch_op:
        batch_op.drop_constraint(
            "ck_practice_settings_feedback_language",
            type_="check",
        )
        batch_op.alter_column(
            "feedback_language",
            new_column_name="feedback_mode",
            existing_type=sa.Text(),
            existing_nullable=False,
        )

    op.execute(
        """
        UPDATE practice_settings
        SET feedback_mode = CASE feedback_mode
            WHEN 'en' THEN 'target'
            WHEN 'zh' THEN 'explanation'
            WHEN 'mixed' THEN 'bilingual'
            ELSE 'bilingual'
        END
        """
    )

    with op.batch_alter_table("practice_settings") as batch_op:
        batch_op.create_check_constraint(
            "ck_practice_settings_feedback_mode",
            "feedback_mode IN ('target', 'explanation', 'bilingual')",
        )


def downgrade() -> None:
    _migrate_session_settings(op.get_bind(), sa.MetaData(), upgrading=False)

    with op.batch_alter_table("practice_settings") as batch_op:
        batch_op.drop_constraint(
            "ck_practice_settings_feedback_mode",
            type_="check",
        )

    op.execute(
        """
        UPDATE practice_settings
        SET feedback_mode = CASE feedback_mode
            WHEN 'target' THEN 'en'
            WHEN 'explanation' THEN 'zh'
            WHEN 'bilingual' THEN 'mixed'
            ELSE 'mixed'
        END
        """
    )

    with op.batch_alter_table("practice_settings") as batch_op:
        batch_op.alter_column(
            "feedback_mode",
            new_column_name="feedback_language",
            existing_type=sa.Text(),
            existing_nullable=False,
        )
        batch_op.create_check_constraint(
            "ck_practice_settings_feedback_language",
            "feedback_language IN ('zh', 'en', 'mixed')",
        )
