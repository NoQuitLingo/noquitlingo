"""Frozen account-erasure schema and write fences, shared by Alembic/Local-Only.

Owner strings intentionally include legacy and local identities. Only a matching
permanently deleted registered User is fenced; ordinary deactivation is reversible.
"""

import sqlalchemy as sa

# Reviewed V1 privacy inventory, frozen after release. New account-bearing tables
# need a new migration/write-fence revision and an updated runtime erasure inventory
# (covered by the inventory test), not a silent change to an already shipped V1.
ACCOUNT_TABLES = frozenset(
    """
vocab_learning_logs user_comprehension_profiles reading_sessions content_progress
content_activity_daily sentence_learning_records study_basket_states content_progress_cursors
user_action_events user_wordbooks practice_days practice_sessions practice_steps
practice_memories practice_settings context_learning_records user_library_collections
library_collection_generation_states library_collection_intents content_annotations
content_notes content_ocr_jobs content_ocr_results podcast_feed_subscriptions
podcast_episode_progress podcast_transcription_jobs podcast_favorite_episodes
podcast_playlists podcast_playback_contexts podcast_listening_sessions
podcast_review_evidence podcast_clip_plans podcast_review_clips podcast_review_items
podcast_review_sessions podcast_review_clip_assets audiobook_subscriptions
 audiobook_progress_mutations audiobook_transcription_jobs audiobook_transcript_selections
content_upload_claims content_upload_sessions library_entries content_review_items
content_review_signals content_review_sessions content_activity_receipts performance_snapshots
user_mastered_lexical_items reading_review_items sentence_review_items voice_sessions
desktop_local_mutations local_command_receipts user_preferences user_goals user_calibrations
""".split()
)


def sqlite_account_write_fence_statements(table_names: set[str]) -> dict[str, str]:
    """Canonical trusted trigger definitions, also used to validate recovery data."""
    if "users" not in table_names:
        return {}
    statements = {}
    for table in sorted(ACCOUNT_TABLES & table_names):
        owner = "owner_user_id" if table == "podcast_review_clip_assets" else "user_id"
        for event, suffix in (("INSERT", "insert"), (f'UPDATE OF "{owner}"', "update")):
            name = f"account_guard_{table}_{suffix}"
            statements[name] = (
                f'CREATE TRIGGER {name} BEFORE {event} ON "{table}" '
                f'WHEN EXISTS (SELECT 1 FROM users WHERE CAST(id AS TEXT) = NEW."{owner}" AND deleted_at IS NOT NULL) '
                "BEGIN SELECT RAISE(ABORT, 'account permanently deleted'); END"
            )
    statements["account_tombstone_guard"] = (
        "CREATE TRIGGER account_tombstone_guard\n"
        "BEFORE UPDATE ON users WHEN OLD.deleted_at IS NOT NULL AND (NEW.deleted_at IS NULL OR NEW.is_active != 0)\n"
        "BEGIN SELECT RAISE(ABORT, 'account permanently deleted'); END"
    )
    return statements


def install_account_write_fences(connection) -> None:
    inspector = sa.inspect(connection)
    names = set(inspector.get_table_names())
    if "users" not in names:
        return  # Partial content fixtures have no registered-account authority.
    pg = connection.dialect.name == "postgresql"
    sqlite_statements = sqlite_account_write_fence_statements(names) if not pg else {}
    if pg:
        connection.execute(
            sa.text("""
CREATE OR REPLACE FUNCTION lumora_account_write_guard() RETURNS trigger AS $$
DECLARE erased timestamp;
BEGIN
  SELECT deleted_at INTO erased FROM users
    WHERE id::text = to_jsonb(NEW)->>TG_ARGV[0] FOR SHARE;
  IF erased IS NOT NULL THEN
    RAISE EXCEPTION 'account permanently deleted' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql
""")
        )
    for name in sorted(ACCOUNT_TABLES & names):
        columns = {c["name"] for c in inspector.get_columns(name)}
        owner = "owner_user_id" if name == "podcast_review_clip_assets" else "user_id"
        if owner not in columns:
            raise RuntimeError(f"Account ownership schema mismatch: {name}")
        if pg:
            connection.execute(
                sa.text(f'DROP TRIGGER IF EXISTS account_write_guard ON "{name}"')
            )
            connection.execute(
                sa.text(
                    f'CREATE TRIGGER account_write_guard BEFORE INSERT OR UPDATE OF "{owner}" '
                    f"ON \"{name}\" FOR EACH ROW EXECUTE FUNCTION lumora_account_write_guard('{owner}')"
                )
            )
        else:
            for suffix in ("insert", "update"):
                statement = sqlite_statements[f"account_guard_{name}_{suffix}"]
                connection.execute(
                    sa.text(
                        statement.replace(
                            "CREATE TRIGGER ", "CREATE TRIGGER IF NOT EXISTS ", 1
                        )
                    )
                )
    # A CLI/reactivation must never turn a deletion marker back into an account.
    if pg:
        connection.execute(
            sa.text("""
CREATE OR REPLACE FUNCTION lumora_account_tombstone_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.deleted_at IS NOT NULL AND (NEW.deleted_at IS NULL OR NEW.is_active) THEN
    RAISE EXCEPTION 'account permanently deleted' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql
""")
        )
        connection.execute(
            sa.text("DROP TRIGGER IF EXISTS account_tombstone_guard ON users")
        )
        connection.execute(
            sa.text(
                "CREATE TRIGGER account_tombstone_guard BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION lumora_account_tombstone_guard()"
            )
        )
    else:
        connection.execute(
            sa.text(
                sqlite_statements["account_tombstone_guard"].replace(
                    "CREATE TRIGGER ", "CREATE TRIGGER IF NOT EXISTS ", 1
                )
            )
        )


def upgrade_account_deletion_v1(connection) -> None:
    metadata = sa.MetaData()
    sa.Table(
        "account_deletions",
        metadata,
        sa.Column("request_id", sa.String(36), primary_key=True),
        sa.Column("subject", sa.Integer(), nullable=False, unique=True),
        sa.Column("state", sa.String(20), nullable=False),
        sa.Column("private_paths", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    ).create(connection, checkfirst=True)
    install_account_write_fences(connection)


def downgrade_account_deletion_v1(connection) -> None:
    names = set(sa.inspect(connection).get_table_names())
    for name in sorted(ACCOUNT_TABLES & names):
        if connection.dialect.name == "postgresql":
            connection.execute(
                sa.text(f'DROP TRIGGER IF EXISTS account_write_guard ON "{name}"')
            )
        else:
            for suffix in ("insert", "update"):
                connection.execute(
                    sa.text(f"DROP TRIGGER IF EXISTS account_guard_{name}_{suffix}")
                )
    connection.execute(
        sa.text(
            "DROP TRIGGER IF EXISTS account_tombstone_guard"
            + (" ON users" if connection.dialect.name == "postgresql" else "")
        )
    )
    if connection.dialect.name == "postgresql":
        connection.execute(
            sa.text("DROP FUNCTION IF EXISTS lumora_account_write_guard()")
        )
        connection.execute(
            sa.text("DROP FUNCTION IF EXISTS lumora_account_tombstone_guard()")
        )
    connection.execute(sa.text("DROP TABLE account_deletions"))
