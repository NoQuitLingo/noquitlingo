"""RSS audiobook application module.

The module owns the preview/accept contract, membership, reconciliation, and
refresh leases. Network work is deliberately separated from short database
transactions so a pooled session never crosses an upstream wait.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, replace
from datetime import timedelta
import hashlib
import logging
from pathlib import Path
from typing import Literal
from urllib.parse import quote
import uuid

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import delete, func, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.core.db import AsyncSessionFactory, open_async_session
from app.db.pragmas import begin_sqlite_write
from app.models.content.audiobook_schemas import (
    AudiobookBookResponse,
    AudiobookChapter,
    AudiobookFeedPreviewChapter,
    AudiobookFeedPreviewResponse,
    AudiobookFeedRefreshResponse,
    AudiobookLibraryItem,
    AudiobookSubscriptionResponse,
    AudiobookUnsubscribeResponse,
)
from app.models.orm import (
    AudiobookFeed,
    AudiobookFeedAlias,
    AudiobookSubscription,
    ContentSource,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.audiobook.feed_parser import (
    AudiobookFeedParseError,
    ParsedAudiobookFeed,
    normalize_audiobook_feed_document,
    validate_audiobook_feed_url,
)
from app.services.content.audiobook.feed_preview_token import (
    create_feed_preview_cover_token,
    create_feed_preview_token,
    verify_feed_preview_token,
)
from app.services.content.audiobook.audiobook_identity import (
    build_audiobook_source_id,
    new_audiobook_track_id,
)
from app.services.content.audiobook.remote_media import probe_remote_audio
from app.services.content.audiobook.audiobook_subtitles import subtitle_revision
from app.services.content.core.resource_paths import content_paths
from app.services.content.podcast.podcast_feed_fetch import (
    BoundedPodcastFeedFetcher,
    FetchedFeedDocument,
    FeedFetchError as PodcastFeedFetchError,
)

logger = logging.getLogger(__name__)

RSS_AUDIOBOOK_SOURCE_ID = "builtin:audiobook:rss"
RSS_AUDIOBOOK_SOURCE_LABEL = "Subscribed audiobooks"
_PREVIEW_CHAPTER_LIMIT = 256
_REFRESH_INTERVAL = timedelta(hours=24)
_REFRESH_FAILURE_BACKOFF = timedelta(hours=1)
_REFRESH_LEASE = timedelta(minutes=5)


class AudiobookFeedModuleError(RuntimeError):
    def __init__(
        self,
        code: str,
        message: str,
        *,
        status_code: int = 400,
        retryable: bool = False,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code
        self.retryable = retryable


class AudiobookFeedPreviewChangedError(AudiobookFeedModuleError):
    def __init__(self, preview: AudiobookFeedPreviewResponse) -> None:
        super().__init__(
            "audiobook_feed_preview_changed",
            "The feed changed after preview. Review the updated chapters before subscribing.",
            status_code=409,
        )
        self.preview = preview


@dataclass(frozen=True, slots=True)
class ClaimedRefresh:
    feed_id: int
    lease_token: str
    canonical_url: str
    etag: str | None
    last_modified: str | None


@dataclass(frozen=True, slots=True)
class RssAudiobookTrackSource:
    book_id: str
    track_id: str
    track_index: int
    title: str
    enclosure_url: str
    enclosure_identity: str
    media_revision: str | None
    content_length: int | None
    content_type: str | None
    availability: Literal["available", "removed"]
    language: str | None = None


class AudiobookFeedModule:
    def __init__(
        self,
        session_factory: AsyncSessionFactory,
        *,
        fetcher: BoundedPodcastFeedFetcher | None = None,
    ) -> None:
        self._session_factory = session_factory
        # The bounded fetcher is transport-only despite its legacy Podcast name.
        self._fetcher = fetcher or BoundedPodcastFeedFetcher()

    async def preview(self, feed_url: str) -> AudiobookFeedPreviewResponse:
        parsed, _document = await self._fetch_and_parse(feed_url)
        return self._preview_response(parsed)

    async def subscribe(
        self,
        *,
        user_id: str,
        feed_url: str,
        preview_revision: str,
        preview_token: str,
    ) -> AudiobookSubscriptionResponse:
        try:
            _value, request_identity = validate_audiobook_feed_url(feed_url)
        except AudiobookFeedParseError as exc:
            raise self._parse_error(exc) from exc
        accepted = verify_feed_preview_token(preview_token)
        if (
            accepted is None
            or accepted.request_identity != request_identity
            or accepted.revision != preview_revision
        ):
            raise AudiobookFeedModuleError(
                "audiobook_feed_preview_expired",
                "Preview expired. Preview the feed again before subscribing.",
                status_code=409,
            )

        parsed, document = await self._fetch_and_parse(feed_url)
        preview = self._preview_response(parsed)
        if (
            parsed.revision != accepted.revision
            or parsed.final_identity != accepted.final_identity
        ):
            raise AudiobookFeedPreviewChangedError(preview)

        async with open_async_session(self._session_factory) as db:
            await self._lock_identity(db, parsed.final_identity)
            source = await self._ensure_rss_source(db)
            feed = await self._find_feed_by_identities(
                db, {parsed.request_identity, parsed.final_identity}
            )
            if feed is None:
                book_id = self._book_id_for_identity(parsed.final_identity)
                source_item = SourceItem(
                    source_db_id=source.id,
                    item_id=book_id,
                    title=parsed.title,
                    cover_url=f"/api/content/audiobook/books/{book_id}/cover",
                    summary=parsed.description,
                    item_type="audiobook",
                    status="active",
                    capabilities_json={
                        "audio": True,
                        "timeline": True,
                        "subtitles": False,
                        "rss": True,
                    },
                    detail_json={"language": parsed.language},
                )
                db.add(source_item)
                await db.flush()
                feed = AudiobookFeed(
                    source_item_id=source_item.id,
                    canonical_url=parsed.final_url,
                    canonical_identity=parsed.final_identity,
                    request_url=parsed.request_url,
                    title=parsed.title,
                    feed_revision=parsed.revision,
                    refresh_generation=1,
                    next_refresh_at=utc_now() + _REFRESH_INTERVAL,
                )
                db.add(feed)
                await db.flush()
            else:
                source_item = await db.get(SourceItem, feed.source_item_id)
                if source_item is None:
                    raise AudiobookFeedModuleError(
                        "audiobook_feed_state_invalid",
                        "This audiobook is temporarily unavailable.",
                        status_code=503,
                        retryable=True,
                    )
                if feed.feed_revision != parsed.revision:
                    feed.refresh_generation = int(feed.refresh_generation or 0) + 1

            await self._reconcile(
                db,
                feed=feed,
                source_item=source_item,
                parsed=parsed,
                document=document,
            )
            await self._upsert_alias(
                db,
                feed=feed,
                alias_url=parsed.request_url,
                alias_identity=parsed.request_identity,
                alias_kind="requested",
            )
            await self._upsert_alias(
                db,
                feed=feed,
                alias_url=parsed.final_url,
                alias_identity=parsed.final_identity,
                alias_kind="redirect_final"
                if parsed.final_identity != parsed.request_identity
                else "canonical",
            )

            membership = await db.scalar(
                select(AudiobookSubscription).where(
                    AudiobookSubscription.user_id == user_id,
                    AudiobookSubscription.feed_id == feed.id,
                )
            )
            if membership is None:
                membership = AudiobookSubscription(user_id=user_id, feed_id=feed.id)
                db.add(membership)
                status: Literal["subscribed", "already_subscribed"] = "subscribed"
            else:
                status = "already_subscribed"
                membership.updated_at = utc_now()
            await db.commit()

        book = await self.get_book_for_user(
            user_id=user_id, book_id=source_item.item_id
        )
        return AudiobookSubscriptionResponse(status=status, feed_id=feed.id, book=book)

    async def unsubscribe(
        self, *, user_id: str, feed_id: int
    ) -> AudiobookUnsubscribeResponse:
        async with open_async_session(self._session_factory) as db:
            result = await db.execute(
                delete(AudiobookSubscription).where(
                    AudiobookSubscription.user_id == user_id,
                    AudiobookSubscription.feed_id == feed_id,
                )
            )
            await db.commit()
        return AudiobookUnsubscribeResponse(
            status="unsubscribed" if int(result.rowcount or 0) else "not_subscribed",
            feed_id=feed_id,
        )

    async def list_subscribed(
        self, *, user_id: str, limit: int = 50, offset: int = 0
    ) -> tuple[list[AudiobookLibraryItem], int]:
        async with open_async_session(self._session_factory) as db:
            where = AudiobookSubscription.user_id == user_id
            total = int(
                await db.scalar(
                    select(func.count(AudiobookSubscription.id)).where(where)
                )
                or 0
            )
            rows = (
                await db.execute(
                    select(AudiobookFeed, SourceItem)
                    .join(
                        AudiobookSubscription,
                        AudiobookSubscription.feed_id == AudiobookFeed.id,
                    )
                    .join(SourceItem, SourceItem.id == AudiobookFeed.source_item_id)
                    .where(where, SourceItem.status == "active")
                    .order_by(
                        AudiobookSubscription.created_at.desc(), AudiobookFeed.id.desc()
                    )
                    .limit(limit)
                    .offset(offset)
                )
            ).all()
        return [self._library_item(feed, item) for feed, item in rows], total

    async def get_book_for_user(
        self, *, user_id: str, book_id: str
    ) -> AudiobookBookResponse:
        async with open_async_session(self._session_factory) as db:
            row = (
                await db.execute(
                    select(AudiobookFeed, SourceItem)
                    .join(SourceItem, SourceItem.id == AudiobookFeed.source_item_id)
                    .join(
                        AudiobookSubscription,
                        AudiobookSubscription.feed_id == AudiobookFeed.id,
                    )
                    .where(
                        AudiobookSubscription.user_id == user_id,
                        SourceItem.item_id == book_id,
                        SourceItem.status == "active",
                    )
                )
            ).one_or_none()
            if row is None:
                raise AudiobookFeedModuleError(
                    "audiobook_not_found", "Audiobook not found.", status_code=404
                )
            feed, source_item = row
            units = list(
                (
                    await db.scalars(
                        select(SourceItemUnit).where(
                            SourceItemUnit.source_item_id == source_item.id
                        )
                    )
                ).all()
            )
        units.sort(
            key=lambda unit: (
                int((unit.detail_json or {}).get("display_order", unit.unit_index)),
                unit.unit_index,
            )
        )
        item = self._library_item(feed, source_item)
        return AudiobookBookResponse(
            **item.model_dump(),
            chapters=[self._chapter(unit) for unit in units],
        )

    async def resolve_track_for_user(
        self,
        *,
        user_id: str,
        book_id: str,
        track_id: str,
    ) -> RssAudiobookTrackSource:
        async with open_async_session(self._session_factory) as db:
            source_item = await db.scalar(
                select(SourceItem)
                .join(
                    AudiobookFeed,
                    AudiobookFeed.source_item_id == SourceItem.id,
                )
                .join(
                    AudiobookSubscription,
                    AudiobookSubscription.feed_id == AudiobookFeed.id,
                )
                .where(
                    AudiobookSubscription.user_id == user_id,
                    SourceItem.item_id == book_id,
                    SourceItem.status == "active",
                )
            )
            if source_item is None:
                raise AudiobookFeedModuleError(
                    "audiobook_not_found", "Audiobook not found.", status_code=404
                )
            units = list(
                (
                    await db.scalars(
                        select(SourceItemUnit).where(
                            SourceItemUnit.source_item_id == source_item.id
                        )
                    )
                ).all()
            )
        for unit in units:
            detail = unit.detail_json or {}
            if detail.get("track_id") != track_id:
                continue
            enclosure_url = detail.get("enclosure_url")
            enclosure_identity = detail.get("enclosure_identity")
            if not isinstance(enclosure_url, str) or not isinstance(
                enclosure_identity, str
            ):
                break
            return RssAudiobookTrackSource(
                book_id=book_id,
                track_id=track_id,
                track_index=unit.unit_index,
                title=unit.title,
                language=(
                    str((source_item.detail_json or {}).get("language"))
                    if (source_item.detail_json or {}).get("language")
                    else None
                ),
                enclosure_url=enclosure_url,
                enclosure_identity=enclosure_identity,
                media_revision=(
                    str(detail["media_revision"])
                    if detail.get("media_revision")
                    else None
                ),
                content_length=(
                    int(detail["file_size_bytes"])
                    if detail.get("file_size_bytes") is not None
                    else None
                ),
                content_type=(
                    str(detail["mime_type"]) if detail.get("mime_type") else None
                ),
                availability="removed" if unit.status == "inactive" else "available",
            )
        raise AudiobookFeedModuleError(
            "audiobook_chapter_not_found",
            "Audiobook chapter not found.",
            status_code=404,
        )

    async def acquire_track_media(
        self,
        *,
        user_id: str,
        book_id: str,
        track_id: str,
    ) -> RssAudiobookTrackSource:
        source = await self.resolve_track_for_user(
            user_id=user_id, book_id=book_id, track_id=track_id
        )
        if source.availability != "available":
            raise AudiobookFeedModuleError(
                "audiobook_chapter_removed",
                "This chapter is no longer available from the feed.",
                status_code=410,
            )
        probe = await probe_remote_audio(
            upstream_url=source.enclosure_url,
            resource_id=track_id,
        )
        async with open_async_session(self._session_factory) as db:
            source_item = await db.scalar(
                select(SourceItem)
                .join(
                    AudiobookFeed,
                    AudiobookFeed.source_item_id == SourceItem.id,
                )
                .join(
                    AudiobookSubscription,
                    AudiobookSubscription.feed_id == AudiobookFeed.id,
                )
                .where(
                    AudiobookSubscription.user_id == user_id,
                    SourceItem.item_id == book_id,
                    SourceItem.status == "active",
                )
            )
            if source_item is None:
                raise AudiobookFeedModuleError(
                    "audiobook_not_found", "Audiobook not found.", status_code=404
                )
            units = list(
                (
                    await db.scalars(
                        select(SourceItemUnit)
                        .where(SourceItemUnit.source_item_id == source_item.id)
                        .with_for_update()
                    )
                ).all()
            )
            unit = next(
                (
                    candidate
                    for candidate in units
                    if (candidate.detail_json or {}).get("track_id") == track_id
                ),
                None,
            )
            if unit is None or unit.status != "active":
                raise AudiobookFeedModuleError(
                    "audiobook_chapter_not_found",
                    "Audiobook chapter not found.",
                    status_code=404,
                )
            detail = dict(unit.detail_json or {})
            if detail.get("enclosure_identity") != source.enclosure_identity:
                raise AudiobookFeedModuleError(
                    "audiobook_chapter_changed",
                    "This chapter changed. Open it again to continue.",
                    status_code=409,
                )
            previous_revision = detail.get("media_revision")
            detail["media_revision"] = probe.media_revision
            if probe.content_length is not None:
                detail["file_size_bytes"] = probe.content_length
            detail["mime_type"] = probe.content_type
            if previous_revision and previous_revision != probe.media_revision:
                detail["transcript_status"] = "missing"
                detail.pop("transcript_media_revision", None)
                detail.pop("transcript_revision", None)
                detail.pop("transcript_path", None)
                unit.capabilities_json = {
                    **dict(unit.capabilities_json or {}),
                    "subtitles": False,
                }
            unit.detail_json = detail
            unit.updated_at = utc_now()
            await db.commit()
        return replace(
            source,
            enclosure_url=probe.upstream_url,
            media_revision=probe.media_revision,
            content_length=probe.content_length,
            content_type=probe.content_type,
        )

    async def set_transcript_status(
        self,
        *,
        book_id: str,
        track_id: str,
        media_revision: str,
        status: Literal["missing", "queued", "generating", "ready", "failed"],
        subtitle_path: Path | None = None,
        source_revision: str | None = None,
    ) -> bool:
        transcript_revision = (
            await run_in_threadpool(subtitle_revision, subtitle_path)
            if subtitle_path is not None
            else None
        )
        relative_path: str | None = None
        if subtitle_path is not None:
            resolved = subtitle_path.resolve(strict=True)
            root = content_paths.root.resolve()
            if not resolved.is_relative_to(root):
                raise ValueError("RSS audiobook transcript escaped content storage")
            relative_path = resolved.relative_to(root).as_posix()

        async with open_async_session(self._session_factory) as db:
            source_item = await db.scalar(
                select(SourceItem)
                .where(SourceItem.item_id == book_id)
                .with_for_update()
            )
            if source_item is None:
                return False
            units = list(
                (
                    await db.scalars(
                        select(SourceItemUnit)
                        .where(SourceItemUnit.source_item_id == source_item.id)
                        .with_for_update()
                    )
                ).all()
            )
            unit = next(
                (
                    candidate
                    for candidate in units
                    if (candidate.detail_json or {}).get("track_id") == track_id
                ),
                None,
            )
            if unit is None:
                return False
            detail = dict(unit.detail_json or {})
            expected_source_revision = source_revision or media_revision
            if detail.get("media_revision") != expected_source_revision:
                return False
            existing_ready = bool(
                detail.get("transcript_status") == "ready"
                and detail.get("transcript_source_revision") == expected_source_revision
                and detail.get("transcript_path")
            )
            if status == "ready" and relative_path and transcript_revision:
                detail["transcript_status"] = "ready"
                detail.pop("transcript_job_status", None)
                detail["transcript_source_revision"] = expected_source_revision
                detail["transcript_media_revision"] = media_revision
                detail["transcript_revision"] = transcript_revision
                detail["transcript_path"] = relative_path
            elif status in {"queued", "generating"}:
                detail["transcript_job_status"] = status
                if not existing_ready:
                    detail["transcript_status"] = status
            elif status in {"missing", "failed"}:
                detail["transcript_job_status"] = status
                if not existing_ready:
                    detail["transcript_status"] = status
                    detail.pop("transcript_source_revision", None)
                    detail.pop("transcript_media_revision", None)
                    detail.pop("transcript_revision", None)
                    detail.pop("transcript_path", None)
            unit.detail_json = detail
            unit.capabilities_json = {
                **dict(unit.capabilities_json or {}),
                "subtitles": status == "ready" or existing_ready,
            }
            unit.updated_at = utc_now()
            source_item.capabilities_json = {
                **dict(source_item.capabilities_json or {}),
                "subtitles": any(
                    candidate is unit
                    and status == "ready"
                    or str((candidate.detail_json or {}).get("transcript_status"))
                    == "ready"
                    for candidate in units
                ),
            }
            source_item.updated_at = utc_now()
            await db.commit()
            return True

    async def get_transcript_artifact_for_user(
        self,
        *,
        user_id: str,
        book_id: str,
        track_id: str,
    ) -> tuple[RssAudiobookTrackSource, str, str | None, Path | None]:
        source = await self.resolve_track_for_user(
            user_id=user_id, book_id=book_id, track_id=track_id
        )
        async with open_async_session(self._session_factory) as db:
            source_item = await db.scalar(
                select(SourceItem).where(SourceItem.item_id == book_id)
            )
            if source_item is None:
                raise AudiobookFeedModuleError(
                    "audiobook_not_found", "Audiobook not found.", status_code=404
                )
            units = list(
                (
                    await db.scalars(
                        select(SourceItemUnit).where(
                            SourceItemUnit.source_item_id == source_item.id
                        )
                    )
                ).all()
            )
        unit = next(
            (
                candidate
                for candidate in units
                if (candidate.detail_json or {}).get("track_id") == track_id
            ),
            None,
        )
        if unit is None:
            raise AudiobookFeedModuleError(
                "audiobook_chapter_not_found",
                "Audiobook chapter not found.",
                status_code=404,
            )
        detail = unit.detail_json or {}
        status = str(detail.get("transcript_status") or "missing")
        source_revision = source.media_revision
        revision = (
            str(detail["transcript_revision"])
            if detail.get("transcript_revision")
            else None
        )
        artifact_path = None
        relative_path = detail.get("transcript_path")
        if (
            status == "ready"
            and source_revision is not None
            and detail.get("transcript_source_revision") == source_revision
            and isinstance(detail.get("transcript_media_revision"), str)
            and isinstance(relative_path, str)
        ):
            root = content_paths.root.resolve()
            candidate = (root / relative_path).resolve()
            if candidate.is_relative_to(root) and candidate.is_file():
                artifact_path = candidate
                source = replace(
                    source,
                    media_revision=str(detail["transcript_media_revision"]),
                )
            else:
                status = "missing"
                revision = None
        elif status == "ready":
            status = "missing"
            revision = None
        return source, status, revision, artifact_path

    async def get_cover_source_for_user(
        self, *, user_id: str, book_id: str
    ) -> str | None:
        async with open_async_session(self._session_factory) as db:
            source_item = await db.scalar(
                select(SourceItem)
                .join(
                    AudiobookFeed,
                    AudiobookFeed.source_item_id == SourceItem.id,
                )
                .join(
                    AudiobookSubscription,
                    AudiobookSubscription.feed_id == AudiobookFeed.id,
                )
                .where(
                    AudiobookSubscription.user_id == user_id,
                    SourceItem.item_id == book_id,
                    SourceItem.status == "active",
                )
            )
            if source_item is None:
                raise AudiobookFeedModuleError(
                    "audiobook_not_found", "Audiobook not found.", status_code=404
                )
            value = (source_item.detail_json or {}).get("cover_url")
            return value if isinstance(value, str) and value else None

    async def refresh(
        self, *, user_id: str, feed_id: int
    ) -> AudiobookFeedRefreshResponse:
        claim = await self._claim_refresh(feed_id=feed_id, user_id=user_id)
        if claim is None:
            async with open_async_session(self._session_factory) as db:
                feed = await db.get(AudiobookFeed, feed_id)
                if feed is None:
                    raise AudiobookFeedModuleError(
                        "audiobook_feed_not_found",
                        "Audiobook feed not found.",
                        status_code=404,
                    )
                chapter_count = await self._active_chapter_count(
                    db, feed.source_item_id
                )
                return AudiobookFeedRefreshResponse(
                    status="busy",
                    feed_id=feed.id,
                    feed_revision=feed.feed_revision,
                    chapter_count=chapter_count,
                )

        try:
            async with self._fetcher.client() as client:
                document = await self._fetcher.fetch(
                    client,
                    claim.canonical_url,
                    max_body_bytes=2 * 1024 * 1024,
                    etag=claim.etag,
                    last_modified=claim.last_modified,
                )
            if document.not_modified:
                return await self._finish_not_modified(claim, document)
            parsed = await run_in_threadpool(
                normalize_audiobook_feed_document,
                document.body,
                request_url=claim.canonical_url,
                final_url=document.final_url or claim.canonical_url,
            )
            return await self._finish_refresh(claim, parsed, document)
        except (PodcastFeedFetchError, AudiobookFeedParseError) as exc:
            await self._fail_refresh(claim, exc)
            if isinstance(exc, AudiobookFeedParseError):
                raise self._parse_error(exc) from exc
            raise self._fetch_error(exc) from exc
        except Exception:
            await self._fail_refresh(claim, None)
            raise

    async def refresh_due_feeds(self, *, limit: int = 20) -> int:
        now = utc_now()
        async with open_async_session(self._session_factory) as db:
            rows = (
                await db.execute(
                    select(AudiobookFeed.id, func.min(AudiobookSubscription.user_id))
                    .join(
                        AudiobookSubscription,
                        AudiobookSubscription.feed_id == AudiobookFeed.id,
                    )
                    .where(
                        AudiobookFeed.status == "active",
                        AudiobookFeed.next_refresh_at.is_not(None),
                        AudiobookFeed.next_refresh_at <= now,
                        (
                            AudiobookFeed.refresh_lease_expires_at.is_(None)
                            | (AudiobookFeed.refresh_lease_expires_at <= now)
                        ),
                    )
                    .group_by(AudiobookFeed.id)
                    .order_by(
                        AudiobookFeed.next_refresh_at.asc(), AudiobookFeed.id.asc()
                    )
                    .limit(max(1, min(int(limit), 100)))
                )
            ).all()
        refreshed = 0
        for feed_id, user_id in rows:
            try:
                await self.refresh(user_id=str(user_id), feed_id=int(feed_id))
                refreshed += 1
            except AudiobookFeedModuleError as exc:
                logger.warning(
                    "RSS audiobook refresh failed: feed_id=%s code=%s retryable=%s",
                    feed_id,
                    exc.code,
                    str(exc.retryable).lower(),
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning(
                    "RSS audiobook refresh failed: feed_id=%s error_type=%s",
                    feed_id,
                    type(exc).__name__,
                )
        return refreshed

    async def start_auto_refresher(
        self,
        *,
        interval_seconds: int = 15 * 60,
        initial_delay_seconds: int = 300,
    ) -> None:
        if initial_delay_seconds > 0:
            await asyncio.sleep(initial_delay_seconds)
        interval = max(int(interval_seconds), 60)
        while True:
            try:
                count = await self.refresh_due_feeds()
                if count:
                    logger.info("Refreshed %s due RSS audiobook feeds", count)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning(
                    "RSS audiobook auto-refresh sweep failed: error_type=%s",
                    type(exc).__name__,
                )
            await asyncio.sleep(interval)

    async def _fetch_and_parse(
        self, feed_url: str
    ) -> tuple[ParsedAudiobookFeed, FetchedFeedDocument]:
        try:
            validate_audiobook_feed_url(feed_url)
            async with self._fetcher.client() as client:
                document = await self._fetcher.fetch(
                    client, feed_url, max_body_bytes=2 * 1024 * 1024
                )
            parsed = await run_in_threadpool(
                normalize_audiobook_feed_document,
                document.body,
                request_url=feed_url,
                final_url=document.final_url or feed_url,
            )
            return parsed, document
        except AudiobookFeedParseError as exc:
            raise self._parse_error(exc) from exc
        except PodcastFeedFetchError as exc:
            raise self._fetch_error(exc) from exc

    def _preview_response(
        self, parsed: ParsedAudiobookFeed
    ) -> AudiobookFeedPreviewResponse:
        preview_token = create_feed_preview_token(
            request_identity=parsed.request_identity,
            final_identity=parsed.final_identity,
            revision=parsed.revision,
        )
        cover_url = None
        if parsed.cover_url:
            cover_token = create_feed_preview_cover_token(parsed.cover_url)
            cover_url = f"/api/content/audiobook/feeds/preview-cover?token={quote(cover_token, safe='')}"
        visible = parsed.chapters[:_PREVIEW_CHAPTER_LIMIT]
        return AudiobookFeedPreviewResponse(
            preview_revision=parsed.revision,
            preview_token=preview_token,
            title=parsed.title,
            author=parsed.author,
            publisher=parsed.publisher,
            description=parsed.description,
            language=parsed.language,
            cover_url=cover_url,
            chapter_count=len(parsed.chapters),
            unsupported_entry_count=parsed.unsupported_entry_count,
            known_duration_seconds=parsed.known_duration_seconds,
            duration_complete=parsed.duration_complete,
            ordering_basis=parsed.ordering_basis,  # type: ignore[arg-type]
            ordering_ambiguous=parsed.ordering_ambiguous,
            chapters=[
                AudiobookFeedPreviewChapter(
                    preview_id=chapter.preview_id,
                    display_order=chapter.display_order,
                    title=chapter.title,
                    duration_seconds=chapter.duration_seconds,
                    file_size_bytes=chapter.file_size_bytes,
                    mime_type=chapter.mime_type,
                )
                for chapter in visible
            ],
            chapters_truncated=len(visible) < len(parsed.chapters),
        )

    async def _claim_refresh(
        self, *, feed_id: int, user_id: str
    ) -> ClaimedRefresh | None:
        now = utc_now()
        async with open_async_session(self._session_factory) as db:
            feed = await db.scalar(
                select(AudiobookFeed)
                .join(
                    AudiobookSubscription,
                    AudiobookSubscription.feed_id == AudiobookFeed.id,
                )
                .where(
                    AudiobookFeed.id == feed_id,
                    AudiobookSubscription.user_id == user_id,
                )
                .with_for_update()
            )
            if feed is None:
                raise AudiobookFeedModuleError(
                    "audiobook_feed_not_found",
                    "Audiobook feed not found.",
                    status_code=404,
                )
            lease_expiry = ensure_utc_datetime(feed.refresh_lease_expires_at)
            if lease_expiry is not None and lease_expiry > now:
                await db.rollback()
                return None
            token = uuid.uuid4().hex
            feed.refresh_lease_token = token
            feed.refresh_lease_expires_at = now + _REFRESH_LEASE
            await db.commit()
            return ClaimedRefresh(
                feed_id=feed.id,
                lease_token=token,
                canonical_url=feed.canonical_url,
                etag=feed.etag,
                last_modified=feed.last_modified,
            )

    async def _finish_not_modified(
        self, claim: ClaimedRefresh, document: FetchedFeedDocument
    ) -> AudiobookFeedRefreshResponse:
        async with open_async_session(self._session_factory) as db:
            feed = await self._leased_feed(db, claim)
            if feed is None:
                raise AudiobookFeedModuleError(
                    "audiobook_refresh_superseded",
                    "A newer refresh already completed.",
                    status_code=409,
                )
            now = utc_now()
            feed.etag = (document.etag or feed.etag or "")[:500] or None
            feed.last_modified = (document.last_modified or feed.last_modified or "")[
                :500
            ] or None
            feed.last_checked_at = now
            feed.last_success_at = now
            feed.last_failure_code = None
            feed.next_refresh_at = now + _REFRESH_INTERVAL
            feed.refresh_lease_token = None
            feed.refresh_lease_expires_at = None
            chapter_count = await self._active_chapter_count(db, feed.source_item_id)
            response = AudiobookFeedRefreshResponse(
                status="unchanged",
                feed_id=feed.id,
                feed_revision=feed.feed_revision,
                chapter_count=chapter_count,
            )
            await db.commit()
            return response

    async def _finish_refresh(
        self,
        claim: ClaimedRefresh,
        parsed: ParsedAudiobookFeed,
        document: FetchedFeedDocument,
    ) -> AudiobookFeedRefreshResponse:
        async with open_async_session(self._session_factory) as db:
            feed = await self._leased_feed(db, claim)
            if feed is None:
                raise AudiobookFeedModuleError(
                    "audiobook_refresh_superseded",
                    "A newer refresh already completed.",
                    status_code=409,
                )
            await self._lock_identity(db, parsed.final_identity)
            source_item = await db.get(SourceItem, feed.source_item_id)
            if source_item is None:
                raise AudiobookFeedModuleError(
                    "audiobook_feed_state_invalid",
                    "This audiobook is temporarily unavailable.",
                    status_code=503,
                    retryable=True,
                )
            unchanged = feed.feed_revision == parsed.revision
            if not unchanged:
                feed.refresh_generation = int(feed.refresh_generation or 0) + 1
            await self._reconcile(
                db,
                feed=feed,
                source_item=source_item,
                parsed=parsed,
                document=document,
            )
            await self._upsert_alias(
                db,
                feed=feed,
                alias_url=parsed.final_url,
                alias_identity=parsed.final_identity,
                alias_kind="redirect_final",
            )
            feed.refresh_lease_token = None
            feed.refresh_lease_expires_at = None
            response = AudiobookFeedRefreshResponse(
                status="unchanged" if unchanged else "refreshed",
                feed_id=feed.id,
                feed_revision=feed.feed_revision,
                chapter_count=len(parsed.chapters),
            )
            await db.commit()
            return response

    async def _fail_refresh(
        self,
        claim: ClaimedRefresh,
        error: Exception | None,
    ) -> None:
        async with open_async_session(self._session_factory) as db:
            feed = await self._leased_feed(db, claim)
            if feed is None:
                return
            now = utc_now()
            feed.last_checked_at = now
            feed.last_failure_code = self._failure_code(error)
            feed.next_refresh_at = now + _REFRESH_FAILURE_BACKOFF
            feed.refresh_lease_token = None
            feed.refresh_lease_expires_at = None
            await db.commit()

    async def _reconcile(
        self,
        db: AsyncSession,
        *,
        feed: AudiobookFeed,
        source_item: SourceItem,
        parsed: ParsedAudiobookFeed,
        document: FetchedFeedDocument,
    ) -> None:
        existing = list(
            (
                await db.scalars(
                    select(SourceItemUnit).where(
                        SourceItemUnit.source_item_id == source_item.id
                    )
                )
            ).all()
        )
        by_identity = {
            str((unit.detail_json or {}).get("upstream_identity")): unit
            for unit in existing
            if (unit.detail_json or {}).get("upstream_identity")
        }
        next_index = max((unit.unit_index for unit in existing), default=-1) + 1
        active_unit_ids: set[int] = set()
        now = utc_now()
        for chapter in parsed.chapters:
            unit = by_identity.get(chapter.upstream_identity)
            if unit is None:
                unit = SourceItemUnit(
                    source_item_id=source_item.id,
                    unit_index=next_index,
                    source_id=build_audiobook_source_id(
                        source_item.item_id, next_index
                    ),
                    source_type="audiobook",
                    title=chapter.title,
                    progress_unit="seconds",
                )
                next_index += 1
                db.add(unit)
                track_id = new_audiobook_track_id()
            else:
                track_id = str((unit.detail_json or {}).get("track_id") or "")
                if not track_id:
                    track_id = new_audiobook_track_id()
            previous_detail = dict(unit.detail_json or {})
            same_media_identity = (
                previous_detail.get("enclosure_identity") == chapter.enclosure_identity
            )
            detail = {
                "book_id": source_item.item_id,
                "track_id": track_id,
                "track_index": unit.unit_index,
                "display_order": chapter.display_order,
                "title": chapter.title,
                "duration_seconds": chapter.duration_seconds,
                "file_size_bytes": chapter.file_size_bytes,
                "mime_type": chapter.mime_type,
                "upstream_identity": chapter.upstream_identity,
                "enclosure_url": chapter.enclosure_url,
                "enclosure_identity": chapter.enclosure_identity,
                "availability": "available",
                "transcript_status": (
                    str(previous_detail.get("transcript_status") or "missing")
                    if same_media_identity
                    else "missing"
                ),
                "media_revision": (
                    previous_detail.get("media_revision")
                    if same_media_identity
                    else None
                ),
            }
            if same_media_identity:
                for key in (
                    "transcript_media_revision",
                    "transcript_revision",
                    "transcript_path",
                ):
                    if previous_detail.get(key) is not None:
                        detail[key] = previous_detail[key]
            unit.title = chapter.title
            unit.preview = None
            unit.progress_unit = "seconds"
            unit.progress_total = int(chapter.duration_seconds or 0)
            unit.word_count = 0
            unit.content_profile = "audio"
            unit.capabilities_json = {
                "audio": True,
                "timeline": True,
                "subtitles": detail["transcript_status"] == "ready",
                "rss": True,
            }
            unit.detail_json = detail
            unit.status = "active"
            unit.indexed_generation = int(feed.refresh_generation or 1)
            unit.indexed_at = now
            unit.updated_at = now
            active_unit_ids.add(unit.id)

        for unit in existing:
            if unit.id not in active_unit_ids and unit.status != "inactive":
                detail = dict(unit.detail_json or {})
                detail["availability"] = "removed"
                unit.detail_json = detail
                unit.status = "inactive"
                unit.indexed_generation = int(feed.refresh_generation or 1)
                unit.updated_at = now

        source_item.title = parsed.title
        source_item.summary = parsed.description
        source_item.status = "active"
        source_item.capabilities_json = {
            "audio": True,
            "timeline": True,
            "subtitles": any(
                str((unit.detail_json or {}).get("transcript_status")) == "ready"
                for unit in existing
            ),
            "rss": True,
        }
        source_item.detail_json = {
            "author": parsed.author,
            "language": parsed.language,
            "publisher": parsed.publisher,
            "cover_url": parsed.cover_url,
            "website_url": parsed.website_url,
            "track_count": len(parsed.chapters),
            "feed_revision": parsed.revision,
            "ordering_basis": parsed.ordering_basis,
            "ordering_ambiguous": parsed.ordering_ambiguous,
            "provenance_label": self._provenance_label(parsed.publisher),
        }
        source_item.updated_at = now

        feed.canonical_url = parsed.final_url
        feed.canonical_identity = parsed.final_identity
        feed.request_url = parsed.request_url
        feed.title = parsed.title
        feed.feed_revision = parsed.revision
        feed.etag = (document.etag or "")[:500] or None
        feed.last_modified = (document.last_modified or "")[:500] or None
        feed.last_checked_at = now
        feed.last_success_at = now
        feed.last_failure_code = None
        feed.next_refresh_at = now + _REFRESH_INTERVAL
        feed.updated_at = now
        await db.flush()

    async def _ensure_rss_source(self, db: AsyncSession) -> ContentSource:
        values = {
            "source_id": RSS_AUDIOBOOK_SOURCE_ID,
            "source_type": "audiobook",
            "title": RSS_AUDIOBOOK_SOURCE_LABEL,
            "summary": "User-subscribed RSS audiobooks",
            "status": "active",
            "detail_json": {
                "managed": True,
                "visibility": "membership",
                "capabilities": {
                    "catalog": True,
                    "audio": True,
                    "timeline": True,
                    "rss": True,
                },
            },
        }
        dialect = db.bind.dialect.name if db.bind is not None else ""
        if dialect == "postgresql":
            statement = (
                pg_insert(ContentSource)
                .values(**values)
                .on_conflict_do_nothing(index_elements=[ContentSource.source_id])
            )
        elif dialect == "sqlite":
            statement = (
                sqlite_insert(ContentSource)
                .values(**values)
                .on_conflict_do_nothing(index_elements=[ContentSource.source_id])
            )
        else:
            source = await db.scalar(
                select(ContentSource).where(
                    ContentSource.source_id == RSS_AUDIOBOOK_SOURCE_ID
                )
            )
            if source is None:
                source = ContentSource(**values)
                db.add(source)
                await db.flush()
            return source
        await db.execute(statement)
        source = await db.scalar(
            select(ContentSource).where(
                ContentSource.source_id == RSS_AUDIOBOOK_SOURCE_ID
            )
        )
        if source is None:
            raise RuntimeError("Failed to create RSS audiobook source")
        return source

    async def _find_feed_by_identities(
        self, db: AsyncSession, identities: set[str]
    ) -> AudiobookFeed | None:
        if not identities:
            return None
        feeds = list(
            (
                await db.scalars(
                    select(AudiobookFeed)
                    .join(
                        AudiobookFeedAlias,
                        AudiobookFeedAlias.feed_id == AudiobookFeed.id,
                    )
                    .where(AudiobookFeedAlias.alias_identity.in_(identities))
                    .distinct()
                )
            ).all()
        )
        if len(feeds) > 1:
            raise AudiobookFeedModuleError(
                "audiobook_feed_alias_conflict",
                "This feed redirects to an already known audiobook.",
                status_code=409,
            )
        return feeds[0] if feeds else None

    async def _upsert_alias(
        self,
        db: AsyncSession,
        *,
        feed: AudiobookFeed,
        alias_url: str,
        alias_identity: str,
        alias_kind: str,
    ) -> None:
        alias = await db.scalar(
            select(AudiobookFeedAlias).where(
                AudiobookFeedAlias.alias_identity == alias_identity
            )
        )
        if alias is None:
            db.add(
                AudiobookFeedAlias(
                    feed_id=feed.id,
                    alias_url=alias_url,
                    alias_identity=alias_identity,
                    alias_kind=alias_kind,
                )
            )
            await db.flush()
            return
        if alias.feed_id != feed.id:
            raise AudiobookFeedModuleError(
                "audiobook_feed_alias_conflict",
                "This feed redirects to an already known audiobook.",
                status_code=409,
            )
        alias.alias_url = alias_url
        alias.alias_kind = alias_kind
        alias.updated_at = utc_now()

    async def _lock_identity(self, db: AsyncSession, identity: str) -> None:
        dialect = db.bind.dialect.name if db.bind is not None else ""
        if dialect == "postgresql":
            await db.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:identity, 0))"),
                {"identity": f"audiobook-feed:{identity}"},
            )
        elif dialect == "sqlite" and not db.in_transaction():
            await begin_sqlite_write(db)

    async def _leased_feed(
        self, db: AsyncSession, claim: ClaimedRefresh
    ) -> AudiobookFeed | None:
        return await db.scalar(
            select(AudiobookFeed)
            .where(
                AudiobookFeed.id == claim.feed_id,
                AudiobookFeed.refresh_lease_token == claim.lease_token,
            )
            .with_for_update()
        )

    async def _active_chapter_count(self, db: AsyncSession, source_item_id: int) -> int:
        return int(
            await db.scalar(
                select(func.count(SourceItemUnit.id)).where(
                    SourceItemUnit.source_item_id == source_item_id,
                    SourceItemUnit.status == "active",
                )
            )
            or 0
        )

    def _library_item(
        self, feed: AudiobookFeed, source_item: SourceItem
    ) -> AudiobookLibraryItem:
        detail = source_item.detail_json or {}
        return AudiobookLibraryItem(
            id=source_item.item_id,
            title=source_item.title,
            author=detail.get("author"),
            publisher=detail.get("publisher"),
            description=source_item.summary,
            language=detail.get("language"),
            cover_image_url=f"/api/content/audiobook/books/{source_item.item_id}/cover",
            track_count=int(detail.get("track_count") or 0),
            has_subtitles=bool((source_item.capabilities_json or {}).get("subtitles")),
            transcript_status="partial"
            if bool((source_item.capabilities_json or {}).get("subtitles"))
            else "none",
            canonical_id=source_item.item_id,
            managed=True,
            subscribed=True,
            provenance_label=detail.get("provenance_label"),
            feed_id=feed.id,
            source_kind="rss",
        )

    def _chapter(self, unit: SourceItemUnit) -> AudiobookChapter:
        detail = unit.detail_json or {}
        duration = detail.get("duration_seconds")
        return AudiobookChapter(
            track_id=str(detail.get("track_id")),
            track_index=unit.unit_index,
            display_order=int(detail.get("display_order", unit.unit_index)),
            title=unit.title,
            duration_seconds=int(duration) if duration is not None else None,
            file_size_bytes=detail.get("file_size_bytes"),
            mime_type=detail.get("mime_type"),
            availability="removed" if unit.status == "inactive" else "available",
            transcript_status=detail.get("transcript_status") or "missing",
            media_revision=detail.get("media_revision"),
        )

    @staticmethod
    def _book_id_for_identity(identity: str) -> str:
        return "rss-" + hashlib.sha256(identity.encode("utf-8")).hexdigest()[:32]

    @staticmethod
    def _provenance_label(publisher: str | None) -> str:
        return f"{publisher} · RSS" if publisher else "RSS audiobook"

    @staticmethod
    def _failure_code(error: Exception | None) -> str:
        if isinstance(error, PodcastFeedFetchError):
            return str(error.code)[:80]
        if isinstance(error, AudiobookFeedParseError):
            return str(error.code)[:80]
        return "audiobook_feed_refresh_failed"

    @staticmethod
    def _parse_error(error: AudiobookFeedParseError) -> AudiobookFeedModuleError:
        status = 422 if error.code.startswith("audiobook_feed_") else 400
        return AudiobookFeedModuleError(error.code, str(error), status_code=status)

    @staticmethod
    def _fetch_error(error: PodcastFeedFetchError) -> AudiobookFeedModuleError:
        if error.code in {"invalid_url", "blocked_destination", "invalid_redirect"}:
            return AudiobookFeedModuleError(
                "audiobook_feed_url_not_allowed",
                "Audiobook feed URL is not allowed.",
                status_code=400,
            )
        if error.code in {"timeout", "connect_error", "upstream_error"}:
            return AudiobookFeedModuleError(
                "audiobook_feed_unavailable",
                "Audiobook feed is temporarily unavailable.",
                status_code=502,
                retryable=True,
            )
        if error.code in {"body_too_large", "invalid_content_type"}:
            return AudiobookFeedModuleError(
                "audiobook_feed_unsupported_response",
                "Audiobook feed response is not supported.",
                status_code=422,
            )
        return AudiobookFeedModuleError(
            "audiobook_feed_unavailable",
            "Audiobook feed could not be loaded.",
            status_code=502,
            retryable=True,
        )
