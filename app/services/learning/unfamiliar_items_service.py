from datetime import datetime
import hashlib
from typing import Any, Dict, List, Literal, Optional, Set

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import (
    ReviewItem,
    SentenceLearningRecord,
    VocabLearningLog,
    WordProficiency,
)
from app.models.learning.vocabulary_schemas import (
    UnfamiliarItem,
    UnfamiliarItemContext,
    UnfamiliarItemsResponse,
)
from app.services.core.cache_service import cache_service


def _hash_token(value: Optional[str]) -> str:
    normalized = (value or "").strip().lower()
    if not normalized:
        return "_"
    return hashlib.sha1(normalized.encode("utf-8")).hexdigest()[:12]


async def fetch_unfamiliar_items(
    *,
    db: AsyncSession,
    user_id: str,
    limit: int = 100,
    offset: int = 0,
    item_type: Literal["all", "word", "phrase"] = "all",
    sort: Literal["recent", "count", "difficulty"] = "recent",
    q: Optional[str] = None,
) -> UnfamiliarItemsResponse:
    vocab_ver = await cache_service.get_version("vocab", user_id)
    key = cache_service.namespaced(
        "vocab",
        "unfamiliar",
        "u",
        user_id,
        "ver",
        str(vocab_ver),
        "item",
        item_type,
        "sort",
        sort,
        "q",
        _hash_token(q),
        "off",
        str(offset),
        "lim",
        str(limit),
    )
    cached = await cache_service.get(key)
    if cached is not None:
        return UnfamiliarItemsResponse.model_validate(cached)

    max_scan_rows = 3000

    items_map: Dict[str, Dict[str, Any]] = {}

    def normalize_text(text: str) -> str:
        return " ".join((text or "").strip().lower().split())

    def ensure_item(text: str, inferred_type: Optional[str] = None) -> Optional[Dict]:
        normalized = normalize_text(text)
        if not normalized:
            return None
        if normalized not in items_map:
            items_map[normalized] = {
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
        entry = items_map[normalized]
        if inferred_type in ("word", "phrase"):
            entry["types"].add(inferred_type)
        return entry

    def update_last_seen(entry: Dict, seen_at: Optional[datetime]):
        if not seen_at:
            return
        if entry["last_seen_at"] is None or seen_at > entry["last_seen_at"]:
            entry["last_seen_at"] = seen_at

    def add_context(
        entry: Dict,
        sentence: Optional[str],
        source_type: Optional[str],
        source_id: Optional[str],
        seen_at: Optional[datetime],
    ):
        if not sentence:
            return
        normalized_sentence = normalize_text(sentence)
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
                "seen_at": seen_at or datetime.utcnow(),
            }
        )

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
            entry = ensure_item(clicked_word, "word")
            if not entry:
                continue
            entry["encounter_count"] += 1
            if source_type:
                entry["source_types"].add(source_type)
            update_last_seen(entry, updated_at)
            add_context(entry, sentence_text, source_type, source_id, updated_at)

        for clicked_phrase in row.phrase_clicks or []:
            if not isinstance(clicked_phrase, str):
                continue
            entry = ensure_item(clicked_phrase, "phrase")
            if not entry:
                continue
            entry["encounter_count"] += 1
            if source_type:
                entry["source_types"].add(source_type)
            update_last_seen(entry, updated_at)
            add_context(entry, sentence_text, source_type, source_id, updated_at)

    vocab_log_stmt = (
        select(
            VocabLearningLog.word,
            VocabLearningLog.source_type,
            VocabLearningLog.source_id,
            VocabLearningLog.context_sentence,
            VocabLearningLog.created_at,
        )
        .where(VocabLearningLog.user_id == user_id)
        .order_by(desc(VocabLearningLog.created_at))
        .limit(max_scan_rows)
    )
    vocab_log_result = await db.execute(vocab_log_stmt)
    for row in vocab_log_result.all():
        entry = ensure_item(row.word, "word")
        if not entry:
            continue
        entry["encounter_count"] += 1
        if row.source_type:
            entry["source_types"].add(row.source_type)
        update_last_seen(entry, row.created_at)
        add_context(
            entry,
            row.context_sentence,
            row.source_type,
            row.source_id,
            row.created_at,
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
        source_type_from_source_id = None
        if row.source_id and ":" in row.source_id:
            source_type_from_source_id = row.source_id.split(":", 1)[0]

        for raw_item in row.highlighted_items or []:
            if not isinstance(raw_item, str):
                continue
            inferred = "phrase" if " " in raw_item.strip() else "word"
            entry = ensure_item(raw_item, inferred)
            if not entry:
                continue
            entry["encounter_count"] += 1
            entry["in_review_queue"] = True
            entry["review_repetition"] = max(
                int(entry["review_repetition"]), int(row.repetition or 0)
            )
            if row.next_review_at:
                if (
                    entry["next_review_at"] is None
                    or row.next_review_at < entry["next_review_at"]
                ):
                    entry["next_review_at"] = row.next_review_at
            if source_type_from_source_id:
                entry["source_types"].add(source_type_from_source_id)
            update_last_seen(entry, row.created_at)
            add_context(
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
        entry = ensure_item(row.word, "word")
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
            int(entry["exposure_count"]), int(row.exposure_count or 0)
        )
        entry["huh_count"] = max(int(entry["huh_count"]), int(row.huh_count or 0))
        update_last_seen(entry, row.last_seen_at)

    unfamiliar_items: List[UnfamiliarItem] = []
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
            key=lambda c: c["seen_at"],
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

    if sort == "count":
        unfamiliar_items.sort(
            key=lambda item: (
                item.encounter_count,
                item.last_seen_at or datetime.min,
            ),
            reverse=True,
        )
    elif sort == "difficulty":
        unfamiliar_items.sort(
            key=lambda item: (
                item.difficulty_score or 0.0,
                item.huh_count,
                item.encounter_count,
                item.last_seen_at or datetime.min,
            ),
            reverse=True,
        )
    else:
        unfamiliar_items.sort(
            key=lambda item: (
                item.last_seen_at or datetime.min,
                item.encounter_count,
            ),
            reverse=True,
        )

    total = len(unfamiliar_items)
    paged_items = unfamiliar_items[offset : offset + limit]

    response = UnfamiliarItemsResponse(
        items=paged_items,
        total=total,
        limit=limit,
        offset=offset,
    )
    await cache_service.set(key, response.model_dump(mode="json"), ttl_seconds=90)
    return response
