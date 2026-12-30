"""Isolated process entrypoint for hosted usage acceptance.

Only explicit synthetic settings are accepted. Settings files and secret sources
are disabled before application imports. HTTP/WS traffic is redirected at the
transport boundary; unknown network hosts fail closed. Product routes, vendor
protocol parsers, authentication, storage and the SQL ledger remain real.
"""

from __future__ import annotations

import argparse
import asyncio
from contextlib import asynccontextmanager
import io
import json
import os
from pathlib import Path
import re
import socket
import sys
from urllib.parse import urlsplit, urlunsplit

from pydantic_settings.sources import DotEnvSettingsSource, SecretsSettingsSource

# Dotenv loads during source construction, before __call__ is invoked.
DotEnvSettingsSource._load_env_vars = lambda self: {}
DotEnvSettingsSource.__call__ = lambda self: {}
SecretsSettingsSource.__call__ = lambda self: {}
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

POSTGRES = "postgresql+asyncpg://postgres@127.0.0.1:55439/noquitlingo_usage_test"
WORKSPACE = "usage-fixture.cn-beijing.maas.aliyuncs.com"
SECOND_WORKSPACE = "second-fixture.ap-southeast-1.maas.aliyuncs.com"
ALIYUN_PHASES = {"publisher", "self_hosted", "mixed", "split"}
VOXTRAL_MODEL = "mistralai/Voxtral-Mini-4B-Realtime-2602"


def install_loopback_transport(port):
    import httpx
    import websockets.asyncio.client as ws

    allowed = {
        "api.deepseek.com",
        "paddleocr.aistudio-app.com",
        "api.deepgram.com",
        WORKSPACE,
        SECOND_WORKSPACE,
        "dashscope.aliyuncs.com",
        "usage-fixture.oss-cn-beijing.aliyuncs.com",
        "generativelanguage.googleapis.com",
        "usage-media.invalid",
        "93.184.216.34",  # Synthetic DNS answer; transport rewrites before connect.
    }
    resolve = socket.getaddrinfo

    def local_dns(host, *args, **kwargs):
        if host in {"usage-media.invalid", b"usage-media.invalid"}:
            return [
                (
                    socket.AF_INET,
                    socket.SOCK_STREAM,
                    socket.IPPROTO_TCP,
                    "",
                    ("93.184.216.34", 0),
                )
            ]
        if host not in {"127.0.0.1", "localhost", "::1", b"127.0.0.1", None}:
            raise RuntimeError("Acceptance blocked non-loopback network access")
        return resolve(host, *args, **kwargs)

    socket.getaddrinfo = local_dns
    send_async, send_sync, connect = (
        httpx.AsyncClient.send,
        httpx.Client.send,
        ws.connect,
    )

    def rewrite(url):
        parts = urlsplit(str(url))
        if parts.path == "/api-ws/v1/inference" and str(url) not in {
            f"wss://{host}/api-ws/v1/inference"
            for host in (WORKSPACE, SECOND_WORKSPACE)
        }:
            raise RuntimeError("Unexpected logical ASR WebSocket endpoint")
        if parts.hostname in allowed:
            if parts.scheme not in {"https", "wss"}:
                raise RuntimeError("Acceptance expected a secure logical endpoint")
            return urlunsplit(
                (
                    "ws" if parts.scheme in {"ws", "wss"} else "http",
                    f"127.0.0.1:{port}",
                    parts.path,
                    parts.query,
                    "",
                )
            )
        if parts.hostname not in {"127.0.0.1", "localhost", "::1"}:
            raise RuntimeError("Acceptance blocked unknown upstream")
        return str(url)

    async def async_send(self, request, *args, **kwargs):
        request.url = httpx.URL(rewrite(request.url))
        response = await send_async(self, request, *args, **kwargs)
        if response.headers.get("x-fixture-disconnect"):
            # Vendor has accepted and counted the POST. Lose its response
            # before any application code can observe the assigned task ID.
            await response.aclose()
            raise httpx.ReadError("Connection lost", request=request)
        return response

    def sync_send(self, request, *args, **kwargs):
        request.url = httpx.URL(rewrite(request.url))
        return send_sync(self, request, *args, **kwargs)

    class LoopbackConnect(connect):
        def __init__(self, uri, *args, **kwargs):
            target = rewrite(uri)
            # WebSocket Host changes on redirect. Preserve the logical workspace
            # independently of the Authorization header so the fixture can check both.
            host = urlsplit(str(uri)).hostname
            if host in {WORKSPACE, SECOND_WORKSPACE}:
                kwargs["additional_headers"] = {
                    **kwargs.get("additional_headers", {}),
                    "X-Fixture-Workspace": host,
                }
            kwargs["proxy"] = None
            # Vendor SDKs pass TLS options for the logical wss endpoint. The
            # redirected fixture connection is plaintext and stays on loopback.
            if target != str(uri) and target.startswith("ws://127.0.0.1:"):
                kwargs.pop("ssl", None)
                kwargs.pop("server_hostname", None)
            super().__init__(target, *args, **kwargs)

    httpx.AsyncClient.send, httpx.Client.send = async_send, sync_send
    ws.connect = LoopbackConnect


def asr_profiles(args) -> dict[str, str]:
    if args.phase == "unassigned":
        return {
            "ASR_MAIN_PROVIDER": "aliyun",
            "ASR_MAIN_WORKSPACE_HOST": WORKSPACE,
            "ASR_MAIN_API_KEY": "synthetic-main",
            "ASR_SHORT_API_KEY": "synthetic-short",
        }
    if args.phase in ALIYUN_PHASES:
        profiles = {
            "ASR_MAIN_PROVIDER": "aliyun",
            "ASR_MAIN_WORKSPACE_HOST": WORKSPACE,
            "ASR_MAIN_API_KEY": "synthetic-main",
            "ASR_MAIN_FEATURES": "live_cc,dictation,podcast_alignment,podcast_transcription",
        }
    else:
        profiles = {
            "ASR_LIVE_PROVIDER": "voxtral",
            "ASR_LIVE_ENDPOINT": f"ws://127.0.0.1:{args.upstream}/caption",
            "ASR_LIVE_REALTIME_MODEL": VOXTRAL_MODEL,
            "ASR_LIVE_FEATURES": "live_cc,dictation",
            "ASR_JOBS_PROVIDER": "worker",
            "ASR_JOBS_ENDPOINT": f"http://127.0.0.1:{args.upstream}/api/transcribe",
            "ASR_JOBS_API_KEY": "synthetic-worker",
            "ASR_JOBS_FEATURES": "podcast_transcription",
        }
    if args.phase == "publisher":
        profiles["ASR_MAIN_FILE_HOST"] = "dashscope.aliyuncs.com"
    if args.phase == "split":
        profiles.update(
            ASR_MAIN_FEATURES="live_cc,podcast_alignment,podcast_transcription",
            ASR_SECOND_PROVIDER="aliyun",
            ASR_SECOND_WORKSPACE_HOST=SECOND_WORKSPACE,
            ASR_SECOND_API_KEY="synthetic-second",
            ASR_SECOND_FEATURES="dictation",
        )
    if args.phase in {"publisher", "self_hosted"}:
        profiles["ASR_MAIN_FEATURES"] += ",clip"
    else:
        profiles.update(
            ASR_SHORT_PROVIDER="deepgram",
            ASR_SHORT_API_KEY="synthetic-short",
            ASR_SHORT_FEATURES="clip",
        )
    return profiles


def configure(args):
    # Also isolate direct invocations of this child before importing Settings.
    for name in tuple(os.environ):
        if name.upper().startswith("ASR_"):
            del os.environ[name]
    os.environ["NOQUITLINGO_ASR_PROCESS_ONLY"] = "1"
    os.environ["PYTHON_DOTENV_DISABLED"] = "1"

    from pydantic import SecretStr

    # The singleton must parse these flat operator keys on its first import.
    if "app.config" in sys.modules:
        raise RuntimeError("Settings loaded before isolated ASR configuration")
    os.environ.update(asr_profiles(args))
    os.environ["TRANSCRIPTION_SERVICE_API_KEYS"] = "synthetic-inbound"
    from app.config import settings

    root = args.root
    root.mkdir(parents=True, exist_ok=True)
    values = {
        "DATABASE_URL": POSTGRES,
        "USER_HOME": root,
        "CONTENT_ROOT": str(root / "content"),
        "JWT_SECRET_KEY": "usage-process-only-placeholder",
        "DEBUG": False,
        "AUTH_TURNSTILE_REQUIRED": False,
        "CONTENT_STORAGE_MIN_FREE_BYTES": 0,
        "USAGE_ENFORCEMENT": "on",
        "USAGE_PAID_PROVIDER_CALLS_ENABLED": True,
        "USAGE_PROVIDER_ACCOUNT_REF": "test",
        "USAGE_USER_MAX_ACTIVE_OPERATIONS": 2,
        "USAGE_GLOBAL_MAX_ACTIVE_OPERATIONS": 3,
        "USAGE_USER_MAX_ACTIVE_ATTEMPTS": 2,
        "USAGE_GLOBAL_MAX_ACTIVE_ATTEMPTS": 3,
        "LLM_PRIMARY_PROVIDER": "deepseek",
        "LLM_PRIMARY_API_KEY": SecretStr("synthetic"),
        # Keep the disclosed logical destination; the fixture rewrites all
        # actual network traffic at its transport boundary.
        "LLM_PRIMARY_BASE_URL": "https://api.deepseek.com/v1",
        "LLM_PRIMARY_MODEL": "fake-text",
        "GEMINI_API_KEY": "synthetic",
        "GEMINI_VOICE_MODEL_NAME": "fake-live",
        "DEEPGRAM_API_KEY": "synthetic",
        "SPEECH_SYNTHESIS_PROVIDER": "worker",
        "SPEECH_SYNTHESIS_ENABLED_PROVIDERS": ["worker"],
        "SPEECH_SYNTHESIS_WORKER_URL": f"http://127.0.0.1:{args.upstream}/speech",
        "SPEECH_SYNTHESIS_WORKER_API_KEY": "synthetic",
        "SPEECH_SYNTHESIS_EXPECTED_ENGINE_ID": "fake-speech",
        "PODCAST_MOBILE_TRANSCRIPTION_INPUT": (
            "publisher_url" if args.phase in ALIYUN_PHASES else "mobile_upload"
        ),
        "TRANSCRIPTION_STAGING_DIR": str(root / "staging"),
        "TRANSCRIPTION_STAGING_PUBLIC_BASE_URL": f"http://127.0.0.1:{args.port}",
        "REALTIME_CAPTION_USE_PROXY": False,
        "CONTENT_OCR_PROVIDER": "official_api",
        "BAIDU_AISTUDIO_ACCESS_TOKEN": "synthetic",
        "INTERACTIVE_TTS_ENABLED_PROVIDERS": ["deepgram_flux"],
        "INTERACTIVE_TTS_DEFAULT_PROFILE_ID": "deepgram-flux-default",
        "DEEPGRAM_FLUX_TTS_MODEL": "flux-synthetic-en",
        "PROXY_URL": "",
    }
    from app.services.usage.runtime import FEATURE_SETTINGS

    for feature, key in FEATURE_SETTINGS.items():
        values[key] = args.phase != "disabled"
    if args.phase in {"self_hosted", "mixed", "split", "unassigned"}:
        values["USAGE_ENFORCEMENT"] = "self_hosted"
    if args.phase == "mismatch":
        values["USAGE_PROVIDER_ACCOUNT_REF"] = "different-synthetic-account"
    settings.__dict__.update(values)
    write_configuration(args, settings)
    import app.core.db as core_db
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    core_db.engine = create_async_engine(
        POSTGRES,
        pool_size=1,
        max_overflow=0,
        pool_timeout=4,
        connect_args={"server_settings": {"search_path": args.schema}},
    )
    core_db.AsyncSessionLocal = async_sessionmaker(
        core_db.engine, expire_on_commit=False, autoflush=False
    )
    return settings, core_db


def write_configuration(args, settings):
    from tests.helpers.usage import fixed_estimate, text_profile

    profiles = []
    features = {}

    def add(
        feature,
        provider,
        endpoint,
        model,
        protocol,
        contract,
        names,
        unit,
        entity="request",
        options=None,
    ):
        profile = text_profile()
        profile.update(
            id=feature + str(len(profiles)),
            feature=feature,
            usage_contract=contract,
            billing_entity=entity,
        )
        profile["binding"].update(
            provider=provider,
            endpoint=endpoint,
            requested_model=model,
            returned_models=[model],
            protocol=protocol,
            allowed_options=options or {},
        )
        if provider in {"aliyun_official", "fun_asr"}:
            profile["binding"]["region"] = "cn-beijing"
        profile["meters"] = [
            {
                "name": name,
                "unit": "tokens"
                if name.endswith("tokens")
                else "seconds"
                if name.endswith("seconds")
                else "characters"
                if name == "billable_characters"
                else name,
                "rate": "0.001",
                "per_units": 1000,
                "quantity_kind": "decimal" if name.endswith("seconds") else "integer",
                "quantity_increment": "0.001" if name.endswith("seconds") else "1",
                "minimum_quantity": "0",
            }
            for name in names
        ]
        if feature == "text_ai":
            profile["meters"] = text_profile()["meters"]
            if args.phase == "budget":
                profile = fixed_estimate(profile)
        profiles.append(profile)
        limits = features.setdefault(
            feature,
            {
                "profile_ids": [],
                "unit": unit,
                "daily": 10000000,
                "monthly": 100000000,
                "starts_per_minute": 100,
                "max_input_units": 10000,
                "max_output_units": 2000,
                "max_duration_seconds": 20,
                "max_attempts_per_operation": 3,
            },
        )
        limits["profile_ids"].append(profile["id"])
        if feature in {"paid_speech", "ocr"}:
            limits["max_output_units"] = 100000
        if feature == "audio_transcription":
            limits["max_input_units"] = 20000
        if feature == "ocr":
            limits["max_input_units"] = 2000000

    base = f"http://127.0.0.1:{args.upstream}"
    add(
        "text_ai",
        "deepseek",
        settings.LLM_PRIMARY_BASE_URL,
        "fake-text",
        "chat_completions",
        "deepseek_chat_v1",
        ["uncached_input_tokens", "cached_input_tokens", "output_tokens"],
        "actions",
    )
    add(
        "paid_speech",
        "worker",
        base + "/speech/v1/synthesize",
        "fake-speech",
        "speech_synthesis",
        "tts_unicode_v1",
        ["billable_characters"],
        "characters",
    )
    add(
        "audio_transcription",
        "worker",
        base + "/api/transcribe",
        "transcription-worker-v1",
        "file_transcription",
        "verified_audio_duration_v1",
        ["audio_seconds"],
        "milliseconds",
        "task",
    )
    add(
        "audio_transcription",
        "aliyun_official",
        "https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription",
        "fun-asr",
        "publisher_url_transcription",
        "fun_asr_publisher_duration_v1",
        ["audio_seconds"],
        "milliseconds",
        "task",
    )
    add(
        "audio_transcription",
        "fun_asr",
        f"wss://{WORKSPACE}/api-ws/v1/inference",
        "fun-asr-realtime",
        "live_session",
        "pcm16_duration_v1",
        ["audio_seconds"],
        "milliseconds",
        "session",
    )
    add(
        "ocr",
        "paddle_official",
        "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs",
        "PaddleOCR-VL-1.6",
        "ocr_page",
        "ocr_page_v1",
        ["pages"],
        "pages",
        "task",
    )
    add(
        "realtime_captions",
        "voxtral",
        f"ws://127.0.0.1:{args.upstream}/caption",
        VOXTRAL_MODEL,
        "live_session",
        "pcm16_duration_v1",
        ["audio_seconds"],
        "milliseconds",
        "session",
    )
    add(
        "realtime_conversation",
        "gemini",
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
        "fake-live",
        "live_session",
        "gemini_live_bounded_v1",
        [
            "text_input_tokens",
            "text_output_tokens",
            "audio_input_tokens",
            "audio_output_tokens",
        ],
        "milliseconds",
        "session",
        {"context_window_tokens": ["1000"]},
    )
    add(
        "interactive_speech",
        "deepgram_flux",
        "wss://api.deepgram.com/v2/speak",
        "flux-synthetic-en",
        "live_session",
        "interactive_unicode_v1",
        ["billable_characters"],
        "characters",
        "utterance",
    )
    budget = "0.004" if args.phase == "budget" else "100"
    documents = {
        "prices": {"version": "process-v1", "profiles": profiles},
        "fx": {"version": "process-v1"},
        "limits": {
            "version": "process-v1",
            "budgets": {
                f"{scope}_{period}_usd": budget
                for scope in ("user", "global")
                for period in ("daily", "monthly")
            },
            "features": features,
        },
    }
    for name, value in documents.items():
        path = args.root / f"{name}.json"
        path.write_text(json.dumps(value), encoding="utf-8")
        setattr(
            settings,
            {
                "prices": "USAGE_PRICE_CATALOG_PATH",
                "fx": "USAGE_FX_CONFIG_PATH",
                "limits": "USAGE_LIMITS_CONFIG_PATH",
            }[name],
            path,
        )


async def database_action(args, core_db):
    import sqlalchemy as sa
    from sqlalchemy.ext.asyncio import create_async_engine
    import app.models.orm  # noqa: F401

    admin = create_async_engine(POSTGRES)
    try:
        if args.mode in {"init", "drop"}:
            async with admin.begin() as db:
                if args.mode == "drop":
                    await db.execute(sa.text(f'DROP SCHEMA "{args.schema}" CASCADE'))
                    return
                await db.execute(sa.text(f'CREATE SCHEMA "{args.schema}"'))
            async with core_db.engine.begin() as db:
                await db.run_sync(core_db.Base.metadata.create_all)
            from app.models.auth.user_orm import User
            from app.models.content.podcast_orm import (
                PodcastFeed,
                PodcastEpisode,
                PodcastFeedSubscription,
            )
            from app.services.core.auth import create_access_token

            async with core_db.AsyncSessionLocal() as db:
                db.add_all(
                    [
                        User(
                            id=i,
                            email=f"process-{i}@example.invalid",
                            hashed_password="synthetic",
                            is_active=True,
                            is_verified=i != 3,
                        )
                        for i in (1, 2, 3)
                    ]
                )
                feed = PodcastFeed(
                    rss_url="https://feed.invalid/test", title="Synthetic feed"
                )
                db.add(feed)
                await db.flush()
                db.add_all(
                    [
                        PodcastFeedSubscription(feed_id=feed.id, user_id=str(i))
                        for i in (1, 2, 3)
                    ]
                )
                transcript = (
                    "Hello from the synthetic alignment test. "
                    "This sentence has reliable timing anchors."
                )
                db.add_all(
                    [
                        PodcastEpisode(
                            id=i,
                            feed_id=feed.id,
                            guid=f"synthetic-{i}",
                            title=f"Synthetic episode {i}",
                            audio_url="https://usage-media.invalid/audio.wav",
                            rss_duration_seconds=1 if i == 4 else None,
                            transcript_status="completed" if i == 9 else "none",
                            transcript_text=transcript if i == 9 else None,
                            transcript_segments=[
                                {"start_time": 0, "end_time": 3, "text": transcript}
                            ]
                            if i == 9
                            else None,
                            transcript_revision="fixture-revision"
                            if i == 9
                            else "missing",
                        )
                        for i in range(1, 10)
                    ]
                )
                await db.commit()
            result = {
                "tokens": {
                    str(i): create_access_token({"sub": str(i), "token_version": 0})[0]
                    for i in (1, 2, 3)
                }
            }
        elif args.mode == "reconcile":
            from app.services.usage.recovery import reconcile_once

            result = {"reconciled": await reconcile_once()}
        else:
            from app.models.usage.orm import (
                UsageAttempt,
                UsageBucket,
                UsageOperation,
                UsageSubject,
            )

            async with core_db.AsyncSessionLocal() as db:
                result = {
                    "attempts": [
                        {
                            "id": a.id,
                            "operation_id": a.operation_id,
                            "state": a.state,
                            "capacity_held": a.capacity_held,
                            "reserved": a.reserved_micro_usd,
                            "settled": a.settled_micro_usd,
                            "observed": a.observed_quantities,
                            "provider_request_id": a.provider_request_id,
                        }
                        for a in await db.scalars(sa.select(UsageAttempt))
                    ],
                    "buckets": [
                        {
                            "subject": b.subject_id,
                            "meter": b.meter,
                            "used": b.used,
                            "reserved": b.reserved,
                        }
                        for b in await db.scalars(sa.select(UsageBucket))
                    ],
                    "operations": [
                        {
                            "id": op.id,
                            "feature": op.feature,
                            "state": op.state,
                            "capacity_state": op.capacity_state,
                        }
                        for op in await db.scalars(sa.select(UsageOperation))
                    ],
                    "capacity": [
                        {
                            "subject": subject.id,
                            "active_operations": subject.active_operations,
                            "active_attempts": subject.active_attempts,
                            "active_voice": subject.active_voice,
                            "queued_jobs": subject.queued_jobs,
                        }
                        for subject in await db.scalars(sa.select(UsageSubject))
                    ],
                }
        args.output.write_text(json.dumps(result), encoding="utf-8")
    finally:
        await core_db.engine.dispose()
        await admin.dispose()


def backend_app(settings, core_db):
    from app.app_factory import create_app
    from app.services.content.runtime import ContentRuntime
    from app.services.content.ocr.content_ocr_service import (
        ContentOcrService,
        ContentOcrNotFound,
        ResolvedContentOcrTarget,
    )
    from app.services.content.ocr.paddle_vl_official_api import (
        PaddleOcrVlOfficialApiProvider,
    )
    from PIL import Image

    # A deterministic owned local comic substitutes only the content-source
    # boundary. The real route, OCR wire client, result store and usage remain.
    class FixtureOcr(ContentOcrService):
        async def _resolve_target(self, source_id, target, db, *, user_id):
            if user_id != "1" or source_id != "comic:process-fixture:0":
                raise ContentOcrNotFound("Fixture is not owned by this user")
            await db.close()
            return ResolvedContentOcrTarget(
                "comic",
                source_id,
                "process-fixture",
                "fixture.cbz",
                None,
                int(target.id),
                target,
            )

        @asynccontextmanager
        async def _scan_image(self, resolved, *, user_id, db):
            buffer = io.BytesIO()
            Image.new("RGB", (400, 400), "white").save(buffer, format="PNG")
            yield buffer.getvalue(), "image/png"

    @asynccontextmanager
    async def lifespan(app):
        runtime = await ContentRuntime.create(settings, core_db.AsyncSessionLocal)
        runtime.ocr = FixtureOcr(
            ocr_provider=PaddleOcrVlOfficialApiProvider(
                api_token="synthetic", poll_interval_seconds=0.01
            )
        )
        app.state.content_runtime = runtime
        yield
        await runtime.aclose()
        from app.services.voice.speech_synthesis.configured import (
            speech_synthesis_service,
        )

        await speech_synthesis_service.aclose()
        await core_db.engine.dispose()

    app = create_app()
    app.router.lifespan_context = lifespan
    return app


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "mode", choices=["upstream", "backend", "init", "drop", "audit", "reconcile"]
    )
    parser.add_argument("--schema", default="usage_process_placeholder")
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--port", type=int, default=55441)
    parser.add_argument("--upstream", type=int, default=55440)
    parser.add_argument(
        "--phase",
        default="enabled",
        choices=[
            "enabled",
            "disabled",
            "mismatch",
            "budget",
            "publisher",
            "self_hosted",
            "mixed",
            "split",
            "unassigned",
        ],
    )
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"usage_process_[a-f0-9]{12}", args.schema):
        parser.error("A unique acceptance-owned schema is required")
    import uvicorn

    if args.mode == "upstream":
        from tests.helpers.usage_process_upstream import make_upstream

        uvicorn.run(
            make_upstream(args.upstream),
            host="127.0.0.1",
            port=args.upstream,
            log_level="warning",
        )
        return
    install_loopback_transport(args.upstream)
    settings, core_db = configure(args)
    if args.mode == "backend":
        app = backend_app(settings, core_db)
        uvicorn.run(
            app,
            host="127.0.0.1",
            port=args.port,
            log_level="warning",
        )
    else:
        asyncio.run(database_action(args, core_db))


if __name__ == "__main__":
    main()
