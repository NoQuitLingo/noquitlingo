from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]


def test_podcast_download_uses_authenticated_shared_slice_cache():
    nginx_conf = (REPO_ROOT / "deploy/nginx/nginx.conf").read_text(encoding="utf-8")
    podcast_conf = (REPO_ROOT / "deploy/nginx/conf.d/podcast-download.conf").read_text(
        encoding="utf-8"
    )

    assert "proxy_cache_path /var/cache/nginx/podcast" in nginx_conf
    assert nginx_conf.count("include /etc/nginx/conf.d/podcast-download.conf;") == 2
    assert "auth_request /_podcast_auth;" in podcast_conf
    assert "auth_request_set $podcast_auth_status $upstream_status;" in podcast_conf
    assert "slice 1m;" in podcast_conf
    assert "proxy_cache podcast_slices;" in podcast_conf
    assert "proxy_cache_lock on;" in podcast_conf
    assert "proxy_ignore_client_abort on;" in podcast_conf
    assert (
        'proxy_cache_key "$podcast_episode_id|$podcast_media_revision|$slice_range";'
        in podcast_conf
    )
    assert "$args" not in podcast_conf.split("proxy_cache_key", 1)[1].split(";", 1)[0]
    assert (
        "$http_authorization"
        not in podcast_conf.split("proxy_cache_key", 1)[1].split(";", 1)[0]
    )
    assert 'proxy_set_header Authorization "";' in podcast_conf
    assert 'proxy_set_header Cookie "";' in podcast_conf
    assert 'proxy_set_header X-Lumora-Local-Profile-Id "";' in podcast_conf
    assert 'proxy_set_header X-Forwarded-For "";' in podcast_conf
    assert "proxy_hide_header Cache-Control;" in podcast_conf
    assert 'add_header Cache-Control "private, no-store" always;' in podcast_conf
    assert (
        "rewrite ^ /_internal/podcast/episode/$podcast_episode_id/media? break;"
        in podcast_conf
    )
    assert "auth_status=$podcast_auth_status" in nginx_conf


def test_podcast_slice_cache_has_persistent_storage():
    compose = (REPO_ROOT / "deploy/docker-compose.yml").read_text(encoding="utf-8")

    assert "podcast-cache:/var/cache/nginx" in compose
    assert "podcast-cache:" in compose


def test_production_nginx_image_and_module_checks_are_reproducible():
    compose = (REPO_ROOT / "deploy/docker-compose.yml").read_text(encoding="utf-8")
    deploy_script = (REPO_ROOT / "deploy/scripts/deploy.sh").read_text(encoding="utf-8")

    assert "image: nginx:alpine@sha256:" in compose
    assert "nginx -V" in deploy_script
    assert "http_slice_module" in deploy_script
    assert "http_auth_request_module" in deploy_script
    assert "nginx -t" in deploy_script
