"""Real browser + isolated production App with explicit external-provider controls.

ASR is controlled for audiobook. The generated-image node alone enables image
generation and controls image/LLM provider seams; native validation, managed
storage, SQL, auth and explanation SSE stay real. Other journeys are unchanged.
Requires installed Web dependencies, Playwright Chromium and FFmpeg on PATH:
    uv run pytest tests/e2e/test_managed_audiobook_browser.py -q
No production account, provider credentials, API mocks or fake media are used.
"""

import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time

import pytest

ROOT = Path(__file__).resolve().parents[2]


def _port() -> int:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def _group_options():
    return (
        {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
        if os.name == "nt"
        else {"start_new_session": True}
    )


def _stop_tree(process):
    """Fallback for this owned subprocess only; do not leave Vite/Chromium alive."""
    if process.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/PID", str(process.pid), "/T", "/F"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
            check=False,
        )
    else:
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        if os.name == "nt":
            process.kill()
        else:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        process.wait(timeout=5)


def _run_managed_content_browser(tmp_path: Path, spec_name: str):
    node = shutil.which("node")
    assert node, "Install Node for the real browser journey"
    resolved = subprocess.run(
        [node, "-p", "require.resolve('@playwright/test/cli')"],
        cwd=ROOT / "apps/web",
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert resolved.returncode == 0, "Install the repository Web dependencies first"
    cli = Path(resolved.stdout.strip())
    assert cli.is_file()
    assert shutil.which("ffmpeg"), "Install FFmpeg for real audiobook validation"
    backend_port, web_port = _port(), _port()
    assert backend_port != web_port
    # Allow only platform/tool lookup, never ambient provider/database settings.
    allowed = {
        "path",
        "pathext",
        "systemroot",
        "windir",
        "comspec",
        "home",
        "userprofile",
        "appdata",
        "localappdata",
        "temp",
        "tmp",
        "lang",
        "node_options",
        "playwright_browsers_path",
        "playwright_skip_browser_gc",
    }
    env = {key: value for key, value in os.environ.items() if key.lower() in allowed}
    env.update(
        PYTHONPATH=str(ROOT),
        PYTHONUNBUFFERED="1",
        PYTHONDONTWRITEBYTECODE="1",
        # load_dotenv may walk from imported source, even with an empty cwd.
        PYTHON_DOTENV_DISABLED="1",
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'owned.db').as_posix()}",
        USER_HOME=str(tmp_path / "home"),
        CONTENT_ROOT=str(tmp_path / "content"),
        SECRET_KEY=secrets.token_hex(32),
        CONTENT_STORAGE_BACKEND="local",
        # Reading reserves its complete 2 GiB preparation allowance, plus
        # received intake. This is a shared disk reservation, not RAM allocated
        # for these tiny fixtures; the old audio-only 512 MiB budget rejects it.
        CONTENT_STORAGE_WORK_BYTES=str(3 * 1024**3),
        CONTENT_STORAGE_MIN_FREE_BYTES="0",
        CONTENT_UPLOAD_MIN_FREE_BYTES="0",
        CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR="100",
        CONTENT_INDEX_STARTUP_PREWARM_ENABLED="false",
        CONTENT_INDEX_SCAN_INTERVAL_SECONDS="0",
        PODCAST_AUTO_REFRESH_ENABLED="false",
        AUDIOBOOK_RSS_AUTO_REFRESH_ENABLED="false",
        PODCAST_ARTWORK_CACHE_STARTUP_CLEANUP_ENABLED="false",
        PODCAST_ARTWORK_CACHE_CLEANUP_INTERVAL_SECONDS="0",
        COMIC_PAGE_CACHE_STARTUP_CLEANUP_ENABLED="false",
        COMIC_PAGE_CACHE_CLEANUP_INTERVAL_SECONDS="0",
        ALLOW_REGISTRATION="true",
        DEBUG="false",
        LOG_LEVEL="WARNING",
        VITE_API_TARGET=f"http://127.0.0.1:{backend_port}",
        LUMORALINGO_WEB_E2E_PORT=str(web_port),
        LUMORALINGO_WEB_E2E_REUSE_SERVER="0",
        LUMORALINGO_MANAGED_AUDIOBOOK_FIXTURE=str(tmp_path),
        DISABLE_HTTPS="true",
    )
    if spec_name == "generated-image-managed-live-backend.spec.ts":
        # Never enable provider controls (or image generation) for other journeys.
        env.update(
            ENABLE_IMAGE_GENERATION="true",
            LUMORALINGO_MANAGED_IMAGE_PROVIDER="1",
            # Real unconfigured local dictionary, not a shared service on :8011.
            DICTIONARY_QUERY_MODE="local",
            DICTIONARY_ARTIFACTS_DIR=str(tmp_path / "dictionary-artifacts"),
        )
    if spec_name == "original-image-managed-live-backend.spec.ts":
        # Independent deterministic prose/image fixture and pass-through storage
        # observation only; do not change existing journeys or provider controls.
        env["LUMORALINGO_MANAGED_ORIGINAL_IMAGES"] = "1"
    if spec_name == "email-verification-live-backend.spec.ts":
        env.update(
            AUTH_EMAIL_VERIFICATION_ENABLED="true",
            RESEND_API_KEY="re_synthetic_browser_fixture",
            AUTH_EMAIL_FROM="LumoraLingo <no-reply@auth.example.com>",
            LUMORALINGO_MANAGED_EMAIL_PROVIDER="1",
        )
    if spec_name == "pdf-delivery-managed-live-backend.spec.ts":
        env["LUMORALINGO_MANAGED_PDF"] = "1"
    if spec_name == "provider-sign-in-live-backend.spec.ts":
        env.update(
            HTTPS="true",
            LUMORALINGO_MANAGED_SOCIAL_PROVIDER="1",
            AUTH_SOCIAL_PUBLIC_ORIGIN=f"https://127.0.0.1:{web_port}",
        )
    with (tmp_path / "backend.log").open("w", encoding="utf-8") as log:
        server = subprocess.Popen(
            [
                sys.executable,
                str(ROOT / "tests/helpers/managed_audiobook_browser_server.py"),
                str(tmp_path),
                str(backend_port),
            ],
            cwd=tmp_path,
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
            **_group_options(),
        )
        try:
            deadline = time.monotonic() + 60
            while not (tmp_path / "server-ready").exists():
                assert server.poll() is None, (
                    f"Fixture exited; see {tmp_path / 'backend.log'}"
                )
                assert time.monotonic() < deadline, (
                    f"Fixture startup timed out; see {tmp_path}"
                )
                time.sleep(0.1)
            browser_log = tmp_path / "browser.log"
            with browser_log.open("w", encoding="utf-8") as output:
                browser = subprocess.Popen(
                    [
                        node,
                        str(cli),
                        "test",
                        f"e2e/{spec_name}",
                        "--output",
                        str(tmp_path / "playwright-results"),
                        "--workers=1",
                        "--retries=0",
                    ],
                    cwd=ROOT / "apps/web",
                    env=env,
                    stdout=output,
                    stderr=subprocess.STDOUT,
                    **_group_options(),
                )
                try:
                    browser.wait(timeout=300)
                finally:
                    _stop_tree(browser)
            assert browser.returncode == 0, browser_log.read_text(
                encoding="utf-8", errors="replace"
            )
        finally:
            # Release the controlled engine even after a failed browser assertion.
            # Graceful App shutdown must drain it, not abandon a native worker.
            (tmp_path / "asr-release").touch()
            (tmp_path / "server-stop").touch()
            try:
                server.wait(timeout=30)
            except subprocess.TimeoutExpired:
                _stop_tree(server)
                pytest.fail(f"Fixture failed to drain; see {tmp_path / 'backend.log'}")
        assert server.returncode == 0, f"Fixture shutdown failed; see {tmp_path}"
    scratch = tmp_path / "content/.managed-work"
    assert not any(path.is_file() for path in scratch.rglob("*")), (
        "Owned work bytes leaked"
    )
    for port in (backend_port, web_port):
        with socket.socket() as probe:
            probe.settimeout(0.2)
            assert probe.connect_ex(("127.0.0.1", port)) != 0, "Owned listener leaked"


def test_managed_audiobook_upload_playback_private_asr_and_withdrawal(tmp_path):
    _run_managed_content_browser(tmp_path, "audiobook-managed-live-backend.spec.ts")


def test_managed_comic_upload_reader_private_access_and_withdrawal(tmp_path):
    _run_managed_content_browser(tmp_path, "comic-managed-live-backend.spec.ts")


def test_managed_reading_upload_removal_and_reimport(tmp_path):
    _run_managed_content_browser(tmp_path, "reading-managed-live-backend.spec.ts")


def test_managed_cover_negotiation_private_bytes_and_withdrawal(tmp_path):
    _run_managed_content_browser(
        tmp_path, "cover-delivery-managed-live-backend.spec.ts"
    )


def test_managed_podcast_review_browser_cut_private_playback_and_schedule(tmp_path):
    _run_managed_content_browser(
        tmp_path, "podcast-review-managed-live-backend.spec.ts"
    )


def test_managed_avatar_picker_private_bytes_replacement_and_account_retirement(
    tmp_path,
):
    _run_managed_content_browser(tmp_path, "avatar-managed-live-backend.spec.ts")


def test_managed_generated_image_reader_shared_cache_and_revoked_access(tmp_path):
    _run_managed_content_browser(
        tmp_path, "generated-image-managed-live-backend.spec.ts"
    )


def test_managed_original_image_reader_private_bytes_and_withdrawal(tmp_path):
    _run_managed_content_browser(
        tmp_path, "original-image-managed-live-backend.spec.ts"
    )


def test_account_deletion_preserves_shared_content_and_other_local_accounts(tmp_path):
    _run_managed_content_browser(tmp_path, "account-deletion-live-backend.spec.ts")


def test_email_verification_updates_the_authenticated_account(tmp_path):
    _run_managed_content_browser(tmp_path, "email-verification-live-backend.spec.ts")


def test_google_and_apple_browser_sign_in_and_deletion(tmp_path):
    _run_managed_content_browser(tmp_path, "provider-sign-in-live-backend.spec.ts")
