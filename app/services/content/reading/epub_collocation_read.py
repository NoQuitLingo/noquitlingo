"""Cache-only bootstrap from prepared text extents; no whole-chapter hydration.

Missing cached sentences never need text decoding or tokenization. Cache hits
use the existing Sentence Study normalization under separate memory admission,
not unchecked stored JSON. Refused sentence-sized working sets use bounded token
spans and actual count/replay admission; cached-row and result admission stay
separate from the immutable sentence extent.
"""

from contextlib import AsyncExitStack
import logging

from app.core.db import open_async_session
from app.models.content.content_schemas import CollocationBootstrapSnapshot
from app.models.orm import SentenceCollocationCache
from app.services.content.core.reader_sql_snapshot import (
    discard_reader_failure_frames,
    read_reader_rows,
)
from app.services.content.reading.epub_state_inputs import prepare_epub_sentence_window
from app.services.content.reading.epub_collocation_spans import (
    normalize_spanned_collocations,
)
from app.services.content_providers.epub.artifact_codec import EpubArtifactCodecError
from app.services.core.managed_storage import StorageError
from app.services.core.observability import log_event
from app.services.learning.sentence_study_service import sentence_study_service
from sqlalchemy import select

logger = logging.getLogger(__name__)


async def attach_epub_collocation_snapshot(
    files, inputs, payload, *, session_factory, owners, anchor_hint=None
):
    """Optional overlay policy shared by live state and decorated bundles.

    Transfer ownership only with a complete snapshot. Callers may use a separate
    stack to retire optional data first if later mandatory output cannot fit.
    No canonical/member integrity failure is allowed to become missing state.
    """
    if not inputs.facts.collocation_eligible:
        return
    async with AsyncExitStack() as optional:
        snapshot = None
        try:
            async with prepare_epub_sentence_window(
                files,
                inputs,
                anchor_hint=anchor_hint,
                resume_anchor=payload["metadata"].get("resume_anchor"),
                cache_key_for_chunks=sentence_study_service.get_collocation_cache_key_chunks,
            ) as prepared:
                snapshot = await read_epub_collocation_snapshot(
                    files,
                    prepared,
                    session_factory=session_factory,
                    owners=optional,
                )
            if snapshot is not None:
                payload["collocation_bootstrap"] = snapshot
                owners.push_async_callback(optional.pop_all().aclose)
        except BaseException as exc:
            snapshot = None
            discard_reader_failure_frames(exc)
            # Cancellation can carry a drained worker failure retaining decoded
            # cache rows. Release its unwound frames before optional RAM retires,
            # without weakening cancellation or content-integrity propagation.
            if (
                not isinstance(exc, Exception)
                or isinstance(exc, EpubArtifactCodecError)
                or isinstance(exc, StorageError)
                and exc.code == "storage.integrity_failed"
            ):
                raise
            log_event(
                logger,
                "content.collocation_bootstrap.unavailable",
                level=logging.WARNING,
            )


def _working_bytes(sentence, cached, copies=1):
    # A result with explicit offsets yields at most one repaired occurrence.
    # Legacy unlocated phrases can expand across every input token. Account for
    # all candidates and nested-noise bookkeeping, not just the final survivors.
    output_bytes = 0
    if isinstance(cached, list):
        for item in cached:
            if not isinstance(item, dict):
                continue
            candidates = (
                1
                if item.get("start_word_idx") is not None
                and item.get("end_word_idx") is not None
                else sentence.size + 1
            )
            # Giant punctuation/ignored material in the phrase can repeat in
            # every wire occurrence despite a short token match. Charge that
            # cross-product before normalization/serialization, too.
            text_bytes = len(str(item.get("text") or "").encode("utf-8"))
            output_bytes += candidates * (
                8192
                + 64 * text_bytes
                # Normalization is shared by cache key, but both bootstrap and
                # final state models/JSON project every selected position again.
                + (copies - 1) * (4096 + 32 * text_bytes)
            )
    return 64 * 1024 + sentence.size * 128 + output_bytes


def _normalize(path, sentence, cached):
    with path.open("rb", buffering=0) as source:
        source.seek(sentence.offset)
        text = source.read(sentence.size)
        if len(text) != sentence.size:
            raise StorageError("storage.integrity_failed")
    return sentence_study_service.normalize_cached_collocations(
        text.decode("utf-8"), cached
    )


def _snapshot(window, results):
    entries = [
        {
            "sentence_index": sentence.sentence_index,
            "collocations": results[sentence.cache_key],
        }
        for sentence in window.sentences
        if sentence.cache_key in results
    ]
    return CollocationBootstrapSnapshot(
        anchor_index=window.anchor_index,
        anchor_source=window.anchor_source,
        start_index=window.start_index,
        end_index=window.end_index,
        requested_sentence_count=len(window.sentences),
        cache_hit_count=len(entries),
        cache_miss_count=len(window.sentences) - len(entries),
        entries=entries,
    ).model_dump(mode="json", exclude_none=True)


async def read_epub_collocation_snapshot(files, prepared, *, session_factory, owners):
    """The caller owns live admission and fail-open optional-bootstrap policy.

    Read durable cached publications only. The legacy process cache is not a
    permission or persistence authority and is not populated with private/large
    response objects here. All output reservations stay with response owners.
    """
    window = prepared.window
    if window is None:
        return None
    async with open_async_session(session_factory) as db:
        raw = await read_reader_rows(
            db,
            select(
                SentenceCollocationCache.sentence_hash,
                SentenceCollocationCache.collocations,
            ).where(
                SentenceCollocationCache.sentence_hash.in_(
                    {sentence.cache_key for sentence in window.sentences}
                )
            ),
            read_cache=files.read_cache,
            owners=owners,
            json_columns=(1,),
        )
    rows = await files.work.run(raw.decode)
    cached_by_key = dict(rows)
    results = {}
    for sentence in window.sentences:
        if sentence.cache_key not in cached_by_key or sentence.cache_key in results:
            continue
        cached = cached_by_key[sentence.cache_key]
        if not isinstance(cached, list) or not cached:
            results[sentence.cache_key] = []
            continue
        copies = sum(item.cache_key == sentence.cache_key for item in window.sentences)
        charge = await files.work.run(_working_bytes, sentence, cached, copies)
        try:
            owners.enter_context(files.read_cache.reserve(charge))
        except StorageError as exc:
            if exc.code != "storage.busy":
                raise
        else:
            results[sentence.cache_key] = await files.work.run(
                _normalize, prepared.path, sentence, cached
            )
            continue
        # Only pre-tokenization RAM refusal changes the plan. Corruption, worker
        # failure and started normalization never trigger an alternate read.
        results[sentence.cache_key] = await normalize_spanned_collocations(
            files, prepared.path, sentence, cached, copies=copies, owners=owners
        )
    return await files.work.run(_snapshot, window, results)
