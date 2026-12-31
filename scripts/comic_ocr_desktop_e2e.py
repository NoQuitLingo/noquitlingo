"""Run the built Electron app with an isolated SQLite server and a real CBZ."""

import argparse
import hashlib
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import zipfile

import httpx

ROOT = Path(__file__).resolve().parents[1]


def seed(client: httpx.Client, user: dict[str, str], comic: Path) -> str:
    def request(method, path, **kwargs):
        result = client.request(method, path, **kwargs)
        result.raise_for_status()
        return result

    request("POST", "/api/auth/register", json={**user, "terms_version": "1.0"})
    login = request("POST", "/api/auth/login", json=user).json()
    client.headers["Authorization"] = "Bearer " + login["access_token"]
    uploads = "/api/content/uploads/sessions"
    job = request(
        "POST",
        uploads,
        json={
            "content_kind": "comic",
            "input_kind": "file",
            "name": "Comic",
            "files": [
                {"relative_path": "Comic.cbz", "size_bytes": comic.stat().st_size}
            ],
        },
    ).json()
    path = f"{uploads}/{job['session_id']}"
    with comic.open("rb") as stream:
        offset = 0
        digest = hashlib.sha256()
        while data := stream.read(1024 * 1024):
            digest.update(data)
            request(
                "PATCH",
                path + "/files/" + job["files"][0]["file_id"],
                content=data,
                headers={
                    "Content-Type": "application/offset+octet-stream",
                    "Upload-Offset": str(offset),
                },
            )
            offset += len(data)
    request("POST", path + "/complete")
    for _ in range(240):
        job = request("GET", path).json()
        if job["status"] == "linked":
            break
        if job["status"] == "failed":
            raise RuntimeError("CBZ import failed")
        time.sleep(0.25)
    else:
        raise TimeoutError("CBZ import did not finish")
    item = job["upload"]["item_id"]
    rev = "sha256:" + digest.hexdigest()
    page = request(
        "GET",
        "/api/content/asset",
        params={
            "source_id": f"comic:{item}:0",
            "document_revision": rev,
            "path": "pages/0",
            "original": "true",
        },
    )
    assert page.headers["X-Content-Original-Revision"] == rev
    with zipfile.ZipFile(comic) as archive:
        assert any(
            info.file_size == len(page.content) and archive.read(info) == page.content
            for info in archive.infolist()
        )
    return item


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cbz", type=Path)
    parser.add_argument(
        "--expect", required=True, help="One word on the first page, as printed"
    )
    parser.add_argument(
        "--batch", action="store_true", help="Also cancel and resume a multi-page scan"
    )
    args = parser.parse_args()
    with TemporaryDirectory(prefix="comic-ocr-") as folder:
        temp = Path(folder)
        # Use a fresh server with an empty account and no remote OCR credentials.
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        url = f"http://127.0.0.1:{port}"
        db = (temp / "reader.sqlite").as_posix()
        user = {
            "email": "reader@example.com",
            "password": "Reader" + secrets.token_hex(16) + "7",
        }
        env = {
            k: v
            for k, v in os.environ.items()
            if k.upper()
            in {
                "PATH",
                "SYSTEMROOT",
                "WINDIR",
                "TEMP",
                "TMP",
                "LANG",
                "VIRTUAL_ENV",
                "PATHEXT",
            }
        }
        env.update(
            HOME=folder,
            USER_HOME=folder,
            CONTENT_ROOT=str(temp / "content"),
            DATABASE_URL="sqlite+aiosqlite:///" + db,
            NOQUITLINGO_LOCAL_DATABASE_PATH=db,
            NOQUITLINGO_LOCAL_PROFILE_ID="desktop-ocr-smoke",
            DESKTOP_LOCAL_SCHEMA_AUTO_CREATE="true",
            DICTIONARY_QUERY_MODE="remote",
            DICTIONARY_SERVICE_MANAGED="false",
            CONTENT_INDEX_STARTUP_PREWARM_ENABLED="false",
            DISABLE_HTTPS="true",
            CONTENT_OCR_PROVIDER="disabled",
            TRANSCRIPTION_LOCAL_ENGINE="disabled",
            PODCAST_AUTO_REFRESH_ENABLED="false",
            SPEECH_SYNTHESIS_PROVIDER="disabled",
            SECRET_KEY=secrets.token_hex(32),
            AUTH_EMAIL_VERIFICATION_ENABLED="false",
            AUTH_TURNSTILE_REQUIRED="false",
            SENTRY_ENABLED="false",
            CONTENT_STORAGE_BACKEND="local",
            CONTENT_STORAGE_MIN_FREE_BYTES="0",
            CONTENT_UPLOAD_MIN_FREE_BYTES="0",
        )
        (temp / "content").mkdir()
        server = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app.main:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
                "--no-access-log",
                "--log-level",
                "warning",
            ],
            cwd=ROOT,
            env=env,
            stdout=subprocess.DEVNULL,
        )
        try:
            with httpx.Client(base_url=url, trust_env=False, timeout=30) as client:
                for _ in range(300):
                    if server.poll() is not None:
                        raise RuntimeError("Local test server exited")
                    try:
                        if client.get("/readyz").status_code == 200:
                            break
                    except httpx.HTTPError:
                        pass
                    time.sleep(0.3)
                else:
                    raise TimeoutError("Local test server did not become ready")
                item = seed(client, user, args.cbz)
            subprocess.run(
                ["node", "apps/desktop/scripts/comic-ocr-dev.e2e.mjs"],
                cwd=ROOT,
                env={
                    **os.environ,
                    "OCR_ROOT": folder,
                    "OCR_BASE_URL": url,
                    "OCR_EMAIL": user["email"],
                    "OCR_PASSWORD": user["password"],
                    "OCR_COMIC_ID": item,
                    "OCR_EXPECT": args.expect,
                    "OCR_BATCH": str(int(args.batch)),
                },
                check=True,
            )
        finally:
            server.terminate()
            try:
                server.wait(timeout=15)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()


if __name__ == "__main__":
    main()
