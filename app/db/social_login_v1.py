"""Additive provider identities, short-lived sign-in handoffs, and erasure fences."""

import sqlalchemy as sa

from app.db.reading_target_review_v1 import (
    ACCOUNT_TABLES as PREVIOUS_ACCOUNT_TABLES,
    install_account_write_fences as install_previous_fences,
    sqlite_account_write_fence_statements as previous_sqlite_fences,
)

TABLES = ("social_login_attempts", "social_identities")
ACCOUNT_TABLES = PREVIOUS_ACCOUNT_TABLES | {"social_identities"}


def _sqlite_fences():
    return {
        f"account_guard_social_identities_{suffix}": (
            f"CREATE TRIGGER account_guard_social_identities_{suffix} "
            f"BEFORE {operation} ON social_identities WHEN EXISTS "
            "(SELECT 1 FROM users WHERE id = NEW.user_id AND deleted_at IS NOT NULL) "
            "BEGIN SELECT RAISE(ABORT, 'account permanently deleted'); END"
        )
        for operation, suffix in (("INSERT", "insert"), ("UPDATE OF user_id", "update"))
    }


def sqlite_account_write_fence_statements(table_names: set[str]) -> dict[str, str]:
    statements = previous_sqlite_fences(table_names)
    if {"users", "social_identities"} <= table_names:
        statements.update(_sqlite_fences())
    return statements


def install_account_write_fences(connection) -> None:
    install_previous_fences(connection)
    if sa.inspect(connection).has_table("social_identities"):
        _install_social_identity_fences(connection)


def _tables():
    metadata = sa.MetaData()
    sa.Table("users", metadata, sa.Column("id", sa.Integer, primary_key=True))
    attempts = sa.Table(
        TABLES[0],
        metadata,
        sa.Column("id", sa.String(43), primary_key=True),
        sa.Column("provider", sa.String(6), nullable=False),
        sa.Column("channel", sa.String(7), nullable=False),
        sa.Column("nonce", sa.String(43), nullable=False),
        sa.Column("challenge", sa.String(64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False, index=True),
        sa.Column("callback_code", sa.Text),
        sa.Column("callback_digest", sa.String(64)),
    )
    identities = sa.Table(
        TABLES[1],
        metadata,
        sa.Column("provider", sa.String(6), primary_key=True),
        sa.Column("subject", sa.String(255), primary_key=True),
        sa.Column(
            "user_id",
            sa.Integer,
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("revocation_tokens", sa.Text),
        sa.UniqueConstraint("user_id", "provider"),
    )
    return attempts, identities


def _install_social_identity_fences(connection):
    if connection.dialect.name == "postgresql":
        connection.execute(
            sa.text("DROP TRIGGER IF EXISTS account_write_guard ON social_identities")
        )
        connection.execute(
            sa.text(
                "CREATE TRIGGER account_write_guard BEFORE INSERT OR UPDATE OF user_id "
                "ON social_identities FOR EACH ROW EXECUTE FUNCTION lumora_account_write_guard('user_id')"
            )
        )
    else:
        for statement in _sqlite_fences().values():
            connection.execute(
                sa.text(
                    statement.replace(
                        "CREATE TRIGGER ", "CREATE TRIGGER IF NOT EXISTS ", 1
                    )
                )
            )


def upgrade_social_login_v1(connection):
    for table in _tables():
        table.create(connection, checkfirst=True)
    _install_social_identity_fences(connection)


def downgrade_social_login_v1(connection):
    if connection.scalar(sa.text("SELECT EXISTS (SELECT 1 FROM social_identities)")):
        raise RuntimeError(
            "Provider sign-in identities must be preserved before downgrade"
        )
    for table in reversed(_tables()):
        table.drop(connection)
