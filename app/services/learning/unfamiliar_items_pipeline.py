from datetime import datetime
from typing import Any, Dict, List, Literal, Optional, Set, Tuple

from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import normalize_instant_for_ordering, utc_now
from app.models.learning.vocabulary_schemas import (
    UnfamiliarItem,
    UnfamiliarItemContext,
)
from app.models.orm import (
    ReviewSchedule,
    ReviewTransition,
    SentenceLearningRecord,
    SentenceReviewItem,
    ReadingReviewTarget,
    VocabLearningLog,
)
from app.services.core.source_id import get_source_type
from app.services.learning.lexical_item import (
    LexicalItemKey,
    canonicalize_lexical_text,
    try_canonicalize_lexical_item,
)
from app.services.learning.lexical_mastery_service import (
    get_mastered_lexical_item_keys,
)
from app.services.learning.review_projection_service import effective_review_targets


class UnfamiliarAccumulator:
    def __init__(self) -> None:
        self.items_map: Dict[str, Dict[str, Any]] = {}

    @staticmethod
    def normalize_text(text: str) -> str:
        return canonicalize_lexical_text(text or "")

    def ensure_item(self, text: str) -> Optional[Dict[str, Any]]:
        identity = try_canonicalize_lexical_item(text)
        if identity is None:
            return None
        if identity.canonical_text not in self.items_map:
            self.items_map[identity.canonical_text] = {
                "text": identity.canonical_text,
                "item_type": identity.item_type,
                "encounter_count": 0,
                "last_seen_at": None,
                "source_types": set(),
                "contexts": [],
                "context_keys": set(),
                "in_review_queue": False,
                "next_due_at": None,
                "review_count": 0,
            }
        return self.items_map[identity.canonical_text]

    @staticmethod
    def update_last_seen(entry: Dict[str, Any], seen_at: Optional[datetime]) -> None:
        if not seen_at:
            return
        normalized_seen_at = normalize_instant_for_ordering(seen_at)
        current_seen_at = normalize_instant_for_ordering(entry["last_seen_at"])
        if entry["last_seen_at"] is None or normalized_seen_at > current_seen_at:
            entry["last_seen_at"] = normalized_seen_at

    def add_context(
        self,
        entry: Dict[str, Any],
        sentence: Optional[str],
        source_type: Optional[str],
        source_id: Optional[str],
        seen_at: Optional[datetime],
    ) -> None:
        if not sentence:
            return
        normalized_sentence = self.normalize_text(sentence)
        if not normalized_sentence:
            return
        context_key = (
            normalized_sentence,
            source_type or "unknown",
            source_id or "",
        )
        if context_key in entry["context_keys"]:
            return
        entry["context_keys"].add(context_key)
        entry["contexts"].append(
            {
                "source_type": source_type or "unknown",
                "source_id": source_id,
                "context_sentence": sentence,
                "seen_at": normalize_instant_for_ordering(seen_at)
                if seen_at
                else utc_now(),
            }
        )


async def collect_from_sources(
    *,
    db: AsyncSession,
    user_id: str,
    max_scan_rows: int,
) -> Tuple[Dict[str, Dict[str, Any]], Set[LexicalItemKey]]:
    acc = UnfamiliarAccumulator()
    mastered_keys = await get_mastered_lexical_item_keys(db, user_id)

    slr_stmt = (
        select(
            SentenceLearningRecord.word_clicks,
            SentenceLearningRecord.phrase_clicks,
            SentenceLearningRecord.source_type,
            SentenceLearningRecord.source_id,
            SentenceLearningRecord.sentence_text,
            SentenceLearningRecord.updated_at,
        )
        .where(SentenceLearningRecord.user_id == user_id)
        .order_by(desc(SentenceLearningRecord.updated_at))
        .limit(max_scan_rows)
    )
    slr_result = await db.execute(slr_stmt)
    for row in slr_result.all():
        for clicked_item in [*(row.word_clicks or []), *(row.phrase_clicks or [])]:
            if not isinstance(clicked_item, str):
                continue
            entry = acc.ensure_item(clicked_item)
            if not entry:
                continue
            entry["encounter_count"] += 1
            if row.source_type:
                entry["source_types"].add(row.source_type)
            acc.update_last_seen(entry, row.updated_at)
            acc.add_context(
                entry,
                row.sentence_text,
                row.source_type,
                row.source_id,
                row.updated_at,
            )

    vocab_log_stmt = (
        select(
            VocabLearningLog.word,
            VocabLearningLog.source_type,
            VocabLearningLog.source_id,
            VocabLearningLog.context_sentence,
            VocabLearningLog.lookup_count,
            VocabLearningLog.last_looked_up_at,
        )
        .where(VocabLearningLog.user_id == user_id)
        .order_by(desc(VocabLearningLog.last_looked_up_at))
        .limit(max_scan_rows)
    )
    vocab_log_result = await db.execute(vocab_log_stmt)
    for row in vocab_log_result.all():
        entry = acc.ensure_item(row.word)
        if not entry:
            continue
        entry["encounter_count"] += max(1, int(row.lookup_count or 1))
        if row.source_type:
            entry["source_types"].add(row.source_type)
        acc.update_last_seen(entry, row.last_looked_up_at)
        acc.add_context(
            entry,
            row.context_sentence,
            row.source_type,
            row.source_id,
            row.last_looked_up_at,
        )

    transition_count = (
        select(func.count())
        .select_from(ReviewTransition)
        .where(ReviewTransition.schedule_id == SentenceReviewItem.schedule_id)
        .correlate(SentenceReviewItem)
        .scalar_subquery()
    )
    review_stmt = (
        select(
            SentenceReviewItem.highlighted_items,
            ReviewSchedule.due_at,
            transition_count.label("review_count"),
            SentenceReviewItem.source_id,
            SentenceReviewItem.sentence_text,
            SentenceReviewItem.enrolled_at,
        )
        .join(ReviewSchedule, ReviewSchedule.id == SentenceReviewItem.schedule_id)
        .where(SentenceReviewItem.user_id == user_id)
        .where(ReviewSchedule.status == "active")
        .order_by(desc(SentenceReviewItem.enrolled_at))
        .limit(max_scan_rows)
    )
    review_result = await db.execute(review_stmt)
    for row in review_result.all():
        source_type = get_source_type(row.source_id)
        targets = effective_review_targets(row.highlighted_items, mastered_keys)
        for target in targets:
            entry = acc.ensure_item(target)
            if not entry:
                continue
            entry["encounter_count"] += 1
            entry["in_review_queue"] = True
            entry["review_count"] = max(
                int(entry["review_count"]),
                int(row.review_count or 0),
            )
            if row.due_at:
                next_due_at = normalize_instant_for_ordering(row.due_at)
                if entry[
                    "next_due_at"
                ] is None or next_due_at < normalize_instant_for_ordering(
                    entry["next_due_at"]
                ):
                    entry["next_due_at"] = next_due_at
            if source_type:
                entry["source_types"].add(source_type)
            acc.update_last_seen(entry, row.enrolled_at)
            acc.add_context(
                entry,
                row.sentence_text,
                source_type,
                row.source_id,
                row.enrolled_at,
            )

    target_transition_count = (
        select(func.count())
        .select_from(ReviewTransition)
        .where(ReviewTransition.schedule_id == ReadingReviewTarget.schedule_id)
        .correlate(ReadingReviewTarget)
        .scalar_subquery()
    )
    target_rows = (
        await db.execute(
            select(
                ReadingReviewTarget,
                ReviewSchedule.due_at,
                target_transition_count.label("review_count"),
            )
            .join(ReviewSchedule, ReviewSchedule.id == ReadingReviewTarget.schedule_id)
            .where(
                ReadingReviewTarget.user_id == user_id,
                ReadingReviewTarget.material_status == "canonical",
                ReadingReviewTarget.kind.in_(["word", "phrase"]),
                ReviewSchedule.status == "active",
            )
            .order_by(desc(ReadingReviewTarget.enrolled_at))
            .limit(max_scan_rows)
        )
    ).all()
    for target, due_at, review_count in target_rows:
        if (target.kind, target.lexical_key) in mastered_keys:
            continue
        entry = acc.ensure_item(target.lexical_key)
        if not entry:
            continue
        entry["encounter_count"] += 1
        entry["in_review_queue"] = True
        entry["review_count"] = max(int(entry["review_count"]), int(review_count or 0))
        due_at = normalize_instant_for_ordering(due_at)
        if entry["next_due_at"] is None or due_at < normalize_instant_for_ordering(
            entry["next_due_at"]
        ):
            entry["next_due_at"] = due_at
        entry["source_types"].add(target.source_type)
        acc.update_last_seen(entry, target.enrolled_at)
        acc.add_context(
            entry,
            target.sentence_text,
            target.source_type,
            target.source_id,
            target.enrolled_at,
        )

    return acc.items_map, mastered_keys


def finalize_unfamiliar_items(
    *,
    items_map: Dict[str, Dict[str, Any]],
    mastered_items: Set[LexicalItemKey],
    item_type: Literal["all", "word", "phrase"],
    q: Optional[str],
) -> List[UnfamiliarItem]:
    unfamiliar_items: List[UnfamiliarItem] = []

    for entry in items_map.values():
        entry_key = (entry["item_type"], entry["text"])
        if entry_key in mastered_items:
            continue
        if item_type != "all" and entry["item_type"] != item_type:
            continue

        sorted_contexts = sorted(
            entry["contexts"],
            key=lambda context: normalize_instant_for_ordering(context["seen_at"]),
            reverse=True,
        )[:3]
        unfamiliar_items.append(
            UnfamiliarItem(
                text=entry["text"],
                item_type=entry["item_type"],
                encounter_count=int(entry["encounter_count"]),
                last_seen_at=entry["last_seen_at"],
                source_types=sorted(entry["source_types"]),
                in_review_queue=bool(entry["in_review_queue"]),
                next_due_at=entry["next_due_at"],
                review_count=int(entry["review_count"]),
                sample_contexts=[
                    UnfamiliarItemContext(**context) for context in sorted_contexts
                ],
            )
        )

    if q and q.strip():
        normalized_query = canonicalize_lexical_text(q)
        unfamiliar_items = [
            item for item in unfamiliar_items if normalized_query in item.text
        ]

    return unfamiliar_items


def sort_unfamiliar_items(
    items: List[UnfamiliarItem],
    sort: Literal["recent", "count"],
) -> List[UnfamiliarItem]:
    sorted_items = list(items)
    if sort == "count":
        sorted_items.sort(
            key=lambda item: (
                item.encounter_count,
                normalize_instant_for_ordering(item.last_seen_at),
            ),
            reverse=True,
        )
    else:
        sorted_items.sort(
            key=lambda item: (
                normalize_instant_for_ordering(item.last_seen_at),
                item.encounter_count,
            ),
            reverse=True,
        )
    return sorted_items
