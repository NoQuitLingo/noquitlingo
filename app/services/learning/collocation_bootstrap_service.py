"""Cache-only collocation snapshots for the first meaningful reader layout."""

from __future__ import annotations

from typing import Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_schemas import CollocationBootstrapSnapshot
from app.services.learning.sentence_study_service import sentence_study_service


COLLOCATION_BOOTSTRAP_BEFORE = 8
COLLOCATION_BOOTSTRAP_AFTER = 15


def _bounded_sentence_index(value: object, sentence_count: int) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or sentence_count <= 0:
        return None
    return min(max(value, 0), sentence_count - 1)


def resolve_collocation_bootstrap_anchor(
    *,
    sentence_count: int,
    anchor_hint: int | None,
    resume_anchor: object,
) -> tuple[int, str] | None:
    """Choose a bounded snapshot anchor without changing progress authority."""
    hinted = _bounded_sentence_index(anchor_hint, sentence_count)
    if hinted is not None:
        return hinted, "client_hint"

    if isinstance(resume_anchor, dict) and resume_anchor.get("kind") == "sentence":
        resumed = _bounded_sentence_index(resume_anchor.get("index"), sentence_count)
        if resumed is not None:
            return resumed, "server_resume"

    if sentence_count <= 0:
        return None
    return 0, "start"


class CollocationBootstrapService:
    async def build_cached_snapshot(
        self,
        *,
        db: AsyncSession,
        sentences: Sequence[str],
        anchor_hint: int | None = None,
        resume_anchor: object = None,
        learning_language: str | None = "en",
    ) -> CollocationBootstrapSnapshot | None:
        if learning_language != "en":
            return None
        resolved = resolve_collocation_bootstrap_anchor(
            sentence_count=len(sentences),
            anchor_hint=anchor_hint,
            resume_anchor=resume_anchor,
        )
        if resolved is None:
            return None

        anchor_index, anchor_source = resolved
        start_index = max(0, anchor_index - COLLOCATION_BOOTSTRAP_BEFORE)
        end_index = min(
            len(sentences) - 1,
            anchor_index + COLLOCATION_BOOTSTRAP_AFTER,
        )
        window_sentences = list(sentences[start_index : end_index + 1])
        cached_results = await sentence_study_service.load_cached_collocations_batch(
            db,
            window_sentences,
        )
        entries = [
            {
                "sentence_index": start_index + offset,
                "collocations": collocations,
            }
            for offset, collocations in enumerate(cached_results)
            if collocations is not None
        ]
        requested_count = len(window_sentences)
        hit_count = len(entries)
        return CollocationBootstrapSnapshot(
            anchor_index=anchor_index,
            anchor_source=anchor_source,
            start_index=start_index,
            end_index=end_index,
            requested_sentence_count=requested_count,
            cache_hit_count=hit_count,
            cache_miss_count=requested_count - hit_count,
            entries=entries,
        )


collocation_bootstrap_service = CollocationBootstrapService()
