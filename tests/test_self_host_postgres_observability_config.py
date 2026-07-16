from pathlib import Path


def test_postgres_compose_enables_query_observability():
    compose = Path("deploy/self-host/compose.yml").read_text(encoding="utf-8")

    assert "shared_preload_libraries=pg_stat_statements" in compose
    assert "pg_stat_statements.track=all" in compose
    assert (
        "log_min_duration_statement=${POSTGRES_LOG_MIN_DURATION_STATEMENT:-500}"
        in compose
    )


def test_postgres_init_creates_pg_stat_statements_extension():
    init_sql = Path("deploy/self-host/postgres/init.sql").read_text(encoding="utf-8")

    assert "CREATE EXTENSION IF NOT EXISTS pg_stat_statements" in init_sql


def test_self_host_environment_exposes_mobile_transcription_staging_settings():
    environment = Path("deploy/self-host/.env.example").read_text(encoding="utf-8")

    assert "TRANSCRIPTION_STAGING_DIR=" in environment
    assert "TRANSCRIPTION_STAGING_PUBLIC_BASE_URL=" in environment
    assert "TRANSCRIPTION_STAGING_TTL_SECONDS=21600" in environment
    assert "TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES=536870912" in environment


def test_self_host_environment_exposes_realtime_caption_provider_settings():
    environment = Path("deploy/self-host/.env.example").read_text(encoding="utf-8")

    assert "REALTIME_CAPTION_PROVIDER=voxtral" in environment
    assert "REALTIME_CAPTION_ENABLED_PROVIDERS=voxtral" in environment


def test_nginx_allows_mobile_transcription_uploads():
    nginx_conf = Path("deploy/self-host/gateway/nginx.conf").read_text(encoding="utf-8")

    assert "client_max_body_size 600m;" in nginx_conf
    assert "client_body_timeout 300s;" in nginx_conf
    assert "client_body_timeout 10s;" not in nginx_conf
