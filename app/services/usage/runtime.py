"""Hosted boundary: immutable ownership, lazy cache-miss admission, bounded attempts.

HTTP scopes carry only detached identity and hashes. Provider adapters receive the
resulting immutable UsageContext explicitly; the shared LLM singleton owns no user.
Jobs must open their own scope from persisted owner/operation references.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, timezone
from functools import lru_cache, partial
from hashlib import sha256
import logging
from pathlib import Path
from uuid import uuid4

import anyio

from app.services.core.observability import log_event
from app.services.usage.configuration import (
    ConfigurationError,
    UsageConfiguration,
    load_configuration_files,
    validate_activation,
)
from app.services.usage.policy_manager import UsagePolicyManager
from app.services.usage.pricing import PricingError, snapshot_price
from app.services.usage.service import (
    CapacityLimits,
    UsageService,
    request_fingerprint,
    usage_error,
)

logger = logging.getLogger(__name__)
FEATURE_SETTINGS = {
    "text_ai": "USAGE_TEXT_AI_ENABLED",
    "paid_speech": "USAGE_PAID_SPEECH_ENABLED",
    "audio_transcription": "USAGE_AUDIO_TRANSCRIPTION_ENABLED",
    "publisher_transcription": "USAGE_AUDIO_TRANSCRIPTION_ENABLED",
    "podcast_clip": "USAGE_AUDIO_TRANSCRIPTION_ENABLED",
    "realtime_conversation": "USAGE_REALTIME_CONVERSATION_ENABLED",
    "ocr": "USAGE_OCR_ENABLED",
    "realtime_captions": "USAGE_REALTIME_CAPTIONS_ENABLED",
    "interactive_speech": "USAGE_INTERACTIVE_SPEECH_ENABLED",
}


@dataclass(frozen=True, slots=True)
class UsageContext:
    account_key: str
    operation_id: str
    feature: str
    policy_version: str


@dataclass(frozen=True)
class PreflightAttempt:
    profile_id: str
    price_bound: dict
    attempt: object


@dataclass(slots=True)
class UsageScope:
    idempotency_key: str
    fingerprint: str
    account_key: str | None = None
    contexts: dict[str, UsageContext] = field(default_factory=dict)
    attempt_counts: dict[str, int] = field(default_factory=dict)
    preflight: dict[str, list] = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    closed: bool = False
    # A request must never pair one version's binding with another's prices.
    admission_service: UsageService | None = field(default=None, repr=False)
    loop: asyncio.AbstractEventLoop = field(
        default_factory=asyncio.get_running_loop, repr=False
    )


current_scope: ContextVar[UsageScope | None] = ContextVar(
    "hosted_usage_scope", default=None
)


def bind_authenticated_account(account_key: str) -> None:
    scope = current_scope.get()
    if scope is not None:
        if scope.account_key is not None and scope.account_key != str(account_key):
            raise usage_error("operation_conflict")
        scope.account_key = str(account_key)
    # This binder is called only after HTTP/WebSocket authentication succeeds.
    # The error reporter stores only a purpose-scoped HMAC, never this raw key.
    from app.services.core.backend_sentry import bind_sentry_account

    bind_sentry_account(str(account_key))


async def durable_cleanup(awaitable):
    # Complete a short ledger transaction even when a streaming client leaves.
    with anyio.CancelScope(shield=True):
        task = asyncio.create_task(awaitable)
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            await task
            raise


class UsageRuntime:
    def __init__(self, settings, sessions=None, configuration=None):
        self.settings = settings
        self._sessions = sessions
        self._configuration = configuration
        self._service = None
        self._configuration_failed = False
        self._manager: UsagePolicyManager | None = None
        root = getattr(settings, "USAGE_BUNDLE_ROOT", None)
        if self.hosted and root is not None:
            self._manager = UsagePolicyManager(
                Path(root), self._build_service, self._validate
            )
            try:
                self._manager.load_initial()
            except (ConfigurationError, OSError, ValueError):
                # A bad mount blocks paid admission, not cached reads or repair.
                log_event(logger, "usage.bundle.unavailable", level=logging.ERROR)

    @property
    def hosted(self):
        return self.settings.USAGE_ENFORCEMENT == "on"

    def _validate(self, config: UsageConfiguration) -> None:
        validate_activation(
            config,
            account_ref=self.settings.USAGE_PROVIDER_ACCOUNT_REF,
            now=datetime.now(timezone.utc),
        )
        if config.policy.text_routes:
            from app.services.core.observability import ApplicationError
            from app.services.usage.chat import chat_reservation_bound

            text = config.policy.features.get("text_ai")
            if not text or not text.profile_ids:
                raise ConfigurationError("text route unavailable")
            destinations = set()
            for route in config.policy.text_routes:
                prefix = f"LLM_{route.upper()}_"
                provider = getattr(self.settings, prefix + "PROVIDER", None)
                endpoint = getattr(self.settings, prefix + "BASE_URL", "").rstrip("/")
                model = getattr(self.settings, prefix + "MODEL", None)
                key = getattr(self.settings, prefix + "API_KEY", None)
                matches = [
                    pid
                    for pid in text.profile_ids
                    if (binding := config.profile(pid).binding).provider == provider
                    and binding.endpoint.rstrip("/") == endpoint
                    and binding.requested_model == model
                    and binding.protocol == "chat_completions"
                ]
                if (
                    not key
                    or not key.get_secret_value()
                    or len(matches) != 1
                    or (endpoint, model) in destinations
                ):
                    raise ConfigurationError("text route unavailable")
                destinations.add((endpoint, model))
                try:
                    chat_reservation_bound(
                        config.profile(matches[0]),
                        text.max_input_units,
                        text.max_output_units,
                    )
                except ApplicationError:
                    raise ConfigurationError("unsupported text tariff") from None

    async def reload_usage(
        self, action: str, revision: str | None
    ) -> dict[str, str | None]:
        if not self.hosted or self._manager is None:
            raise ConfigurationError("usage reload not enabled")
        return await self._manager.control(action, revision)

    @property
    def service(self) -> UsageService:
        if self._manager is not None:
            scope = current_scope.get()
            if scope is None:
                return self._manager.service
            if scope.admission_service is None:
                scope.admission_service = self._manager.service
            return scope.admission_service
        if self._configuration_failed:
            raise usage_error("temporarily_unavailable")
        if self._service is None:
            try:
                configuration = self._configuration or load_configuration_files(
                    self.settings.USAGE_PRICE_CATALOG_PATH,
                    self.settings.USAGE_FX_CONFIG_PATH,
                    self.settings.USAGE_LIMITS_CONFIG_PATH,
                )
            except ConfigurationError:
                self._configuration_failed = True
                log_event(logger, "usage.configuration.invalid", level=logging.ERROR)
                raise usage_error("temporarily_unavailable") from None
            self._service = self._build_service(configuration)
        return self._service

    def _build_service(self, configuration: UsageConfiguration) -> UsageService:
        if self._sessions is None:
            from app.core.db import get_async_session_factory

            self._sessions = get_async_session_factory()
        configured = configuration.policy.capacity
        capacity = (
            CapacityLimits(**configured.model_dump())
            if configured is not None
            else CapacityLimits(
                user_operations=self.settings.USAGE_USER_MAX_ACTIVE_OPERATIONS,
                global_operations=self.settings.USAGE_GLOBAL_MAX_ACTIVE_OPERATIONS,
                user_attempts=self.settings.USAGE_USER_MAX_ACTIVE_ATTEMPTS,
                global_attempts=self.settings.USAGE_GLOBAL_MAX_ACTIVE_ATTEMPTS,
                user_voice=self.settings.USAGE_USER_MAX_ACTIVE_VOICE_SESSIONS,
                user_queued=self.settings.USAGE_USER_MAX_QUEUED_JOBS,
            )
        )
        return UsageService(
            self._sessions,
            configuration,
            enabled_features=[
                feature
                for feature, name in FEATURE_SETTINGS.items()
                if getattr(self.settings, name)
            ],
            paid_enabled=self.settings.USAGE_PAID_PROVIDER_CALLS_ENABLED,
            capacity=capacity,
            admission_guard=(
                partial(self._manager.require_revision, configuration.content_hash)
                if self._manager is not None
                else None
            ),
        )

    def profile(self, feature, *, provider, endpoint, protocol, model):
        service = self.service
        limits = service._feature(feature)
        profiles = [service.configuration.profile(pid) for pid in limits.profile_ids]
        matches = [
            p
            for p in profiles
            if (
                p.binding.provider == provider
                and p.binding.endpoint.rstrip("/") == endpoint.rstrip("/")
                and p.binding.protocol == protocol
                and p.binding.requested_model == model
                and p.binding.account_ref == self.settings.USAGE_PROVIDER_ACCOUNT_REF
            )
        ]
        if len(matches) != 1:
            raise usage_error("temporarily_unavailable", feature=feature)
        profile = matches[0]
        try:
            snapshot_price(
                profile,
                service.configuration.fx,
                now=service.clock(),
                catalog_version=service.configuration.catalog.version,
                bundle_hash=service.configuration.content_hash,
            )
        except PricingError:
            raise usage_error("temporarily_unavailable", feature=feature) from None
        return profile, limits

    async def context(
        self, feature: str, *, scope: UsageScope | None = None, voice=False
    ):
        scope = scope or current_scope.get()
        if scope is None:
            raise usage_error("temporarily_unavailable", feature=feature)
        async with scope.lock:
            if scope.closed or scope.account_key is None:
                raise usage_error("temporarily_unavailable", feature=feature)
            if feature in scope.contexts:
                return scope.contexts[feature]
            operation = await self.service.begin(
                account_key=scope.account_key,
                feature=feature,
                idempotency_key=scope.idempotency_key,
                fingerprint=scope.fingerprint,
                voice=voice,
            )
            if not operation.created:
                # A retry can read status/results, but cannot resubmit uncertain work.
                error = usage_error("operation_conflict", feature=feature)
                error.safe_params["operation_id"] = operation.id
                error.safe_params["operation_state"] = operation.state
                raise error
            context = UsageContext(
                scope.account_key,
                operation.id,
                feature,
                self.service.configuration.policy.version,
            )
            scope.contexts[feature] = context
            return context

    async def reserve(
        self, context: UsageContext, profile, quantities, *, product_units=0
    ):
        scope = current_scope.get()
        if scope is None:
            raise usage_error("operation_conflict")
        async with scope.lock:
            if scope.closed or scope.contexts.get(context.feature) != context:
                raise usage_error("operation_conflict")
            if context.feature in scope.preflight:
                pool = scope.preflight[context.feature]
                if not pool:
                    raise usage_error(
                        "temporarily_unavailable", feature=context.feature
                    )
                # A funded workflow may interleave primary and fallback calls;
                # never consume or rebind another provider's immutable hold.
                for index, attempt in enumerate(pool):
                    if attempt.profile_id == profile.id and all(
                        quantities[k] <= attempt.price_bound[k] for k in quantities
                    ):
                        pool.pop(index)
                        return attempt.attempt
                raise usage_error("temporarily_unavailable", feature=context.feature)
            count = scope.attempt_counts.get(context.feature, 0) + 1
            limits = self.service.configuration.policy.features[context.feature]
            if (
                limits.max_attempts_per_operation is None
                or count > limits.max_attempts_per_operation
            ):
                raise usage_error("temporarily_unavailable", feature=context.feature)
            attempt = await self.service.reserve(
                context.operation_id,
                attempt_key=str(count),
                profile_id=profile.id,
                quantities=quantities,
                product_units=product_units,
            )
            scope.attempt_counts[context.feature] = count
            return attempt

    async def close_scope(self, scope: UsageScope):
        from app.services.core.observability import ApplicationError

        async with scope.lock:
            scope.closed = True
            contexts = tuple(scope.contexts.values())
        for context in contexts:
            try:
                await durable_cleanup(self.service.finish(context.operation_id))
            except ApplicationError as exc:
                if exc.code != "usage.operation_conflict":
                    raise
                # Unknown remote execution still owns its capacity. Reconciliation
                # may release it; closing a local response is not proof it stopped.
                logger.warning(
                    "usage.operation.pending operation_id=%s", context.operation_id
                )


@lru_cache(maxsize=1)
def get_usage_runtime() -> UsageRuntime:
    from app.config import settings

    return UsageRuntime(settings)


@asynccontextmanager
async def owned_usage_scope(account_key: str, key: str, value: object, *, runtime=None):
    """Explicit owner for jobs; key must be persisted, never generated on redelivery."""
    runtime = runtime or get_usage_runtime()
    scope = UsageScope(
        key, request_fingerprint("job", value), account_key=str(account_key)
    )
    token = current_scope.set(scope)
    try:
        yield scope
    finally:
        try:
            if runtime.hosted:
                await runtime.close_scope(scope)
        finally:
            current_scope.reset(token)


class UsageContextMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] not in {"http", "websocket"}:
            return await self.app(scope, receive, send)
        runtime = get_usage_runtime()
        if runtime.hosted and (
            scope.get("path", "").startswith("/api/voice-lab/deepgram/")
            or scope.get("path") in {"/api/voice-lab/stt", "/api/voice-lab/assess"}
        ):
            # These experimental protocols have no qualified finite billing
            # contract. Protect the endpoint itself before opening any upstream.
            if scope["type"] == "websocket":
                await send(
                    {
                        "type": "websocket.close",
                        "code": 1008,
                        "reason": "Hosted legacy voice is unavailable",
                    }
                )
            else:
                from starlette.responses import JSONResponse

                error = usage_error("temporarily_unavailable")
                response = JSONResponse(
                    {
                        "error": error.code,
                        "message": error.safe_message,
                        "params": error.safe_params,
                        "retryable": error.retryable,
                    },
                    status_code=503,
                )
                await response(scope, receive, send)
            return
        headers = dict(scope.get("headers", []))
        supplied = headers.get(b"idempotency-key", b"")
        # Invalid keys remain bounded and fail before any hosted provider call.
        key = supplied.decode("ascii", errors="replace") if supplied else uuid4().hex
        request_hash = sha256()
        request_hash.update(
            str(
                (scope.get("method"), scope.get("path"), scope.get("query_string"))
            ).encode()
        )
        usage_scope = UsageScope(key, request_hash.hexdigest())
        token = current_scope.set(usage_scope)

        async def tracked_receive():
            message = await receive()
            if message["type"] == "http.request":
                request_hash.update(message.get("body", b""))
                usage_scope.fingerprint = request_hash.hexdigest()
            return message

        async def tracked_send(message):
            if message["type"] == "http.response.start":
                message.setdefault("headers", []).append(
                    (b"idempotency-key", key.encode("ascii", errors="replace")[:200])
                )
            await send(message)

        try:
            await self.app(scope, tracked_receive, tracked_send)
        finally:
            try:
                runtime = get_usage_runtime()
                if runtime.hosted:
                    await runtime.close_scope(usage_scope)
            finally:
                current_scope.reset(token)
