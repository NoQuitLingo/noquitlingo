"""Prepared evidence and atomic replay over the existing learning domain owners.

No network, parser or provider work may run inside this transaction. A prepared
basis is an optimistic concurrency token, not permission or scheduling authority.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime
from typing import get_args
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.upsert import with_for_update_if_supported
from app.models.core.language_schemas import LearningLanguage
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
from app.models.orm import (
    ContentSource,
    SourceItem,
    SourceItemUnit,
    ContentReviewItem,
    ContentReviewSession,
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
from app.services.learning import reading_target_review_service as reading_target
from app.services.learning import content_review_service as podcast
from app.services.learning import sentence_study_recording_service as study
from app.services.learning import sentence_study_diagnosis
from app.services.learning.source_admission import (
    accessible_learning_source_clauses,
    learning_source_language,
    learning_source_revision,
    prepare_study_language,
    check_source_language,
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
            learning_source_language().label("content_language"),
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
        item_id = await reading_target.lock_source_publication(db, user_id, source_id)
        statement = with_for_update_if_supported(
            statement.where(SourceItem.id == item_id), db, of=SourceItemUnit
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
        row["content_language"],
    )


def _session_state(session):
    if session is None:
        return None
    return {
        "id": session.id,
        "status": session.status,
        "progress": session.progress_state,
        "updated": session.progress_updated_at,
    }


async def prepare_learning(
    db: AsyncSession,
    *,
    user_id: str,
    domain: str,
    target: str,
    captured_language: str | None = None,
):
    # Snapshot and replay use the same source -> item -> schedule -> session order.
    # Locks end with the request transaction; no provider or filesystem work runs here.
    if domain == "reading-target":
        return await reading_target.prepare_target(
            db, user_id=user_id, target_id=target
        )
    if domain == "study":
        unit, revision, state, content_language = await _source(
            db, user_id, target, lock=True
        )
        if captured_language is not None:
            check_source_language(content_language, captured_language)
            learning_language = captured_language
        else:
            learning_language = await prepare_study_language(
                db, user_id, content_language
            )
        state.append(content_language)
        progress, indexes, highlights, responses = await study_projection(
            db, user_id, target, learning_language
        )
        data = {
            "progress": progress,
            "studied_indexes": indexes,
            "studied_responses": responses,
            "highlights": highlights,
            "source_type": unit.source_type,
            "sentence_total": unit.progress_total,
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
        # Resume the episode's enrollment, even after a track is reclassified.
        learning_language = item.learning_language
        if learning_language not in get_args(LearningLanguage):
            raise HTTPException(422, "learning_language_unsupported")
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
        protocol_version=3,
        learning_language=learning_language,
        domain=domain,
        target=target,
        basis=_digest(
            ["learning-evidence-v3", user_id, learning_language, domain, target, state]
        ),
        content_revision=revision,
        data=_plain(data),
    )


async def _prior(db, user_id, reference, request):
    receipt = await db.get(LocalCommandReceipt, (user_id, str(reference)))
    if (
        receipt is None
        or receipt.domain != "learning"
        or receipt.result.get("protocol_version") != request.protocol_version
        or receipt.result.get("learning_language") != request.learning_language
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
    expected = f"{request.domain}.start"
    if prior.get("command_type") != expected:
        raise _conflict()
    value = prior.get("result", {}).get(field)
    if not isinstance(value, int) or value < 1:
        raise _conflict()
    return value


async def _apply(db, user_id, request, snapshot):
    command, domain, target = request.command, request.domain, request.target
    kind = command.type
    if domain == "reading-target":
        return await reading_target.apply_target(
            db, user_id=user_id, request=request, snapshot=snapshot
        )
    if domain == "study":
        value = command.value
        if (
            value.source_id != target
            or value.learning_language != request.learning_language
        ):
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
                learning_language=request.learning_language,
                item_type=value.item_type,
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
                    learning_language=request.learning_language,
                    query=value.word,
                    observed_at=logged.last_looked_up_at,
                    increment_occurrence=logged.status != "duplicate_skipped",
                    commit=False,
                )
            result = {
                "id": logged.record_id,
                "status": logged.status,
                "learning_language": logged.identity.learning_language,
                "item_type": logged.identity.item_type,
                "canonical_text": logged.identity.canonical_text,
            }
        else:
            raise HTTPException(status_code=422, detail="learning_command_invalid")
        progress, indexes, highlights, responses = await study_projection(
            db, user_id, target, request.learning_language
        )
        return {
            **result,
            "progress": progress,
            "studied_indexes": indexes,
            "studied_responses": responses,
            "highlights": highlights,
        }
    if kind == f"{domain}.start":
        if not snapshot.data["eligible"]:
            raise _conflict()
        _, session, _ = await podcast.start_content_review_session(
            db=db, user_id=user_id, item_id=int(target), commit=False
        )
        return {"session_id": session.id}
    session_id = await _reference(db, user_id, command.session, request, "session_id")
    if snapshot.data.get("session_id") != session_id:
        raise _conflict()
    if kind == "podcast.progress":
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
        "reading-target": {"target.start", "target.help", "target.complete"},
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
            db,
            user_id=user_id,
            domain=request.domain,
            target=request.target,
            captured_language=request.learning_language,
        )
        basis = request.basis
        if basis.startswith("after:"):
            basis = (await _prior(db, user_id, basis[6:], request))["basis"]
        if (
            request.learning_language != snapshot.learning_language
            or request.content_revision != snapshot.content_revision
            or basis != snapshot.basis
        ):
            raise _conflict()
        result = await _apply(db, user_id, request, snapshot)
        await db.flush()
        updated = await prepare_learning(
            db,
            user_id=user_id,
            domain=request.domain,
            target=request.target,
            captured_language=request.learning_language,
        )
        response = LocalLearningReceipt(
            protocol_version=request.protocol_version,
            learning_language=updated.learning_language,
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
