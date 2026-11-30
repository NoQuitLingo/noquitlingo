"""Extend the persisted evidence kinds without rewriting existing evidence."""

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa

_TABLE = "podcast_review_evidence"
_CONSTRAINT = "ck_podcast_review_evidence_kind"
_ORIGINAL_KINDS = (
    "'manual_clip', 'unclear', 'lookup', 'bookmark', 'replay', 'slow_playback'"
)
_NEW_KINDS = "'subtitle_reveal', 'repeated_replay', 'practice_loop'"


def _replace_check(connection, kinds: str) -> None:
    op = Operations(MigrationContext.configure(connection))
    with op.batch_alter_table(_TABLE) as batch:
        batch.drop_constraint(_CONSTRAINT, type_="check")
        batch.create_check_constraint(_CONSTRAINT, f"kind IN ({kinds})")


def upgrade_podcast_review_evidence_v2(connection) -> None:
    checks = sa.inspect(connection).get_check_constraints(_TABLE)
    if any(
        check["name"] == _CONSTRAINT
        and all(kind in check["sqltext"] for kind in _NEW_KINDS.split(", "))
        for check in checks
    ):
        return
    _replace_check(connection, f"{_ORIGINAL_KINDS}, {_NEW_KINDS}")


def downgrade_podcast_review_evidence_v2(connection) -> None:
    if connection.scalar(
        sa.text(f"SELECT 1 FROM {_TABLE} WHERE kind IN ({_NEW_KINDS}) LIMIT 1")
    ):
        raise RuntimeError("Cannot discard retained Podcast practice evidence")
    _replace_check(connection, _ORIGINAL_KINDS)
