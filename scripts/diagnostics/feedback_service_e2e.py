"""Opt-in real-service feedback checks, using only owned disposable resources.

Run with the repository's Python environment. Never run against a shared backend.
The only credential read from .env is CF_WORKS_API_TOKEN; values are never printed.
prepare keeps owned loopback servers alive for browser acceptance; cleanup tears
those down and deletes only the exact test resources recorded by this run.
"""

import argparse
import io
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import time
import traceback
import uuid

import httpx
from dotenv import dotenv_values
from PIL import Image
from PIL.PngImagePlugin import PngInfo
import psutil

ROOT = Path(__file__).resolve().parents[2]
LOCAL = ROOT / ".local/feedback-e2e"


class CheckFailed(Exception):
    """Only safe messages; no provider response bodies or credentials."""


def check(value, message):
    if not value:
        raise CheckFailed(message)


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")
    temporary.chmod(0o600)
    temporary.replace(path)


class Cloudflare:
    def __init__(self, state, monitor):
        self.state = state
        self.monitor = monitor
        self.token = dotenv_values(ROOT / ".env").get("CF_WORKS_API_TOKEN")
        check(self.token, "The authorized local Cloudflare token is unavailable")
        core = json.loads((monitor / "deploy/core-receipt.json").read_text())
        self.account = core["account_id"]
        check(
            re.fullmatch(
                r"noquitlingo-feedback-e2e-[a-f0-9]{10}", state.get("name", "")
            ),
            "Invalid test resource name",
        )
        check(
            not state.get("database_id") or state["database_id"] != core["database_id"],
            "Monitoring D1 must never be used for feedback E2E",
        )
        check(
            not state.get("account_id") or state["account_id"] == self.account,
            "Test receipt account differs",
        )
        state["account_id"] = self.account
        self.client = httpx.Client(
            base_url=f"https://api.cloudflare.com/client/v4/accounts/{self.account}/",
            headers={"Authorization": f"Bearer {self.token}"},
            timeout=httpx.Timeout(90, connect=15),
            transport=httpx.HTTPTransport(retries=2, trust_env=False),
            trust_env=False,
        )
        if state.get("database_id"):
            database = self.call(
                "GET", f"d1/database/{state['database_id']}", missing=True
            )
            check(
                database is None or database.get("name") == state["name"],
                "Recorded D1 is not this run's test database",
            )

    def call(self, method, path, value=None, *, missing=False):
        name, database = self.state["name"], self.state.get("database_id")
        check(
            name.startswith("noquitlingo-feedback-e2e-"),
            "Not an isolated test resource",
        )
        if method != "GET":
            allowed = (
                (method == "POST" and path == "d1/database" and value == {"name": name})
                or (
                    method == "POST"
                    and path == "r2/buckets"
                    and value == {"name": name}
                )
                or (
                    database
                    and path
                    in {f"d1/database/{database}", f"d1/database/{database}/query"}
                )
                or path
                in {
                    f"r2/buckets/{name}",
                    f"r2/buckets/{name}/lifecycle",
                    f"workers/scripts/{name}",
                }
            )
            check(allowed, "Write rejected outside this run's resource allowlist")
        response = self.client.request(method, path, json=value)
        if missing and response.status_code == 404:
            return None
        body = response.json()
        check(
            response.is_success and body.get("success") is True,
            f"Cloudflare request failed (HTTP {response.status_code})",
        )
        return body.get("result")

    def query(self, sql, params=None):
        result = self.call(
            "POST",
            f"d1/database/{self.state['database_id']}/query",
            {"sql": sql, "params": params or []},
        )
        check(
            result and all(item.get("success") for item in result),
            "Isolated D1 query failed",
        )
        return result[0].get("results", [])

    def wrangler(self, directory, *args, stdin=None):
        config = json.loads((directory / "wrangler.json").read_text())
        check(
            config["name"] == self.state["name"]
            and config["name"].startswith("noquitlingo-feedback-e2e-"),
            "Unsafe Worker configuration",
        )
        env = platform_environment()
        env.update(
            CLOUDFLARE_API_TOKEN=self.token,
            CLOUDFLARE_ACCOUNT_ID=self.account,
            CI="true",
            WRANGLER_SEND_METRICS="false",
        )
        result = subprocess.run(
            [
                shutil.which("node"),
                str(self.monitor / "node_modules/wrangler/bin/wrangler.js"),
                *args,
                "--config",
                str(directory / "wrangler.json"),
            ],
            cwd=directory,
            env=env,
            input=stdin,
            text=True,
            encoding="utf-8",
            errors="replace",
            capture_output=True,
            timeout=180,
        )
        with (directory / "wrangler.private.log").open("a", encoding="utf-8") as log:
            log.write(result.stdout + result.stderr)
        check(
            result.returncode == 0,
            f"Isolated Worker command failed (exit {result.returncode}); see private log",
        )


def platform_environment():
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
    }
    return {key: value for key, value in os.environ.items() if key.lower() in allowed}


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def spawn(directory, state, key, command, env, cwd):
    with (directory / f"{key}.private.log").open("w", encoding="utf-8") as log:
        child = subprocess.Popen(
            command, cwd=cwd, env=env, stdout=log, stderr=subprocess.STDOUT
        )
    process = psutil.Process(child.pid)
    state[key] = {"pid": child.pid, "created": process.create_time()}
    save(directory / "receipt.private.json", state)
    return child


def backend_environment(directory, state, enabled=True):
    env = platform_environment()
    env.update(
        PYTHONPATH=str(ROOT),
        PYTHONUNBUFFERED="1",
        PYTHONDONTWRITEBYTECODE="1",
        PYTHON_DOTENV_DISABLED="1",
        DATABASE_URL=f"sqlite+aiosqlite:///{(directory / 'owned.db').as_posix()}",
        USER_HOME=str(directory / "home"),
        CONTENT_ROOT=str(directory / "content"),
        SECRET_KEY=state["app_secret"],
        CONTENT_STORAGE_BACKEND="local",
        CONTENT_STORAGE_MIN_FREE_BYTES="0",
        CONTENT_UPLOAD_MIN_FREE_BYTES="0",
        CONTENT_INDEX_STARTUP_PREWARM_ENABLED="false",
        CONTENT_INDEX_SCAN_INTERVAL_SECONDS="0",
        PODCAST_AUTO_REFRESH_ENABLED="false",
        AUDIOBOOK_RSS_AUTO_REFRESH_ENABLED="false",
        PODCAST_ARTWORK_CACHE_STARTUP_CLEANUP_ENABLED="false",
        PODCAST_ARTWORK_CACHE_CLEANUP_INTERVAL_SECONDS="0",
        COMIC_PAGE_CACHE_STARTUP_CLEANUP_ENABLED="false",
        COMIC_PAGE_CACHE_CLEANUP_INTERVAL_SECONDS="0",
        ALLOW_REGISTRATION="true",
        AUTH_EMAIL_VERIFICATION_ENABLED="false",
        AUTH_TURNSTILE_REQUIRED="false",
        USAGE_ENFORCEMENT="self_hosted",
        FEEDBACK_ENABLED="true" if enabled else "false",
        FEEDBACK_RELAY_URL=state["worker_url"] + "/v1/feedback",
        FEEDBACK_RELAY_SECRET=state["relay_secret"],
        DEBUG="false",
        LOG_LEVEL="WARNING",
        DISABLE_HTTPS="true",
    )
    return env


def stop(state, key):
    record = state.get(key)
    if not record:
        return
    try:
        process = psutil.Process(record["pid"])
        if abs(process.create_time() - record["created"]) >= 0.01:
            # The owned process is gone; do not touch a reused foreign PID.
            state.pop(key, None)
            return
        owned = process.children(recursive=True) + [process]
        for child in owned:
            try:
                child.terminate()
            except psutil.NoSuchProcess:
                pass
        _, alive = psutil.wait_procs(owned, timeout=10)
        for child in alive:
            child.kill()
    except psutil.NoSuchProcess:
        pass
    state.pop(key, None)


def start_backend(directory, state, enabled=True):
    (directory / "server-ready").unlink(missing_ok=True)
    process = spawn(
        directory,
        state,
        "backend",
        [
            sys.executable,
            str(ROOT / "tests/helpers/feedback_browser_server.py"),
            str(directory),
            str(state["backend_port"]),
        ],
        backend_environment(directory, state, enabled),
        directory,
    )
    deadline = time.monotonic() + 90
    while not (directory / "server-ready").exists():
        check(process.poll() is None, "Owned backend exited; see private log")
        check(
            time.monotonic() < deadline,
            "Owned backend readiness timed out; see private log",
        )
        time.sleep(0.1)


def prepare(directory, state, cf):
    if state.get("worker_created") and state.get("worker_url"):
        start_local(directory, state)
        return
    name = state["name"]
    if not state.get("database_id"):
        database = cf.call("POST", "d1/database", {"name": name})
        state["database_id"] = database["uuid"]
        save(directory / "receipt.private.json", state)
    if not state.get("bucket_created"):
        cf.call("POST", "r2/buckets", {"name": name})
        state["bucket_created"] = True
        save(directory / "receipt.private.json", state)
    check(
        cf.call("GET", f"r2/buckets/{name}/domains/managed")["enabled"] is False,
        "Test bucket unexpectedly public",
    )
    check(
        not cf.call("GET", f"r2/buckets/{name}/domains/custom").get("domains"),
        "Test bucket has a public custom domain",
    )
    cf.call(
        "PUT",
        f"r2/buckets/{name}/lifecycle",
        {
            "rules": [
                {
                    "id": "feedback-30-days",
                    "enabled": True,
                    "conditions": {"prefix": "feedback/"},
                    "deleteObjectsTransition": {
                        "condition": {"type": "Age", "maxAge": 30 * 24 * 60 * 60}
                    },
                }
            ]
        },
    )
    lifecycle = cf.call("GET", f"r2/buckets/{name}/lifecycle")
    check(
        lifecycle["rules"][0]["deleteObjectsTransition"]["condition"]["maxAge"]
        == 2592000,
        "R2 lifecycle backup differs",
    )
    worker_dir = cf.monitor / "feedback-worker"
    cf.query((worker_dir / "migrations/0001_feedback.sql").read_text())
    worker = worker_dir / "src/index.mjs"
    admin = cf.monitor / "dashboard/feedback-store.mjs"
    # These administrative routes exist ONLY in this ignored, disposable wrapper.
    wrapper = f"""import intake from {json.dumps(worker.as_posix())};
import {{ feedbackResponse }} from {json.dumps(admin.as_posix())};
export default {{
  scheduled: intake.scheduled,
  async fetch(request, env, ctx) {{
    const path = new URL(request.url).pathname;
    if (path.startsWith('/__e2e/')) {{
      if (!env.E2E_ADMIN_SECRET || request.headers.get('Authorization') !== 'Bearer ' + env.E2E_ADMIN_SECRET) return new Response(null, {{status:401}});
      if (path === '/__e2e/admin') return feedbackResponse(request, env);
      if (path === '/__e2e/object' && request.method === 'GET') {{
        const key = new URL(request.url).searchParams.get('key');
        if (!key || !key.startsWith('feedback/') || key.length > 256) return new Response(null, {{status:400}});
        return new Response(null, {{status: await env.FEEDBACK_IMAGES.head(key) ? 200 : 404, headers: {{'Cache-Control':'no-store'}}}});
      }}
      if (path === '/__e2e/empty' && request.method === 'GET') {{
        return Response.json({{empty:(await env.FEEDBACK_IMAGES.list({{limit:1}})).objects.length === 0}});
      }}
      if (path === '/__e2e/cleanup' && request.method === 'POST') {{
        const work = [];
        await intake.scheduled({{}}, env, {{waitUntil: p => work.push(p)}});
        await Promise.all(work);
        return Response.json({{done:true}});
      }}
      return new Response(null, {{status:404}});
    }}
    return intake.fetch(request, env, ctx);
  }}
}};
"""
    (directory / "worker.e2e.mjs").write_text(wrapper, encoding="utf-8")
    save(
        directory / "wrangler.json",
        {
            "name": name,
            "main": "worker.e2e.mjs",
            "compatibility_date": "2026-11-16",
            "workers_dev": True,
            "preview_urls": False,
            "send_metrics": False,
            "triggers": {"crons": ["17 * * * *"]},
            "d1_databases": [
                {
                    "binding": "FEEDBACK_D1",
                    "database_name": name,
                    "database_id": state["database_id"],
                }
            ],
            "r2_buckets": [{"binding": "FEEDBACK_IMAGES", "bucket_name": name}],
        },
    )
    if not state.get("worker_creation_attempted"):
        check(
            cf.call("GET", f"workers/scripts/{name}/settings", missing=True) is None,
            "Fresh test Worker name is already in use; refusing replacement",
        )
    # Preserve an attempted-upload receipt too: a local output-decoding failure
    # must not strand a successfully created remote Worker.
    state["worker_creation_attempted"] = True
    save(directory / "receipt.private.json", state)
    cf.wrangler(directory, "deploy")
    state["worker_created"] = True
    save(directory / "receipt.private.json", state)
    subdomain = cf.call("GET", "workers/subdomain")["subdomain"]
    state["worker_url"] = f"https://{name}.{subdomain}.workers.dev"
    with httpx.Client(
        trust_env=False,
        timeout=30,
        transport=httpx.HTTPTransport(retries=2, trust_env=False),
    ) as client:
        check(
            client.post(
                state["worker_url"] + "/v1/feedback", content=b"not multipart"
            ).status_code
            == 401,
            "Unconfigured intake did not fail closed",
        )
    cf.wrangler(
        directory,
        "secret",
        "bulk",
        stdin=json.dumps(
            {
                "FEEDBACK_RELAY_SECRET": state["relay_secret"],
                "E2E_ADMIN_SECRET": state["admin_secret"],
            }
        ),
    )
    save(directory / "receipt.private.json", state)
    start_local(directory, state)


def start_local(directory, state):
    stop(state, "web")
    stop(state, "backend")
    start_backend(directory, state)
    with httpx.Client(
        base_url=state["backend_url"], trust_env=False, timeout=60
    ) as client:
        if not state.get("registered"):
            response = client.post(
                "/api/auth/register",
                json={
                    "email": state["email"],
                    "password": state["password"],
                    "username": "feedback-e2e",
                    "terms_version": "1.0",
                },
            )
            check(
                response.status_code in {200, 201},
                f"Real account signup failed (HTTP {response.status_code})",
            )
            state["registered"] = True
            save(directory / "receipt.private.json", state)
        response = client.post(
            "/api/auth/login",
            json={"email": state["email"], "password": state["password"]},
        )
        check(
            response.status_code == 200 and response.json().get("access_token"),
            "Real account login failed",
        )
        state["access_token"] = response.json()["access_token"]
    env = platform_environment()
    env.update(VITE_API_TARGET=state["backend_url"], DISABLE_HTTPS="true")
    cli = subprocess.run(
        [shutil.which("node"), "-p", "require.resolve('vite/package.json')"],
        cwd=ROOT / "apps/web",
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=True,
    ).stdout.strip()
    # Preserve Vite's pinned default deny patterns and also block disposable
    # credentials/SQLite under .local from its development file server.
    (directory / "vite.e2e.mjs").write_text(
        'import { mergeConfig } from "vite";\n'
        + "import base from "
        + json.dumps((ROOT / "apps/web/vite.config.js").as_posix())
        + ";\n"
        + 'export default mergeConfig(base, {server:{fs:{deny:[".env",".env.*","*.{crt,pem}","**/.git/**","**/.local/**"]}}});\n',
        encoding="utf-8",
    )
    web = spawn(
        directory,
        state,
        "web",
        [
            shutil.which("node"),
            str(Path(cli).parent / "bin/vite.js"),
            "--config",
            str(directory / "vite.e2e.mjs"),
            "--host",
            "127.0.0.1",
            "--port",
            str(state["web_port"]),
            "--strictPort",
        ],
        env,
        ROOT / "apps/web",
    )
    deadline = time.monotonic() + 30
    with httpx.Client(trust_env=False, timeout=2) as client:
        while True:
            check(web.poll() is None, "Owned web server exited; see private log")
            try:
                if client.get(state["web_url"]).status_code == 200:
                    break
            except httpx.RequestError:
                pass
            check(time.monotonic() < deadline, "Owned web readiness timed out")
            time.sleep(0.1)
        denied = client.get(
            state["web_url"] + "/@fs/" + (directory / "receipt.private.json").as_posix()
        )
        check(
            denied.status_code in {403, 404},
            "Disposable credentials must not be served by Vite",
        )
    state["prepared"] = True
    save(directory / "receipt.private.json", state)
    print(
        json.dumps(
            {
                "prepared": True,
                "run_dir": str(directory),
                "backend_url": state["backend_url"],
                "web_url": state["web_url"],
            }
        )
    )


def verify(directory, state, cf):
    checks = []
    with httpx.Client(
        trust_env=False,
        timeout=90,
        transport=httpx.HTTPTransport(retries=2, trust_env=False),
    ) as client:
        base, worker = state["backend_url"], state["worker_url"]
        auth = {"Authorization": "Bearer " + state["access_token"]}
        admin = {"Authorization": "Bearer " + state["admin_secret"]}
        check(
            client.get(base + "/api/client-capabilities").status_code == 401,
            "Anonymous capability was accepted",
        )
        check(
            client.post(base + "/api/feedback", content=b"not multipart").status_code
            == 401,
            "Anonymous multipart was accepted",
        )
        check(
            client.post(worker + "/v1/feedback", content=b"not multipart").status_code
            == 401,
            "Direct unauthenticated intake was accepted",
        )
        check(
            client.get(worker + "/__e2e/admin").status_code == 401,
            "Disposable admin wrapper was unprotected",
        )
        principal = client.get(base + "/api/auth/me", headers=auth)
        check(principal.status_code == 200, "Actual session principal unavailable")
        capability = client.get(base + "/api/client-capabilities", headers=auth)
        check(capability.status_code == 200, "Client capability discovery failed")
        offer = capability.json()["features"].get("feedback")
        check(offer and offer["state"] == "available", "Hosted capability missing")
        checks.append("real signup/login and anonymous/relay denial")
        submission = str(uuid.uuid4())
        message = "Disposable real-service feedback E2E " + uuid.uuid4().hex
        headers = {**auth, "Idempotency-Key": submission}
        data = {
            "message": message,
            "context": json.dumps({"platform": "web", "locale": "en-US"}),
        }
        response = client.post(
            base + "/api/feedback",
            headers=headers,
            files=[(key, (None, value)) for key, value in data.items()],
        )
        check(
            response.status_code == 201 and response.json().get("received") is True,
            f"Real text relay failed (HTTP {response.status_code})",
        )
        first_id = response.json()["id"]
        retry = client.post(
            base + "/api/feedback",
            headers=headers,
            files=[(key, (None, value)) for key, value in data.items()],
        )
        check(
            retry.status_code == 201,
            f"Real retry relay failed (HTTP {retry.status_code})",
        )
        check(retry.json() == response.json(), "Retry did not preserve receipt")
        rows = cf.query(
            "SELECT id,message,user_id,expires_at-created_at AS ttl FROM feedback WHERE submission_id=?",
            [submission],
        )
        check(
            len(rows) == 1
            and rows[0]["user_id"] == str(principal.json()["id"])
            and rows[0]["message"] == message
            and rows[0]["ttl"] == 30 * 86400000,
            "Real D1 text/TTL/dedup evidence differs",
        )
        changed = client.post(
            base + "/api/feedback",
            headers=headers,
            files={"message": (None, message + " changed")},
        )
        check(changed.status_code == 409, "Changed retry was accepted")
        checks.append(
            "text relay, trusted account reference, 30-day TTL and retry dedup in real D1"
        )
        image = io.BytesIO()
        metadata = PngInfo()
        metadata.add_text("private-test-metadata", "must not cross the relay")
        Image.new("RGB", (480, 320), (50, 90, 130)).save(
            image, format="PNG", pnginfo=metadata
        )
        payload = image.getvalue()
        (directory / "screenshot.synthetic.png").write_bytes(payload)
        response = client.post(
            base + "/api/feedback",
            headers={**auth, "Idempotency-Key": str(uuid.uuid4())},
            files=[
                ("message", (None, "Synthetic screenshot feedback")),
                ("context", (None, json.dumps({"platform": "web"}))),
                ("screenshots", ("screenshot.png", payload, "image/png")),
            ],
        )
        check(
            response.status_code == 201,
            f"Real image relay failed (HTTP {response.status_code})",
        )
        image_id = response.json()["id"]
        detail = client.get(
            worker + "/__e2e/admin", headers=admin, params={"id": image_id}
        )
        check(
            detail.status_code == 200
            and len(detail.json()["images"]) == 1
            and "object_key" not in detail.text,
            "Real private detail differs",
        )
        response = client.get(
            worker + "/__e2e/admin",
            headers=admin,
            params={"id": image_id, "image": "0"},
        )
        check(
            response.status_code == 200
            and response.headers["cache-control"] == "private, no-store",
            "Private image delivery differs",
        )
        with Image.open(io.BytesIO(response.content)) as result:
            check(
                result.size == (480, 320)
                and result.format == "WEBP"
                and not result.info.get("exif")
                and b"private-test-metadata" not in response.content,
                "Image geometry/metadata normalization failed",
            )
        manifest = cf.query(
            "SELECT object_key,content_type,size FROM feedback_images WHERE feedback_id=?",
            [image_id],
        )
        check(
            len(manifest) == 1
            and manifest[0]["content_type"] == "image/webp"
            and manifest[0]["size"] == len(response.content),
            "Real R2 manifest differs",
        )
        check(
            client.get(
                worker + "/__e2e/object",
                headers=admin,
                params={"key": manifest[0]["object_key"]},
            ).status_code
            == 200,
            "Real R2 HEAD did not find the uploaded object",
        )
        bad_review = client.post(
            worker + "/__e2e/admin",
            headers=admin,
            json={"id": image_id, "reviewed": True},
        )
        check(
            bad_review.status_code == 403, "Cross-origin/missing-origin review accepted"
        )
        review = client.post(
            worker + "/__e2e/admin",
            headers={**admin, "Origin": worker},
            json={"id": image_id, "reviewed": True},
        )
        check(
            review.status_code == 200 and review.json().get("reviewed_at"),
            "Real private review failed",
        )
        checks.append(
            "normalized private R2 screenshot, protected detail and CSRF-safe review"
        )
        # Anchor expiry to the receiver, not a potentially faster host clock.
        cf.query(
            "UPDATE feedback SET expires_at=? WHERE id=?",
            [int(detail.json()["created_at"]) - 1000, image_id],
        )
        for params in ({"id": image_id}, {"id": image_id, "image": "0"}):
            check(
                client.get(
                    worker + "/__e2e/admin", headers=admin, params=params
                ).status_code
                == 404,
                "Expired content still served",
            )
        check(
            image_id not in client.get(worker + "/__e2e/admin", headers=admin).text,
            "Expired list entry remained",
        )
        cleanup = client.post(worker + "/__e2e/cleanup", headers=admin)
        check(cleanup.status_code == 200, "Real cleanup handler failed")
        check(
            not cf.query("SELECT id FROM feedback WHERE id=?", [image_id]),
            "Expired D1 record remained",
        )
        check(
            not cf.query(
                "SELECT object_key FROM feedback_images WHERE feedback_id=?", [image_id]
            ),
            "Expired image manifest remained",
        )
        check(
            cf.query("SELECT id FROM feedback WHERE id=?", [first_id]),
            "Cleanup removed a current report",
        )
        # Actual bound R2 HEAD, not a management API route that might return
        # 404 merely because that API does not implement object reads.
        object_response = client.get(
            worker + "/__e2e/object",
            headers=admin,
            params={"key": manifest[0]["object_key"]},
        )
        check(object_response.status_code == 404, "Expired R2 object was not removed")
        checks.append(
            "expiry denies list/detail/image before actual D1/R2 cleanup; current report survives"
        )
    verify_admission(directory, state, cf)
    checks.append(
        "real account revocation, forged/Unicode input rejection and disabled-feedback admission denial"
    )
    state["checks"] = checks
    save(directory / "receipt.private.json", state)
    save(
        directory / "result.json",
        {"passed": True, "checks": checks, "cron_delivery_observed": False},
    )
    print(
        json.dumps({"passed": True, "checks": checks, "cron_delivery_observed": False})
    )


def verify_admission(directory, state, cf):
    auth = {"Authorization": "Bearer " + state["access_token"]}
    with httpx.Client(
        base_url=state["backend_url"], trust_env=False, timeout=30
    ) as client:
        for fields in (
            {"message": (None, "forged"), "user_id": (None, "999")},
            {"message": (None, "🙂" * 2501)},
            {"message": (None, "\ufeff \ufeff")},
        ):
            response = client.post(
                "/api/feedback",
                headers={**auth, "Idempotency-Key": str(uuid.uuid4())},
                files=fields,
            )
            check(
                response.status_code == 422, "Invalid input escaped backend validation"
            )
        password = secrets.token_urlsafe(24) + "A7"
        changed = client.post(
            "/api/auth/change-password",
            headers=auth,
            json={"current_password": state["password"], "new_password": password},
        )
        check(
            changed.status_code == 200 and changed.json().get("access_token"),
            "Real password-change revocation failed",
        )
        state["password"], state["access_token"] = (
            password,
            changed.json()["access_token"],
        )
        save(directory / "receipt.private.json", state)
        check(
            client.get("/api/client-capabilities", headers=auth).status_code == 401,
            "Revoked token still reads feedback capability",
        )
        check(
            client.post(
                "/api/feedback", headers=auth, content=b"invalid multipart"
            ).status_code
            == 401,
            "Revoked token reached multipart parsing",
        )
    auth = {"Authorization": "Bearer " + state["access_token"]}
    count = cf.query("SELECT COUNT(*) AS count FROM feedback")[0]["count"]
    stop(state, "backend")
    try:
        start_backend(directory, state, enabled=False)
        with httpx.Client(
            base_url=state["backend_url"], trust_env=False, timeout=30
        ) as client:
            response = client.get("/api/client-capabilities", headers=auth)
            check(
                response.status_code == 200
                and response.json()["features"].get("feedback") is None,
                "Feedback capability remained enabled despite the disabled feature flag",
            )
            response = client.post(
                "/api/feedback",
                headers={**auth, "Idempotency-Key": str(uuid.uuid4())},
                files={"message": (None, "must never forward")},
            )
            check(
                response.status_code == 404, "Disabled feedback submission was accepted"
            )
        check(
            cf.query("SELECT COUNT(*) AS count FROM feedback")[0]["count"] == count,
            "Rejected disabled-feedback request changed storage",
        )
    finally:
        stop(state, "backend")
        start_backend(directory, state)


def cleanup(directory, state, cf):
    def delete(path, *, check_path=None):
        cf.call("DELETE", path, missing=True)
        check(
            cf.call("GET", check_path or path, missing=True) is None,
            "Remote test resource deletion is not yet verified; receipt retained",
        )

    stop(state, "web")
    stop(state, "backend")
    save(directory / "receipt.private.json", state)
    worker_settings = f"workers/scripts/{state['name']}/settings"
    if (
        state.get("worker_created")
        and cf.call("GET", worker_settings, missing=True) is None
    ):
        state["worker_created"] = False
    if state.get("worker_created"):
        if state.get("database_id"):
            cf.query("UPDATE feedback SET expires_at=0")
        with httpx.Client(
            trust_env=False,
            timeout=90,
            transport=httpx.HTTPTransport(retries=2, trust_env=False),
            headers={"Authorization": "Bearer " + state["admin_secret"]},
        ) as client:
            response = client.post(state["worker_url"] + "/__e2e/cleanup")
            check(
                response.status_code == 200,
                "Final synthetic-report cleanup failed; resources retained",
            )
            response = client.get(state["worker_url"] + "/__e2e/empty")
            check(
                response.status_code == 200 and response.json().get("empty") is True,
                "Test bucket still contains objects; resources retained",
            )
        delete(f"workers/scripts/{state['name']}", check_path=worker_settings)
        state["worker_created"] = False
        state["worker_creation_attempted"] = False
        save(directory / "receipt.private.json", state)
    elif state.get("worker_creation_attempted"):
        delete(f"workers/scripts/{state['name']}", check_path=worker_settings)
        state["worker_creation_attempted"] = False
        save(directory / "receipt.private.json", state)
    if state.get("bucket_created"):
        delete(f"r2/buckets/{state['name']}")
        state["bucket_created"] = False
        save(directory / "receipt.private.json", state)
    if state.get("database_id"):
        delete(f"d1/database/{state['database_id']}")
        state.pop("database_id")
        save(directory / "receipt.private.json", state)
    state["cleaned"] = True
    for key in (
        "access_token",
        "password",
        "app_secret",
        "relay_secret",
        "admin_secret",
    ):
        state.pop(key, None)
    save(directory / "receipt.private.json", state)
    print(json.dumps({"cleaned": True}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "verify", "cleanup"])
    parser.add_argument("--run", type=Path)
    args = parser.parse_args()
    project = os.environ.get("NOQUITLINGO_MONITOR_DIR", "").strip()
    check(project, "Set NOQUITLINGO_MONITOR_DIR to the feedback test project")
    monitor = Path(project).expanduser().resolve()
    check(
        (monitor / "deploy/core-receipt.json").is_file(),
        "Missing test project receipt; check NOQUITLINGO_MONITOR_DIR",
    )
    directory = args.run.resolve() if args.run else LOCAL / uuid.uuid4().hex[:12]
    check(
        directory.is_relative_to(LOCAL.resolve()),
        "Run directory must be in ignored feedback E2E storage",
    )
    check(
        subprocess.run(
            ["git", "check-ignore", str(directory / "receipt.private.json")],
            cwd=ROOT,
            capture_output=True,
        ).returncode
        == 0,
        "Private E2E receipt path is not Git-ignored",
    )
    receipt = directory / "receipt.private.json"
    if receipt.exists():
        state = json.loads(receipt.read_text(encoding="utf-8"))
    else:
        check(args.action == "prepare", "No owned E2E receipt exists")
        backend_port, web_port = port(), port()
        while web_port == backend_port:
            web_port = port()
        state = {
            "purpose": "e2e",
            "name": "noquitlingo-feedback-e2e-" + uuid.uuid4().hex[:10],
            "app_secret": secrets.token_hex(32),
            "relay_secret": secrets.token_urlsafe(48),
            "admin_secret": secrets.token_urlsafe(48),
            "password": secrets.token_urlsafe(24) + "A7",
            "email": "feedback-e2e-" + uuid.uuid4().hex[:12] + "@example.com",
            "backend_port": backend_port,
            "web_port": web_port,
            "backend_url": f"http://127.0.0.1:{backend_port}",
            "web_url": f"http://127.0.0.1:{web_port}",
        }
        save(receipt, state)
    check(state.get("purpose") == "e2e", "Not an owned E2E receipt")
    check(
        not state.get("cleaned") or args.action == "cleanup",
        "This run was cleaned; use a fresh run directory",
    )
    if args.action == "verify":
        check(state.get("prepared"), "Finish prepare before verification")
    cf = Cloudflare(state, monitor)
    {"prepare": prepare, "verify": verify, "cleanup": cleanup}[args.action](
        directory, state, cf
    )


if __name__ == "__main__":
    try:
        main()
    except CheckFailed as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except Exception as error:
        frames = [
            frame
            for frame in traceback.extract_tb(error.__traceback__)
            if Path(frame.filename).resolve() == Path(__file__).resolve()
        ]
        location = f" at {frames[-1].name}:{frames[-1].lineno}" if frames else ""
        print(
            f"E2E stopped ({type(error).__name__}){location}; no provider payload was logged. Preserve the private receipt for cleanup.",
            file=sys.stderr,
        )
        sys.exit(1)
