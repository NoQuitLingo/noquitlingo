from datetime import timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo
from fastapi import HTTPException
from sqlalchemy import (
    String,
    and_,
    cast,
    case,
    delete,
    func,
    insert,
    literal,
    or_,
    select,
)
from app.core.datetime_utils import utc_now
from app.core.db import AsyncSessionFactory
from app.database.performance import get_performance_data
from app.database.performance_aggregations import (
    fetch_daily_study_data,
    fetch_overall_totals,
)
from app.db.capabilities import dialect_name_from_session
from app.models.learning.local_activity_orm import (
    ContentActivityReceipt,
    PerformanceSnapshot,
    PerformanceSnapshotFeed,
    PerformanceSnapshotEvent,
)
from app.models.learning.learning_orm import ContentActivityDaily, UserActionEvent
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.core.local_statistics_schemas import (
    StatisticsSnapshotRequest,
    StatisticsSnapshotResponse,
    StatisticsDailyRecord,
    StatisticsWindowContract,
    StatisticsDailyFeed,
    StatisticsFeedPage,
    StatisticsReceiptPage,
)


def daily_record(row):
    return StatisticsDailyRecord(
        **{
            **row,
            "sentence_review_ms": row.get("_sentence_review_ms", 0),
            "article_review_ms": row.get("_article_review_ms", 0),
        }
    )


async def create_statistics_snapshot(
    factory: AsyncSessionFactory, user_id: str, request: StatisticsSnapshotRequest
):
    zone = ZoneInfo(request.timezone)
    as_of = utc_now()
    today = as_of.astimezone(zone).date()
    snapshot_id = str(uuid4())
    # A repeatable database view covers every category, feed page and receipt.
    # No provider/file wait occurs while this transaction owns a connection.
    async with factory() as db:
        if dialect_name_from_session(db) == "postgresql":
            await db.connection(
                execution_options={"isolation_level": "REPEATABLE READ"}
            )
        else:
            await db.begin()
        daily = []
        windows = []
        for days in (365, 84, 30):
            cutoff = as_of - timedelta(days=days)
            payload = await fetch_daily_study_data(
                db,
                cutoff=cutoff,
                user_id=user_id,
                timezone=request.timezone,
                include_raw_daily=True,
                as_of=as_of,
            )
            raw = [daily_record(row) for row in payload["daily_raw"]]
            if days == 365:
                daily = raw
            first = min(cutoff.date(), cutoff.astimezone(zone).date())
            boundary = max(cutoff.date(), cutoff.astimezone(zone).date())
            totals = await fetch_overall_totals(db, cutoff=cutoff, user_id=user_id)
            windows.append(
                StatisticsWindowContract(
                    days=days,
                    start_inclusive=first,
                    end_inclusive=today,
                    feed_start_inclusive=cutoff.date(),
                    boundary_through=boundary,
                    boundary_days=[row for row in raw if row.date <= boundary],
                    sentence_review_ms=totals["sentence_review_ms"],
                    article_review_ms=totals["article_review_ms"],
                    totals=await get_performance_data(
                        days=days,
                        user_id=user_id,
                        db=db,
                        as_of=as_of,
                        overall_totals=totals,
                    ),
                )
            )
        # Identities only, never raw historical activity payloads. Taking every
        # receipt in coverage avoids double-counting when a device has >200
        # pending contributions or loses a successful delivery response.
        included = (
            select(ContentActivityReceipt.event_id.label("event_id"))
            .where(
                ContentActivityReceipt.user_id == user_id,
                ContentActivityReceipt.local_date
                >= (as_of - timedelta(days=366)).date(),
            )
            .union(
                select(UserActionEvent.dedupe_key.label("event_id")).where(
                    UserActionEvent.user_id == user_id,
                    UserActionEvent.event_name == "review_active_delta",
                    UserActionEvent.event_version == 2,
                    UserActionEvent.module == "review",
                    UserActionEvent.action == "active_delta",
                    UserActionEvent.occurred_at >= as_of - timedelta(days=365),
                    UserActionEvent.dedupe_key.is_not(None),
                )
            )
            .subquery()
        )
        # Materialize identities in SQL, with bounded client pages. Python never
        # holds the account's complete receipt history in memory.
        await db.execute(
            delete(PerformanceSnapshot).where(PerformanceSnapshot.expires_at < as_of)
        )
        snapshot = PerformanceSnapshot(
            id=snapshot_id,
            user_id=user_id,
            created_at=as_of,
            expires_at=as_of + timedelta(minutes=15),
            payload={},
        )
        db.add(snapshot)
        await db.flush()
        await db.execute(
            insert(PerformanceSnapshotEvent).from_select(
                ["snapshot_id", "position", "event_id"],
                select(
                    literal(snapshot_id),
                    func.row_number().over(order_by=included.c.event_id) - 1,
                    included.c.event_id,
                ),
            )
        )
        receipt_rows = await db.scalar(
            select(func.count())
            .select_from(PerformanceSnapshotEvent)
            .where(PerformanceSnapshotEvent.snapshot_id == snapshot_id)
        )
        # These are grouped daily records, never a download of raw listening events.
        statement = (
            select(
                ContentActivityDaily.local_date,
                PodcastFeed.id,
                PodcastFeed.title,
                PodcastFeed.image_url,
                func.sum(
                    case(
                        (
                            ContentActivityDaily.mode == "podcast_normal",
                            ContentActivityDaily.active_seconds,
                        ),
                        else_=0,
                    )
                ),
                func.sum(
                    case(
                        (
                            ContentActivityDaily.mode == "podcast_intensive",
                            ContentActivityDaily.active_seconds,
                        ),
                        else_=0,
                    )
                ),
            )
            .select_from(ContentActivityDaily)
            .join(
                PodcastEpisode,
                ContentActivityDaily.source_id == cast(PodcastEpisode.id, String),
            )
            .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
            .where(
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.source_type == "podcast",
                ContentActivityDaily.mode.in_(("podcast_normal", "podcast_intensive")),
                ContentActivityDaily.local_date >= (as_of - timedelta(days=365)).date(),
                ContentActivityDaily.local_date <= today,
            )
            .group_by(
                ContentActivityDaily.local_date,
                PodcastFeed.id,
                PodcastFeed.title,
                PodcastFeed.image_url,
            )
            .order_by(ContentActivityDaily.local_date, PodcastFeed.id)
        )
        feed_rows = 0
        last = None
        while True:
            page = statement
            if last is not None:
                page = page.where(
                    or_(
                        ContentActivityDaily.local_date > last[0],
                        and_(
                            ContentActivityDaily.local_date == last[0],
                            PodcastFeed.id > last[1],
                        ),
                    )
                )
            rows = (await db.execute(page.limit(200))).all()
            if not rows:
                break
            for index, row in enumerate(rows):
                value = StatisticsDailyFeed(
                    date=row[0],
                    feed_id=row[1],
                    title=row[2] or f"Podcast {row[1]}",
                    image_url=row[3],
                    normal_seconds=row[4] or 0,
                    intensive_seconds=row[5] or 0,
                )
                db.add(
                    PerformanceSnapshotFeed(
                        snapshot_id=snapshot_id,
                        position=feed_rows + index,
                        payload=value.model_dump(mode="json"),
                    )
                )
            feed_rows += len(rows)
            last = rows[-1][:2]
            await db.flush()
        result = StatisticsSnapshotResponse(
            snapshot_id=snapshot_id,
            as_of=as_of,
            timezone=request.timezone,
            coverage_start=windows[0].start_inclusive,
            coverage_end=today,
            daily=daily,
            windows=windows,
            receipt_rows=receipt_rows,
            feed_rows=feed_rows,
        )
        snapshot.payload = result.model_dump(mode="json")
        await db.commit()
        return result


async def read_statistics_receipt_page(
    db, user_id: str, snapshot_id: str, offset: int, limit: int
):
    snapshot = await db.scalar(
        select(PerformanceSnapshot.id).where(
            PerformanceSnapshot.id == snapshot_id,
            PerformanceSnapshot.user_id == user_id,
            PerformanceSnapshot.expires_at >= utc_now(),
        )
    )
    if snapshot is None:
        raise HTTPException(status_code=410, detail="statistics_snapshot_expired")
    rows = list(
        (
            await db.scalars(
                select(PerformanceSnapshotEvent.event_id)
                .where(
                    PerformanceSnapshotEvent.snapshot_id == snapshot_id,
                    PerformanceSnapshotEvent.position >= offset,
                )
                .order_by(PerformanceSnapshotEvent.position)
                .limit(limit + 1)
            )
        ).all()
    )
    return StatisticsReceiptPage(
        snapshot_id=snapshot_id,
        event_ids=rows[:limit],
        next_offset=offset + limit if len(rows) > limit else None,
    )


async def read_statistics_feed_page(
    db, user_id: str, snapshot_id: str, offset: int, limit: int
):
    snapshot = await db.scalar(
        select(PerformanceSnapshot).where(
            PerformanceSnapshot.id == snapshot_id,
            PerformanceSnapshot.user_id == user_id,
            PerformanceSnapshot.expires_at >= utc_now(),
        )
    )
    if snapshot is None:
        raise HTTPException(status_code=410, detail="statistics_snapshot_expired")
    rows = list(
        (
            await db.scalars(
                select(PerformanceSnapshotFeed)
                .where(
                    PerformanceSnapshotFeed.snapshot_id == snapshot_id,
                    PerformanceSnapshotFeed.position >= offset,
                )
                .order_by(PerformanceSnapshotFeed.position)
                .limit(limit + 1)
            )
        ).all()
    )
    return StatisticsFeedPage(
        snapshot_id=snapshot_id,
        rows=[row.payload for row in rows[:limit]],
        next_offset=offset + limit if len(rows) > limit else None,
    )
