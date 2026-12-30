"""Hosted allowance acceptance against real loopback backend/vendor processes.

Requires the explicitly task-owned PostgreSQL on port 55439. No operator ENV,
credentials or external providers are used. Run with the safe launcher documented
in docs/playbooks/hosted-usage.md. The fixture always drops only its own schema.
"""

from __future__ import annotations

import asyncio
import base64
from contextlib import contextmanager
import json
from pathlib import Path
import socket
import subprocess
import sys
import time
from uuid import uuid4

import httpx
import pytest
from websockets.asyncio.client import connect

ROOT = Path(__file__).resolve().parents[2]
ENTRYPOINT = ROOT / "tests/helpers/usage_process_backend.py"
EXPLAIN_WORD_PATH = "/api/sentence-study/explain-word"
CONSENT_PATH = "/api/settings/ai-consent"


def _explanation_error(response: httpx.Response) -> dict | None:
    # Admission can fail after HTTP 200; check the complete SSE body.
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/event-stream")
    events = [
        json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    assert events[-1:] == [{"type": "done"}], events
    body = events[:-1]
    if len(body) == 1 and body[0]["type"] == "error":
        return body[0]
    assert all(event["type"] == "chunk" for event in body), events
    assert "".join(event["content"] for event in body) == "A synthetic explanation.", (
        events
    )
    return None


def _port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class ProcessAcceptance:
    def __init__(self, root):
        self.root = root
        self.schema = "usage_process_" + uuid4().hex[:12]
        self.port, self.upstream = _port(), _port()
        self.base = f"http://127.0.0.1:{self.port}"
        self.vendor = f"http://127.0.0.1:{self.upstream}"
        self.tokens = {}
        self.checks = []
        # Every fixture URL is plaintext loopback. Reuse transport and avoid
        # loading TLS certificates anew for each status poll or assertion.
        self.client = httpx.Client(timeout=10, trust_env=False, verify=False)
        self.env = {
            "SystemRoot": "C:/Windows",
            "WINDIR": "C:/Windows",
            "PATH": str(ROOT / ".venv/Scripts") + ";C:/Windows/System32;C:/Windows",
            "TEMP": str(root),
            "TMP": str(root),
            "PYTHONUTF8": "1",
            "PYTHON_DOTENV_DISABLED": "1",
            "NOQUITLINGO_ASR_PROCESS_ONLY": "1",
            "PYTHONIOENCODING": "utf-8",
            "DATABASE_URL": "sqlite+aiosqlite:///:memory:",
            "JWT_SECRET_KEY": "synthetic-parent",
            "USER_HOME": str(root),
            "CONTENT_ROOT": str(root / "content"),
            "DEBUG": "false",
        }

    def args(self, mode, phase="enabled", output=None):
        args = [
            sys.executable,
            str(ENTRYPOINT),
            mode,
            "--schema",
            self.schema,
            "--root",
            str(self.root),
            "--port",
            str(self.port),
            "--upstream",
            str(self.upstream),
            "--phase",
            phase,
        ]
        if output:
            args += ["--output", str(output)]
        return args

    def command(self, mode, phase="enabled"):
        output = self.root / f"{mode}.json"
        done = subprocess.run(
            self.args(mode, phase, output),
            cwd=ROOT,
            env=self.env,
            capture_output=True,
            text=True,
            timeout=50,
        )
        assert done.returncode == 0, done.stdout + done.stderr
        return json.loads(output.read_text()) if output.exists() else {}

    @contextmanager
    def process(self, mode, phase="enabled"):
        log = self.root / f"{mode}-{phase}.log"
        with log.open("w", encoding="utf-8") as stream:
            process = subprocess.Popen(
                self.args(mode, phase),
                cwd=ROOT,
                env=self.env,
                stdout=stream,
                stderr=subprocess.STDOUT,
            )
            try:
                url = (
                    self.vendor + "/__test/state"
                    if mode == "upstream"
                    else self.base + "/api/auth/me"
                )
                # Cold Windows imports initialize several vendor SSL contexts and
                # ORM mappers. Reuse one client rather than reloading certificates
                # for every readiness poll. Fixture origins are plaintext loopback.
                deadline = time.monotonic() + 90
                readiness = "No HTTP response received"
                with httpx.Client(timeout=1, trust_env=False, verify=False) as client:
                    while time.monotonic() < deadline:
                        assert process.poll() is None, log.read_text(encoding="utf-8")[
                            -16000:
                        ]
                        try:
                            response = client.get(url)
                            readiness = (
                                f"HTTP {response.status_code}: {response.text[:500]}"
                            )
                            if response.status_code in {200, 401, 403}:
                                break
                        except httpx.HTTPError as error:
                            readiness = f"{type(error).__name__}: {error}"
                        time.sleep(0.1)
                    else:
                        pytest.fail(
                            f"Process readiness timed out ({readiness}): "
                            + log.read_text(encoding="utf-8")[-16000:]
                        )
                yield process
            finally:
                process.terminate()
                process.wait(timeout=10)

    def headers(self, user="1", key=None):
        result = {"Authorization": "Bearer " + self.tokens[user]}
        if key:
            result["Idempotency-Key"] = key
        return result

    def request(self, method, path, *, user="1", key=None, **kwargs):
        return self.client.request(
            method,
            self.base + path,
            headers=self.headers(user, key),
            **kwargs,
        )

    def calls(self):
        return self.client.get(self.vendor + "/__test/state").json()["calls"]

    def control(self, **values):
        self.client.post(
            self.vendor + "/__test/control", json=values
        ).raise_for_status()

    def choices(self, *, user="1"):
        response = self.request("GET", CONSENT_PATH, user=user)
        assert response.status_code == 200, response.text
        return {row["feature"]: row for row in response.json()["choices"]}

    def features(self):
        response = self.request("GET", "/api/client-capabilities")
        assert response.status_code == 200, response.text
        return response.json()["features"]

    def opt_in(self, feature, *, user="1"):
        choice = self.choices(user=user)[feature]
        saved = self.request(
            "PATCH",
            CONSENT_PATH,
            user=user,
            json={
                "feature": feature,
                "enabled": True,
                "disclosure_version": choice["disclosure_version"],
            },
        )
        assert saved.status_code == 200, saved.text

    @staticmethod
    def audio_window():
        pcm = b"\x01\x00\xfe\xff" * 120_000
        return {
            "pcm_base64": base64.b64encode(pcm).decode(),
            "media_start_seconds": 2,
            "media_end_seconds": 17,
        }

    def clip(self):
        return self.request(
            "POST",
            "/api/podcast/episode/9/transcribe-recent",
            json={
                **self.audio_window(),
                "prepare_audio": True,
                "capture_stage": "pre_speed",
                "capture_playback_rate": 1,
            },
        )

    def assert_clip_unavailable(self):
        before = self.calls()
        assert self.features().get("podcast_recent_transcription") is None
        assert "clip" not in self.choices()
        denied = self.clip()
        assert denied.status_code == 403, denied.text
        assert denied.json()["error"] == "ai.consent.unavailable"
        assert self.calls() == before

    def explain(self, word, *, style="default", **kwargs):
        return self.request(
            "POST",
            EXPLAIN_WORD_PATH,
            json={
                "text": word,
                "sentence": f"Explain {word} in this sentence.",
                "style": style,
                "learning_language": "en",
                "explanation_locale": "en-US",
            },
            **kwargs,
        )

    def wait_job(self, job_id):
        for _ in range(100):
            response = self.request("GET", f"/api/podcast/transcription-jobs/{job_id}")
            assert response.status_code == 200, response.text
            value = response.json()
            if value["status"] not in {"pending", "queued", "running", "processing"}:
                return value
            time.sleep(0.05)
        pytest.fail("Transcription job did not terminate")

    async def ws(
        self, kind, *, disabled=False, user="1", mode="continuous", replace_grant=False
    ):
        paths = {
            "caption": "/api/voice/captions/ws",
            "conversation": "/api/voice/conversation/ws",
            "interactive": "/api/voice/synthesis/interactive/ws",
        }
        async with connect(
            self.base.replace("http:", "ws:") + paths[kind],
            additional_headers=self.headers(user),
            proxy=None,
            open_timeout=5,
        ) as ws:
            start = {"type": "session.start", "protocol_version": 1}
            if kind == "caption":
                start["mode"] = mode
            await ws.send(json.dumps(start))
            event = json.loads(await asyncio.wait_for(ws.recv(), 8))
            if disabled and kind != "interactive":
                assert event["type"] == "error", event
                assert event["code"].startswith("usage."), event
                assert event["retryable"] is False
                return
            assert event["type"] == "session.ready", event
            if replace_grant:
                revoked = await asyncio.to_thread(
                    self.request,
                    "PATCH",
                    CONSENT_PATH,
                    user=user,
                    json={"feature": "dictation", "enabled": False},
                )
                assert revoked.status_code == 200, revoked.text
                await asyncio.to_thread(self.opt_in, "dictation", user=user)
                await ws.send(b"\0\0" * 1600)
                denied = json.loads(await asyncio.wait_for(ws.recv(), 8))
                assert (
                    denied["type"] == "error"
                    and denied["code"] == "ai.consent.required"
                ), denied
                await asyncio.wait_for(ws.wait_closed(), 8)
                return
            turn_id = None
            if kind == "conversation":
                ready = json.loads(await asyncio.wait_for(ws.recv(), 8))
                assert ready["type"] == "input.ready", ready
                turn_id = ready["turn_id"]
            if kind == "interactive":
                utterance = str(uuid4())
                for value in [
                    {"type": "utterance.start", "utterance_id": utterance},
                    {
                        "type": "text.append",
                        "utterance_id": utterance,
                        "text": "Hello你",
                    },
                    {"type": "text.end", "utterance_id": utterance},
                ]:
                    await ws.send(json.dumps(value))
                terminal = "utterance.done"
            else:
                await ws.send(b"\0\0" * 1600)
                value = {"type": "input.end"}
                if kind == "conversation":
                    value["turn_id"] = turn_id
                await ws.send(json.dumps(value))
                terminal = (
                    "response.done" if kind == "conversation" else "session.completed"
                )
            seen = []
            for _ in range(30):
                try:
                    raw = await asyncio.wait_for(ws.recv(), 8)
                except TimeoutError:
                    pytest.fail(f"{kind} socket timed out; received events: {seen}")
                if isinstance(raw, bytes):
                    continue
                event = json.loads(raw)
                seen.append(event)
                if disabled and event["type"] == "error":
                    assert event["code"].startswith("usage."), event
                    assert event["retryable"] is False
                    return
                assert event["type"] != "error", event
                if event["type"] == terminal:
                    break
            else:
                pytest.fail(str(seen))
            assert not disabled, "Disabled interactive speech accepted an utterance"
            if kind != "caption":
                await ws.send(json.dumps({"type": "session.close"}))
                for _ in range(10):
                    event = json.loads(await asyncio.wait_for(ws.recv(), 8))
                    assert event["type"] != "error", event
                    if event["type"] == "session.closed":
                        break
                else:
                    pytest.fail(f"{kind} did not acknowledge session.close")
            await asyncio.wait_for(ws.wait_closed(), 8)

    def wait_idle(self, kind):
        deadline = time.monotonic() + 30
        while True:
            audit = self.command("audit")
            if all(
                row[key] == 0
                for row in audit["capacity"]
                for key in (
                    "active_operations",
                    "active_attempts",
                    "active_voice",
                    "queued_jobs",
                )
            ):
                assert not any(
                    a["state"] in {"submission_started", "uncertain"}
                    for a in audit["attempts"]
                ), audit
                return
            if time.monotonic() >= deadline:
                pytest.fail(
                    f"{kind} retained capacity after its protocol terminal: "
                    + json.dumps(audit)
                )

    def record(self, text):
        self.checks.append(text)
        print("PASS: " + text, flush=True)


def _check_worker_authorization(case):
    before = case.calls()
    endpoint = case.base + "/api/transcribe/jobs"
    # Wrong credentials must not become a local Desktop grant, even if a
    # worker connects over loopback without a browser Origin.
    origin = {"Origin": "https://worker-client.invalid"}
    for headers, status in [
        (origin, 401),
        ({**origin, "X-API-Key": "synthetic-worker"}, 403),
        ({"Authorization": "Bearer synthetic-worker"}, 403),
        ({"X-API-Key": "synthetic-inbound"}, 400),
    ]:
        response = case.client.post(
            endpoint,
            headers=headers,
            data={
                "audio_url": "https://usage-media.invalid/audio.wav",
                "remote_url": case.vendor + "/api/transcribe",
            },
        )
        assert response.status_code == status, response.text
    assert case.calls() == before
    case.record(
        "The outgoing Podcast key cannot authenticate inbound requests; a worker key cannot delegate to another worker"
    )


def _check_asr_profiles(case):
    with case.process("backend", "publisher"):
        case.assert_clip_unavailable()
        before = case.calls()
        job = case.request(
            "POST",
            "/api/podcast/episode/4/transcription-job",
            json={"executor": "publisher_url"},
        )
        assert job.status_code == 200, job.text
        finished = case.wait_job(job.json()["job_id"])
        assert finished["status"] == "completed", finished
        assert case.calls() == {
            **before,
            "aliyun_file": 1,
            "aliyun_poll": 1,
            "aliyun_result": 1,
        }
        case.record(
            "Hosted Alibaba Clip is unavailable; publisher ASR submits and polls only the file host, without downloading the source"
        )

    with case.process("backend", "self_hosted"):
        calls_before = case.calls()["text_ai"]
        assert _explanation_error(case.explain("self-hosted")) is None
        assert case.calls()["text_ai"] == calls_before + 1
        case.record(
            "Self-hosted mode retains ordinary provider behavior with no hosted allowance dependency"
        )

        before = case.calls()
        features = case.features()
        asr_features = (
            "captions",
            "dictation",
            "lookup_dictation",
            "podcast_alignment",
            "podcast_transcription",
            "podcast_recent_transcription",
        )
        for name in asr_features:
            assert features[name]["state"] == "available"
        assert features["podcast_transcription"]["mobile_input"] == "publisher_url"
        denied = case.clip()
        assert denied.status_code == 403, denied.text
        assert denied.json()["error"] == "ai.consent.required"
        assert case.calls() == before

        for feature in ("live_cc", "dictation", "clip"):
            case.opt_in(feature)
        approved = case.choices()
        assert approved["clip"]["recipients"] == ["Alibaba Cloud Model Studio"]
        assert approved["live_cc"]["alignment_recipients"] == ["Alibaba Cloud"]
        assert case.calls() == before
        result = case.clip()
        assert result.status_code == 200, result.text
        assert result.json()["text"] == "Clip from Alibaba."
        assert case.calls() == {**before, "aliyun_clip": 1}
        job = case.request(
            "POST",
            "/api/podcast/episode/5/transcription-job",
            json={"executor": "publisher_url"},
        )
        assert job.status_code == 200, job.text
        finished = case.wait_job(job.json()["job_id"])
        assert finished["status"] == "completed", finished
        assert case.calls() == {
            **before,
            "aliyun_clip": 1,
            "workspace_file": 1,
            "workspace_poll": 1,
            "aliyun_result": before["aliyun_result"] + 1,
        }
        case.record(
            "The four-line Alibaba profile offers all five features; one Clip WAV and a full-episode job reach the workspace"
        )

        player = case.request("GET", "/api/content/player/podcast/5")
        assert player.status_code == 200, player.text
        revision = player.json()["metadata"]["transcript_revision"]
        before = case.calls()
        case.control(workspace_file="malformed")
        replacement = case.request(
            "POST",
            "/api/podcast/episode/5/transcription-job",
            json={"executor": "publisher_url", "force": True},
        )
        assert replacement.status_code == 200, replacement.text
        assert case.wait_job(replacement.json()["job_id"])["status"] == "failed"
        assert case.calls() == {
            **before,
            "workspace_file": before["workspace_file"] + 1,
            "workspace_poll": before["workspace_poll"] + 1,
            "aliyun_result": before["aliyun_result"] + 1,
        }
        case.record(
            "A forced replacement with reversed sentence times fails after one file job without resubmission"
        )

        before = case.calls()
        case.control(workspace_file="disconnect")
        lost = case.request(
            "POST",
            "/api/podcast/episode/6/transcription-job",
            json={"executor": "publisher_url"},
        )
        assert lost.status_code == 200, lost.text
        assert case.wait_job(lost.json()["job_id"])["status"] == "failed"
        assert case.calls() == {
            **before,
            "workspace_file": before["workspace_file"] + 1,
        }
        case.record(
            "A lost workspace submission response fails the file job after exactly one POST, with no poll or fallback"
        )

    # Same account, database and workspace. Move just Clip to a different recipient.
    with case.process("backend", "mixed"):
        before = case.calls()
        changed = case.choices()
        assert changed["clip"]["recipients"] == ["Deepgram"]
        assert not changed["clip"]["enabled"]
        assert changed["clip"]["attention"] == "review"
        assert changed["clip"]["previous_recipients"] == approved["clip"]["recipients"]
        denied = case.clip()
        assert denied.status_code == 403, denied.text
        assert denied.json()["error"] == "ai.consent.required"
        case.opt_in("clip")
        for feature in ("live_cc", "dictation"):
            assert changed[feature] == approved[feature]
            assert changed[feature]["enabled"]
        current = case.features()
        for name in asr_features:
            assert current[name] == features[name]
        assert case.calls() == before

        result = case.clip()
        assert result.status_code == 200, result.text
        clip = result.json()
        assert clip["text"] == "Clip from Deepgram."
        assert (clip["media_start_seconds"], clip["media_end_seconds"]) == (2, 17)
        assert clip["prepared_audio"]["duration_seconds"] == 15
        # Spans are relative to the clip, not the episode's media clock.
        assert clip["timed_spans"] == [
            {"text_start": 0, "text_end": 4, "start_ms": 0, "end_ms": 375},
            {"text_start": 5, "text_end": 9, "start_ms": 500, "end_ms": 750},
            {"text_start": 10, "text_end": 18, "start_ms": 14250, "end_ms": 15000},
        ]
        assert case.calls() == {**before, "deepgram_clip": 1}
        case.control(deepgram_clip="malformed")
        failed = case.clip()
        assert failed.status_code == 503, failed.text
        assert case.calls() == {**before, "deepgram_clip": 2}
        case.record(
            "Switching Clip to Deepgram requires renewed consent; one WAV per action, no retry or Alibaba fallback on malformed output"
        )

        aligned = case.request(
            "POST",
            "/api/podcast/episode/9/align-transcript",
            json={**case.audio_window(), "transcript_revision": "fixture-revision"},
        )
        assert aligned.status_code == 200, aligned.text
        assert aligned.json()["status"] == "matched", aligned.text
        assert aligned.json()["offset_seconds"] == 2
        assert case.calls() == {
            **before,
            "deepgram_clip": 2,
            "main_stream": 1,
            "main_stream_bytes": 480000,
        }
        case.record(
            "The original subtitles grant still authorizes timed Alibaba alignment alongside Deepgram Clip"
        )

    with case.process("backend", "split"):
        before = case.calls()
        asyncio.run(case.ws("caption"))
        asyncio.run(case.ws("caption", mode="dictation"))
        assert case.calls() == {
            **before,
            "main_stream": before["main_stream"] + 1,
            "main_stream_bytes": before["main_stream_bytes"] + 3200,
            "second_stream": 1,
            "second_stream_bytes": 3200,
        }
        case.record(
            "Live CC and dictation reach separate Alibaba workspaces with their own credentials"
        )
        before = case.calls()
        asyncio.run(case.ws("caption", mode="dictation", replace_grant=True))
        assert case.calls() == {**before, "second_stream": 2}
        case.record(
            "Revoking and renewing dictation after readiness stops the old session before its first audio byte"
        )

    with case.process("backend", "unassigned"):
        before = case.calls()
        features = case.features()
        for name in ("captions", "dictation", "lookup_dictation", "podcast_alignment"):
            assert features.get(name) is None
        assert features["podcast_transcription"]["mobile_input"] == "unavailable"
        assert features["podcast_transcription"]["desktop_executor"] == "desktop_local"
        case.assert_clip_unavailable()
        denied = case.request(
            "POST",
            "/api/podcast/episode/7/transcription-job",
            json={"executor": "server"},
        )
        assert denied.status_code == 503, denied.text
        saved = case.request(
            "POST",
            "/api/podcast/transcription-jobs/batch",
            json={"episode_ids": [4, 5, 6]},
        )
        assert saved.status_code == 200, saved.text
        versions = saved.json()["transcripts"]
        assert not versions["6"]["available"]
        assert versions["5"]["revision"] == revision
        for episode in ("4", "5"):
            assert versions[episode]["available"]
            player = case.request("GET", f"/api/content/player/podcast/{episode}")
            assert player.status_code == 200, player.text
            assert player.json()["blocks"] == [
                {
                    "type": "audio_segment",
                    "text": "Hello from a file.",
                    "start_time": 0,
                    "end_time": 1,
                }
            ]
        assert case.calls() == before
        case.record(
            "After restart, keys alone enable no server ASR; the player retains both timed transcripts and the lost submission was not replayed"
        )


@pytest.mark.e2e
def test_hosted_usage_process_acceptance(tmp_path):
    case = ProcessAcceptance(tmp_path)
    initialized = False
    try:
        case.tokens = case.command("init")["tokens"]
        initialized = True
        with case.process("upstream"):
            ocr = {
                "source_id": "comic:process-fixture:0",
                "target": {"kind": "page", "id": "0"},
                "trigger": "manual_current_target",
            }
            with case.process("backend"):
                assert case.request("GET", "/api/usage").status_code == 404
                missing = case.explain("not-opted-in")
                assert (
                    missing.status_code == 403
                    and missing.json()["error"] == "ai.consent.required"
                )
                for user in ("1", "2", "3"):
                    case.opt_in("phrase", user=user)
                unverified = _explanation_error(case.explain("unverified", user="3"))
                assert (
                    unverified
                    and unverified["code"] == "usage.email_verification_required"
                ), unverified
                retired = case.request("POST", "/api/sentence-study/explain-word-sync")
                assert retired.status_code in {404, 405}, retired.text
                brief = case.explain("retired-brief", style="brief")
                assert brief.status_code == 422, brief.text
                assert brief.json()["params"]["fields"] == ["body.style"]
                assert case.calls().get("text_ai", 0) == 0
                case.record(
                    "No usage snapshot endpoint; business requests enforce verified-account admission"
                )

                assert (
                    _explanation_error(case.explain("replay", key="explain-replay"))
                    is None
                )
                assert (
                    _explanation_error(case.explain("replay", key="explain-replay"))
                    is None
                )
                assert case.calls()["text_ai"] == 1
                stream = case.request(
                    "POST",
                    "/api/sentence-study/simplify",
                    key="stream-replay",
                    json={
                        "sentence": "A synthetic streaming sentence.",
                        "simplify_type": "meaning",
                        "workflow": "reading",
                        "stage": 1,
                        "learning_language": "en",
                        "explanation_locale": "en-US",
                    },
                )
                assert (
                    stream.status_code == 200 and "synthetic explanation" in stream.text
                ), stream.text
                case.record(
                    "Word explanation and sentence simplification SSE receipts settle; saved explanation avoids second submission"
                )

                speech = case.request(
                    "POST",
                    "/api/speech-synthesis",
                    key="speech-replay",
                    json={"text": "Hello你", "output_format": "mp3"},
                )
                assert speech.status_code == 200, speech.text
                replay = case.request(
                    "POST",
                    "/api/speech-synthesis",
                    key="speech-replay",
                    json={"text": "Hello你", "output_format": "mp3"},
                )
                assert replay.status_code == 409, replay.text
                assert case.calls()["paid_speech"] == 1
                operation = replay.json()["params"]["operation_id"]
                assert (
                    case.request(
                        "GET", f"/api/usage/operations/{operation}", user="2"
                    ).status_code
                    == 404
                )
                case.record(
                    "HTTP speech Unicode meter, idempotent replay has one actual submission, cross-account operation is 404"
                )

                scan = case.request("POST", "/api/content/ocr/scan", json=ocr)
                assert scan.status_code == 200, scan.text
                assert scan.json()["status"] == "ready", scan.text
                assert (
                    case.request("POST", "/api/content/ocr/scan", json=ocr).status_code
                    == 200
                )
                assert case.calls()["ocr"] == 1
                case.record(
                    "The official OCR wire protocol publishes durable results; a second read is free"
                )

                _check_worker_authorization(case)
                features = case.features()
                assert features["captions"]["state"] == "available"
                assert features.get("lookup_dictation") is None
                assert features.get("podcast_alignment") is None
                assert (
                    features["podcast_transcription"]["mobile_input"] == "mobile_upload"
                )
                blocked = case.request(
                    "POST",
                    "/api/podcast/episode/1/transcription-job",
                    json={"executor": "publisher_url"},
                )
                assert blocked.status_code == 503, blocked.text
                wav = (
                    case.client.get(case.vendor + "/audio.wav")
                    .raise_for_status()
                    .content
                )
                job = case.request(
                    "POST",
                    "/api/podcast/episode/1/mobile-transcription-job",
                    files={"file": ("fixture.wav", wav, "audio/wav")},
                )
                assert job.status_code == 200, job.text
                finished = case.wait_job(job.json()["job_id"])
                assert finished["status"] == "completed", finished
                assert case.calls()["source_audio"] == 1  # No server re-download.
                case.assert_clip_unavailable()
                case.record(
                    "Without Alibaba, a worker receives the mobile WAV; publisher input and hosted Deepgram Clip are unavailable"
                )

                case.opt_in("live_cc")
                for kind in ("caption", "conversation", "interactive"):
                    asyncio.run(case.ws(kind))
                    case.wait_idle(kind)
                    case.record(
                        f"{kind} protocol terminal releases all account capacity"
                    )
                case.record(
                    "Realtime captions, Gemini conversation and interactive speech use real authenticated WebSockets"
                )

                case.control(text_ai="delay")

                async def race(
                    count=3,
                    user="1",
                    prefix="race",
                    same_action=False,
                    style="default",
                    hold=False,
                ):
                    indices = [0] * count if same_action else range(count)
                    async with httpx.AsyncClient(
                        trust_env=False, verify=False, timeout=10
                    ) as client:
                        requests = [
                            asyncio.create_task(
                                client.post(
                                    case.base + EXPLAIN_WORD_PATH,
                                    headers=case.headers(user, key=f"{prefix}-{i}"),
                                    json={
                                        "text": f"{prefix}-{i}",
                                        "sentence": f"This is {prefix} {i}.",
                                        "style": style,
                                        "learning_language": "en",
                                        "explanation_locale": "en-US",
                                    },
                                )
                            )
                            for i in indices
                        ]
                        if hold:
                            try:
                                done, pending = await asyncio.wait(
                                    requests,
                                    return_when=asyncio.FIRST_COMPLETED,
                                    timeout=8,
                                )
                            finally:
                                case.control(text_ai="normal")
                            responses = await asyncio.gather(*requests)
                            assert len(done) == 1 and len(pending) == count - 1, [
                                (r.status_code, r.text) for r in responses
                            ]
                            first = _explanation_error(next(iter(done)).result())
                            assert first and first["code"] == "usage.quota_exhausted", (
                                first
                            )
                        else:
                            responses = await asyncio.gather(*requests)
                        return [_explanation_error(response) for response in responses]

                outcomes = asyncio.run(race())
                assert outcomes.count(None) == 2, outcomes
                assert [error["code"] for error in outcomes if error] == [
                    "usage.concurrency_limited"
                ], outcomes
                case.record(
                    "Three concurrent SSE operations compete atomically for two user slots"
                )
                before_replay_race = case.calls()["text_ai"]
                outcomes = asyncio.run(race(2, prefix="same-action", same_action=True))
                assert outcomes.count(None) == 1, outcomes
                assert [error["code"] for error in outcomes if error] == [
                    "usage.operation_conflict"
                ], outcomes
                assert case.calls()["text_ai"] == before_replay_race + 1
                case.control(text_ai="normal")
                case.record(
                    "Concurrent identical idempotency keys produce one provider submission and one operation conflict"
                )

                case.control(audio_transcription="lost")
                lost = case.request(
                    "POST",
                    "/api/podcast/episode/2/transcription-job",
                    json={"force": False},
                )
                assert lost.status_code == 200, lost.text
                assert case.wait_job(lost.json()["job_id"])["status"] == "failed"
                pending = case.command("audit")
                assert any(
                    a["state"] in {"submission_started", "uncertain"}
                    for a in pending["attempts"]
                ), pending
                before_recovery = case.calls()
                case.record(
                    "Lost task polling response retains monetary reservation and capacity"
                )

            case.control(recover=True, audio_transcription="completed")
            assert case.command("reconcile", "publisher")["reconciled"] == 0
            assert case.calls() == before_recovery
            recovery = case.command("reconcile")
            assert recovery["reconciled"] == 1, recovery
            assert case.calls() == {
                **before_recovery,
                "asr_polls": before_recovery["asr_polls"] + 1,
            }
            case.record(
                "A replacement ASR route cannot recover a worker task; the original binding reconciles by GET without resubmission"
            )

            with case.process("backend", "disabled"):
                case.wait_idle("recovered remote work")
                counts = case.calls()
                assert _explanation_error(case.explain("replay")) is None
                disabled = _explanation_error(case.explain("disabled-new"))
                assert (
                    disabled and disabled["code"] == "usage.temporarily_unavailable"
                ), disabled
                assert (
                    case.request(
                        "POST",
                        "/api/content/ocr/scan",
                        json={**ocr, "target": {"kind": "page", "id": "1"}},
                    ).status_code
                    == 503
                )
                blocked_job = case.request(
                    "POST",
                    "/api/podcast/episode/3/transcription-job",
                    json={"force": False},
                )
                assert blocked_job.status_code == 200, blocked_job.text
                assert case.wait_job(blocked_job.json()["job_id"])["status"] == "failed"
                assert (
                    case.request("POST", "/api/content/ocr/scan", json=ocr).status_code
                    == 200
                )
                assert (
                    case.request(
                        "POST", "/api/speech-synthesis", json={"text": "Disabled new"}
                    ).status_code
                    == 503
                )
                for kind in ("caption", "conversation", "interactive"):
                    asyncio.run(case.ws(kind, disabled=True))
                assert case.calls() == counts
                case.record(
                    "Disabled switches reject direct HTTP/WS generation while durable results remain readable"
                )

            with case.process("backend", "mismatch"):
                counts = case.calls()
                mismatch = _explanation_error(case.explain("wrong-account"))
                assert (
                    mismatch and mismatch["code"] == "usage.temporarily_unavailable"
                ), mismatch
                assert case.calls() == counts
                case.record(
                    "Changing provider account invalidates approved binding before submission"
                )

            with case.process("backend", "budget"):
                case.control(text_ai="hold")
                calls_before = case.calls()["text_ai"]
                # Deep explanations reserve at least 2,400 micro-USD for their
                # 2,000-token output bound. The 4,000-micro-USD shared budget
                # admits one such hold; the fake vendor keeps it unsettled until
                # the competing request receives its denial.
                outcomes = asyncio.run(
                    race(2, "2", "last-budget", style="deep", hold=True)
                )
                assert outcomes.count(None) == 1, outcomes
                denial = next(error for error in outcomes if error)
                assert denial["code"] == "usage.quota_exhausted", denial
                assert "reset_at" not in denial["params"], denial
                assert case.calls()["text_ai"] == calls_before + 1
                case.control(text_ai="normal")
                # Receiving an HTTP body precedes ASGI scope cleanup. Do not
                # terminate the fixture process in the middle of its final
                # database commit before auditing graceful capacity release.
                case.wait_idle("budget competition")
                case.record(
                    "Two real requests compete for the final USD reservation; global block promises no reset time"
                )

            _check_asr_profiles(case)

            audit = case.command("audit")
            assert all(
                attempt["state"] == "settled" for attempt in audit["attempts"]
            ), audit["attempts"]
            assert all(not attempt["capacity_held"] for attempt in audit["attempts"])
            assert all(bucket["reserved"] == 0 for bucket in audit["buckets"])
            assert all(
                operation["capacity_state"] == "released"
                for operation in audit["operations"]
            ), audit["operations"]
            assert all(
                subject[key] == 0
                for subject in audit["capacity"]
                for key in (
                    "active_operations",
                    "active_attempts",
                    "active_voice",
                    "queued_jobs",
                )
            ), audit["capacity"]
            assert any(
                a["observed"] == {"billable_characters": 6} for a in audit["attempts"]
            )
            for task in ("asr-1", "fixture-file"):
                assert any(
                    a["provider_request_id"] == task
                    and a["observed"] == {"audio_seconds": "1"}
                    for a in audit["attempts"]
                ), audit["attempts"]
            text_receipts = [
                a
                for a in audit["attempts"]
                if a["observed"]
                == {
                    "uncached_input_tokens": 20,
                    "cached_input_tokens": 80,
                    "output_tokens": 10,
                }
            ]
            assert text_receipts and all(a["settled"] == 19 for a in text_receipts), (
                text_receipts
            )
            case.record(
                "Durable SQL audit: no leaked capacity/reservations; Unicode and decoded duration match independent expectations"
            )
        (tmp_path / "acceptance-evidence.json").write_text(
            json.dumps({"checks": case.checks, "audit": audit}, indent=2),
            encoding="utf-8",
        )
        print(
            json.dumps(
                {
                    "checks": case.checks,
                    "evidence": str(tmp_path / "acceptance-evidence.json"),
                }
            )
        )
    finally:
        case.client.close()
        if initialized:
            case.command("drop")
