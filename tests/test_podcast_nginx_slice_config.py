from pathlib import Path

from tests.helpers.gateway_image import read_gateway_image


REPO_ROOT = Path(__file__).resolve().parents[1]


def test_podcast_download_uses_authenticated_shared_slice_cache():
    gateway_root = REPO_ROOT / "deploy/self-host/gateway"
    nginx_conf = (gateway_root / "nginx.conf").read_text(encoding="utf-8")
    podcast_conf = (gateway_root / "podcast-download.conf").read_text(encoding="utf-8")
    locations = (gateway_root / "server-locations.conf").read_text(encoding="utf-8")
    http_servers = (gateway_root / "servers-http.conf").read_text(encoding="utf-8")
    https_servers = (gateway_root / "servers-https.conf.template").read_text(
        encoding="utf-8"
    )

    assert "proxy_cache_path /var/cache/nginx/podcast" in nginx_conf
    assert "include /etc/nginx/conf.d/podcast-download.conf;" in locations
    assert "include /etc/nginx/includes/server-locations.conf;" in http_servers
    assert "include /etc/nginx/includes/server-locations.conf;" in https_servers
    assert "auth_request /_podcast_auth;" in podcast_conf
    assert "auth_request_set $podcast_auth_status $upstream_status;" in podcast_conf
    assert (
        "auth_request_set $podcast_audio_error_code $upstream_http_x_podcast_error_code;"
        in podcast_conf
    )
    assert (
        "add_header X-Podcast-Error-Code $podcast_audio_error_code always;"
        in podcast_conf
    )
    assert "slice 1m;" in podcast_conf
    assert "proxy_cache podcast_slices;" in podcast_conf
    assert "proxy_cache_lock on;" in podcast_conf
    assert "proxy_ignore_client_abort on;" in podcast_conf
    assert (
        'proxy_cache_key "identity-v1|$podcast_episode_id|$podcast_media_revision|$slice_range";'
        in podcast_conf
    )
    assert 'proxy_set_header Accept-Encoding "identity";' in podcast_conf
    assert "$args" not in podcast_conf.split("proxy_cache_key", 1)[1].split(";", 1)[0]
    assert (
        "$http_authorization"
        not in podcast_conf.split("proxy_cache_key", 1)[1].split(";", 1)[0]
    )
    assert 'proxy_set_header Authorization "";' in podcast_conf
    assert 'proxy_set_header Cookie "";' in podcast_conf
    assert 'proxy_set_header X-NoQuitLingo-Local-Profile-Id "";' in podcast_conf
    assert (
        "proxy_set_header X-NoQuitLingo-Local-Profile-Id $http_x_noquitlingo_local_profile_id;"
        in podcast_conf
    )
    assert 'proxy_set_header X-Forwarded-For "";' in podcast_conf
    assert "proxy_hide_header Cache-Control;" in podcast_conf
    assert 'add_header Cache-Control "private, no-store" always;' in podcast_conf
    assert (
        "rewrite ^ /_internal/podcast/episode/$podcast_episode_id/media? break;"
        in podcast_conf
    )
    assert "auth_status=$podcast_auth_status" in nginx_conf


def test_podcast_slice_cache_has_persistent_storage():
    compose = (REPO_ROOT / "deploy/self-host/compose.yml").read_text(encoding="utf-8")

    assert "/podcast:/var/cache/nginx" in compose


def test_self_host_gateway_image_and_config_check_are_reproducible():
    read_gateway_image(REPO_ROOT / "Dockerfile")
    entrypoint = (REPO_ROOT / "deploy/self-host/gateway/entrypoint.sh").read_text(
        encoding="utf-8"
    )

    assert "nginx -t" in entrypoint
