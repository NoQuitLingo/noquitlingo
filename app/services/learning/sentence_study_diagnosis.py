from datetime import timedelta
from typing import Any, Awaitable, Callable, Dict, List, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.language_core import classify_item
from app.models.core.language_schemas import DEFAULT_LEARNING_LANGUAGE, LearningLanguage
from app.models.orm import SentenceLearningRecord, UserComprehensionProfile


async def analyze_user_history(
    db: AsyncSession,
    user_id: str,
    learning_language: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
) -> Dict[str, Optional[str]]:
    """Analyze recent user history to find patterns in learning gaps."""
    try:
        result = await db.execute(
            select(SentenceLearningRecord)
            .where(
                SentenceLearningRecord.user_id == user_id,
                SentenceLearningRecord.learning_language == learning_language,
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
        if learning_language == "en" and long_sentence_fail_count / total > 0.5:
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
    learning_language: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
    history_analyzer: Optional[
        Callable[
            [AsyncSession, str, LearningLanguage], Awaitable[Dict[str, Optional[str]]]
        ]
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
        if (
            isinstance(target, str)
            and target.strip()
            and classify_item(target, learning_language) == "phrase"
        ):
            if gap_type != "collocation":
                gap_type = "collocation"
                confidence = 0.8
                patterns.append("multi_word_query")
            break

    # Only the English reading-time and sentence-length thresholds are calibrated.
    if learning_language == "en" and word_count > 0:
        ms_per_word = dwell_ms / word_count
        if ms_per_word > 800 and initial == "clear":
            confidence = 0.6
            patterns.append("slow_reading")

    deep_dive_count = sum(
        1 for event in interactions if event.get("style") in ["deep", "simple"]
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
            patterns.append("deep_explanation_needed")
            confidence = min(1.0, confidence * 1.2)
        elif max_simplify_stage == 2:
            patterns.append("detailed_explanation_needed")
            confidence = min(1.0, confidence * 1.1)

    if gap_type == "fundamental" or choice == "both":
        analyzer = history_analyzer or analyze_user_history
        history = await analyzer(db, user_id, learning_language)
        if history["common_gap"]:
            patterns.append(f"history_{history['common_gap']}")
            if history["common_gap"] == "vocabulary":
                gap_type = "fundamental (vocab-heavy)"
            elif history["common_gap"] == "structure":
                gap_type = "fundamental (structure-heavy)"

    if (
        learning_language == "en"
        and word_count > 25
        and gap_type
        in [
            "fundamental",
            "fundamental (structure-heavy)",
        ]
    ):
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
    learning_language: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
) -> None:
    """Updates profile with granular insights from the deep diagnosis."""
    result = await db.execute(
        select(UserComprehensionProfile).where(
            UserComprehensionProfile.user_id == user_id,
            UserComprehensionProfile.learning_language == learning_language,
        )
    )
    profile = result.scalar_one_or_none()

    if not profile:
        profile = UserComprehensionProfile(
            user_id=user_id, learning_language=learning_language
        )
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
