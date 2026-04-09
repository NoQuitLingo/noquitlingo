from datetime import timedelta
from typing import Any, Awaitable, Callable, Dict, List, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import (
    SentenceLearningRecord,
    UserComprehensionProfile,
    WordProficiency,
)


async def analyze_user_history(
    db: AsyncSession,
    user_id: str,
) -> Dict[str, Optional[str]]:
    """Analyze recent user history to find patterns in learning gaps."""
    try:
        result = await db.execute(
            select(SentenceLearningRecord)
            .where(
                SentenceLearningRecord.user_id == user_id,
                SentenceLearningRecord.initial_response == "unclear",
            )
            .order_by(SentenceLearningRecord.created_at.desc())
            .limit(20)
        )
        records = result.scalars().all()

        if not records:
            return {"common_gap": None}

        vocab_count = 0
        structure_count = 0

        for record in records:
            if record.diagnosed_gap_type == "vocabulary":
                vocab_count += 1
            elif record.diagnosed_gap_type == "structure":
                structure_count += 1

        total = len(records)
        if vocab_count / total > 0.6:
            return {"common_gap": "vocabulary"}
        if structure_count / total > 0.4:
            return {"common_gap": "structure"}

        long_sentence_fail_count = sum(
            1 for record in records if record.word_count > 20
        )
        if long_sentence_fail_count / total > 0.5:
            return {"common_gap": "structure"}

        return {"common_gap": "mixed"}

    except Exception:
        return {"common_gap": None}


async def perform_deep_diagnosis(
    db: AsyncSession,
    user_id: str,
    initial: str,
    choice: Optional[str],
    simplified: Optional[str],
    word_clicks: List[str],
    phrase_clicks: List[str],
    interactions: List[Dict],
    dwell_ms: int,
    word_count: int,
    max_simplify_stage: Optional[int] = None,
    history_analyzer: Optional[
        Callable[[AsyncSession, str], Awaitable[Dict[str, Optional[str]]]]
    ] = None,
) -> Dict[str, Any]:
    """Comprehensive diagnosis logic."""
    gap_type = None
    confidence = 0.0
    patterns = []

    if initial == "clear":
        gap_type = None
        confidence = 1.0
    elif choice == "vocabulary":
        gap_type = "vocabulary"
        confidence = 0.9 if simplified == "got_it" else 0.7
    elif choice == "grammar":
        gap_type = "structure"
        confidence = 0.9 if simplified == "got_it" else 0.7
    elif choice == "meaning":
        gap_type = "meaning"
        confidence = 0.9 if simplified == "got_it" else 0.7
    elif choice == "collocation":
        gap_type = "collocation"
        confidence = 0.9
    elif choice == "both":
        gap_type = "fundamental"
        confidence = 0.7

    if phrase_clicks:
        gap_type = "collocation"
        confidence = 0.85
        patterns.append("phrase_lookup")

    for event in interactions:
        target = event.get("text") or event.get("word")
        if target and isinstance(target, str) and " " in target.strip():
            if gap_type != "collocation":
                gap_type = "collocation"
                confidence = 0.8
                patterns.append("multi_word_query")
            break

    if word_count > 0:
        ms_per_word = dwell_ms / word_count
        if ms_per_word > 800 and initial == "clear":
            confidence = 0.6
            patterns.append("slow_reading")

    deep_dive_count = sum(
        1 for event in interactions if event.get("style") in ["chinese_deep", "simple"]
    )
    if deep_dive_count > 0:
        if gap_type is None:
            gap_type = "vocabulary"
            confidence = 0.6
            patterns.append("deep_dive_needed")
        elif gap_type == "vocabulary":
            patterns.append("nuance_confusion")

    if max_simplify_stage is not None:
        if max_simplify_stage >= 3:
            patterns.append("chinese_dive_needed")
            confidence = min(1.0, confidence * 1.2)
        elif max_simplify_stage == 2:
            patterns.append("detailed_explanation_needed")
            confidence = min(1.0, confidence * 1.1)

    if gap_type == "fundamental" or choice == "both":
        if history_analyzer is None:
            history = await analyze_user_history(db, user_id)
        else:
            history = await history_analyzer(db, user_id)
        if history["common_gap"]:
            patterns.append(f"history_{history['common_gap']}")
            if history["common_gap"] == "vocabulary":
                gap_type = "fundamental (vocab-heavy)"
            elif history["common_gap"] == "structure":
                gap_type = "fundamental (structure-heavy)"

    if word_count > 25 and gap_type in [
        "fundamental",
        "fundamental (structure-heavy)",
    ]:
        patterns.append("long_sentence_struggle")
        gap_type = "structure"
        confidence = 0.8

    _ = word_clicks
    return {"gap_type": gap_type, "confidence": confidence, "patterns": patterns}


async def update_user_profile_deep(
    db: AsyncSession,
    user_id: str,
    diagnosis: Dict[str, Any],
    word_clicks: List[str],
) -> None:
    """Updates profile with granular insights from the deep diagnosis."""
    result = await db.execute(
        select(UserComprehensionProfile).where(
            UserComprehensionProfile.user_id == user_id
        )
    )
    profile = result.scalar_one_or_none()

    if not profile:
        profile = UserComprehensionProfile(user_id=user_id)
        db.add(profile)

    gap = diagnosis["gap_type"]
    patterns = diagnosis["patterns"]

    if gap == "vocabulary" or gap == "collocation":
        current_vocab = float(profile.vocabulary_score or 0.0)
        profile.vocabulary_score = max(0.0, current_vocab - 0.1)
    elif gap == "structure":
        current_grammar = float(profile.grammar_score or 0.0)
        profile.grammar_score = max(0.0, current_grammar - 0.1)
    elif gap is None:
        current_overall = float(profile.overall_score or 0.0)
        profile.overall_score = current_overall + 0.01

    if word_clicks:
        current_weak_topics = (
            list(profile.weak_vocabulary_topics)
            if profile.weak_vocabulary_topics
            else []
        )
        for word in word_clicks:
            if word not in current_weak_topics:
                current_weak_topics.append(word)
        profile.weak_vocabulary_topics = current_weak_topics[-50:]

        for word in word_clicks:
            wp_result = await db.execute(
                select(WordProficiency).where(
                    WordProficiency.user_id == user_id,
                    WordProficiency.word == word,
                )
            )
            proficiency = wp_result.scalar_one_or_none()
            if proficiency:
                proficiency.exposure_count += 1
                proficiency.huh_count += 1
                proficiency.last_seen_at = func.now()
                proficiency.difficulty_score = float(proficiency.huh_count) / max(
                    1, proficiency.exposure_count
                )
                if proficiency.difficulty_score > 0.3:
                    proficiency.status = "learning"
            else:
                db.add(
                    WordProficiency(
                        user_id=user_id,
                        word=word,
                        exposure_count=1,
                        huh_count=1,
                        difficulty_score=1.0,
                        status="new",
                    )
                )

    if patterns:
        current_gaps = (
            list(profile.common_grammar_gaps) if profile.common_grammar_gaps else []
        )
        for pattern in patterns:
            current_gaps.append(pattern)
        profile.common_grammar_gaps = current_gaps[-20:]


def calculate_review_interval(
    review_count: int,
    gap_type: Optional[str] = None,
) -> timedelta:
    """Smart SRS interval based on review count and gap type."""
    base_intervals = [1, 3, 7, 14, 30, 60]

    if gap_type == "collocation":
        base_intervals = [1, 2, 4, 7, 14, 30]
    elif gap_type == "meaning":
        base_intervals = [1, 2, 5, 10, 21, 45]

    idx = min(review_count, len(base_intervals) - 1)
    return timedelta(days=base_intervals[idx])
