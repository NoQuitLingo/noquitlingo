from pathlib import Path

import yaml


SELF_HOST_ROOT = Path("deploy/self-host")
COMPOSE_PATH = SELF_HOST_ROOT / "compose.yml"
HTTPS_COMPOSE_PATH = SELF_HOST_ROOT / "compose.https.yml"


def _compose() -> dict:
    return yaml.safe_load(COMPOSE_PATH.read_text(encoding="utf-8"))


def test_self_host_compose_uses_prebuilt_versioned_images_only() -> None:
    compose = _compose()
    services = compose["services"]
    raw_compose = COMPOSE_PATH.read_text(encoding="utf-8")

    assert "build:" not in raw_compose
    assert services["app"]["image"] == (
        "${APP_IMAGE:-lumoralingo/app}:${RELEASE_VERSION}"
    )
    assert services["dictionary-service"]["image"] == services["app"]["image"]
    assert services["gateway"]["image"] == (
        "${GATEWAY_IMAGE:-lumoralingo/gateway}:${RELEASE_VERSION}"
    )
    assert services["postgres"]["image"] == (
        "${POSTGRES_IMAGE:?POSTGRES_IMAGE must be set in .env}"
    )
    assert services["backup-cron"]["image"] == services["postgres"]["image"]

    env_example = (SELF_HOST_ROOT / ".env.example").read_text(encoding="utf-8")
    postgres_env_line = next(
        line for line in env_example.splitlines() if line.startswith("POSTGRES_IMAGE=")
    )
    assert postgres_env_line == "POSTGRES_IMAGE=__POSTGRES_IMAGE__"
    assert "${RELEASE_VERSION}" not in services["postgres"]["image"]


def test_self_host_compose_uses_visible_persistent_directories() -> None:
    compose = _compose()
    services = compose["services"]
    raw_compose = COMPOSE_PATH.read_text(encoding="utf-8")

    assert "../resources" not in raw_compose
    assert "../dictionary-artifacts" not in raw_compose
    assert "${DATA_ROOT:-./data}/app:/var/lib/lumoralingo" in services["app"][
        "volumes"
    ]
    assert (
        "${DICTIONARY_ARTIFACTS_PATH:-./data/dictionary-artifacts}:"
        "/app/dictionary-artifacts:ro"
    ) in services["dictionary-service"]["volumes"]
    assert "${DATA_ROOT:-./data}/postgres:/var/lib/postgresql/data" in services[
        "postgres"
    ]["volumes"]
    assert "${CACHE_ROOT:-./cache}/podcast:/var/cache/nginx" in services[
        "gateway"
    ]["volumes"]
    assert "${BACKUP_ROOT:-./backups}:/backups" in services["backup-cron"][
        "volumes"
    ]


def test_self_host_https_overlay_terminates_tls_at_the_gateway() -> None:
    compose = _compose()
    https_compose = yaml.safe_load(HTTPS_COMPOSE_PATH.read_text(encoding="utf-8"))
    https_services = https_compose["services"]

    assert compose["services"]["app"]["environment"]["USE_HTTPS"] == (
        "${USE_HTTPS:-false}"
    )
    assert "--proxy-headers" in compose["services"]["app"]["command"]
    assert "--forwarded-allow-ips=*" in compose["services"]["app"]["command"]
    assert https_services["gateway"]["ports"] == ["${HTTPS_PORT:-443}:443"]
    assert "https://127.0.0.1/health" in https_services["gateway"]["healthcheck"][
        "test"
    ][1]
    assert https_services["gateway"]["environment"] == {
        "USE_HTTPS": "true",
        "HTTPS_PORT": "${HTTPS_PORT:-443}",
        "HTTPS_SERVER_NAME": "${HTTPS_SERVER_NAME:?HTTPS_SERVER_NAME must be set when USE_HTTPS=true}",
        "TLS_CERTIFICATE_FILE": "${TLS_CERTIFICATE_FILE:-fullchain.pem}",
        "TLS_PRIVATE_KEY_FILE": "${TLS_PRIVATE_KEY_FILE:-privkey.pem}",
    }
    assert (
        "${TLS_CERTS_PATH:-./data/tls}:/etc/lumoralingo/tls:ro"
        in https_services["gateway"]["volumes"]
    )

    compose_script = (SELF_HOST_ROOT / "scripts/compose.sh").read_text(
        encoding="utf-8"
    )
    health_script = (SELF_HOST_ROOT / "scripts/health-check.sh").read_text(
        encoding="utf-8"
    )
    assert "source .env" in compose_script
    assert "compose.https.yml" in compose_script
    assert "https_mode=${USE_HTTPS:-false}" in compose_script
    assert 'case "${https_mode,,}" in' in compose_script
    assert "USE_HTTPS must be true or false." in compose_script

    health_mode_branch = health_script.index('case "${https_mode,,}" in')
    assert health_mode_branch < health_script.index(
        "wget --no-check-certificate -qO- https://127.0.0.1/health"
    )
    assert health_mode_branch < health_script.index(
        "wget -qO- http://127.0.0.1/health"
    )
    assert "https_readiness=" not in health_script


def test_self_host_dictionary_is_optional_and_read_only() -> None:
    services = _compose()["services"]
    dictionary = services["dictionary-service"]

    assert dictionary["environment"]["DICTIONARY_SERVICE_PROFILE"] == "self-host"
    assert dictionary["environment"]["DICTIONARY_LOCAL_IMPORT_ENABLED"] == "false"
    assert dictionary["environment"]["DICTIONARY_BASE_DIR"] == (
        "/app/empty-dictionaries"
    )
    assert services["app"]["depends_on"]["dictionary-service"]["condition"] == (
        "service_started"
    )


def test_self_host_deploy_uses_preloaded_images_without_source_checkout() -> None:
    deploy_script = (SELF_HOST_ROOT / "scripts/deploy.sh").read_text(
        encoding="utf-8"
    )
    health_script = (SELF_HOST_ROOT / "scripts/health-check.sh").read_text(
        encoding="utf-8"
    )
    compose_script = (SELF_HOST_ROOT / "scripts/compose.sh").read_text(
        encoding="utf-8"
    )

    assert "docker load" in deploy_script
    assert "up -d --no-build" in deploy_script
    assert "docker build" not in deploy_script
    assert "git pull" not in deploy_script
    assert '[[ -f SHA256SUMS ]] || fail' in deploy_script
    assert "command -v sha256sum" in deploy_script
    assert 'fail "sha256sum is required' in deploy_script
    assert 'bash scripts/compose.sh "$@"' in deploy_script
    assert 'bash scripts/compose.sh "$@"' in health_script
    assert "compose.override.yml" in compose_script


def test_self_host_volume_override_uses_external_volumes() -> None:
    override = yaml.safe_load(
        (SELF_HOST_ROOT / "compose.override.yml.example").read_text(
            encoding="utf-8"
        )
    )

    assert set(override["volumes"]) == {
        "app-data",
        "app-logs",
        "resource-data",
        "dictionary-artifacts",
        "postgres-data",
        "podcast-cache",
        "tls-certificates",
        "database-backups",
    }
    assert all(volume["external"] is True for volume in override["volumes"].values())
    assert set(override["services"]["app"]["volumes"]) == {
        "app-data:/var/lib/lumoralingo",
        "app-logs:/app/logs",
        "resource-data:/app/resources:ro",
    }
    assert override["services"]["dictionary-service"]["volumes"] == [
        "dictionary-artifacts:/app/dictionary-artifacts:ro"
    ]
    assert override["services"]["gateway"]["volumes"] == [
        "podcast-cache:/var/cache/nginx",
        "tls-certificates:/etc/lumoralingo/tls:ro",
    ]


def test_self_host_gateway_bakes_http_https_and_podcast_cache_contracts() -> None:
    gateway_root = SELF_HOST_ROOT / "gateway"
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")
    nginx = (gateway_root / "nginx.conf").read_text(encoding="utf-8")
    entrypoint = (gateway_root / "entrypoint.sh").read_text(encoding="utf-8")
    locations = (gateway_root / "server-locations.conf").read_text(
        encoding="utf-8"
    )
    http_servers = (gateway_root / "servers-http.conf").read_text(
        encoding="utf-8"
    )
    https_servers = (gateway_root / "servers-https.conf.template").read_text(
        encoding="utf-8"
    )
    podcast = Path("deploy/nginx/conf.d/podcast-download.conf").read_text(
        encoding="utf-8"
    )

    assert "COPY deploy/self-host/gateway/nginx.conf" in dockerfile
    assert "COPY deploy/nginx/conf.d/podcast-download.conf" in dockerfile
    assert "server-locations.conf" in dockerfile
    assert "servers-http.conf" in dockerfile
    assert "servers-https.conf.template" in dockerfile
    assert "include /etc/nginx/runtime/servers.conf;" in nginx
    assert "listen 80 default_server" in http_servers
    assert "listen 443 ssl default_server" in https_servers
    assert "ssl_certificate __TLS_CERTIFICATE_PATH__;" in https_servers
    assert "ssl_certificate_key __TLS_PRIVATE_KEY_PATH__;" in https_servers
    assert (
        "return 308 https://__HTTPS_SERVER_NAME____HTTPS_REDIRECT_PORT_SUFFIX__$request_uri;"
        in https_servers
    )
    assert "location = /health" not in https_servers
    assert "Strict-Transport-Security" in https_servers
    assert "location = /health" in locations
    assert "proxy_pass http://app:8000/readyz;" in locations
    assert "proxy_set_header X-Forwarded-Proto $scheme;" in locations
    assert "TLS certificate is not readable" in entrypoint
    assert "nginx -t" in entrypoint
    assert "slice 1m;" in podcast
    assert "auth_request /_podcast_auth;" in podcast
    assert (
        'proxy_cache_key "$podcast_episode_id|$podcast_media_revision|$slice_range";'
        in podcast
    )
    assert 'add_header Cache-Control "private, no-store" always;' in podcast


def test_self_host_gateway_serves_baked_web_assets_without_app_proxy() -> None:
    gateway_root = SELF_HOST_ROOT / "gateway"
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")
    nginx = (gateway_root / "nginx.conf").read_text(encoding="utf-8")
    locations = (gateway_root / "server-locations.conf").read_text(
        encoding="utf-8"
    )

    assert dockerfile.count("FROM node:22-slim AS web-builder") == 1
    assert "AS app" in dockerfile
    assert "AS gateway" in dockerfile
    assert "pnpm turbo build --filter=@lumoralingo/web" in dockerfile
    assert (
        "COPY --from=web-builder /app/apps/web/dist /usr/share/nginx/html"
        in dockerfile
    )

    assert "root /usr/share/nginx/html;" in nginx
    assert "map $uri $static_cache_control" in nginx
    assert '"public, max-age=31536000, immutable"' in nginx
    assert '"no-cache"' in nginx

    assert "location ^~ /assets/" in locations
    assert "try_files $uri =404;" in locations
    assert "location / {\n    try_files $uri $uri/ /index.html;\n}" in locations
    assert "location / {\n    proxy_pass http://app:8000;" not in locations

    for backend_path in (
        "location /api/",
        "location /ws/",
        "location /dict-assets/",
        "docs(?:/.*)?",
        "openapi\\.json",
    ):
        assert backend_path in locations


def test_self_host_rollback_never_reverses_the_database_automatically() -> None:
    rollback_script = (SELF_HOST_ROOT / "scripts/rollback.sh").read_text(
        encoding="utf-8"
    )

    assert "alembic downgrade" not in rollback_script
    assert "pg_restore" not in rollback_script
    assert "DROP SCHEMA" not in rollback_script
