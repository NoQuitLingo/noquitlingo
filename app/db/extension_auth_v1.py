"""Frozen additive extension sessions and owner-write fences (Alembic/SQLite)."""

import sqlalchemy as sa

from app.db.account_deletion_v1 import (
    ACCOUNT_TABLES as V1_ACCOUNT_TABLES,
    install_account_write_fences as install_v1_fences,
    sqlite_account_write_fence_statements as v1_sqlite_fences,
)

EXTENSION_ACCOUNT_TABLES = frozenset(
    {"extension_authorization_codes", "extension_sessions"}
)
ACCOUNT_TABLES = V1_ACCOUNT_TABLES | EXTENSION_ACCOUNT_TABLES


def sqlite_account_write_fence_statements(table_names: set[str]) -> dict[str, str]:
    statements = v1_sqlite_fences(table_names)
    if "users" not in table_names:
        return statements
    for table in sorted(EXTENSION_ACCOUNT_TABLES & table_names):
        for event, suffix in (("INSERT", "insert"), ('UPDATE OF "user_id"', "update")):
            name = f"account_guard_{table}_{suffix}"
            statements[name] = (
                f'CREATE TRIGGER {name} BEFORE {event} ON "{table}" '
                'WHEN EXISTS (SELECT 1 FROM users WHERE CAST(id AS TEXT) = NEW."user_id" AND deleted_at IS NOT NULL) '
                "BEGIN SELECT RAISE(ABORT, 'account permanently deleted'); END"
            )
    return statements


def install_account_write_fences(connection) -> None:
    install_v1_fences(connection)
    names = set(sa.inspect(connection).get_table_names())
    if "users" not in names:
        return
    statements = sqlite_account_write_fence_statements(names)
    for table in sorted(EXTENSION_ACCOUNT_TABLES & names):
        if connection.dialect.name == "postgresql":
            connection.execute(
                sa.text(f'DROP TRIGGER IF EXISTS account_write_guard ON "{table}"')
            )
            connection.execute(
                sa.text(
                    f'CREATE TRIGGER account_write_guard BEFORE INSERT OR UPDATE OF "user_id" ON "{table}" '
                    "FOR EACH ROW EXECUTE FUNCTION lumora_account_write_guard('user_id')"
                )
            )
        else:
            for suffix in ("insert", "update"):
                connection.execute(
                    sa.text(
                        statements[f"account_guard_{table}_{suffix}"].replace(
                            "CREATE TRIGGER ", "CREATE TRIGGER IF NOT EXISTS ", 1
                        )
                    )
                )


def extension_tables():
    metadata = sa.MetaData()
    sa.Table("users", metadata, sa.Column("id", sa.Integer, primary_key=True))
    codes = sa.Table(
        "extension_authorization_codes",
        metadata,
        sa.Column("digest", sa.String(64), primary_key=True),
        sa.Column("request_id", sa.String(32), nullable=False, unique=True),
        sa.Column(
            "user_id", sa.Integer, sa.ForeignKey("users.id"), nullable=False, index=True
        ),
        sa.Column("token_version", sa.Integer, nullable=False),
        sa.Column("client_id", sa.String(80), nullable=False),
        sa.Column("redirect_uri", sa.String(512), nullable=False),
        sa.Column("code_challenge", sa.String(43), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False, index=True),
        sa.Column("consumed_at", sa.DateTime(timezone=True)),
    )
    sessions = sa.Table(
        "extension_sessions",
        metadata,
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column(
            "user_id", sa.Integer, sa.ForeignKey("users.id"), nullable=False, index=True
        ),
        sa.Column("token_version", sa.Integer, nullable=False),
        sa.Column("client_id", sa.String(80), nullable=False),
        sa.Column("redirect_uri", sa.String(512), nullable=False),
        sa.Column("refresh_digest", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False, index=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
    )
    return codes, sessions


def upgrade_extension_auth_v1(connection) -> None:
    for table in extension_tables():
        table.create(connection, checkfirst=True)
    install_account_write_fences(connection)


def downgrade_extension_auth_v1(connection) -> None:
    # Dropping persisted credentials would silently sign clients out.
    for table in EXTENSION_ACCOUNT_TABLES:
        if connection.scalar(sa.text(f'SELECT COUNT(*) FROM "{table}"')):
            raise RuntimeError(
                "Extension authorization records require coordinated recovery before downgrade"
            )
    for table in reversed(extension_tables()):
        table.drop(connection)
