"""Preserve browser sessions on installations that issued callback grants."""

from alembic import op
import sqlalchemy as sa

from app.db.extension_auth_v1 import extension_tables

revision = "e8412d9af5c7"
down_revision = "d683a42c901f"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # f1a7c8e90b24 shipped with two different table layouts. New installs
    # already use pairing. Only the callback layout needs a conversion.
    db = op.get_bind()
    schema = sa.inspect(db)
    columns = {col["name"] for col in schema.get_columns("extension_sessions")}
    if "extension_id" in columns and schema.has_table("extension_pairing_requests"):
        return
    if (
        db.dialect.name != "postgresql"
        or "redirect_uri" not in columns
        or not schema.has_table("extension_authorization_codes")
    ):
        raise RuntimeError("Unrecognized extension authorization schema")

    op.execute(
        "LOCK TABLE extension_sessions, extension_authorization_codes IN ACCESS EXCLUSIVE MODE"
    )
    if db.scalar(
        sa.text("""
            SELECT 1 FROM extension_authorization_codes
            WHERE consumed_at IS NULL AND expires_at > CURRENT_TIMESTAMP LIMIT 1
        """)
    ):
        raise RuntimeError("Wait for pending extension authorizations to expire")

    # Preserve the exact client, subject, session, expiry and refresh proof.
    # Parse only the browser-issued callback format accepted by the issuer.
    op.add_column("extension_sessions", sa.Column("extension_id", sa.String(32)))
    op.execute("""
        UPDATE extension_sessions SET extension_id = substring(
            redirect_uri FROM '^https://([a-p]{32})[.]chromiumapp[.]org/[A-Za-z0-9/_-]*$'
        )
    """)
    op.alter_column("extension_sessions", "extension_id", nullable=False)
    op.alter_column("extension_sessions", "redirect_uri", nullable=True)

    pairings, _ = extension_tables()
    pairings.create(db)
    op.execute("""
        CREATE TRIGGER account_write_guard BEFORE INSERT OR UPDATE OF user_id
        ON extension_pairing_requests FOR EACH ROW
        EXECUTE FUNCTION lumora_account_write_guard('user_id')
    """)


def downgrade() -> None:
    db = op.get_bind()
    if not sa.inspect(db).has_table("extension_authorization_codes"):
        return  # The previous revision already had pairing on this installation.
    if db.scalar(
        sa.text("SELECT 1 FROM extension_pairing_requests LIMIT 1")
    ) or db.scalar(
        sa.text("SELECT 1 FROM extension_sessions WHERE redirect_uri IS NULL LIMIT 1")
    ):
        raise RuntimeError("New extension pairings require coordinated recovery")
    op.drop_table("extension_pairing_requests")
    op.alter_column("extension_sessions", "redirect_uri", nullable=False)
    op.drop_column("extension_sessions", "extension_id")
