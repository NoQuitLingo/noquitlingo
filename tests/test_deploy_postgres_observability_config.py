from pathlib import Path


def test_postgres_compose_enables_query_observability():
    compose = Path("deploy/docker-compose.yml").read_text(encoding="utf-8")

    assert "shared_preload_libraries=pg_stat_statements" in compose
    assert "pg_stat_statements.track=all" in compose
    assert "log_min_duration_statement=${POSTGRES_LOG_MIN_DURATION_STATEMENT:-500}" in compose


def test_postgres_init_creates_pg_stat_statements_extension():
    init_sql = Path("deploy/postgres/init.sql").read_text(encoding="utf-8")

    assert "CREATE EXTENSION IF NOT EXISTS pg_stat_statements" in init_sql


def test_deploy_script_creates_pg_stat_statements_for_existing_databases():
    deploy_script = Path("deploy/scripts/deploy.sh").read_text(encoding="utf-8")

    assert "CREATE EXTENSION IF NOT EXISTS pg_stat_statements" in deploy_script
