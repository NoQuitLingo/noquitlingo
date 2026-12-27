from pathlib import Path

import yaml


def test_postgres_compose_enables_query_observability():
    compose = Path("deploy/self-host/compose.yml").read_text(encoding="utf-8")

    assert "shared_preload_libraries=pg_stat_statements" in compose
    assert "pg_stat_statements.track=all" in compose
    assert (
        "log_min_duration_statement=${POSTGRES_LOG_MIN_DURATION_STATEMENT:-500}"
        in compose
    )


def test_self_host_rotates_every_container_log_and_uses_structured_app_logs():
    compose = Path("deploy/self-host/compose.yml").read_text(encoding="utf-8")
    environment = Path("deploy/self-host/.env.example").read_text(encoding="utf-8")

    assert "driver: json-file" in compose
    assert 'max-size: "${CONTAINER_LOG_MAX_SIZE:-20m}"' in compose
    assert 'max-file: "${CONTAINER_LOG_MAX_FILES:-10}"' in compose
    services = yaml.safe_load(compose)
    assert all(
        service["logging"] == services["x-default-logging"]
        for service in services["services"].values()
    )
    assert "/app/logs" not in compose
    assert 'LOG_FORMAT: "${LOG_FORMAT:-json}"' in compose
    assert 'LOG_LEVEL: "${LOG_LEVEL:-INFO}"' in compose
    assert "RELEASE_VERSION: ${RELEASE_VERSION}" in compose
    assert "DEBUG=false" in environment
    assert "LOG_FORMAT=json" in environment
    assert "LOG_LEVEL=INFO" in environment
    assert "CONTAINER_LOG_MAX_SIZE=20m" in environment
    assert "CONTAINER_LOG_MAX_FILES=10" in environment


def test_noquitlingo_install_creates_pg_stat_statements_extension():
    cli = Path("deploy/self-host/noquitlingo").read_text(encoding="utf-8")

    assert "CREATE EXTENSION IF NOT EXISTS pg_stat_statements" in cli


def test_self_host_backup_pairs_database_with_podcast_clip_assets():
    compose = Path("deploy/self-host/compose.yml").read_text(encoding="utf-8")
    backup_script = Path("deploy/self-host/scripts/backup.sh").read_text(
        encoding="utf-8"
    )
    cli = Path("deploy/self-host/noquitlingo").read_text(encoding="utf-8")

    assert "app/content/review/podcast-clips:/podcast-clips:ro" in compose
    assert '"manifest_version": 2' in backup_script
    assert '"backup_format": "postgres-plus-podcast-clips-v1"' in backup_script
    assert 'tar -czf "$clip_temporary" -C "$clip_root" .' in backup_script
    assert "restore_podcast_clip_assets" in cli
    assert '"$data_root/app/content/review/podcast-clips"' in cli


def test_environment_templates_expose_managed_content_upload_limits():
    expected = {
        "CONTENT_UPLOADS_ENABLED=true",
        "CONTENT_UPLOAD_MAX_BYTES=268435456",
        "CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES=2147483648",
        "CONTENT_UPLOAD_SESSION_TTL_SECONDS=43200",
        "CONTENT_UPLOAD_MAX_ACTIVE_PER_USER=1",
        "CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL=2",
        "CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR=10",
        "CONTENT_UPLOAD_MIN_FREE_BYTES=2147483648",
        "CONTENT_UPLOAD_STALE_PART_SECONDS=86400",
        "AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES=720",
    }

    for path in (Path(".env.example"), Path("deploy/self-host/.env.example")):
        active_lines = {
            line.strip()
            for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip() and not line.lstrip().startswith("#")
        }
        assert expected <= active_lines


def test_self_host_environment_exposes_mobile_transcription_staging_settings():
    environment = Path("deploy/self-host/.env.example").read_text(encoding="utf-8")

    assert "TRANSCRIPTION_STAGING_DIR=" in environment
    assert "TRANSCRIPTION_STAGING_PUBLIC_BASE_URL=" in environment
    assert "TRANSCRIPTION_STAGING_TTL_SECONDS=21600" in environment
    assert "TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES=536870912" in environment


def test_environment_templates_keep_speech_recognition_opt_in():
    for path in (Path(".env.example"), Path("deploy/self-host/.env.example")):
        lines = path.read_text(encoding="utf-8").splitlines()
        assert not any(line.strip().startswith("ASR_") for line in lines)
        assert "# ASR_MAIN_PROVIDER=aliyun" in lines
        assert (
            "# ASR_MAIN_FEATURES=live_cc,podcast_alignment,dictation,clip,podcast_transcription"
            in lines
        )
        assert "TRANSCRIPTION_SERVICE_API_KEYS=''" in lines
        assert "REALTIME_CAPTION_USE_PROXY=true" in lines
        assert "REALTIME_CAPTION_MAX_SECONDS=60" in lines
        assert "REALTIME_CAPTION_CONTINUOUS_MAX_SECONDS=14400" in lines


def test_nginx_allows_mobile_transcription_uploads():
    nginx_conf = Path("deploy/self-host/gateway/nginx.conf").read_text(encoding="utf-8")

    assert "client_max_body_size 600m;" in nginx_conf
    assert "client_body_timeout 300s;" in nginx_conf
    assert "client_body_timeout 10s;" not in nginx_conf
