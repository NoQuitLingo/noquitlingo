"""Current learning facts. Activity, time windows and reading positions are global."""

from datetime import datetime
from typing import get_args

from sqlalchemy import func, or_, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.language_core import LearningLanguage
from app.models.core.local_statistics_schemas import StatisticsLearningSummary
from app.models.learning.content_review_orm import ContentReviewItem
from app.models.learning.podcast_review_orm import PodcastReviewClip, PodcastReviewItem
from app.models.orm import (
    ContentSource,
    ReadingReviewTarget,
    ReviewSchedule,
    SourceItem,
    SourceItemUnit,
    UserComprehensionProfile,
    UserMasteredLexicalItem,
    VocabLearningLog,
)
from app.services.learning.source_admission import prepared_learning_source_clauses


def reading_target_is_mastered():
    return (
        select(UserMasteredLexicalItem.id)
        .where(
            UserMasteredLexicalItem.user_id == ReadingReviewTarget.user_id,
            UserMasteredLexicalItem.learning_language
            == ReadingReviewTarget.learning_language,
            UserMasteredLexicalItem.item_type == ReadingReviewTarget.kind,
            UserMasteredLexicalItem.canonical_text == ReadingReviewTarget.lexical_key,
        )
        .correlate(ReadingReviewTarget)
        .exists()
    )


def _review_facts(user_id: str, languages: tuple[str, ...], as_of: datetime):
    # Count a target once, even if multiple current catalog rows admit its unit.
    admitted = (
        select(SourceItemUnit.id)
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            *prepared_learning_source_clauses(user_id),
            SourceItemUnit.source_id == ReadingReviewTarget.source_id,
            SourceItemUnit.source_type == ReadingReviewTarget.source_type,
            SourceItemUnit.progress_total > ReadingReviewTarget.sentence_index,
            or_(
                SourceItemUnit.content_profile.is_(None),
                SourceItemUnit.content_profile != "image_pages",
            ),
        )
        .correlate(ReadingReviewTarget)
        .exists()
    )
    reading = select(
        ReadingReviewTarget.learning_language, ReadingReviewTarget.schedule_id
    ).where(
        ReadingReviewTarget.user_id == user_id,
        ReadingReviewTarget.learning_language.in_(languages),
        ReadingReviewTarget.material_status == "canonical",
        ~reading_target_is_mastered(),
        admitted,
    )
    clips = (
        select(PodcastReviewClip.learning_language, PodcastReviewItem.schedule_id)
        .join(PodcastReviewItem, PodcastReviewItem.clip_id == PodcastReviewClip.id)
        .where(
            PodcastReviewItem.user_id == user_id,
            PodcastReviewClip.user_id == user_id,
            PodcastReviewClip.learning_language.in_(languages),
        )
    )
    # Only contextual Reading and Clip schedules have FSRS memory state.
    # Historical Sentence / aggregate Reading rows are not parallel schedules.
    scheduled = union_all(reading, clips).subquery()
    return (
        select(
            scheduled.c.learning_language,
            func.count().filter(ReviewSchedule.due_at <= as_of).label("due"),
            func.avg(ReviewSchedule.fsrs_stability).label("stability"),
        )
        .join(ReviewSchedule, ReviewSchedule.id == scheduled.c.schedule_id)
        .where(ReviewSchedule.status == "active")
        .group_by(scheduled.c.learning_language)
    )


async def fetch_learning_summaries(
    db: AsyncSession, user_id: str, as_of: datetime
) -> list[StatisticsLearningSummary]:
    """One aggregate per enabled language in the snapshot's database view."""
    languages = get_args(LearningLanguage)
    summaries = {
        language: StatisticsLearningSummary(
            learning_language=language,
            mastered_words=0,
            mastered_phrases=0,
            looked_up_words=0,
            looked_up_phrases=0,
            proficiency_score=None,
            reading_speed_wpm=None,
            average_stability_days=None,
            due_reviews=0,
        )
        for language in languages
    }
    # One Known override per identity. A lookup can recur across many contexts;
    # neither the number of contexts nor repeat clicks imply mastery.
    for model in (UserMasteredLexicalItem, VocabLearningLog):
        counts = await db.execute(
            select(
                model.learning_language,
                func.count(func.distinct(model.canonical_text)).filter(
                    model.item_type == "word"
                ),
                func.count(func.distinct(model.canonical_text)).filter(
                    model.item_type == "phrase"
                ),
            )
            .where(model.user_id == user_id, model.learning_language.in_(languages))
            .group_by(model.learning_language)
        )
        for language, words, phrases in counts:
            summary = summaries[language]
            if model is UserMasteredLexicalItem:
                summary.mastered_words, summary.mastered_phrases = words, phrases
            else:
                summary.looked_up_words, summary.looked_up_phrases = words, phrases

    profiles = await db.execute(
        select(
            UserComprehensionProfile.learning_language,
            UserComprehensionProfile.overall_score,
            UserComprehensionProfile.reading_speed_wpm,
        ).where(
            UserComprehensionProfile.user_id == user_id,
            UserComprehensionProfile.learning_language.in_(languages),
        )
    )
    for language, score, speed in profiles:
        summaries[language].proficiency_score = score
        # Only English has a defined WPM measure. Never use global activity as
        # its denominator or infer a rate for scripts with other token units.
        if language == "en" and speed > 0:
            summaries[language].reading_speed_wpm = speed

    for language, due, stability in await db.execute(
        _review_facts(user_id, languages, as_of)
    ):
        summaries[language].due_reviews = due
        summaries[language].average_stability_days = stability

    # Whole episodes use their own stage scheduler, not FSRS.
    episodes = await db.execute(
        select(ContentReviewItem.learning_language, func.count())
        .where(
            ContentReviewItem.user_id == user_id,
            ContentReviewItem.learning_language.in_(languages),
            ContentReviewItem.review_type == "podcast_episode",
            ContentReviewItem.status == "active",
            ContentReviewItem.next_due_at <= as_of,
        )
        .group_by(ContentReviewItem.learning_language)
    )
    for language, due in episodes:
        summaries[language].due_reviews += due
    return list(summaries.values())
