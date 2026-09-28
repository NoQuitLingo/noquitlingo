"""Count/replay cached collocations against bounded sentence-token spans.

Cached JSON is already separately admitted. This removes giant sentence/token
hydration and worst-case occurrence guesses; it is not an alternative for an
unadmittable cached row or an unadmittable normalized candidate/result inventory.
"""

from contextlib import closing
from dataclasses import dataclass
import json

from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.core.managed_storage import StorageError
from app.services.learning.collocation_span_source import (
    resolve_extent_phrase_spans,
    validate_sentence_extent,
)
from app.services.learning.sentence_study_service import sentence_study_service

_SCAN_RAM = (
    2 * 1024**2
)  # Fixed UTF-8/Unicode-context buffers; phrase data is charged by SQL.


@dataclass(frozen=True)
class CollocationSizing:
    count: int
    encoded_bytes: int

    def charge(self, copies):
        # Includes normalization lists, nested-noise bookkeeping and all repeated
        # bootstrap/state/bundle model/JSON positions, not merely shared hits.
        return 64 * 1024 + self.count * 4096 + self.encoded_bytes * 64 * copies


def _candidates(path, sentence, cached):
    scanned = False

    def resolve(tokens, *, requested_span):
        nonlocal scanned
        scanned = True
        return resolve_extent_phrase_spans(
            path,
            offset=sentence.offset,
            size=sentence.size,
            phrase=tokens,
            requested_span=requested_span,
        )

    with closing(
        sentence_study_service.iter_cached_collocations_for_spans(cached, resolve)
    ) as candidates:
        yield from candidates
    if not scanned:
        validate_sentence_extent(path, offset=sentence.offset, size=sentence.size)


def _encoded_size(value):
    return len(
        json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    )


def _measure(path, sentence, cached):
    count = encoded = 0
    with closing(_candidates(path, sentence, cached)) as candidates:
        for item in candidates:
            count += 1
            encoded += _encoded_size(item)
    return CollocationSizing(count, encoded)


def _normalize(path, sentence, cached, sizing):
    values, encoded = [], 0
    with closing(_candidates(path, sentence, cached)) as candidates:
        for item in candidates:
            encoded += _encoded_size(item)
            if len(values) == sizing.count or encoded > sizing.encoded_bytes:
                raise StorageError("storage.integrity_failed")
            values.append(item)
    if len(values) != sizing.count or encoded != sizing.encoded_bytes:
        raise StorageError("storage.integrity_failed")
    return sentence_study_service._remove_nested_collocation_noise(values)


async def normalize_spanned_collocations(
    files, path, sentence, cached, *, copies, owners
):
    """Only scalar sizing crosses worker phases; no SQL/native handle crosses them.

    The caller retains cached-input and successful-output charges through final
    serialization/send and clears drained failure frames before retiring them.
    Work is not retried after normalization has started or on integrity failure.
    """
    with files.read_cache.reserve(_SCAN_RAM):
        try:
            sizing = await files.work.run(_measure, path, sentence, cached)
            owners.enter_context(files.read_cache.reserve(sizing.charge(copies)))
            return await files.work.run(_normalize, path, sentence, cached, sizing)
        except BaseException as exc:
            # A drained failed worker may retain scanner buffers in its Future.
            # Release unwound work frames before the fixed RAM charge retires;
            # cached inputs/results remain owned by the outer response stack.
            discard_reader_failure_frames(exc)
            raise
