import json
import subprocess
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient


REPO_ROOT = Path(__file__).resolve().parents[1]
SCHEMA_PATHS = [
    REPO_ROOT / "packages" / "api" / "src" / "schema.d.ts",
    REPO_ROOT / "apps" / "web" / "src" / "types" / "schema.d.ts",
]


def test_generated_schema_destinations_are_byte_identical():
    schemas = [path.read_bytes() for path in SCHEMA_PATHS]
    assert schemas[0] == schemas[1]


def test_generated_schemas_are_fresh_from_current_backend():
    from app.main import app

    result = subprocess.run(
        ["node", "scripts/generate-api-types.mjs", "--check", "--stdin"],
        cwd=REPO_ROOT,
        input=json.dumps(app.openapi()),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.asyncio
async def test_openapi_is_independent_of_frontend_dist(monkeypatch, tmp_path):
    from app import app_factory

    # Redirect only frontend discovery; never mutate the checkout's real build.
    monkeypatch.setattr(
        app_factory, "__file__", str(tmp_path / "app" / "app_factory.py")
    )
    frontend_dist = tmp_path / "apps" / "web" / "dist"
    assert not frontend_dist.exists()
    without_frontend = app_factory.create_app()
    schema_without_frontend = without_frontend.openapi()
    assert schema_without_frontend["paths"]

    async with AsyncClient(
        transport=ASGITransport(app=without_frontend), base_url="http://test"
    ) as client:
        response = await client.get("/reading/book/chapter")
        assert response.status_code == 404

    assets = frontend_dist / "assets"
    assets.mkdir(parents=True)
    index_html = "<!doctype html><html><body>SPA shell</body></html>"
    asset_js = "console.log('frontend asset');"
    robots_txt = "User-agent: *\nDisallow: /api/\n"
    (frontend_dist / "index.html").write_text(index_html, encoding="utf-8")
    (assets / "app.js").write_text(asset_js, encoding="utf-8")
    (frontend_dist / "robots.txt").write_text(
        robots_txt, encoding="utf-8", newline="\n"
    )

    with_frontend = app_factory.create_app()
    schema_with_frontend = with_frontend.openapi()
    assert schema_with_frontend == schema_without_frontend
    assert "/{full_path}" not in schema_with_frontend["paths"]

    async with AsyncClient(
        transport=ASGITransport(app=with_frontend), base_url="http://test"
    ) as client:
        for path in ("/", "/reading/book/chapter"):
            response = await client.get(path)
            assert response.status_code == 200
            assert response.headers["content-type"].startswith("text/html")
            assert response.text == index_html

        asset_response = await client.get("/assets/app.js")
        assert asset_response.status_code == 200
        assert asset_response.text == asset_js

        file_response = await client.get("/robots.txt")
        assert file_response.status_code == 200
        assert file_response.text == robots_txt

        for path in ("/api/not-a-real-route", "/assets/missing.js"):
            response = await client.get(path)
            assert response.status_code == 404
            assert response.headers["content-type"].startswith("application/json")

        response = await client.get("/api/speech-synthesis")
        assert response.status_code == 405


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    ["/api/vocabulary/unfamiliar-items", "/api/vocabulary/difficult-words"],
)
async def test_retired_vocabulary_dashboard_routes_are_not_served(path):
    from app.main import app

    assert path not in app.openapi()["paths"]
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(path)

    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("with_frontend", [False, True])
async def test_retired_legacy_voice_routes_are_not_served(
    monkeypatch, tmp_path, with_frontend
):
    from app import app_factory

    monkeypatch.setattr(
        app_factory, "__file__", str(tmp_path / "app" / "app_factory.py")
    )
    if with_frontend:
        frontend_dist = tmp_path / "apps" / "web" / "dist"
        (frontend_dist / "assets").mkdir(parents=True)
        (frontend_dist / "index.html").write_text("<html>SPA</html>", encoding="utf-8")

    app = app_factory.create_app()
    paths = app.openapi()["paths"]
    retired_routes = [
        ("POST", "/api/voice-practice/interact"),
        ("GET", "/api/voice-practice/next-content"),
        ("GET", "/api/voice-practice/word-examples"),
        ("POST", "/api/voice-practice/context"),
        ("POST", "/api/voice-session/start"),
        ("PUT", "/api/voice-session/heartbeat"),
        ("POST", "/api/voice-session/end"),
    ]

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        for method, path in retired_routes:
            assert path not in paths
            response = await client.request(method, path)
            assert response.status_code == 404, (method, path)


def test_generated_content_progress_schemas_include_plain_text():
    for schema_path in SCHEMA_PATHS:
        schema = schema_path.read_text(encoding="utf-8")
        assert 'source_type: "epub" | "comic" | "pdf" | "plain_text";' in schema
