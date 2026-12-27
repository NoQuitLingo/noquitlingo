import logging
import os
import re
from contextlib import asynccontextmanager

from fastapi import FastAPI, Response

from .api.router import api_router
from .config import settings
from .rate_limit import DictionaryRateLimitMiddleware, SlidingWindowRateLimiter
from .services.query_service import dictionary_query_service
from .services.source_registry_service import dictionary_source_registry


logger = logging.getLogger(__name__)


def create_app() -> FastAPI:
    app = FastAPI(title="NoQuitLingo Dictionary Service", lifespan=_lifespan)
    _configure_rate_limit(app)
    app.include_router(api_router)

    @app.get("/livez")
    async def livez():
        return {"status": "ok"}

    @app.get("/readyz")
    async def readyz(response: Response):
        launch = os.getenv("NOQUITLINGO_DESKTOP_SIDECAR_ID", "")
        if re.fullmatch(r"[0-9a-f]{32}", launch):
            response.headers["Cache-Control"] = "no-store"
            response.headers["X-NoQuitLingo-Sidecar"] = launch
        return await _dictionary_readiness_report()

    @app.get("/healthz")
    async def healthz(response: Response):
        return await readyz(response)

    return app


@asynccontextmanager
async def _lifespan(app: FastAPI):
    app.state.dictionary_profile_report = await _dictionary_readiness_report()
    _log_non_ready_dictionary_state(app.state.dictionary_profile_report)
    app.state.dictionary_warmup_report = await _warmup_dictionary_sources()
    yield


def _configure_rate_limit(app: FastAPI) -> None:
    if not settings.DICTIONARY_RATE_LIMIT_ENABLED:
        return

    requests_per_minute = settings.DICTIONARY_RATE_LIMIT_REQUESTS_PER_MINUTE
    if requests_per_minute <= 0:
        return

    app.add_middleware(
        DictionaryRateLimitMiddleware,
        limiter=SlidingWindowRateLimiter(
            limit=requests_per_minute,
            window_seconds=settings.DICTIONARY_RATE_LIMIT_WINDOW_SECONDS,
        ),
        excluded_paths=_rate_limit_excluded_paths(),
        trust_proxy_headers=settings.DICTIONARY_RATE_LIMIT_TRUST_PROXY_HEADERS,
    )


def _rate_limit_excluded_paths() -> list[str]:
    return [
        item.strip()
        for item in settings.DICTIONARY_RATE_LIMIT_EXCLUDED_PATHS.split(",")
        if item.strip()
    ]


async def _warmup_dictionary_sources():
    words = _csv_setting(settings.DICTIONARY_WARMUP_WORDS)
    if not words:
        return {"skipped": True, "reason": "no warmup words configured"}
    source_ids = _csv_setting(settings.DICTIONARY_WARMUP_SOURCE_IDS) or None
    try:
        report = await dictionary_source_registry.warmup_entry_cache(
            words,
            source_ids=source_ids,
            concurrency=settings.DICTIONARY_WARMUP_CONCURRENCY,
        )
        logger.info(
            "dictionary_warmup_completed sources=%s words=%s warmed=%s errors=%s",
            report["source_count"],
            report["requested_word_count"],
            report["warmed_count"],
            report["error_count"],
        )
        return report
    except Exception as exc:
        logger.exception("dictionary_warmup_failed")
        return {"skipped": False, "failed": True, "error": str(exc)}


def _csv_setting(value: str) -> list[str]:
    return [item.strip() for item in (value or "").split(",") if item.strip()]


async def _dictionary_readiness_report():
    profile = _dictionary_service_profile()
    if profile == "public-free":
        return await _public_free_readiness_report()
    if profile != "self-host":
        status = "ready" if await dictionary_query_service.is_ready() else "not_ready"
        return {
            "status": status,
            "profile": profile,
            "source_registry_ready": status == "ready",
        }

    try:
        sources_response = await dictionary_source_registry.list_sources()
    except Exception:
        logger.exception("dictionary_artifacts_invalid profile=%s", profile)
        return {
            "status": "ready",
            "profile": profile,
            "dictionary_state": "invalid",
            "source_count": 0,
            "queryable_source_count": 0,
            "issues": [{"code": "dictionary_artifacts_invalid"}],
        }

    runtime = sources_response.runtime
    return {
        "status": "ready",
        "profile": profile,
        "dictionary_state": runtime.state,
        "source_count": runtime.source_count,
        "queryable_source_count": runtime.queryable_source_count,
        "issues": [issue.model_dump(mode="json") for issue in runtime.issues],
    }


def _log_non_ready_dictionary_state(report: dict[str, object]) -> None:
    state = report.get("dictionary_state")
    if state in {None, "ready"}:
        return
    logger.warning(
        "dictionary_runtime_state state=%s profile=%s issues=%s",
        state,
        report.get("profile"),
        report.get("issues"),
    )


async def _public_free_readiness_report():
    issues: list[dict[str, object]] = []
    if settings.DICTIONARY_LOCAL_IMPORT_ENABLED:
        issues.append({"code": "local_import_enabled_in_public_profile"})

    required_source_ids = _csv_setting(settings.DICTIONARY_PUBLIC_SOURCE_IDS)
    if not required_source_ids:
        issues.append({"code": "public_source_ids_not_configured"})

    try:
        sources_response = await dictionary_source_registry.list_sources()
        source_items = {item.source_id: item for item in sources_response.items}
    except Exception as exc:
        return {
            "status": "not_ready",
            "profile": "public-free",
            "issues": [
                {
                    "code": "source_registry_load_failed",
                    "error": str(exc),
                }
            ],
            "sources": {},
        }

    source_reports: dict[str, dict[str, object]] = {}
    for source_id in required_source_ids:
        source = source_items.get(source_id)
        if source is None:
            issues.append({"code": "public_source_missing", "source_id": source_id})
            source_reports[source_id] = {"status": "missing"}
            continue

        source_reports[source_id] = {
            "status": source.status,
            "kind": source.kind,
            "capabilities": list(source.capabilities),
            "entry_count": source.entry_count,
            "redistributable": (
                source.license.redistributable if source.license else None
            ),
        }
        if source.status != "ready":
            issues.append(
                {
                    "code": "public_source_not_ready",
                    "source_id": source_id,
                    "status": source.status,
                }
            )
        if source.kind != "free":
            issues.append(
                {
                    "code": "public_source_kind_not_free",
                    "source_id": source_id,
                    "kind": source.kind,
                }
            )
        if "entry" not in source.capabilities:
            issues.append(
                {
                    "code": "public_source_entry_capability_missing",
                    "source_id": source_id,
                }
            )
        if "html" in source.capabilities:
            issues.append(
                {
                    "code": "public_source_html_capability_forbidden",
                    "source_id": source_id,
                }
            )
        if not source.license or not source.license.redistributable:
            issues.append(
                {
                    "code": "public_source_license_not_redistributable",
                    "source_id": source_id,
                }
            )

    return {
        "status": "ready" if not issues else "not_ready",
        "profile": "public-free",
        "artifact_dir": str(settings.DICTIONARY_ARTIFACTS_DIR),
        "required_source_ids": required_source_ids,
        "issues": issues,
        "sources": source_reports,
    }


def _dictionary_service_profile() -> str:
    profile = (settings.DICTIONARY_SERVICE_PROFILE or "default").strip().lower()
    return profile or "default"
