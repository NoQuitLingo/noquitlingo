"""Frozen index for the canonical text episode identities in activity rows."""

_INDEX = "idx_podcast_episode_activity_identity"


def upgrade_podcast_activity_identity_v1(connection):
    dialect = connection.dialect.name
    if dialect not in {"postgresql", "sqlite"}:
        raise RuntimeError("Unsupported podcast activity index dialect")
    include = " INCLUDE (feed_id)" if dialect == "postgresql" else ""
    connection.exec_driver_sql(
        f"CREATE INDEX IF NOT EXISTS {_INDEX} "
        f"ON podcast_episodes ((CAST(id AS VARCHAR))){include}"
    )
    if dialect == "postgresql":
        # The new expression needs statistics before the planner can choose it.
        connection.exec_driver_sql("ANALYZE podcast_episodes")


def downgrade_podcast_activity_identity_v1(connection):
    connection.exec_driver_sql(f"DROP INDEX IF EXISTS {_INDEX}")
