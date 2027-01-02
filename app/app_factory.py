import asyncio
import ipaddress
import logging
import os
import socket
import time
from contextlib import asynccontextmanager
from datetime import datetime
from urllib.parse import parse_qs, urlparse

from fastapi import FastAPI, Request
from fastapi import status as http_status
from fastapi.exceptions import RequestValidationError
from fastapi import HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.convertors import PathConvertor, register_url_convertor
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.requests import ClientDisconnect

from app.api.router import api_router
from app.config import settings
from app.core.native_api import NativeApiMiddleware
from app.core.outbound_tls import verified_env_tls_context, verified_public_tls_context
from app.models.core.schemas import ErrorResponse, RemoteLog
from app.services.core.access_log_filter import (
    redact_sensitive_access_path,
    redact_sensitive_validation_errors,
)
from app.services.content.podcast.clip_asr import resolve_clip_asr
from app.services.core.auth import authenticate_token
from app.services.policy.loader import policy_lifespan
from app.services.core.deployment_runtime import (
    DeploymentMiddleware,
    current as current_deployment,
    deployment_lifespan,
    producer_sleep,
)
from app.services.dictionary.resource_service import dictionary_resource_service
from app.services.dictionary.managed_service import (
    create_managed_dictionary_service_controller,
)
from app.services.core.log_collector import (
    LogCategory,
    LogEntry,
    LogLevel,
    LogSource,
    detect_category,
    log_collector,
)
from app.services.core.backend_sentry import (
    BackendSentryMiddleware,
    backend_sentry_lifespan,
)
from app.services.core.operations_health import (
    OperationsAuthMiddleware,
    operations_lifespan,
)
from app.services.core.observability import (
    ApplicationError,
    bind_request_context,
    get_request_id,
    log_event,
    new_request_id,
    report_exception,
    reset_request_context,
)

logger = logging.getLogger(__name__)
request_duration_logger = logging.getLogger("app.request_duration")
REQUEST_DURATION_EXCLUDED_PATHS = {"/health", "/api/verify/health"}
DIAGNOSTIC_EXPOSE_HEADERS = [
    "X-App-Process-Time-Ms",
    "X-NoQuitLingo-Local-Retention",
    "X-NoQuitLingo-Content-Key",
    "X-NoQuitLingo-Content-Revision",
    "Content-Length",
    "Content-Range",
    "Accept-Ranges",
    "Retry-After",
    "ETag",
    "Last-Modified",
    "X-NoQuitLingo-Synthesis-Provider",
    "X-NoQuitLingo-Synthesis-Model",
    "X-NoQuitLingo-Synthesis-Request-Id",
    "X-NoQuitLingo-Audio-Sample-Rate-Hz",
    "X-NoQuitLingo-Audio-Channels",
    "X-Request-ID",
]
CACHE_SWEEP_INTERVAL_SECONDS = 60

cache_service = None
swr_cache = None
sweep_in_memory_caches = None


def _is_debug_enabled() -> bool:
    return bool(settings.DEBUG)


def _database_target_label() -> str:
    raw_url = str(settings.DATABASE_URL or "").strip()
    if not raw_url:
        return "<empty DATABASE_URL>"

    try:
        parsed = urlparse(raw_url)
    except Exception:
        return "<unparseable DATABASE_URL>"

    scheme = parsed.scheme or "unknown"
    if scheme.startswith("sqlite"):
        memory = parsed.path.lstrip("/") in {"", ":memory:", "file::memory:"} or (
            parse_qs(parsed.query).get("mode") == ["memory"]
        )
        return f"{scheme}:<{'memory' if memory else 'file'}>"

    host = parsed.hostname or "<host>"
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"

    try:
        port = parsed.port
    except ValueError:
        port = None

    port_part = f":{port}" if port is not None else ""
    database = parsed.path.lstrip("/")
    database_part = f"/{database}" if database else ""
    return f"{scheme}://{host}{port_part}{database_part}"


def _format_startup_exception(exc: Exception) -> str:
    # Driver messages may contain paths, credentials or statement parameters.
    return type(exc).__name__


async def _check_startup_database_ready() -> bool:
    target = _database_target_label()
    try:
        from sqlalchemy import text

        from app.core.db import AsyncSessionLocal

        async with AsyncSessionLocal() as db:
            await db.execute(text("SELECT 1"))
    except Exception as exc:
        guidance = (
            "Check local data directory permissions and available disk space, "
            "then restart the backend."
            if target.startswith("sqlite")
            else "Start PostgreSQL or update DATABASE_URL, run "
            "`uv run alembic upgrade head`, then restart the backend."
        )
        log_event(
            logger,
            "database.startup.unavailable",
            level=logging.WARNING,
            message=(
                f"Database is not reachable at {target}. DB-backed startup tasks "
                f"are disabled for this process. {guidance} "
                f"Error: {_format_startup_exception(exc)}"
            ),
        )
        return False

    logger.info("Database connectivity check passed: target=%s", target)
    return True


async def _reconcile_stale_podcast_transcription_jobs() -> int:
    from app.core.db import AsyncSessionLocal
    from app.services.content.podcast.podcast_transcription_service import (
        mark_stale_transcription_jobs_interrupted,
    )

    async with AsyncSessionLocal() as db:
        return await mark_stale_transcription_jobs_interrupted(db=db)


async def _create_content_runtime(policies):
    from app.core.db import AsyncSessionLocal
    from app.services.content.runtime import ContentRuntime

    return await ContentRuntime.create(settings, AsyncSessionLocal, policies=policies)


async def _start_content_upload_recovery(runtime):
    # The same owner serves subsequent requests, including session mutation locks.
    # A recovery failure leaves HTTP upload admission disabled for this startup.
    module = runtime.uploads
    deployment = current_deployment()
    if deployment is not None and deployment.overlap:
        # Live predecessor work remains authoritative. Do not reset journals,
        # truncate receiving files or reschedule its jobs during overlap.
        runtime.start_maintenance()
        return module, 0
    if deployment is None:
        resumed_uploads = await runtime.recover()
    else:
        with deployment.own_work():
            resumed_uploads = await runtime.recover()
    return module, resumed_uploads


async def _ensure_startup_local_schema() -> bool:
    if not settings.DESKTOP_LOCAL_SCHEMA_AUTO_CREATE:
        return True

    from app.db.local_schema import (
        ensure_local_sqlite_schema,
        is_desktop_local_sqlite_database,
    )

    if not is_desktop_local_sqlite_database(
        database_url=settings.DATABASE_URL,
        local_database_path=settings.NOQUITLINGO_LOCAL_DATABASE_PATH,
    ):
        return True

    try:
        from app.core.db import engine

        await ensure_local_sqlite_schema(
            engine,
            schema_marker=settings.DESKTOP_LOCAL_SCHEMA_MARKER,
        )
    except Exception as exc:
        log_event(
            logger,
            "database.local_schema.startup_failed",
            level=logging.WARNING,
            message=(
                "Desktop local SQLite schema initialization failed for "
                f"{_database_target_label()}. DB-backed startup tasks are disabled "
                f"for this process. Error: {_format_startup_exception(exc)}"
            ),
        )
        return False

    return True


def _ensure_cache_services():
    global cache_service, swr_cache
    if cache_service is None:
        from app.services.core.cache_service import (
            cache_service as imported_cache_service,
        )

        cache_service = imported_cache_service
    if swr_cache is None:
        from app.services.core.swr_cache import swr_cache as imported_swr_cache

        swr_cache = imported_swr_cache
    return cache_service, swr_cache


async def _run_cache_sweep_once() -> dict[str, int]:
    global sweep_in_memory_caches

    active_cache_service, active_swr_cache = _ensure_cache_services()
    if sweep_in_memory_caches is None:
        from app.services.learning.sentence_study_service import (
            sweep_in_memory_caches as imported_sweep_in_memory_caches,
        )

        sweep_in_memory_caches = imported_sweep_in_memory_caches

    api_removed = await active_cache_service.evict_expired()
    version_removed = await active_cache_service.prune_version_store()
    swr_removed = await active_swr_cache.evict_expired()
    llm_counts = sweep_in_memory_caches()
    return {
        "api_expired": api_removed,
        "version_orphans": version_removed,
        "swr_expired": swr_removed,
        "llm_expired": sum(llm_counts.values()),
    }


async def _run_cache_sweep_periodically(
    *, interval_seconds: int = CACHE_SWEEP_INTERVAL_SECONDS
) -> None:
    interval = max(int(interval_seconds), 1)
    while True:
        await asyncio.sleep(interval)
        try:
            counts = await _run_cache_sweep_once()
            if any(counts.values()):
                logger.info(
                    "Cache sweep: api_expired=%s version_orphans=%s swr_expired=%s llm_expired=%s",
                    counts["api_expired"],
                    counts["version_orphans"],
                    counts["swr_expired"],
                    counts["llm_expired"],
                )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            report_exception(logger, "cache.sweep_failed", exc)


def _report_background_task_failure(task: asyncio.Task) -> None:
    if not task.cancelled():
        exc = task.exception()
        if exc is not None:
            report_exception(logger, "background.task_failed", exc)


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with (
        deployment_lifespan(settings) as deployment,
        backend_sentry_lifespan(settings),
        policy_lifespan(app),
    ):
        try:
            async with _owned_application_lifespan(app), operations_lifespan(settings):
                if deployment is not None:
                    if (
                        not app.state.database_ready
                        or app.state.content_upload_module is None
                    ):
                        raise RuntimeError("Managed App failed application readiness")
                    deployment.serving()
                yield
        except Exception as exc:
            report_exception(logger, "application.lifecycle_failed", exc)
            raise


@asynccontextmanager
async def _owned_application_lifespan(app: FastAPI):
    # An outer owner also runs when later startup fails or shutdown is canceled.
    # In particular, SDK clients must outlive canceled native preparation jobs.
    app.state.content_upload_module = None
    app.state.content_runtime = None
    runtime = await _create_content_runtime(app.state.policies)
    app.state.content_runtime = runtime
    deployment = current_deployment()
    if deployment is not None:
        deployment.work_providers.append(runtime.deployment_work)
    try:
        async with _application_lifespan(app):
            yield
    finally:
        app.state.content_upload_module = None
        app.state.content_runtime = None
        try:
            await runtime.aclose()
        finally:
            from app.services.transcription import shutdown_engine

            await asyncio.to_thread(shutdown_engine)


@asynccontextmanager
async def _application_lifespan(app: FastAPI):
    # Load the CA bundle before accepting requests, not on the auth/media event loop.
    # Social sign-in always verifies TLS, independently of the podcast setting.
    if settings.OUTBOUND_SSL_VERIFY or settings.AUTH_SOCIAL_PUBLIC_ORIGIN:
        await asyncio.to_thread(verified_public_tls_context)

    background_tasks: list[tuple[str, asyncio.Task]] = []
    deployment = current_deployment()

    def background_task(name, factory):
        if deployment is not None:
            return deployment.start_background(name, factory)
        return asyncio.create_task(factory())

    managed_dictionary_controller = None
    content_upload_module = None
    input_listener_started = False
    aui_input_service = None

    if (
        settings.DICTIONARY_QUERY_MODE or ""
    ).strip().lower() == "remote" and settings.DICTIONARY_SERVICE_MANAGED:
        managed_dictionary_controller = create_managed_dictionary_service_controller()

    if (
        managed_dictionary_controller is not None
        and managed_dictionary_controller.should_manage_locally()
    ) or resolve_clip_asr(settings) is not None:
        try:
            await asyncio.to_thread(verified_env_tls_context)
        except OSError:
            # An invalid optional CA must not disable unrelated routes or fall back
            # to public roots. The probe/clip will retry with the configured trust.
            logger.warning("Startup: could not preload dictionary/clip CA trust.")

    if managed_dictionary_controller is not None:
        await managed_dictionary_controller.start_if_needed()

    logger.info("Startup: Initiating dictionary loading in background...")
    dictionary_load_task = asyncio.create_task(dictionary_resource_service.load())
    background_tasks.append(("dictionary_loader", dictionary_load_task))

    database_ready = await _check_startup_database_ready()
    if database_ready:
        database_ready = await _ensure_startup_local_schema()
    app.state.database_ready = database_ready

    if database_ready and settings.USAGE_ENFORCEMENT == "on":
        from app.services.usage.recovery import run_recovery

        background_tasks.append(
            (
                "hosted_usage_recovery",
                background_task("hosted_usage_recovery", run_recovery),
            )
        )

    if database_ready and not (deployment is not None and deployment.overlap):
        try:
            interrupted_jobs = await _reconcile_stale_podcast_transcription_jobs()
            if interrupted_jobs:
                logger.info(
                    "Interrupted %s stale Podcast transcription job(s) during startup.",
                    interrupted_jobs,
                )
        except Exception as exc:
            log_event(
                logger,
                "podcast.transcription.startup_reconciliation_failed",
                level=logging.WARNING,
                message=(
                    "Podcast transcription stale-job reconciliation failed: "
                    f"{_format_startup_exception(exc)}"
                ),
            )

    if database_ready:
        try:
            (
                content_upload_module,
                resumed_uploads,
            ) = await _start_content_upload_recovery(app.state.content_runtime)
            app.state.content_upload_module = content_upload_module
            if resumed_uploads:
                logger.info(
                    "Resumed %s managed content upload operation(s) during startup.",
                    resumed_uploads,
                )
        except Exception as exc:
            log_event(
                logger,
                "content.upload.startup_reconciliation_failed",
                level=logging.WARNING,
                message=(
                    "Managed content upload startup reconciliation failed: "
                    f"{_format_startup_exception(exc)}"
                ),
            )

    if settings.AUI_ENABLED:
        from app.services.aui.aui_input import input_service

        aui_input_service = input_service
        if database_ready:
            await aui_input_service.start_listener()
            input_listener_started = True
        else:
            logger.info(
                "Skipping AUI Postgres listener because the database was unavailable at startup."
            )
    else:
        logger.info("AUI is disabled; skipping AUI Postgres listener startup.")

    from app.services.content.podcast.discovery.service import (
        podcast_discovery_service,
    )
    from app.services.content.podcast.podcast_service import podcast_service
    from app.services.content.podcast.podcast_artwork_cache_service import (
        cleanup_podcast_artwork_cache,
    )
    from app.services.content.comic.comic_page_variant_service import (
        cleanup_comic_page_cache,
    )

    podcast_refresher_task = background_task(
        "podcast_cache_refresher",
        lambda: podcast_service.start_cache_refresher(initial_delay=3600),
    )
    background_tasks.append(("podcast_cache_refresher", podcast_refresher_task))

    app.state.podcast_episode_importer = None
    if database_ready:
        from app.core.db import AsyncSessionLocal
        from app.services.content.podcast.podcast_episode_import import (
            PodcastEpisodeImporter,
        )

        episode_importer = PodcastEpisodeImporter(
            AsyncSessionLocal, podcast_service.feed.refresh_runner
        )
        app.state.podcast_episode_importer = episode_importer
        name = "podcast_episode_import"
        background_tasks.append((name, background_task(name, episode_importer.run)))

    podcast_auto_refresh_interval = int(
        settings.PODCAST_AUTO_REFRESH_INTERVAL_SECONDS or 0
    )
    if settings.PODCAST_AUTO_REFRESH_ENABLED and podcast_auto_refresh_interval > 0:
        if database_ready:
            podcast_auto_refresh_task = background_task(
                "podcast_subscribed_feed_auto_refresh",
                lambda: podcast_service.start_subscribed_feed_auto_refresher(
                    interval_seconds=podcast_auto_refresh_interval,
                    initial_delay=int(
                        settings.PODCAST_AUTO_REFRESH_STARTUP_DELAY_SECONDS or 0
                    ),
                ),
            )
            background_tasks.append(
                ("podcast_subscribed_feed_auto_refresh", podcast_auto_refresh_task)
            )
        else:
            logger.info(
                "Skipping subscribed podcast feed auto-refresh because the database was unavailable at startup."
            )

    audiobook_refresh_interval = int(
        settings.AUDIOBOOK_RSS_AUTO_REFRESH_INTERVAL_SECONDS or 0
    )
    if settings.AUDIOBOOK_RSS_AUTO_REFRESH_ENABLED and audiobook_refresh_interval > 0:
        if database_ready:
            from app.core.db import AsyncSessionLocal
            from app.services.content.audiobook.feed_module import (
                AudiobookFeedModule,
            )

            audiobook_feed_module = AudiobookFeedModule(AsyncSessionLocal)
            audiobook_refresh_task = background_task(
                "audiobook_rss_auto_refresh",
                lambda: audiobook_feed_module.start_auto_refresher(
                    interval_seconds=audiobook_refresh_interval,
                    initial_delay_seconds=int(
                        settings.AUDIOBOOK_RSS_AUTO_REFRESH_STARTUP_DELAY_SECONDS or 0
                    ),
                ),
            )
            background_tasks.append(
                ("audiobook_rss_auto_refresh", audiobook_refresh_task)
            )
        else:
            logger.info(
                "Skipping RSS audiobook auto-refresh because the database was unavailable at startup."
            )

    content_index_scan_interval = int(settings.CONTENT_INDEX_SCAN_INTERVAL_SECONDS or 0)
    index_service = getattr(app.state.content_runtime, "content_index", None)
    if (
        database_ready
        and content_upload_module is not None
        and index_service is not None
    ):
        if settings.CONTENT_INDEX_STARTUP_PREWARM_ENABLED:
            content_index_prewarm_task = background_task(
                "content_index_prewarm", index_service.startup_prewarm
            )
            background_tasks.append(
                ("content_index_prewarm", content_index_prewarm_task)
            )

        if content_index_scan_interval > 0:
            content_index_periodic_task = background_task(
                "content_index_periodic", index_service.periodic_scan
            )
            background_tasks.append(
                ("content_index_periodic", content_index_periodic_task)
            )
    elif (
        settings.CONTENT_INDEX_STARTUP_PREWARM_ENABLED
        or content_index_scan_interval > 0
    ):
        logger.info(
            "Skipping managed build maintenance because content startup is not ready."
        )

    if database_ready:
        from app.core.db import AsyncSessionLocal
        from app.services.learning.sentence_study_service import sentence_study_service

        async def log_context_explain_cache_status():
            await asyncio.sleep(2)
            try:
                async with AsyncSessionLocal() as db:
                    stats = await sentence_study_service.get_explain_cache_stats(db)
                    entries = int(stats.get("entries", 0))
                    approx_bytes = int(stats.get("approx_bytes", 0))
                    approx_mb = approx_bytes / (1024 * 1024)
                    logger.info(
                        "Context explanation cache status: entries=%s, approx_text_size=%.2f MB",
                        entries,
                        approx_mb,
                    )
            except Exception as e:
                report_exception(logger, "cache.context_status_failed", e)

            if not settings.EXPLAIN_CACHE_AUTO_CLEANUP_ENABLED:
                logger.info(
                    "Context explanation cache auto-cleanup is disabled. Set EXPLAIN_CACHE_AUTO_CLEANUP_ENABLED=true to enable periodic cleanup."
                )

        cache_status_task = asyncio.create_task(log_context_explain_cache_status())
        background_tasks.append(("context_explain_cache_status", cache_status_task))
    else:
        logger.info(
            "Skipping context explanation cache status because the database was unavailable at startup."
        )

    cache_sweep_task = asyncio.create_task(_run_cache_sweep_periodically())
    background_tasks.append(("cache_sweep", cache_sweep_task))

    if settings.TRANSCRIPTION_ALIGNED_KEEP_MODELS_LOADED:
        from app.services.transcription import run_idle_model_cleanup

        background_tasks.append(
            (
                "transcription_idle_cleanup",
                asyncio.create_task(run_idle_model_cleanup()),
            )
        )

    from app.services.core.runtime_diagnostics import (
        log_runtime_census,
        run_event_loop_lag_monitor,
        run_runtime_census_periodically,
    )

    active_cache_service, active_swr_cache = _ensure_cache_services()

    runtime_census_task = asyncio.create_task(
        run_runtime_census_periodically(
            active_cache_service,
            active_swr_cache,
        )
    )
    background_tasks.append(("runtime_cache_census", runtime_census_task))

    event_loop_lag_task = asyncio.create_task(
        run_event_loop_lag_monitor(
            active_cache_service,
            active_swr_cache,
        )
    )
    background_tasks.append(("event_loop_lag_monitor", event_loop_lag_task))

    if database_ready:
        from app.core.db import engine
        from app.db.pragmas import is_sqlite_memory_url

        if engine.dialect.name == "sqlite" and not is_sqlite_memory_url(
            settings.DATABASE_URL
        ):
            from app.db.sqlite_maintenance import run_sqlite_maintenance

            background_tasks.append(
                (
                    "sqlite_maintenance",
                    asyncio.create_task(run_sqlite_maintenance(engine)),
                )
            )

    comic_page_cache_cleanup_interval = int(
        settings.COMIC_PAGE_CACHE_CLEANUP_INTERVAL_SECONDS or 0
    )
    if (
        settings.COMIC_PAGE_CACHE_STARTUP_CLEANUP_ENABLED
        or comic_page_cache_cleanup_interval > 0
    ):

        async def run_comic_page_cache_cleanup():
            if settings.COMIC_PAGE_CACHE_STARTUP_CLEANUP_ENABLED:
                await producer_sleep(120)
            elif comic_page_cache_cleanup_interval > 0:
                await producer_sleep(comic_page_cache_cleanup_interval)

            while True:
                try:
                    from app.services.core.storage_work import drain_task

                    cleanup = asyncio.create_task(
                        asyncio.to_thread(cleanup_comic_page_cache)
                    )
                    try:
                        stats = await asyncio.shield(cleanup)
                    except asyncio.CancelledError:
                        await drain_task(cleanup)
                        raise
                    if stats.deleted_files or stats.deleted_bytes:
                        logger.info(
                            "Comic page cache cleanup finished: scanned=%s deleted=%s bytes=%s retained_bytes=%s",
                            stats.scanned_files,
                            stats.deleted_files,
                            stats.deleted_bytes,
                            stats.retained_bytes,
                        )
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    report_exception(logger, "cache.comic_cleanup_failed", e)

                if comic_page_cache_cleanup_interval <= 0:
                    break
                await producer_sleep(comic_page_cache_cleanup_interval)

        comic_page_cache_cleanup_task = background_task(
            "comic_page_cache_cleanup", run_comic_page_cache_cleanup
        )
        background_tasks.append(
            ("comic_page_cache_cleanup", comic_page_cache_cleanup_task)
        )

    podcast_artwork_cache_cleanup_interval = max(
        int(settings.PODCAST_ARTWORK_CACHE_CLEANUP_INTERVAL_SECONDS or 0),
        0,
    )
    if (
        settings.PODCAST_ARTWORK_CACHE_STARTUP_CLEANUP_ENABLED
        or podcast_artwork_cache_cleanup_interval > 0
    ):

        async def run_podcast_artwork_cache_cleanup():
            if settings.PODCAST_ARTWORK_CACHE_STARTUP_CLEANUP_ENABLED:
                await producer_sleep(120)
            elif podcast_artwork_cache_cleanup_interval > 0:
                await producer_sleep(podcast_artwork_cache_cleanup_interval)

            while True:
                try:
                    from app.services.core.storage_work import drain_task

                    cleanup = asyncio.create_task(
                        asyncio.to_thread(cleanup_podcast_artwork_cache)
                    )
                    try:
                        stats = await asyncio.shield(cleanup)
                    except asyncio.CancelledError:
                        await drain_task(cleanup)
                        raise
                    if stats.deleted_files or stats.deleted_bytes:
                        logger.info(
                            "Podcast artwork cache cleanup finished: scanned=%s deleted=%s bytes=%s retained_bytes=%s",
                            stats.scanned_files,
                            stats.deleted_files,
                            stats.deleted_bytes,
                            stats.retained_bytes,
                        )
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    report_exception(logger, "cache.podcast_artwork_cleanup_failed", e)

                if podcast_artwork_cache_cleanup_interval <= 0:
                    break
                await producer_sleep(podcast_artwork_cache_cleanup_interval)

        podcast_artwork_cache_cleanup_task = background_task(
            "podcast_artwork_cache_cleanup", run_podcast_artwork_cache_cleanup
        )
        background_tasks.append(
            (
                "podcast_artwork_cache_cleanup",
                podcast_artwork_cache_cleanup_task,
            )
        )

    if database_ready and settings.EXPLAIN_CACHE_AUTO_CLEANUP_ENABLED:
        retention_days = max(int(settings.EXPLAIN_CACHE_RETENTION_DAYS or 14), 1)
        interval_days = max(int(settings.EXPLAIN_CACHE_CLEANUP_INTERVAL_DAYS or 14), 1)

        logger.info(
            "Context explanation cache auto-cleanup enabled: retention_days=%s, interval_days=%s",
            retention_days,
            interval_days,
        )

        async def run_context_explain_cache_cleanup():
            await producer_sleep(300)
            interval_seconds = interval_days * 24 * 60 * 60
            while True:
                try:
                    async with AsyncSessionLocal() as db:
                        deleted = (
                            await sentence_study_service.cleanup_stale_explain_cache(
                                db, retention_days=retention_days
                            )
                        )
                        logger.info(
                            "Context explanation cache cleanup finished: deleted=%s",
                            deleted,
                        )
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    report_exception(logger, "cache.context_cleanup_failed", e)

                await producer_sleep(interval_seconds)

        explain_cache_cleanup_task = background_task(
            "context_explain_cache_cleanup", run_context_explain_cache_cleanup
        )
        background_tasks.append(
            ("context_explain_cache_cleanup", explain_cache_cleanup_task)
        )
    elif settings.EXPLAIN_CACHE_AUTO_CLEANUP_ENABLED:
        logger.info(
            "Skipping context explanation cache auto-cleanup because the database was unavailable at startup."
        )

    for _task_name, task in background_tasks:
        task.add_done_callback(_report_background_task_failure)

    yield

    for task_name, task in background_tasks:
        if task.done():
            continue
        task.cancel()

    for task_name, task in background_tasks:
        if task.done():
            continue
        try:
            await asyncio.wait_for(task, timeout=3.0)
        except (asyncio.CancelledError, asyncio.TimeoutError):
            logger.info(f"Background task cancelled during shutdown: {task_name}")
        except Exception as e:
            report_exception(
                logger, "background.shutdown_failed", e, fields={"task": task_name}
            )

    try:
        await log_runtime_census(
            active_cache_service,
            active_swr_cache,
            reason="shutdown",
        )
    except Exception as exc:
        report_exception(logger, "runtime.shutdown_census_failed", exc)

    if input_listener_started and aui_input_service is not None:
        await aui_input_service.stop_listener()
    if managed_dictionary_controller is not None:
        await managed_dictionary_controller.stop()
    from app.services.voice.speech_synthesis.configured import (
        speech_synthesis_service,
    )

    await speech_synthesis_service.aclose()
    await podcast_discovery_service.aclose()
    await dictionary_resource_service.shutdown()


def register_exception_handlers(app: FastAPI) -> None:
    def _resolve_request_id(request: Request) -> str:
        request_id = getattr(request.state, "request_id", None)
        return str(request_id or get_request_id() or new_request_id())

    def _route_path(request: Request) -> str:
        route = request.scope.get("route")
        return str(getattr(route, "path", None) or "<unresolved>")

    def _http_error_contract(status_code: int) -> tuple[str, str, bool]:
        contracts = {
            400: ("request.invalid", "The request could not be completed.", False),
            401: ("auth.authentication_required", "Sign-in is required.", False),
            403: ("auth.forbidden", "This action is not allowed.", False),
            404: ("resource.not_found", "The requested resource was not found.", False),
            405: (
                "request.method_not_allowed",
                "This request method is not allowed.",
                False,
            ),
            408: ("network.timeout", "The request timed out.", True),
            409: (
                "resource.conflict",
                "The request conflicts with current state.",
                False,
            ),
            413: ("upload.too_large", "The upload is too large.", False),
            422: ("request.validation", "Request validation failed.", False),
            429: (
                "service.rate_limited",
                "The service is busy. Try again later.",
                True,
            ),
        }
        if status_code >= 500:
            return (
                "service.unavailable",
                "The service could not complete this request. Try again later.",
                True,
            )
        return contracts.get(
            status_code,
            ("request.failed", "The request could not be completed.", False),
        )

    @app.exception_handler(ApplicationError)
    async def application_error_handler(request: Request, exc: ApplicationError):
        request_id = _resolve_request_id(request)
        level = logging.ERROR if exc.status_code >= 500 else logging.WARNING
        report_exception(
            logger,
            "http.application_error",
            exc,
            level=level,
            fields={
                "method": request.method,
                "route": _route_path(request),
            },
        )

        return JSONResponse(
            status_code=exc.status_code,
            headers={**exc.headers, "X-Request-ID": request_id},
            content=ErrorResponse(
                error=exc.code,
                message=exc.safe_message,
                params=exc.safe_params,
                retryable=exc.retryable,
                request_id=request_id,
            ).model_dump(mode="json"),
        )

    @app.exception_handler(StarletteHTTPException)
    async def http_exception_handler(request: Request, exc: StarletteHTTPException):
        request_id = _resolve_request_id(request)

        if exc.status_code >= 500:
            report_exception(
                logger,
                "http.handled_server_error",
                exc,
                fields={
                    "method": request.method,
                    "route": _route_path(request),
                    "status_code": exc.status_code,
                },
            )
        else:
            log_event(
                logger,
                "http.expected_error",
                level=logging.WARNING,
                fields={
                    "method": request.method,
                    "route": _route_path(request),
                    "status_code": exc.status_code,
                },
            )
        response_code, response_message, retryable = _http_error_contract(
            exc.status_code
        )

        return JSONResponse(
            status_code=exc.status_code,
            headers={
                **dict(getattr(exc, "headers", None) or {}),
                "X-Request-ID": request_id,
            },
            content=ErrorResponse(
                error=response_code,
                message=response_message,
                retryable=retryable,
                request_id=request_id,
            ).model_dump(mode="json"),
        )

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(
        request: Request, exc: RequestValidationError
    ):
        request_id = _resolve_request_id(request)
        errors = redact_sensitive_validation_errors(request.url.path, exc.errors())

        log_event(
            logger,
            "http.validation_error",
            level=logging.WARNING,
            fields={
                "method": request.method,
                "route": _route_path(request),
                "error_count": len(errors),
                "error_fields": [
                    ".".join(str(loc) for loc in err.get("loc", [])) for err in errors
                ],
                "error_types": [str(err.get("type", "")) for err in errors],
            },
        )

        fields = [".".join(str(loc) for loc in err.get("loc", [])) for err in errors]
        issue_types = [str(err.get("type", "")) for err in errors]

        return JSONResponse(
            status_code=422,
            headers={"X-Request-ID": request_id},
            content=ErrorResponse(
                error="request.validation",
                message="Request validation failed.",
                params={"fields": fields, "issue_types": issue_types},
                request_id=request_id,
            ).model_dump(mode="json"),
        )

    @app.exception_handler(Exception)
    async def global_exception_handler(request: Request, exc: Exception):
        request_id = _resolve_request_id(request)
        # Starlette runs the catch-all handler outside user middleware, after
        # RequestDurationMiddleware has unwound. Rebind the same request ID so
        # the terminal exception record remains correlated with its response.
        context_token = None
        if get_request_id() != request_id:
            context_token = bind_request_context(
                request_id=request_id,
                method=request.method,
                path=redact_sensitive_access_path(request.url.path),
                scope=request.scope,
            )
        try:
            report_exception(
                logger,
                "http.unhandled_exception",
                exc,
                fields={
                    "method": request.method,
                    "route": _route_path(request),
                    "status_code": 500,
                },
            )
        finally:
            if context_token is not None:
                reset_request_context(context_token)

        return JSONResponse(
            status_code=500,
            headers={"X-Request-ID": request_id},
            content=ErrorResponse(
                error="service.unavailable",
                message="The service could not complete this request. Try again later.",
                retryable=True,
                request_id=request_id,
            ).model_dump(mode="json"),
        )


def configure_cors(app: FastAPI) -> None:
    dev_origins = [
        "http://localhost:3000",
        "http://localhost:5173",
        "http://localhost:8081",
        "http://127.0.0.1:3000",
        "http://127.0.0.1:5173",
        "http://127.0.0.1:8081",
        "http://127.0.0.1:8000",
    ]

    try:
        hostname = socket.gethostname()
        local_ip = socket.gethostbyname(hostname)
        dev_origins.extend(
            [
                f"http://{local_ip}:8081",
                f"http://{local_ip}:3000",
                f"http://{local_ip}:8000",
                f"exp://{local_ip}:8081",
            ]
        )
    except Exception:
        pass

    def _normalize_origin(origin: str) -> str | None:
        raw = (origin or "").strip()
        if not raw:
            return None

        try:
            parsed = urlparse(raw)
        except Exception:
            return None

        if parsed.scheme not in {"http", "https", "exp"}:
            return None
        if not parsed.netloc:
            return None

        return f"{parsed.scheme}://{parsed.netloc}"

    configured_origins: list[str] = []
    for origin in settings.CORS_ALLOWED_ORIGINS:
        normalized = _normalize_origin(origin)
        if normalized:
            configured_origins.append(normalized)

    dev_origin_set = {
        normalized
        for normalized in (_normalize_origin(origin) for origin in dev_origins)
        if normalized
    }

    if settings.CORS_ALLOW_ALL:
        logging.warning(
            "CORS_ALLOW_ALL=true - WARNING: Allowing all origins is insecure for production!"
        )
        cors_origins = ["*"]
    elif configured_origins:
        cors_origins = sorted(set(configured_origins))
    elif _is_debug_enabled():
        cors_origins = sorted(dev_origin_set)
    else:
        cors_origins = []
        logger.warning(
            "CORS_ALLOWED_ORIGINS is empty while DEBUG is false; cross-origin browser requests are disabled."
        )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=True,
        # Native PDF WebViews probe authenticated assets before Range reads.
        allow_methods=["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
        allow_headers=["*"],
        expose_headers=DIAGNOSTIC_EXPOSE_HEADERS,
    )


def register_request_duration_middleware(app: FastAPI) -> None:
    app.add_middleware(RequestDurationMiddleware)
    from app.services.core.account_write_guard import AccountWriteContextMiddleware

    app.add_middleware(AccountWriteContextMiddleware)


class RequestDurationMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_id = new_request_id()
        state = scope.setdefault("state", {})
        state["request_id"] = request_id
        context_token = bind_request_context(
            request_id=request_id,
            method=scope.get("method", ""),
            path=redact_sensitive_access_path(scope.get("path", "")),
            scope=scope,
        )
        start = time.perf_counter()
        status_code = 500
        logged = False

        async def send_with_duration(message):
            nonlocal status_code, logged
            should_log_after_send = False
            if message["type"] == "http.response.start":
                status_code = int(message.get("status", 500))
                headers = list(message.get("headers", []))
                process_ms = (time.perf_counter() - start) * 1000
                headers.append(
                    (b"x-app-process-time-ms", f"{process_ms:.1f}".encode("ascii"))
                )
                if not any(key.lower() == b"x-request-id" for key, _ in headers):
                    headers.append((b"x-request-id", request_id.encode("ascii")))
                message = {**message, "headers": headers}
            elif message["type"] == "http.response.body" and not message.get(
                "more_body", False
            ):
                should_log_after_send = True

            try:
                await send(message)
            except (asyncio.CancelledError, OSError):
                if not logged:
                    duration_ms = (time.perf_counter() - start) * 1000
                    _log_request_duration(
                        method=scope.get("method", ""),
                        path=scope.get("path", ""),
                        status_code=499,
                        duration_ms=duration_ms,
                    )
                    logged = True
                raise

            if should_log_after_send:
                duration_ms = (time.perf_counter() - start) * 1000
                _log_request_duration(
                    method=scope.get("method", ""),
                    path=scope.get("path", ""),
                    status_code=status_code,
                    duration_ms=duration_ms,
                )
                logged = True

        try:
            try:
                await self.app(scope, receive, send_with_duration)
            except (asyncio.CancelledError, ClientDisconnect):
                if not logged:
                    duration_ms = (time.perf_counter() - start) * 1000
                    _log_request_duration(
                        method=scope.get("method", ""),
                        path=scope.get("path", ""),
                        status_code=499,
                        duration_ms=duration_ms,
                    )
                raise
            except Exception:
                if not logged:
                    duration_ms = (time.perf_counter() - start) * 1000
                    _log_request_duration(
                        method=scope.get("method", ""),
                        path=scope.get("path", ""),
                        status_code=500,
                        duration_ms=duration_ms,
                    )
                raise
        finally:
            reset_request_context(context_token)


def _log_request_duration(
    *,
    method: str,
    path: str,
    status_code: int,
    duration_ms: float,
) -> None:
    if path in REQUEST_DURATION_EXCLUDED_PATHS or not path.startswith("/api/"):
        return
    path = redact_sensitive_access_path(path)

    level = (
        logging.WARNING if status_code >= 500 or duration_ms >= 1000 else logging.INFO
    )
    log_event(
        request_duration_logger,
        "http.request.completed",
        level=level,
        fields={
            "method": method,
            "status_code": status_code,
            "duration_ms": round(duration_ms, 1),
        },
    )


def include_routers(app: FastAPI) -> None:
    app.include_router(api_router)


def register_remote_log_route(app: FastAPI) -> None:
    # ``unified.log`` is a local-development frontend bridge, not a production
    # log sink. Omitting the route entirely keeps production from accepting or
    # persisting browser log payloads even when a caller is authenticated.
    if not _is_debug_enabled():
        return

    def _normalize_origin(origin: str) -> str | None:
        raw = (origin or "").strip()
        if not raw:
            return None

        try:
            parsed = urlparse(raw)
        except Exception:
            return None

        if parsed.scheme not in {"http", "https", "exp"}:
            return None
        if not parsed.netloc:
            return None

        return f"{parsed.scheme}://{parsed.netloc}"

    def _is_local_host(host: str | None) -> bool:
        if not host:
            return False

        if host.lower() == "localhost":
            return True

        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            return False

        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
            mapped = address.ipv4_mapped
            return mapped.is_loopback or mapped.is_unspecified

        return address.is_loopback or address.is_unspecified

    def _is_loopback_origin(origin: str | None) -> bool:
        normalized = _normalize_origin(origin or "")
        if not normalized:
            return False

        try:
            parsed = urlparse(normalized)
        except Exception:
            return False

        host = parsed.hostname
        if not host:
            return False

        return _is_local_host(host)

    def _can_accept_remote_log(request: Request, is_authenticated: bool) -> bool:
        if _is_debug_enabled() and settings.DEBUG_PUBLIC_LOG_INGEST:
            return True

        if is_authenticated:
            return True

        request_origin = _normalize_origin(request.headers.get("origin", ""))
        request_base_origin = _normalize_origin(str(request.base_url))
        request_client_host = request.client.host if request.client else None

        if not request_origin:
            if _is_loopback_origin(request_base_origin) and _is_local_host(
                request_client_host
            ):
                return True
            return False

        if request_base_origin and request_origin == request_base_origin:
            return True

        if _is_loopback_origin(request_origin) and _is_loopback_origin(
            request_base_origin
        ):
            return True

        allowed_origins = {
            origin
            for origin in (
                _normalize_origin(item) for item in settings.LOG_INGEST_ALLOWED_ORIGINS
            )
            if origin
        }
        return request_origin in allowed_origins

    async def _request_has_valid_access_token(request: Request) -> bool:
        authorization = request.headers.get("authorization", "")
        if not authorization.lower().startswith("bearer "):
            return False

        token = authorization.split(" ", 1)[1].strip()
        if not token:
            return False

        return await authenticate_token(token, expected_type="access") is not None

    @app.post("/api/logs", include_in_schema=False)
    async def receive_remote_log(
        log: RemoteLog,
        request: Request,
    ):
        is_authenticated = await _request_has_valid_access_token(request)
        if not _can_accept_remote_log(request, is_authenticated=is_authenticated):
            request_origin = request.headers.get("origin", "")
            request_base_origin = str(request.base_url)
            request_client_host = request.client.host if request.client else ""
            logger.warning(
                "Rejected /api/logs request: origin=%r base=%r client=%r",
                request_origin,
                request_base_origin,
                request_client_host,
            )
            raise HTTPException(
                status_code=http_status.HTTP_403_FORBIDDEN,
                detail="Remote log ingestion is not allowed",
            )

        try:
            level = LogLevel(log.level.lower())
        except ValueError:
            level = LogLevel.INFO

        if log.category:
            try:
                category = LogCategory(log.category)
            except ValueError:
                category = detect_category(log.message, log.data)
        else:
            category = detect_category(log.message, log.data)

        try:
            timestamp = (
                datetime.fromisoformat(log.timestamp)
                if log.timestamp
                else datetime.now()
            )
        except (ValueError, TypeError):
            timestamp = datetime.now()

        entry = LogEntry(
            timestamp=timestamp,
            source=LogSource.FRONTEND,
            level=level,
            category=category,
            message=log.message,
            data=log.data,
        )
        await asyncio.to_thread(log_collector.add, entry)
        return {"status": "ok"}


class _FrontendPathConvertor(PathConvertor):
    # An API path must not even be a partial match for the SPA fallback.
    regex = r"(?!api/).*"


def mount_frontend(app: FastAPI) -> None:
    frontend_dist = os.path.normpath(
        os.path.join(os.path.dirname(__file__), "..", "apps", "web", "dist")
    )
    index_html = os.path.join(frontend_dist, "index.html")

    if not os.path.exists(frontend_dist):
        logger.warning(f"Frontend dist not found at: {frontend_dist}")
        return

    app.mount(
        "/assets",
        StaticFiles(directory=os.path.join(frontend_dist, "assets")),
        name="assets",
    )

    register_url_convertor("frontend_path", _FrontendPathConvertor())

    @app.get("/{full_path:frontend_path}", include_in_schema=False)
    async def serve_spa(full_path: str):
        file_path = os.path.join(frontend_dist, full_path)
        if os.path.isfile(file_path):
            return FileResponse(file_path)
        return FileResponse(index_html)

    logger.info(f"Serving frontend from: {frontend_dist}")


def create_app() -> FastAPI:
    app = FastAPI(title="NoQuitLingo", lifespan=lifespan)
    register_exception_handlers(app)
    configure_cors(app)
    app.add_middleware(GZipMiddleware, minimum_size=1000)
    from app.services.usage.runtime import UsageContextMiddleware

    app.add_middleware(UsageContextMiddleware)
    register_request_duration_middleware(app)
    app.add_middleware(BackendSentryMiddleware)
    app.add_middleware(OperationsAuthMiddleware)
    app.add_middleware(DeploymentMiddleware)
    include_routers(app)
    register_remote_log_route(app)
    mount_frontend(app)
    if settings.AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN:
        app.add_middleware(
            NativeApiMiddleware,
            native_origin=settings.AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN,
            web_origin=settings.AUTH_SOCIAL_PUBLIC_ORIGIN,
        )
    return app
