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
from app.config import settings
from app.services.asr import resolve_asr_route
from app.services.core.observability import ApplicationError
from app.services.core.preferences_service import preferences_service
from app.services.voice.realtime_caption.models import ResolvedCaptionProfile

# Alignment is a distinct use at the provider boundary, not a second choice.
ConsentUse = AiConsentFeature | Literal["podcast_alignment"]

_NAMESPACE = "ai_consent"
# Increment for a material change in data or purpose, not for copy edits.
# The full disclosure version additionally binds an opt-in to the offered routes.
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
    live_only_version: str | None = None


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
    """Only a validated, server-selected route can be disclosed."""
    if profile.route is None:
        return None
    return profile.route.recipient, profile.route.destination


def current_disclosures() -> dict[ConsentUse, Disclosure]:
    from app.services.core.llm import llm_service
    from app.services.voice.realtime_caption.configured import resolve_caption_profile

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
    if clip := resolve_asr_route(settings, "clip"):
        result["clip"] = _disclosure("clip", (clip.recipient,), (clip.destination,))

    def resolved_recipient(feature):
        profile = resolve_caption_profile(settings, feature)
        return caption_recipient(profile) if profile else None

    # Native iPhone speech remains available independently of the server route.
    dictation = resolved_recipient("dictation")
    result["dictation"] = _disclosure(
        "dictation",
        ("Apple", dictation[0]) if dictation else ("Apple",),
        (("apple:speech", "native"), dictation[1])
        if dictation
        else (("apple:speech", "native"),),
    )
    continuous = resolved_recipient("live_cc")
    if continuous:
        name, destination = continuous
        live_cc = _disclosure("live_cc", (name,), (destination,))
        if alignment := resolved_recipient("podcast_alignment"):
            alignment_disclosure = _disclosure(
                "podcast_alignment", (alignment[0],), (alignment[1],)
            )
            result["podcast_alignment"] = alignment_disclosure
            # New opt-ins must use the disclosure that names both recipients.
            live_cc = replace(
                live_cc,
                live_only_version=live_cc.version,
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


def _terms(use: ConsentUse, disclosure: Disclosure) -> dict[str, Any]:
    # Endpoint, model, region and ordering changes within the same disclosed
    # providers do not grant new purposes or add recipients.
    return {
        "revision": _NOTICE_REVISIONS[use],
        "recipients": sorted(set(disclosure.recipients)),
    }


def _grant(
    choices: dict[str, Any], use: ConsentUse, disclosures: dict[ConsentUse, Disclosure]
) -> str | None:
    feature = "live_cc" if use == "podcast_alignment" else use
    choice = choices.get(feature)
    if (
        not isinstance(choice, dict)
        or choice.get("enabled") is not True
        or not isinstance(choice.get("decided_at"), str)
        or use not in disclosures
        or feature not in disclosures
    ):
        return None
    if "terms" in choice:
        terms = choice["terms"]
        # Alignment adds a purpose to the subtitle switch. It cannot remain
        # authorized when the switch itself needs a new approval.
        required = (feature, use) if use != feature else (feature,)
        if not isinstance(terms, dict) or any(
            terms.get(purpose) != _terms(purpose, disclosures[purpose])
            for purpose in required
        ):
            return None
    else:
        # Legacy records have only a version. An exact match proves the
        # original scope, including a Live CC-only choice before alignment.
        disclosure = disclosures[feature]
        version = choice.get("version")
        if version != disclosure.version and not (
            use == "live_cc" and version and version == disclosure.live_only_version
        ):
            return None
    return choice["decided_at"]


def _snapshot(
    choices: dict[str, Any], disclosures: dict[ConsentUse, Disclosure]
) -> AiConsentRead:
    result = []
    for feature, disclosure in disclosures.items():
        if feature == "podcast_alignment":
            continue
        saved = choices.get(feature)
        alignment = (
            disclosures.get("podcast_alignment") if feature == "live_cc" else None
        )
        choice = AiConsentChoice(
            feature=feature,
            enabled=_grant(choices, feature, disclosures) is not None,
            disclosure_version=disclosure.version,
            recipients=list(disclosure.recipients),
            alignment_recipients=list(alignment.recipients) if alignment else None,
            alignment_enabled=_grant(choices, "podcast_alignment", disclosures)
            is not None
            if alignment
            else None,
        )
        if isinstance(saved, dict):
            terms = saved.get("terms") or {}
            if saved.get("enabled") is False:
                choice.attention = "withdrawn"
            elif not choice.enabled:
                choice.attention = "review"
            elif alignment and not choice.alignment_enabled:
                choice.attention = (
                    "alignment_changed"
                    if "podcast_alignment" in terms
                    else "alignment_added"
                )
            if choice.attention in ("review", "alignment_changed"):
                use = (
                    "podcast_alignment"
                    if choice.attention == "alignment_changed"
                    else feature
                )
                old = terms.get(use) if isinstance(terms, dict) else None
                if isinstance(old, dict):
                    choice.previous_recipients = old.get("recipients")
        result.append(choice)
    return AiConsentRead(choices=result)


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
        "terms": {
            use: _terms(use, offered)
            for use, offered in disclosures.items()
            if payload.enabled
            and (
                use == payload.feature
                or (payload.feature == "live_cc" and use == "podcast_alignment")
            )
        },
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
    disclosures = current_disclosures()
    if feature not in disclosures:
        raise consent_unavailable()
    grant = _grant(await _read_choices(session_factory, user_id), feature, disclosures)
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
    disclosures = current_disclosures()
    disclosure = disclosures.get(request.feature)
    if not disclosure or (
        destination is not None and destination not in disclosure.routes
    ):
        raise consent_unavailable()
    choices = await _read_choices(request.session_factory, request.user_id)
    if _grant(choices, request.feature, disclosures) != request.grant:
        raise consent_required()
