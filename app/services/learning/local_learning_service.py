"""Prepared evidence and atomic replay over the existing learning domain owners.

No network, parser or provider work may run inside this transaction. A prepared
basis is an optimistic concurrency token, not permission or scheduling authority.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.upsert import with_for_update_if_supported
from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.content.podcast_orm import PodcastEpisode
from app.models.learning.local_learning_schemas import (
    LocalLearningCommand,
    LocalLearningReceipt,
    LocalLearningSnapshot,
)
from app.models.learning.content_review_schemas import (
    ContentReviewItemResponse,
    ContentReviewSignalResponse,
)
from app.models.learning.reading_review_schemas import (
    ReadingReviewSignalResponse,
    ReadingReviewTargetResponse,
)
from app.models.orm import (
    ContentSource,
    SourceItem,
    SourceItemUnit,
    SentenceReviewItem,
    ReadingReviewItem,
    ReadingReviewSession,
    ContentReviewItem,
    ContentReviewSession,
    ReviewTransition,
)
from app.services.content.core.source_unit_reads import (
    source_unit_summary_columns,
    source_unit_summary_from_row,
)
from app.services.content.podcast.episode_reads import (
    episode_summary_columns,
    episode_summary_from_row,
)
from app.services.core.cache_invalidation import invalidate_vocab_review_content
from app.services.core.local_command_receipts import claim_local_command
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)
from app.services.learning import reading_review_service as reading
from app.services.learning import content_review_service as podcast
from app.services.learning import review_command_service as sentence
from app.services.learning import sentence_study_recording_service as study
from app.services.learning.review_projection_service import (
    project_review_items_for_user,
)
from app.services.learning.review_scheduling_service import (
    SCHEDULER_VERSION,
    accept_due_rating,
    correct_latest_rating,
    lock_schedule,
)
from app.services.learning import sentence_study_diagnosis
from app.services.learning.source_admission import (
    accessible_learning_source_clauses,
    learning_source_revision,
)
from app.services.learning.sentence_study_projection import study_projection
from app.services.core.source_id import parse_podcast_episode_source_id
from app.services.learning.vocabulary_lookup_service import record_vocabulary_lookup


def _json(value):
    if isinstance(value, datetime):
        return ensure_utc_datetime(value).isoformat()
    raise TypeError(type(value).__name__)


def _plain(value):
    return json.loads(
        json.dumps(value, default=_json, sort_keys=True, separators=(",", ":"))
    )


def _digest(value):
    return (
        "sha256:"
        + hashlib.sha256(
            json.dumps(_plain(value), sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()
    )


def _conflict():
    return HTTPException(status_code=409, detail="learning_evidence_basis_conflict")


async def _source(db, user_id, source_id, *, lock=False):
    statement = (
        select(
            *source_unit_summary_columns(),
            learning_source_revision().label("learning_revision"),
        )
        .select_from(SourceItemUnit)
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            SourceItemUnit.source_id == source_id,
            *accessible_learning_source_clauses(user_id),
        )
    )
    if lock:
        statement = with_for_update_if_supported(
            statement, db, of=(SourceItem, SourceItemUnit)
        )
    row = (
        (await db.execute(statement.execution_options(populate_existing=True)))
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise HTTPException(status_code=404, detail="learning_source_unavailable")
    unit = source_unit_summary_from_row(row)
    revision = row["learning_revision"]
    if not revision or unit.progress_unit != "sentence":
        raise HTTPException(status_code=409, detail="learning_source_not_prepared")
    return (
        unit,
        str(revision),
        [unit.source_id, revision, unit.indexed_generation, unit.progress_total],
    )


def _schedule_state(schedule):
    return {
        key: getattr(schedule, key)
        for key in (
            "id",
            "status",
            "due_at",
            "last_review_at",
            "fsrs_state",
            "fsrs_step",
            "fsrs_stability",
            "fsrs_difficulty",
        )
    }


def _session_state(session):
    if session is None:
        return None
    return {
        "id": session.id,
        "status": session.status,
        "progress": session.progress_state,
        "updated": session.progress_updated_at,
    }


async def prepare_learning(db: AsyncSession, *, user_id: str, domain: str, target: str):
    # Snapshot and replay use the same source -> item -> schedule -> session order.
    # Locks end with the request transaction; no provider or filesystem work runs here.
    if domain == "study":
        unit, revision, state = await _source(db, user_id, target, lock=True)
        progress, indexes, highlights, responses = await study_projection(
            db, user_id, target
        )
        data = {
            "progress": progress,
            "studied_indexes": indexes,
            "studied_responses": responses,
            "highlights": highlights,
            "source_type": unit.source_type,
            "sentence_total": unit.progress_total,
        }
    elif domain in {"sentence", "reading"}:
        if not target.isdigit() or int(target) < 1:
            raise HTTPException(status_code=422, detail="learning_item_invalid")
        model = SentenceReviewItem if domain == "sentence" else ReadingReviewItem
        item = await db.scalar(
            select(model).where(model.id == int(target), model.user_id == user_id)
        )
        if item is None:
            raise HTTPException(status_code=404, detail="learning_item_unavailable")
        source_id = item.source_id if domain == "sentence" else item.unit_source_id
        unit, revision, source_state = await _source(db, user_id, source_id, lock=True)
        # Serialize mutations without blocking FK KEY SHARE from an online
        # session's new Evidence. That writer can already hold the Session we
        # lock below; FOR UPDATE here would invert the Item/Session lock order.
        item = await db.scalar(
            with_for_update_if_supported(
                select(model).where(model.id == int(target), model.user_id == user_id),
                db,
                key_share=True,
                of=model,
            ).execution_options(populate_existing=True)
        )
        if item is None or source_id != (
            item.source_id if domain == "sentence" else item.unit_source_id
        ):
            raise _conflict()
        schedule = await lock_schedule(db, item.schedule_id)
        transitions = (
            await db.execute(
                select(
                    ReviewTransition.id,
                    ReviewTransition.rating,
                    ReviewTransition.corrected_at,
                )
                .where(ReviewTransition.schedule_id == schedule.id)
                .order_by(ReviewTransition.id.desc())
                .limit(1)
            )
        ).all()
        state = [
            source_state,
            SCHEDULER_VERSION,
            sentence.SENTENCE_RATING_MAPPER_VERSION
            if domain == "sentence"
            else reading.READING_RATING_MAPPER_VERSION,
            _schedule_state(schedule),
            [tuple(row) for row in transitions],
        ]
        if domain == "sentence":
            projected = await project_review_items_for_user(db, user_id, [item])
            projection = projected[0][1]
            state += [
                item.sentence_text,
                item.sentence_index,
                projection.highlighted_items,
                projection.queue_eligible,
            ]
            data = {
                "item": {
                    "id": item.id,
                    "source_id": source_id,
                    "sentence_index": item.sentence_index,
                    "sentence_text": item.sentence_text,
                    "highlighted_items": projection.highlighted_items,
                    "difficulty_type": item.difficulty_type,
                    "due_at": schedule.due_at,
                    "enrolled_at": item.enrolled_at,
                    "is_first_review": schedule.last_review_at is None,
                },
                "sentence_total": unit.progress_total,
                "eligible": projection.queue_eligible
                and schedule.status == "active"
                and ensure_utc_datetime(schedule.due_at) <= utc_now(),
            }
        else:
            session_statement = (
                select(ReadingReviewSession)
                .where(ReadingReviewSession.review_item_id == item.id)
                .order_by(ReadingReviewSession.id.desc())
                .limit(1)
            )
            session_statement = with_for_update_if_supported(session_statement, db)
            session = await db.scalar(
                session_statement.execution_options(populate_existing=True)
            )
            targets = [
                ReadingReviewTargetResponse.model_validate(row).model_dump(mode="json")
                for row in await reading._review_targets(
                    db, user_id=user_id, item_id=item.id
                )
            ]
            signals = (
                [
                    ReadingReviewSignalResponse.model_validate(row).model_dump(
                        mode="json"
                    )
                    for row in await reading._session_signals(db, session_id=session.id)
                ]
                if session
                else []
            )
            state += [_session_state(session), targets, signals]
            active = session is not None and session.status == "unfinished"
            data = {
                "item": {
                    "id": item.id,
                    "unit_source_id": source_id,
                    "source_type": item.source_type,
                    "title": item.title,
                    "subtitle": item.subtitle,
                    "due_at": schedule.due_at,
                    "last_review_at": schedule.last_review_at,
                    "enrolled_at": item.enrolled_at,
                    "metadata": dict(item.metadata_json or {}),
                },
                "session_id": session.id if active else None,
                "progress": session.progress_state if active else None,
                "sentence_total": unit.progress_total,
                "signals": signals if active else [],
                "review_targets": targets,
                "highlight_sentence_indexes": sorted(
                    {row["sentence_index"] for row in targets}
                ),
                "eligible": schedule.status == "active"
                and ensure_utc_datetime(schedule.due_at) <= utc_now(),
            }
    elif domain == "podcast":
        if not target.isdigit() or int(target) < 1:
            raise HTTPException(status_code=422, detail="learning_item_invalid")
        statement = select(ContentReviewItem).where(
            ContentReviewItem.id == int(target),
            ContentReviewItem.user_id == user_id,
            ContentReviewItem.review_type == "podcast_episode",
        )
        item = await db.scalar(statement)
        if item is None:
            raise HTTPException(status_code=404, detail="learning_item_unavailable")
        content_scope_id = item.content_scope_id
        episode_id = parse_podcast_episode_source_id(content_scope_id)
        if episode_id is None:
            raise HTTPException(status_code=409, detail="learning_source_not_prepared")
        episode_row = (
            (
                await db.execute(
                    with_for_update_if_supported(
                        select(*episode_summary_columns())
                        .select_from(PodcastEpisode)
                        .where(PodcastEpisode.id == int(episode_id)),
                        db,
                    )
                )
            )
            .mappings()
            .one_or_none()
        )
        if episode_row is None:
            raise HTTPException(status_code=404, detail="learning_source_unavailable")
        episode = episode_summary_from_row(episode_row)
        item = await db.scalar(
            with_for_update_if_supported(statement, db).execution_options(
                populate_existing=True
            )
        )
        if item is None or item.content_scope_id != content_scope_id:
            raise _conflict()
        signals = [
            ContentReviewSignalResponse.model_validate(row).model_dump(mode="json")
            for row in await podcast.get_content_review_signals(
                db=db, user_id=user_id, item_id=item.id
            )
        ]
        session = await db.scalar(
            select(ContentReviewSession)
            .where(
                ContentReviewSession.review_item_id == item.id,
                ContentReviewSession.user_id == user_id,
            )
            .order_by(ContentReviewSession.id.desc())
            .limit(1)
            .execution_options(populate_existing=True)
        )
        revision = _digest(
            [
                episode.id,
                episode.audio_url,
                episode.file_size,
                episode.transcript_revision,
                [
                    [
                        row["signal_key"],
                        row["sentence_index"],
                        row["sentence_text"],
                        row["start_time_seconds"],
                        row["end_time_seconds"],
                    ]
                    for row in signals
                ],
            ]
        )
        state = [
            "podcast-stage-v1",
            item.content_scope_id,
            revision,
            item.status,
            item.current_stage,
            item.next_due_at,
            item.last_reviewed_at,
            _session_state(session),
            signals,
        ]
        data = {
            "item": ContentReviewItemResponse.model_validate(item).model_dump(
                mode="json"
            ),
            "signals": signals,
            "session_id": session.id
            if session and session.status == "active"
            else None,
            "progress_state": session.progress_state
            if session and session.status in {"active", "interrupted"}
            else None,
            "eligible": item.status == "active"
            and ensure_utc_datetime(item.next_due_at) <= utc_now(),
        }
    else:
        raise HTTPException(status_code=422, detail="learning_domain_invalid")
    return LocalLearningSnapshot(
        domain=domain,
        target=target,
        basis=_digest(["learning-evidence-v1", user_id, domain, target, state]),
        content_revision=revision,
        data=_plain(data),
    )


async def _prior(db, user_id, reference, request):
    receipt = await db.get(LocalCommandReceipt, (user_id, str(reference)))
    if (
        receipt is None
        or receipt.domain != "learning"
        or receipt.result.get("protocol_version") != request.protocol_version
        or receipt.result.get("domain") != request.domain
        or receipt.result.get("target") != request.target
        or receipt.result.get("content_revision") != request.content_revision
    ):
        raise _conflict()
    return receipt.result


async def _reference(db, user_id, reference, request, field):
    if isinstance(reference, int) and reference > 0:
        return reference
    if not isinstance(reference, UUID):
        raise _conflict()
    prior = await _prior(db, user_id, reference, request)
    expected = (
        "sentence.answer" if field == "transition_id" else f"{request.domain}.start"
    )
    if prior.get("command_type") != expected:
        raise _conflict()
    value = prior.get("result", {}).get(field)
    if not isinstance(value, int) or value < 1:
        raise _conflict()
    return value


async def _apply(db, user_id, request, snapshot):
    command, domain, target = request.command, request.domain, request.target
    kind = command.type
    if domain == "study":
        value = command.value
        if value.source_id != target:
            raise _conflict()
        index = value.sentence_index
        if index is not None and (
            index < 0 or index >= snapshot.data["sentence_total"]
        ):
            raise HTTPException(status_code=422, detail="learning_sentence_invalid")
        if (
            kind == "reading.lookup"
            and value.source_type != snapshot.data["source_type"]
        ):
            raise _conflict()
        if kind == "study.record":
            if (
                value.source_type != snapshot.data["source_type"]
                or value.initial_response not in {"clear", "unclear"}
                or value.sentence_index < 0
            ):
                raise HTTPException(status_code=422, detail="learning_record_invalid")
            result = await study.record_learning_command(
                db=db,
                user_id=user_id,
                req=value,
                diagnosis_service=sentence_study_diagnosis,
                commit=False,
            )
        elif kind == "study.enroll":
            result = await study.record_review_evidence_command(
                db=db, user_id=user_id, req=value, commit=False
            )
        elif kind == "reading.lookup":
            logged = await record_vocabulary_lookup(
                db=db,
                user_id=user_id,
                word=value.word,
                source_type=value.source_type,
                source_id=target,
                context_sentence=value.context_sentence,
                source_title=value.source_title,
                chapter_title=value.chapter_title,
                commit=False,
            )
            if value.sentence_index is not None:
                await reading.record_ordinary_reading_query(
                    db=db,
                    user_id=user_id,
                    source_type=value.source_type,
                    unit_source_id=target,
                    sentence_index=value.sentence_index,
                    sentence_text=value.context_sentence or value.word,
                    query=value.word,
                    observed_at=logged.last_looked_up_at,
                    increment_occurrence=logged.status != "duplicate_skipped",
                    commit=False,
                )
            result = {"id": logged.record_id, "status": logged.status}
        else:
            raise HTTPException(status_code=422, detail="learning_command_invalid")
        progress, indexes, highlights, responses = await study_projection(
            db, user_id, target
        )
        return {
            **result,
            "progress": progress,
            "studied_indexes": indexes,
            "studied_responses": responses,
            "highlights": highlights,
        }
    if domain == "sentence":
        item = await sentence._sentence_item_for_user(
            db, user_id=user_id, item_id=int(target)
        )
        if kind == "sentence.answer":
            if not snapshot.data["eligible"]:
                raise _conflict()
            accepted = await accept_due_rating(
                db=db,
                schedule_id=item.schedule_id,
                rating=sentence.map_sentence_action_to_rating(command.action),
                rating_mapper_version=sentence.SENTENCE_RATING_MAPPER_VERSION,
                answered_at=utc_now(),
            )
        elif kind == "sentence.correct":
            transition_id = await _reference(
                db, user_id, command.answer, request, "transition_id"
            )
            accepted = await correct_latest_rating(
                db=db,
                schedule_id=item.schedule_id,
                transition_id=transition_id,
                rating=sentence.map_sentence_action_to_rating(command.action),
                rating_mapper_version=sentence.SENTENCE_RATING_MAPPER_VERSION,
                enrolled_at=item.enrolled_at,
                corrected_at=utc_now(),
                validate_change=sentence._validate_sentence_rating_change,
            )
        else:
            raise HTTPException(status_code=422, detail="learning_command_invalid")
        return _plain(
            {
                "item_id": item.id,
                "transition_id": accepted.transition.id,
                "action": command.action,
                "rating": accepted.transition.rating,
                "answered_at": accepted.transition.answered_at,
                "next_due_at": accepted.schedule.due_at,
                "corrected_at": accepted.transition.corrected_at,
            }
        )
    if kind == f"{domain}.start":
        if not snapshot.data["eligible"]:
            raise _conflict()
        if domain == "reading":
            started = await reading.start_reading_review_session(
                db=db, user_id=user_id, item_id=int(target), commit=False
            )
            return {"session_id": started.session.id}
        _, session, _ = await podcast.start_content_review_session(
            db=db, user_id=user_id, item_id=int(target), commit=False
        )
        return {"session_id": session.id}
    session_id = await _reference(db, user_id, command.session, request, "session_id")
    if snapshot.data.get("session_id") != session_id:
        raise _conflict()
    if domain == "reading":
        index = (
            command.value.sentence_index
            if kind == "reading.signal"
            else command.sentence_index
            if kind == "reading.progress"
            else None
        )
        if index is not None and (
            index < 0 or index >= snapshot.data["sentence_total"]
        ):
            raise HTTPException(status_code=422, detail="learning_sentence_invalid")
        if kind == "reading.signal":
            await reading.record_reading_session_signal(
                db=db,
                user_id=user_id,
                session_id=session_id,
                **command.value.model_dump(),
                commit=False,
            )
        elif kind == "reading.progress":
            await reading.update_reading_review_progress(
                db=db,
                user_id=user_id,
                session_id=session_id,
                sentence_index=command.sentence_index,
                expected_unit_source_id=snapshot.data["item"]["unit_source_id"],
                commit=False,
            )
        elif kind == "reading.complete":
            result = await reading.complete_reading_review_session(
                db=db, user_id=user_id, session_id=session_id, commit=False
            )
            return _plain(
                {
                    "item_id": int(target),
                    "session_id": session_id,
                    "transition_id": result.transition_id,
                    "rating": result.rating,
                    "signal_count": result.signal_count,
                    "answered_at": result.answered_at,
                    "next_due_at": result.next_due_at,
                }
            )
        else:
            raise HTTPException(status_code=422, detail="learning_command_invalid")
    elif kind == "podcast.progress":
        keys = {row["signal_key"] for row in snapshot.data["signals"]}
        progress = command.value
        requested = {
            *progress.completed_signal_keys,
            *progress.revealed_signal_keys,
            *progress.context_visible_signal_keys,
            *progress.session_fail_counts,
        }
        if progress.active_signal_key is not None:
            requested.add(progress.active_signal_key)
        if not requested.issubset(keys) or any(
            count < 0 for count in progress.session_fail_counts.values()
        ):
            raise _conflict()
        await podcast.update_content_review_session_progress(
            db=db,
            user_id=user_id,
            item_id=int(target),
            review_session_id=session_id,
            progress_state=command.value.model_dump(mode="json"),
            commit=False,
        )
    elif kind in {"podcast.complete", "podcast.abandon"}:
        args = {
            "db": db,
            "user_id": user_id,
            "item_id": int(target),
            "review_session_id": session_id,
            "result_summary": command.result_summary,
            "commit": False,
        }
        if kind == "podcast.complete":
            prepared = {row["signal_key"]: row for row in snapshot.data["signals"]}
            seen = set()
            for row in command.signals:
                original = prepared.get(row.signal_key)
                if (
                    original is None
                    or row.signal_key in seen
                    or row.review_fail_count < 0
                    or row.mark_count < 0
                    or any(
                        getattr(row, key) != original[key]
                        for key in (
                            "signal_type",
                            "sentence_index",
                            "sentence_text",
                            "start_time_seconds",
                            "end_time_seconds",
                        )
                    )
                ):
                    raise _conflict()
                seen.add(row.signal_key)
            return await podcast.complete_content_review_session(
                **args, signals=[row.model_dump(mode="json") for row in command.signals]
            )
        return await podcast.abandon_content_review_session(**args)
    else:
        raise HTTPException(status_code=422, detail="learning_command_invalid")
    return {"session_id": session_id}


async def replay_learning(
    db: AsyncSession, *, user_id: str, request: LocalLearningCommand
):
    payload = request.model_dump(mode="json")
    if len(json.dumps(payload).encode()) > 512 * 1024:
        raise HTTPException(status_code=413, detail="learning_evidence_too_large")
    allowed = {
        "study": {"study.record", "study.enroll", "reading.lookup"},
        "sentence": {"sentence.answer", "sentence.correct"},
        "reading": {
            "reading.start",
            "reading.signal",
            "reading.progress",
            "reading.complete",
        },
        "podcast": {
            "podcast.start",
            "podcast.progress",
            "podcast.complete",
            "podcast.abandon",
        },
    }
    if request.command.type not in allowed[request.domain]:
        raise HTTPException(status_code=422, detail="learning_command_invalid")
    try:
        receipt, fresh = await claim_local_command(
            db,
            user_id=user_id,
            operation_id=str(request.operation_id),
            domain="learning",
            payload=payload,
        )
        if not fresh:
            response = LocalLearningReceipt.model_validate(receipt.result)
            await db.rollback()
            return response
        snapshot = await prepare_learning(
            db, user_id=user_id, domain=request.domain, target=request.target
        )
        basis = request.basis
        if basis.startswith("after:"):
            basis = (await _prior(db, user_id, basis[6:], request))["basis"]
        if (
            request.content_revision != snapshot.content_revision
            or basis != snapshot.basis
        ):
            raise _conflict()
        result = await _apply(db, user_id, request, snapshot)
        await db.flush()
        updated = await prepare_learning(
            db, user_id=user_id, domain=request.domain, target=request.target
        )
        response = LocalLearningReceipt(
            operation_id=str(request.operation_id),
            domain=request.domain,
            target=request.target,
            content_revision=updated.content_revision,
            command_type=request.command.type,
            basis=updated.basis,
            result=_plain(result),
        )
        receipt.result = response.model_dump(mode="json")
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="append_only_event",
            domain="learning",
            entity_type="local_learning_evidence",
            entity_id=str(request.operation_id),
            operation=request.command.type,
            payload={"request": payload, "response": receipt.result},
            commit=False,
        )
        await db.commit()
    except Exception:
        await db.rollback()
        raise
    await invalidate_vocab_review_content(user_id)
    return response
