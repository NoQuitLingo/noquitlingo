"""One transaction to activate or withdraw already verified release bytes."""

from datetime import datetime, timezone
from typing import Literal

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.core.update_orm import UpdateRelease
from app.models.core.update_schemas import UpdateManifest
from app.services.core.update_selection import PublishedRelease


class ReleaseConflict(Exception):
    pass


async def active_releases(db: AsyncSession, platform: str) -> list[PublishedRelease]:
    rows = await db.execute(
        select(UpdateRelease.manifest, UpdateRelease.mirror).where(
            UpdateRelease.platform == platform,
            UpdateRelease.withdrawn_at.is_(None),
        )
    )
    return [
        PublishedRelease(UpdateManifest.model_validate(manifest), mirror)
        for manifest, mirror in rows
    ]


async def _serialize_publication(db: AsyncSession) -> None:
    # A row lock cannot protect a tag/build that doesn't exist yet. Publication is
    # rare; serialize catalog writers, leaving ordinary update checks unblocked.
    if db.get_bind().dialect.name == "postgresql":
        await db.execute(text("LOCK TABLE update_releases IN SHARE ROW EXCLUSIVE MODE"))


async def preflight(
    db: AsyncSession, release: UpdateManifest, mirror: str
) -> Literal["ready", "active"]:
    """Check without reserving a version. Activation repeats this under the writer lock."""
    existing = await db.get(UpdateRelease, release.tag)
    if existing:
        if (
            existing.withdrawn_at
            or existing.manifest != release.model_dump(mode="json")
            or existing.mirror != mirror
        ):
            raise ReleaseConflict("Release is withdrawn or its contents changed")
        return "active"
    if release.build is not None:
        # Also include withdrawn releases: those builds can still be installed.
        previous = await db.scalar(
            select(UpdateRelease.build)
            .where(
                UpdateRelease.platform == release.platform,
                UpdateRelease.build >= release.build,
            )
            .limit(1)
        )
        if previous is not None:
            raise ReleaseConflict(
                "Android version code must increase across both channels"
            )
    return "ready"


async def publish(db: AsyncSession, release: UpdateManifest, mirror: str) -> None:
    async with db.begin():
        await _serialize_publication(db)
        if await preflight(db, release, mirror) == "active":
            return
        db.add(
            UpdateRelease(
                tag=release.tag,
                platform=release.platform,
                channel=release.channel,
                build=release.build,
                manifest=release.model_dump(mode="json"),
                mirror=mirror,
            )
        )


async def withdraw(db: AsyncSession, tag: str) -> bool:
    async with db.begin():
        await _serialize_publication(db)
        release = await db.get(UpdateRelease, tag)
        if release is None:
            return False
        if release.withdrawn_at is None:
            release.withdrawn_at = datetime.now(timezone.utc)
        return True
