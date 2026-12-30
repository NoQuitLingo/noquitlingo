import re
from pathlib import Path

import yaml


SELF_HOST_ROOT = Path("deploy/self-host")
COMPOSE_PATH = SELF_HOST_ROOT / "compose.yml"
HTTPS_COMPOSE_PATH = SELF_HOST_ROOT / "compose.https.yml"


def _compose() -> dict:
    return yaml.safe_load(COMPOSE_PATH.read_text(encoding="utf-8"))


def _raw_env_value(path: Path, key: str) -> str:
    prefix = f"{key}="
    matches = [
        line[len(prefix) :]
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.startswith(prefix)
    ]
    assert len(matches) == 1
    return matches[0]


def test_environment_templates_quote_compose_sensitive_values() -> None:
    self_host_env = SELF_HOST_ROOT / ".env.example"
    root_env = Path(".env.example")

    for path in (self_host_env, root_env):
        assert _raw_env_value(path, "PODCAST_INDEX_API_KEY") == "''"
        assert _raw_env_value(path, "PODCAST_INDEX_API_SECRET") == "''"

    for key in ("DB_PASSWORD", "SECRET_KEY"):
        value = _raw_env_value(self_host_env, key)
        assert len(value) >= 2 and value[0] == value[-1] == "'"
    assert _raw_env_value(self_host_env, "CORS_ALLOWED_ORIGINS") == "'[]'"
    assert _raw_env_value(self_host_env, "WS_ALLOWED_ORIGINS") == "'[]'"


def test_self_host_template_keeps_ai_services_opt_in() -> None:
    template = SELF_HOST_ROOT / ".env.example"
    for endpoint in ("LLM_PRIMARY", "LLM_FALLBACK"):
        assert _raw_env_value(template, f"{endpoint}_BASE_URL") == ""
        assert _raw_env_value(template, f"{endpoint}_API_KEY") == "''"
        assert _raw_env_value(template, f"{endpoint}_MODEL") == ""
    assert _raw_env_value(template, "OPENAI_API_KEY") == "''"
    assert _raw_env_value(template, "GEMINI_API_KEY") == "''"
    assert _raw_env_value(template, "LIVE_ASSISTANT_ENABLED_MODELS") == ""
    assert (
        "# ASR_MAIN_WORKSPACE_HOST=example-workspace.region.maas.aliyuncs.com"
        in template.read_text(encoding="utf-8").splitlines()
    )


def test_self_host_compose_uses_prebuilt_versioned_images_only() -> None:
    compose = _compose()
    services = compose["services"]
    raw_compose = COMPOSE_PATH.read_text(encoding="utf-8")

    assert "build:" not in raw_compose
    assert services["app"]["image"] == (
        "${APP_IMAGE_REF:?APP_IMAGE_REF must come from the Release}"
    )
    assert services["dictionary-service"]["image"] == services["app"]["image"]
    assert services["gateway"]["image"] == (
        "${GATEWAY_IMAGE_REF:?GATEWAY_IMAGE_REF must come from the Release}"
    )
    assert services["postgres"]["image"] == (
        "${POSTGRES_IMAGE:?POSTGRES_IMAGE must come from runtime.env}"
    )
    assert services["backup-cron"]["image"] == services["postgres"]["image"]

    env_example = (SELF_HOST_ROOT / ".env.example").read_text(encoding="utf-8")
    assert "RELEASE_VERSION=" not in env_example
    assert "APP_IMAGE=" not in env_example
    assert "GATEWAY_IMAGE=" not in env_example
    assert "POSTGRES_IMAGE=" not in env_example


def test_self_host_compose_uses_visible_persistent_directories() -> None:
    compose = _compose()
    services = compose["services"]
    raw_compose = COMPOSE_PATH.read_text(encoding="utf-8")

    assert "../resources" not in raw_compose
    assert "../dictionary-artifacts" not in raw_compose
    assert (
        "${DATA_ROOT:?DATA_ROOT must be configured}/app:/var/lib/lumoralingo"
        in services["app"]["volumes"]
    )
    assert (
        "${DICTIONARY_ARTIFACTS_PATH:?DICTIONARY_ARTIFACTS_PATH must be configured}:"
        "/app/dictionary-artifacts:ro"
    ) in services["dictionary-service"]["volumes"]
    assert (
        "${DATA_ROOT:?DATA_ROOT must be configured}/postgres:/var/lib/postgresql/data"
        in services["postgres"]["volumes"]
    )
    assert (
        "${CACHE_ROOT:?CACHE_ROOT must be configured}/podcast:/var/cache/nginx"
        in services["gateway"]["volumes"]
    )
    assert (
        "${DATA_ROOT:?DATA_ROOT must be configured}/acme:/var/www/acme:ro"
        in services["gateway"]["volumes"]
    )
    assert (
        "${BACKUP_ROOT:?BACKUP_ROOT must be configured}:/backups"
        in services["backup-cron"]["volumes"]
    )
    assert any(
        "lumoralingo-maintenance" in mount for mount in services["gateway"]["volumes"]
    )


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
    assert https_services["gateway"]["healthcheck"]["test"] == [
        "CMD-SHELL",
        "nginx -t",
    ]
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

    cli = (SELF_HOST_ROOT / "noquitlingo").read_text(encoding="utf-8")
    assert "source shared/.env" not in cli
    assert "compose.https.yml" in cli
    assert "USE_HTTPS must be true or false." in cli
    assert "wget --no-check-certificate" in cli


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


def test_self_host_cli_uses_manifest_with_optional_local_image_archive() -> None:
    cli = (SELF_HOST_ROOT / "noquitlingo").read_text(encoding="utf-8")

    assert "docker load" in cli
    assert "--image-archive" in cli
    assert "up -d --no-build" in cli
    assert "docker build" not in cli
    assert "git pull" not in cli
    assert "SHA256SUMS" not in cli
    assert "RESOLVED_BUNDLE" not in cli
    assert "release-manifest.json" in cli
    assert "release-bootstrap.env" in cli
    assert "compose.override.yml" in cli
    assert "source shared/.env" not in cli
    assert 'chmod 0755 "$MAINTENANCE_ROOT"' in cli
    assert 'chmod 0644 "$MAINTENANCE_ROOT/enabled"' in cli


def test_postgres_initialization_does_not_bind_release_files() -> None:
    compose = COMPOSE_PATH.read_text(encoding="utf-8")
    cli = (SELF_HOST_ROOT / "noquitlingo").read_text(encoding="utf-8")

    assert "./postgres/init.sql" not in compose
    assert "CREATE EXTENSION IF NOT EXISTS pg_stat_statements" in cli


def test_self_host_volume_override_uses_external_volumes() -> None:
    override = yaml.safe_load(
        (SELF_HOST_ROOT / "compose.override.yml.example").read_text(encoding="utf-8")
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
    for name, volume in override["volumes"].items():
        variable = name.upper().replace("-", "_") + "_VOLUME"
        assert volume["external"] is True
        assert volume["name"] == f"${{{variable}:-noquitlingo-{name}}}"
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
    locations = (gateway_root / "server-locations.conf").read_text(encoding="utf-8")
    http_servers = (gateway_root / "servers-http.conf").read_text(encoding="utf-8")
    https_servers = (gateway_root / "servers-https.conf.template").read_text(
        encoding="utf-8"
    )
    podcast = (gateway_root / "podcast-download.conf").read_text(encoding="utf-8")

    assert "COPY deploy/self-host/gateway/nginx.conf" in dockerfile
    assert "COPY deploy/self-host/gateway/podcast-download.conf" in dockerfile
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
    assert "proxy_pass http://lumora_backend/readyz;" in locations
    assert "location ^~ /_deployment/" in locations
    assert "include /etc/nginx/runtime/upstream.conf;" in nginx
    assert "resolver 127.0.0.11" in entrypoint
    assert "server app:8000 resolve;" in entrypoint
    assert "proxy_next_upstream off;" in nginx
    assert "http://app:8000" not in locations + podcast
    assert "proxy_set_header X-Forwarded-Proto $scheme;" in locations
    assert "^/api/(speech-synthesis|sentence-study/" in locations
    assert "voice-lab/tts" not in locations
    assert "^/api/(tts|" not in locations
    assert "context/[^/]+/audio" not in locations
    ws_location = next(
        block
        for block in locations.split("location ~ ")
        if block.startswith("^/api/") and "limit_req zone=req_ws " in block
    )
    ws_pattern = ws_location.split()[0]
    assert re.match(ws_pattern, "/api/voice/captions/ws")
    assert re.match(ws_pattern, "/api/assistant/v2/ws")
    assert not re.match(ws_pattern, "/api/assistant/v2/query")
    assert "proxy_set_header Upgrade $http_upgrade;" in ws_location
    assert "realtime-captions/ws" not in locations
    assert "TLS certificate is not readable" in entrypoint
    assert "nginx -t" in entrypoint
    assert "slice 1m;" in podcast
    assert "auth_request /_podcast_auth;" in podcast
    assert (
        'proxy_cache_key "identity-v1|$podcast_episode_id|$podcast_media_revision|$slice_range";'
        in podcast
    )
    assert 'add_header Cache-Control "private, no-store" always;' in podcast


def test_dictionary_service_receives_only_dictionary_runtime_settings() -> None:
    compose = _compose()
    dictionary = compose["services"]["dictionary-service"]

    assert "env_file" not in dictionary
    assert set(dictionary["environment"]) == {
        "DICTIONARY_SERVICE_PROFILE",
        "DICTIONARY_LOCAL_IMPORT_ENABLED",
        "DICTIONARY_BASE_DIR",
        "DICTIONARY_ARTIFACTS_DIR",
        "DICTIONARY_SERVICE_API_KEY",
        "DICTIONARY_QUERY_TIMEOUT_SECONDS",
        "DICTIONARY_CACHE_MAX_SIZE",
        "PYTHONDONTWRITEBYTECODE",
    }


def test_gateway_serves_acme_challenges_without_stopping_runtime() -> None:
    gateway_root = SELF_HOST_ROOT / "gateway"
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")
    locations = (gateway_root / "server-locations.conf").read_text(encoding="utf-8")
    https_servers = (gateway_root / "servers-https.conf.template").read_text(
        encoding="utf-8"
    )
    acme = (gateway_root / "acme-challenge.conf").read_text(encoding="utf-8")
    cli = (SELF_HOST_ROOT / "noquitlingo").read_text(encoding="utf-8")

    assert "COPY deploy/self-host/gateway/acme-challenge.conf" in dockerfile
    assert "include /etc/nginx/includes/acme-challenge.conf;" in locations
    assert "include /etc/nginx/includes/acme-challenge.conf;" in https_servers
    assert "location ^~ /.well-known/acme-challenge/" in acme
    assert "reload-tls" in cli


def test_public_bot_check_is_frameable_without_relaxing_other_pages() -> None:
    gateway_root = SELF_HOST_ROOT / "gateway"
    locations = (gateway_root / "server-locations.conf").read_text(encoding="utf-8")
    nginx = (gateway_root / "nginx.conf").read_text(encoding="utf-8")
    challenge = locations.split("location = /auth/bot-check {", 1)[1].split("}", 1)[0]
    assert "try_files /index.html =404;" in challenge
    assert 'add_header Cache-Control "no-store" always;' in challenge
    assert 'add_header Referrer-Policy "no-referrer" always;' in challenge
    assert "X-Frame-Options" not in challenge
    assert "add_header Strict-Transport-Security $challenge_hsts always;" in challenge
    assert "map $https $challenge_hsts" in nginx
    assert 'on "max-age=31536000";' in nginx
    assert 'add_header X-Frame-Options "SAMEORIGIN" always;' in locations


def test_self_host_gateway_serves_baked_web_assets_without_app_proxy() -> None:
    gateway_root = SELF_HOST_ROOT / "gateway"
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")
    nginx = (gateway_root / "nginx.conf").read_text(encoding="utf-8")
    locations = (gateway_root / "server-locations.conf").read_text(encoding="utf-8")

    assert dockerfile.count("FROM node:22-slim AS web-builder") == 1
    assert "AS app" in dockerfile
    assert "AS gateway" in dockerfile
    assert "turbo build --filter=@noquitlingo/web" in dockerfile
    assert (
        "COPY --from=web-builder /app/apps/web/dist /usr/share/nginx/html" in dockerfile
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


def test_gateway_dictionary_logging_is_private_without_changing_upstream_uri() -> None:
    gateway_root = SELF_HOST_ROOT / "gateway"
    nginx = (gateway_root / "nginx.conf").read_text(encoding="utf-8")
    locations = (gateway_root / "server-locations.conf").read_text(encoding="utf-8")
    log_format = nginx.split("log_format noquitlingo", 1)[1].split(";", 1)[0]
    assert "$log_uri" in log_format and "$uri " not in log_format
    assert "map $uri $log_uri" in nginx
    assert '~^/api/dictionary(?:/|$) "/api/dictionary/{private-path}";' in nginx
    dictionary = locations.split("location ^~ /api/dictionary/ {", 1)[1].split("}", 1)[
        0
    ]
    ordinary = locations.split("location /api/ {", 1)[1].split("}", 1)[0]
    assert "error_log /dev/null;" in dictionary
    assert "error_log /dev/null;" not in ordinary
    # No URI replacement on proxy_pass: the source still receives the full query.
    assert "proxy_pass http://lumora_backend;" in dictionary
    assert "limit_req zone=req_api burst=40 nodelay;" in dictionary
