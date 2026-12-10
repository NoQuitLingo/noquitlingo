"""Account-owned permission for the reviewed optional cloud features."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, replace
from hashlib import sha256
import json
from typing import Any, Literal
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.core.db import AsyncSessionFactory, open_async_session
from app.models.core.ai_consent_schemas import (
    AiConsentChoice,
    AiConsentFeature,
    AiConsentRead,
    AiConsentUpdate,
)
from app.models.core.preferences_orm import UserPreference
from app.realtime_asr_config import canonical_fun_asr_endpoint
from app.services.core.observability import ApplicationError
from app.services.core.preferences_service import preferences_service
from app.services.voice.realtime_caption.models import (
    FunAsrCaptionSettings,
    ResolvedCaptionProfile,
    VoxtralCaptionSettings,
    XfyunCaptionSettings,
)

# Alignment is a distinct use at the provider boundary, not a second choice.
ConsentUse = AiConsentFeature | Literal["podcast_alignment"]

_NAMESPACE = "ai_consent"
# Versions protect the initial opt-in; they never expire a saved choice.
_NOTICE_REVISIONS: dict[ConsentUse, int] = {
    "phrase": 2,
    "library": 1,
    "clip": 1,
    "dictation": 2,
    "live_cc": 1,
    "podcast_alignment": 1,
}


@dataclass(frozen=True)
class Disclosure:
    version: str
    recipients: tuple[str, ...]
    routes: tuple[tuple[str, str], ...]


def _disclosure(feature: ConsentUse, names, routes) -> Disclosure:
    canonical = json.dumps([feature, _NOTICE_REVISIONS[feature], names, routes])
    return Disclosure(
        sha256(canonical.encode()).hexdigest(), tuple(names), tuple(routes)
    )


def _chat_recipient(url: str) -> str | None:
    """Use known actual destinations, never a model brand or operator label."""
    try:
        parsed = urlsplit(url)
        host = parsed.hostname or ""
        if (
            parsed.scheme != "https"
            or parsed.port not in (None, 443)
            or parsed.username is not None
            or parsed.query
            or parsed.fragment
        ):
            return None
    except ValueError:
        return None
    if (
        host.endswith(".maas.aliyuncs.com")
        and parsed.path.rstrip("/") == "/compatible-mode/v1"
    ):
        return "Alibaba Cloud Model Studio"
    return {
        "dashscope.aliyuncs.com": "Alibaba Cloud Model Studio",
        "dashscope-intl.aliyuncs.com": "Alibaba Cloud Model Studio",
        "dashscope-us.aliyuncs.com": "Alibaba Cloud Model Studio",
        "api.deepseek.com": "DeepSeek",
        "api.openai.com": "OpenAI",
        "api.minimax.chat": "MiniMax",
    }.get(host)


def caption_recipient(
    profile: ResolvedCaptionProfile,
) -> tuple[str, tuple[str, str]] | None:
    """Decline undisclosed destinations rather than inferring a host from a model name."""
    config = profile.settings
    if isinstance(config, FunAsrCaptionSettings):
        if canonical_fun_asr_endpoint(config.upstream_url):
            return "Alibaba Cloud", config.destination
    elif isinstance(config, XfyunCaptionSettings):
        if (
            config.upstream_url
            == "wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1"
        ):
            return "iFLYTEK", (config.upstream_url, "rtasr")
    elif isinstance(config, VoxtralCaptionSettings):
        try:
            url = urlsplit(config.upstream_url)
            if (
                url.scheme in {"ws", "wss"}
                and url.hostname in {"localhost", "127.0.0.1", "::1"}
                and url.username is None
                and not url.query
                and not url.fragment
                and not config.proxy
            ):
                return "LumoraLingo", (config.upstream_url, config.model)
        except ValueError:
            pass
    return None


def current_disclosures() -> dict[ConsentUse, Disclosure]:
    from app.services.content.podcast.alignment_service import podcast_alignment_service
    from app.services.core.llm import llm_service
    from app.services.voice.realtime_caption.configured import (
        realtime_caption_profile_resolver,
    )
    from app.services.voice.shared.errors import VoiceError

    result: dict[ConsentUse, Disclosure] = {}
    if llm_service.get_async_client() is not None:
        routes = tuple(
            (item.base_url.rstrip("/"), item.model)
            for item in llm_service.routing_endpoints()
        )
        names = [_chat_recipient(url) for url, _ in routes]
        # If any eligible backup is unknown, don't offer a misleading opt-in.
        if routes and all(names):
            recipients = tuple(dict.fromkeys(names))
            for feature in ("phrase", "library"):
                result[feature] = _disclosure(feature, recipients, routes)
    if (clip := podcast_alignment_service.clip_destination()) is not None:
        result["clip"] = _disclosure("clip", ("Alibaba Cloud Model Studio",), (clip,))

    def resolved_recipient(mode):
        try:
            profile = realtime_caption_profile_resolver.resolve("disclosure", mode)
            return caption_recipient(profile)
        except VoiceError:
            return None

    # Native iPhone speech remains available independently of the server route.
    dictation = resolved_recipient("dictation")
    result["dictation"] = _disclosure(
        "dictation",
        ("Apple", dictation[0]) if dictation else ("Apple",),
        (("apple:speech", "native"), dictation[1])
        if dictation
        else (("apple:speech", "native"),),
    )
    continuous = resolved_recipient("continuous")
    if continuous:
        name, destination = continuous
        live_cc = _disclosure("live_cc", (name,), (destination,))
        if (alignment := podcast_alignment_service.alignment_destination()) is not None:
            alignment_disclosure = _disclosure(
                "podcast_alignment", ("Alibaba Cloud",), (alignment,)
            )
            result["podcast_alignment"] = alignment_disclosure
            # New opt-ins must use the disclosure that names both recipients.
            live_cc = replace(
                live_cc,
                version=sha256(
                    f"{live_cc.version}:{alignment_disclosure.version}".encode()
                ).hexdigest(),
            )
        result["live_cc"] = live_cc
    return result


def consent_required() -> ApplicationError:
    return ApplicationError(
        code="ai.consent.required",
        status_code=403,
        safe_message="Turn on this feature in Settings → AI permissions to use it.",
        expected=True,
    )


def consent_unavailable() -> ApplicationError:
    return ApplicationError(
        code="ai.consent.unavailable",
        status_code=403,
        safe_message="This AI or audio feature is not offered by this server.",
        expected=True,
    )


def _row_query(user_id: str):
    return select(UserPreference).where(
        UserPreference.user_id == user_id, UserPreference.namespace == _NAMESPACE
    )


async def _read_choices(
    session_factory: AsyncSessionFactory, user_id: str
) -> dict[str, Any]:
    async with open_async_session(session_factory) as db:
        row = await db.scalar(_row_query(user_id))
        return dict(row.preferences_json or {}) if row is not None else {}


def _grant(choices: dict[str, Any], feature: ConsentUse) -> str | None:
    choice = choices.get("live_cc" if feature == "podcast_alignment" else feature)
    if (
        isinstance(choice, dict)
        and choice.get("enabled") is True
        and isinstance(choice.get("decided_at"), str)
    ):
        return choice["decided_at"]
    return None


def _snapshot(
    choices: dict[str, Any], disclosures: dict[ConsentUse, Disclosure]
) -> AiConsentRead:
    alignment = disclosures.get("podcast_alignment")
    return AiConsentRead(
        choices=[
            AiConsentChoice(
                feature=feature,
                enabled=_grant(choices, feature) is not None,
                disclosure_version=disclosure.version,
                recipients=list(disclosure.recipients),
                alignment_recipients=list(alignment.recipients)
                if feature == "live_cc" and alignment
                else None,
            )
            for feature, disclosure in disclosures.items()
            if feature != "podcast_alignment"
        ]
    )


async def read_ai_consent(
    session_factory: AsyncSessionFactory, user_id: str
) -> AiConsentRead:
    disclosures = current_disclosures()
    choices = await _read_choices(session_factory, user_id) if disclosures else {}
    return _snapshot(choices, disclosures)


async def update_ai_consent(
    db: AsyncSession, user_id: str, payload: AiConsentUpdate
) -> AiConsentRead:
    disclosures = current_disclosures()
    disclosure = disclosures.get(payload.feature)
    if payload.enabled and (
        disclosure is None or payload.disclosure_version != disclosure.version
    ):
        raise ApplicationError(
            code="ai.consent.disclosure.changed",
            status_code=409,
            safe_message="Review the current sharing details before turning this on.",
            expected=True,
        )
    await preferences_service.get_or_create(db, user_id, namespace=_NAMESPACE)
    row = (
        await db.execute(
            _row_query(user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    choices = dict(row.preferences_json or {})
    choices[payload.feature] = {
        "enabled": payload.enabled,
        "version": disclosure.version if disclosure else None,
        "decided_at": utc_now().isoformat(),
    }
    row.preferences_json = choices
    await db.commit()
    return _snapshot(choices, disclosures)


@dataclass(frozen=True)
class ConsentRequest:
    feature: ConsentUse
    user_id: str
    session_factory: AsyncSessionFactory
    grant: str


_request: ContextVar[ConsentRequest | None] = ContextVar(
    "ai_consent_request", default=None
)


async def capture_consent(
    feature: ConsentUse,
    user_id: str,
    session_factory: AsyncSessionFactory,
) -> ConsentRequest:
    if feature not in current_disclosures():
        raise consent_unavailable()
    grant = _grant(await _read_choices(session_factory, user_id), feature)
    if grant is None:
        raise consent_required()
    return ConsentRequest(feature, user_id, session_factory, grant)


@contextmanager
def bind_consent(request: ConsentRequest) -> Iterator[None]:
    token = _request.set(request)
    try:
        yield
    finally:
        _request.reset(token)


def has_bound_consent() -> bool:
    """Whether this request is for one of the reviewed features, not a grant check."""
    return _request.get() is not None


async def require_live_consent(
    features: tuple[ConsentUse, ...],
    *,
    destination: tuple[str, str] | None = None,
) -> None:
    """Recheck the initiating decision at submission, including after queues and on fallback."""
    request = _request.get()
    if request is None or request.feature not in features:
        raise consent_unavailable()
    await recheck_consent(request, destination=destination)


async def recheck_consent(
    request: ConsentRequest, *, destination: tuple[str, str] | None = None
) -> None:
    disclosure = current_disclosures().get(request.feature)
    if not disclosure or (
        destination is not None and destination not in disclosure.routes
    ):
        raise consent_unavailable()
    choices = await _read_choices(request.session_factory, request.user_id)
    if _grant(choices, request.feature) != request.grant:
        raise consent_required()
