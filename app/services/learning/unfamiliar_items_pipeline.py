from datetime import datetime
from typing import Any, Dict, List, Literal, Optional, Set, Tuple

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.learning.vocabulary_schemas import (
    UnfamiliarItem,
    UnfamiliarItemContext,
)
from app.models.orm import (
    ReviewItem,
    SentenceLearningRecord,
    VocabLearningLog,
    WordProficiency,
)
from app.core.datetime_utils import normalize_instant_for_ordering, utc_now
from app.services.core.source_id import get_source_type


class UnfamiliarAccumulator:
    def __init__(self) -> None:
        self.items_map: Dict[str, Dict[str, Any]] = {}

    @staticmethod
    def normalize_text(text: str) -> str:
        return " ".join((text or "").strip().lower().split())

    def ensure_item(
        self, text: str, inferred_type: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        normalized = self.normalize_text(text)
        if not normalized:
            return None
        if normalized not in self.items_map:
            self.items_map[normalized] = {
                "text": normalized,
                "types": set(),
                "encounter_count": 0,
                "last_seen_at": None,
                "source_types": set(),
                "contexts": [],
                "context_keys": set(),
                "in_review_queue": False,
                "next_review_at": None,
                "review_repetition": 0,
                "difficulty_score": None,
                "proficiency_status": None,
                "exposure_count": 0,
                "huh_count": 0,
            }
        entry = self.items_map[normalized]
        if inferred_type in ("word", "phrase"):
            entry["types"].add(inferred_type)
        return entry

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
        if normalized_sentence in entry["context_keys"]:
            return
        entry["context_keys"].add(normalized_sentence)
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
) -> Tuple[Dict[str, Dict[str, Any]], Set[str]]:
    acc = UnfamiliarAccumulator()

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
        source_type = row.source_type
        source_id = row.source_id
        sentence_text = row.sentence_text
        updated_at = row.updated_at

        for clicked_word in row.word_clicks or []:
            if not isinstance(clicked_word, str):
                continue
            entry = acc.ensure_item(clicked_word, "word")
            if not entry:
                continue
            entry["encounter_count"] += 1
            if source_type:
                entry["source_types"].add(source_type)
            acc.update_last_seen(entry, updated_at)
            acc.add_context(entry, sentence_text, source_type, source_id, updated_at)

        for clicked_phrase in row.phrase_clicks or []:
            if not isinstance(clicked_phrase, str):
                continue
            entry = acc.ensure_item(clicked_phrase, "phrase")
            if not entry:
                continue
            entry["encounter_count"] += 1
            if source_type:
                entry["source_types"].add(source_type)
            acc.update_last_seen(entry, updated_at)
            acc.add_context(entry, sentence_text, source_type, source_id, updated_at)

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
        inferred_type = "phrase" if " " in (row.word or "").strip() else "word"
        entry = acc.ensure_item(row.word, inferred_type)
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

    review_stmt = (
        select(
            ReviewItem.highlighted_items,
            ReviewItem.next_review_at,
            ReviewItem.repetition,
            ReviewItem.source_id,
            ReviewItem.sentence_text,
            ReviewItem.created_at,
        )
        .where(ReviewItem.user_id == user_id)
        .order_by(desc(ReviewItem.created_at))
        .limit(max_scan_rows)
    )
    review_result = await db.execute(review_stmt)
    for row in review_result.all():
        source_type_from_source_id = get_source_type(row.source_id)

        for raw_item in row.highlighted_items or []:
            if not isinstance(raw_item, str):
                continue
            inferred = "phrase" if " " in raw_item.strip() else "word"
            entry = acc.ensure_item(raw_item, inferred)
            if not entry:
                continue
            entry["encounter_count"] += 1
            entry["in_review_queue"] = True
            entry["review_repetition"] = max(
                int(entry["review_repetition"]),
                int(row.repetition or 0),
            )
            if row.next_review_at:
                next_review_at = normalize_instant_for_ordering(row.next_review_at)
                if entry[
                    "next_review_at"
                ] is None or next_review_at < normalize_instant_for_ordering(
                    entry["next_review_at"]
                ):
                    entry["next_review_at"] = next_review_at
            if source_type_from_source_id:
                entry["source_types"].add(source_type_from_source_id)
            acc.update_last_seen(entry, row.created_at)
            acc.add_context(
                entry,
                row.sentence_text,
                source_type_from_source_id,
                row.source_id,
                row.created_at,
            )

    mastered_items: Set[str] = set()
    proficiency_stmt = (
        select(
            WordProficiency.word,
            WordProficiency.difficulty_score,
            WordProficiency.status,
            WordProficiency.exposure_count,
            WordProficiency.huh_count,
            WordProficiency.last_seen_at,
        )
        .where(WordProficiency.user_id == user_id)
        .limit(max_scan_rows)
    )
    proficiency_result = await db.execute(proficiency_stmt)
    for row in proficiency_result.all():
        entry = acc.ensure_item(row.word, "word")
        if not entry:
            continue
        if row.status == "mastered":
            mastered_items.add(entry["text"])
        if row.difficulty_score is not None:
            current = entry["difficulty_score"]
            score = float(row.difficulty_score)
            if current is None or score > current:
                entry["difficulty_score"] = score
        if row.status:
            entry["proficiency_status"] = row.status
        entry["exposure_count"] = max(
            int(entry["exposure_count"]),
            int(row.exposure_count or 0),
        )
        entry["huh_count"] = max(int(entry["huh_count"]), int(row.huh_count or 0))
        acc.update_last_seen(entry, row.last_seen_at)

    return acc.items_map, mastered_items


def finalize_unfamiliar_items(
    *,
    items_map: Dict[str, Dict[str, Any]],
    mastered_items: Set[str],
    item_type: Literal["all", "word", "phrase"],
    q: Optional[str],
) -> List[UnfamiliarItem]:
    unfamiliar_items: List[UnfamiliarItem] = []
    normalize_text = UnfamiliarAccumulator.normalize_text

    for entry in items_map.values():
        if entry["text"] in mastered_items:
            continue

        types: Set[str] = entry["types"]
        if "phrase" in types and "word" not in types:
            final_type: Literal["word", "phrase"] = "phrase"
        elif "word" in types and "phrase" not in types:
            final_type = "word"
        elif "phrase" in types and "word" in types:
            final_type = "phrase" if " " in entry["text"] else "word"
        else:
            final_type = "phrase" if " " in entry["text"] else "word"

        if item_type != "all" and final_type != item_type:
            continue

        sorted_contexts = sorted(
            entry["contexts"],
            key=lambda c: normalize_instant_for_ordering(c["seen_at"]),
            reverse=True,
        )[:3]

        unfamiliar_items.append(
            UnfamiliarItem(
                text=entry["text"],
                item_type=final_type,
                encounter_count=int(entry["encounter_count"]),
                last_seen_at=entry["last_seen_at"],
                source_types=sorted(entry["source_types"]),
                in_review_queue=bool(entry["in_review_queue"]),
                next_review_at=entry["next_review_at"],
                review_repetition=int(entry["review_repetition"]),
                difficulty_score=entry["difficulty_score"],
                proficiency_status=entry["proficiency_status"],
                exposure_count=int(entry["exposure_count"]),
                huh_count=int(entry["huh_count"]),
                sample_contexts=[
                    UnfamiliarItemContext(**ctx) for ctx in sorted_contexts
                ],
            )
        )

    if q and q.strip():
        normalized_query = normalize_text(q)
        unfamiliar_items = [
            item for item in unfamiliar_items if normalized_query in item.text
        ]

    return unfamiliar_items


def sort_unfamiliar_items(
    items: List[UnfamiliarItem],
    sort: Literal["recent", "count", "difficulty"],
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
    elif sort == "difficulty":
        sorted_items.sort(
            key=lambda item: (
                item.difficulty_score or 0.0,
                item.huh_count,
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
