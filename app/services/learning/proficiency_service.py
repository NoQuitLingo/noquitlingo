"""
Proficiency Service - Tracks word-level proficiency for the Voice CI Interface.

Records HUH? and CONTINUE events to build a user's difficulty profile.
"""

import logging
from typing import Optional, List, Dict, Any
from sqlalchemy import select

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import AsyncSessionLocal
from app.models.orm import WordProficiency

logger = logging.getLogger(__name__)


class ProficiencyService:
    """
    Manages word proficiency tracking for the Voice Learning interface.
    """

    async def record_interaction(
        self,
        word: str,
        interaction_type: str,  # "huh" or "continue"
        user_id: str = "default_user",
    ) -> WordProficiency:
        """
        Record a user interaction with a word.

        Args:
            word: The word that was encountered
            interaction_type: "huh" if user clicked HUH?, "continue" if user understood
            user_id: User identifier (default for single-user app)

        Returns:
            Updated WordProficiency record
        """
        async with AsyncSessionLocal() as db:
            try:
                # Find or create proficiency record
                stmt = select(WordProficiency).where(
                    WordProficiency.user_id == user_id,
                    WordProficiency.word == word.lower(),
                )
                result = await db.execute(stmt)
                record = result.scalar_one_or_none()

                if not record:
                    record = WordProficiency(
                        user_id=user_id,
                        word=word.lower(),
                        exposure_count=0,
                        huh_count=0,
                        continue_count=0,
                    )
                    db.add(record)

                # Update counts
                record.exposure_count += 1

                if interaction_type == "huh":
                    record.huh_count += 1
                elif interaction_type == "continue":
                    record.continue_count += 1

                # Recalculate difficulty score (huh_rate)
                if record.exposure_count > 0:
                    record.difficulty_score = record.huh_count / record.exposure_count

                # Update status based on metrics
                record.status = self._calculate_status(record)

                await db.commit()
                await db.refresh(record)

                return record

            except Exception as e:
                await db.rollback()
                raise e

    def _calculate_status(self, record: WordProficiency) -> str:
        """
        Determine learning status based on interaction history.

        Status progression:
        - new: exposure_count < 3
        - learning: difficulty_score > 0.3 or exposure_count < 5
        - mastered: difficulty_score <= 0.3 and exposure_count >= 5
        """
        if record.exposure_count < 3:
            return "new"
        elif record.difficulty_score > 0.3 or record.exposure_count < 5:
            return "learning"
        else:
            return "mastered"

    async def get_difficult_words(
        self, user_id: str = "default_user", limit: int = 20
    ) -> List[WordProficiency]:
        """
        Get the user's most difficult words (highest HUH? rate).

        Returns:
            List of WordProficiency records sorted by difficulty
        """
        async with AsyncSessionLocal() as db:
            stmt = (
                select(WordProficiency)
                .where(WordProficiency.user_id == user_id)
                .where(WordProficiency.huh_count > 0)
                .order_by(WordProficiency.difficulty_score.desc())
                .limit(limit)
            )
            result = await db.execute(stmt)
            return list(result.scalars().all())

    async def get_word_stats(
        self, word: str, user_id: str = "default_user"
    ) -> Optional[WordProficiency]:
        """
        Get proficiency stats for a specific word.
        """
        async with AsyncSessionLocal() as db:
            stmt = select(WordProficiency).where(
                WordProficiency.user_id == user_id, WordProficiency.word == word.lower()
            )
            result = await db.execute(stmt)
            return result.scalar_one_or_none()

    async def master_word(
        self, word: str, user_id: str = "default_user", source: str = "manual"
    ) -> WordProficiency:
        """
        Explicitly mark a word as mastered.
        """
        async with AsyncSessionLocal() as db:
            # Find or create
            stmt = select(WordProficiency).where(
                WordProficiency.user_id == user_id, WordProficiency.word == word.lower()
            )
            result = await db.execute(stmt)
            record = result.scalar_one_or_none()

            if not record:
                record = WordProficiency(
                    user_id=user_id,
                    word=word.lower(),
                    exposure_count=1,
                    status="mastered",
                )
                db.add(record)
            else:
                record.status = "mastered"
                record.exposure_count += 1

            await db.commit()
            await db.refresh(record)
            return record

    async def set_word_status(
        self,
        word: str,
        status: str,
        user_id: str = "default_user",
        source: str = "manual",
    ) -> WordProficiency:
        """
        Explicitly set a word status (mastered/learning/unseen).
        """
        normalized_status = (status or "").strip().lower()
        if normalized_status not in {"mastered", "learning", "unseen"}:
            raise ValueError(f"Unsupported proficiency status: {status}")

        async with AsyncSessionLocal() as db:
            stmt = select(WordProficiency).where(
                WordProficiency.user_id == user_id, WordProficiency.word == word.lower()
            )
            result = await db.execute(stmt)
            record = result.scalar_one_or_none()

            if not record:
                record = WordProficiency(
                    user_id=user_id,
                    word=word.lower(),
                    exposure_count=1,
                    status=normalized_status,
                )
                db.add(record)
            else:
                record.status = normalized_status
                if normalized_status == "mastered":
                    record.exposure_count += 1

            await db.commit()
            await db.refresh(record)
            return record

    async def process_sweep(
        self,
        user_id: str,
        swept_words: List[str],
        inspected_words: List[str],
        db_session: Optional[AsyncSession] = None,
    ) -> Dict[str, Any]:
        """
        Batch process a "Sweep" action.
        1. Mark swept_words as mastered (if not already inspected/learning).
        2. Analyze frequency bands to recommend global mastery.
        """

        # 1. Batch Master
        if db_session:
            # Session passed externally - use flush only, let caller control commit
            await self._process_sweep_batch(
                db_session, user_id, swept_words, commit=False
            )
        else:
            # We own the session - commit when done
            async with AsyncSessionLocal() as db:
                await self._process_sweep_batch(db, user_id, swept_words, commit=True)

        # 2. Analyze Bands
        # Note: analyze_bands also needs update if we want full transactional integrity in test,
        # but for now assume analyze_bands is read-only sufficient or we update it too.
        # Let's update analyze_bands call to pass session if analyze_bands supports it?
        # For now, let's just make process_sweep work.
        recommendation = await self.analyze_bands(
            user_id, swept_words, inspected_words, db_session=db_session
        )

        return {"marked_count": len(swept_words), "recommendation": recommendation}

    async def _process_sweep_batch(
        self,
        db: AsyncSession,
        user_id: str,
        swept_words: List[str],
        commit: bool = True,
    ):
        # Fetch existing records to minimize writes
        all_words = swept_words
        existing_stmt = select(WordProficiency).where(
            WordProficiency.user_id == user_id, WordProficiency.word.in_(all_words)
        )
        existing_res = await db.execute(existing_stmt)
        existing_map = {r.word: r for r in existing_res.scalars().all()}

        new_records = []
        for w in swept_words:
            w_lower = w.lower()
            if w_lower in existing_map:
                existing_map[w_lower].status = "mastered"
            else:
                new_records.append(
                    WordProficiency(
                        user_id=user_id,
                        word=w_lower,
                        status="mastered",
                        exposure_count=1,
                    )
                )

        if new_records:
            db.add_all(new_records)

        # Control transaction: commit if we own the session, flush if caller controls it
        if commit:
            await db.commit()
        else:
            await db.flush()

    async def analyze_bands(
        self,
        user_id: str,
        swept_words: List[str],
        inspected_words: List[str],
        db_session: Optional[AsyncSession] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Analyze frequency bands of swept vs inspected words.
        Returns a recommendation if a band has high mastery rate.
        """
        all_words = swept_words + inspected_words
        if not all_words:
            return None

        # Use provided session or create a new one
        from app.models.orm import WordBookEntry
        from sqlalchemy import func

        async def _query_ranks(db):
            stmt = (
                select(WordBookEntry.word, func.min(WordBookEntry.sequence))
                .where(WordBookEntry.word.in_(all_words))
                .group_by(WordBookEntry.word)
            )
            result = await db.execute(stmt)
            return {row[0]: row[1] for row in result.all()}

        if db_session:
            word_ranks = await _query_ranks(db_session)
        else:
            async with AsyncSessionLocal() as db:
                word_ranks = await _query_ranks(db)

        # Buckets: 0-1000, 1000-2000, etc.
        buckets = {}
        bucket_size = 1000

        for w in all_words:
            rank = word_ranks.get(w.lower())
            if rank is None:
                continue

            bucket_idx = (rank // bucket_size) * bucket_size
            if bucket_idx not in buckets:
                buckets[bucket_idx] = {"total": 0, "inspected": 0}

            buckets[bucket_idx]["total"] += 1
            if w in inspected_words:
                buckets[bucket_idx]["inspected"] += 1

        # Analyze
        recommended_bands = []
        for band, stats in buckets.items():
            total = stats["total"]
            miss_rate = stats["inspected"] / total

            # Thresholds: Sample > 20 words, Miss Rate < 5%
            if total > 20 and miss_rate < 0.05:
                recommended_bands.append(band)

        if recommended_bands:
            # Sort and merge contiguous ranges?
            # For MVP, just return the list of bands (start_indices)
            return {
                "bands": sorted(recommended_bands),
                "reason": f"Low miss rate (<5%) in bands {sorted(recommended_bands)}",
            }

        return None


# Singleton
proficiency_service = ProficiencyService()
