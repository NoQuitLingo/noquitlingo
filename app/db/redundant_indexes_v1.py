"""Frozen removal of automatically named indexes with retained equivalents."""

# name, table, key, unique: the explicitly named idx_ indexes remain unchanged.
_REDUNDANT_INDEXES = (
    ("ix_aui_inputs_session_id", "aui_inputs", "session_id", False),
    (
        "ix_context_explanation_cache_cache_key",
        "context_explanation_cache",
        "cache_key",
        True,
    ),
    ("ix_context_resources_word", "context_resources", "word", False),
    ("ix_podcast_episodes_guid", "podcast_episodes", "guid", False),
    (
        "ix_sentence_collocation_cache_sentence_hash",
        "sentence_collocation_cache",
        "sentence_hash",
        True,
    ),
    ("ix_users_email", "users", "email", True),
)


def upgrade_redundant_indexes_v1(connection):
    if connection.dialect.name not in {"postgresql", "sqlite"}:
        raise RuntimeError("Unsupported redundant index dialect")
    for name, _table, _key, _unique in _REDUNDANT_INDEXES:
        connection.exec_driver_sql(f"DROP INDEX IF EXISTS {name}")


def downgrade_redundant_indexes_v1(connection):
    for name, table, key, unique in _REDUNDANT_INDEXES:
        connection.exec_driver_sql(
            f"CREATE {'UNIQUE ' if unique else ''}INDEX IF NOT EXISTS {name} "
            f"ON {table} ({key})"
        )
