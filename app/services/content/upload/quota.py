"""Account-specific limits on new imports, independent of storage and transfer limits."""

from dataclasses import dataclass

from sqlalchemy import and_, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.core.datetime_utils import utc_now
from app.models.content.content_upload_orm import (
    ContentUploadAsset,
    ContentUploadClaim,
    ContentUploadSession,
)
from app.services.content.core.library_entries import active_library_entry_clause
from app.services.policy.contract import Policies, UploadKind, UploadLimits

from .errors import ContentUploadModuleError


@dataclass(frozen=True, slots=True)
class IntakeLimits:
    max_bytes: int
    max_per_month: int | None = None


def intake_limits(
    config: Settings, policies: Policies | None, user_id: str, kind: UploadKind
) -> IntakeLimits:
    """An operator can narrow but never enlarge the server's safety bounds."""
    maximum = {
        "reading": config.CONTENT_UPLOAD_MAX_BYTES,
        "audiobook": config.CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES,
        "comic": min(config.COMIC_ARCHIVE_MAX_BYTES, 2 * 1024**3),
    }[kind]
    defaults = IntakeLimits(max_bytes=maximum)
    if user_id.startswith("local:"):
        return defaults
    try:
        if policies is None and config.POLICY_PLUGIN_PATH:
            raise RuntimeError("Configured policy did not load")
        if policies is None or policies.uploads is None:
            return defaults
        limits = policies.uploads.upload_limits(actor_id=user_id, content_kind=kind)
        if not isinstance(limits, UploadLimits):
            raise TypeError("Invalid upload limits")
        limits.validate_override()
    except Exception:
        raise ContentUploadModuleError(
            code="content_upload.unavailable",
            status_code=503,
            safe_message="Content uploads are temporarily unavailable.",
            retryable=True,
        ) from None
    if limits.max_per_month == 0:
        raise ContentUploadModuleError(
            code="content_upload.disabled",
            status_code=403,
            safe_message="This type of upload is not available for this account.",
        )
    return IntakeLimits(min(maximum, limits.max_bytes or maximum), limits.max_per_month)


async def reserve_month(
    db: AsyncSession,
    user_id: str,
    kind: UploadKind,
    limit: int | None,
    *,
    claim: ContentUploadClaim | None = None,
    item_id: int | None = None,
) -> int | None:
    """Caller persists the returned UTC month in the same short write transaction.

    The reservation lives on the receiving session, then on the pending claim.
    A single statement sees one side of that handoff, never both or neither.
    Terminal failure, expiry, cancellation and withdrawal already retire those
    states. A successful inclusion retains its month even after removal.
    """
    if (
        claim is not None
        and claim.inclusion_pending
        and claim.quota_pending_month is not None
    ):
        return claim.quota_pending_month
    if limit is None:
        return None
    # Reading already knows the canonical identity and holds the item lock.
    # An active copy from an earlier month needs no slot, even at capacity.
    if item_id is not None and await db.scalar(
        select(active_library_entry_clause(user_id, item_id=item_id))
    ):
        return None
    # SQLite callers already hold BEGIN IMMEDIATE. On PostgreSQL serialize only
    # competing admissions, even when there are no matching rows yet.
    if db.get_bind().dialect.name == "postgresql":
        await db.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:scope, 0))"),
            {"scope": f"content-upload:{kind}:{user_id}"},
        )
    now = utc_now()
    month = now.year * 100 + now.month
    if claim is not None and claim.quota_used_month == month:
        return month

    claims = (
        select(func.count())
        .select_from(ContentUploadClaim)
        .join(ContentUploadAsset, ContentUploadAsset.id == ContentUploadClaim.asset_id)
        .where(
            ContentUploadClaim.user_id == user_id,
            ContentUploadAsset.content_kind == kind,
            or_(
                ContentUploadClaim.quota_used_month == month,
                and_(
                    ContentUploadClaim.inclusion_pending.is_(True),
                    ContentUploadClaim.quota_pending_month == month,
                ),
            ),
        )
        .scalar_subquery()
    )
    sessions = (
        select(func.count())
        .select_from(ContentUploadSession)
        .where(
            ContentUploadSession.user_id == user_id,
            ContentUploadSession.content_kind == kind,
            ContentUploadSession.quota_month == month,
            ContentUploadSession.claim_id.is_(None),
            ContentUploadSession.status.in_(("receiving", "finalizing")),
        )
        .scalar_subquery()
    )
    occupied = await db.scalar(select(claims + sessions))
    if occupied >= limit:
        raise ContentUploadModuleError(
            code="content_upload.monthly_limit",
            status_code=429,
            safe_message="The monthly upload limit for this type of content has been reached.",
        )
    return month
