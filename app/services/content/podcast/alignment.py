"""Conservative lexical/timing match, independent of providers and playback IO."""

from collections import defaultdict
from dataclasses import dataclass
from difflib import SequenceMatcher
import math
import re
from statistics import median
from typing import Sequence

from app.models.content.podcast_alignment_schemas import AlignmentStatus


@dataclass(frozen=True)
class TimedText:
    text: str
    start_time: float
    end_time: float


@dataclass(frozen=True)
class Alignment:
    status: AlignmentStatus
    offset_seconds: float | None = None


def _flatten(segments: Sequence[TimedText]):
    words: list[str] = []
    starts: dict[int, float] = {}
    ends: dict[int, float] = {}
    for segment in segments:
        if (
            not math.isfinite(segment.start_time)
            or not math.isfinite(segment.end_time)
            or segment.start_time < 0
            or segment.end_time < segment.start_time
        ):
            raise ValueError("Invalid reference timing")
        part = re.findall(
            r"[a-z0-9]+(?:'[a-z]+)?", segment.text.lower().replace("’", "'")
        )
        if not part:
            continue
        starts[len(words)] = segment.start_time
        words.extend(part)
        ends[len(words) - 1] = segment.end_time
    return words, starts, ends


def estimate_alignment(
    reference: Sequence[TimedText],
    recognized_words: Sequence[TimedText],
    *,
    media_start: float,
    media_seconds_per_audio_second: float = 1,
) -> Alignment:
    """Match ASR *word* boundaries to real reference boundaries, never interpolate.

    Do not collapse words to sentences: that can conceal contradictory anchors
    on opposite sides of an advertisement. No playhead search hint is used, so
    a large offset is not ruled out and duplicate passages remain ambiguous.
    """
    if len(reference) > 30_000 or len(recognized_words) > 2_000:
        return Alignment("no_match")
    try:
        ref, ref_starts, ref_ends = _flatten(reference)
        obs, obs_starts, obs_ends = _flatten(recognized_words)
    except ValueError:
        return Alignment("invalid_timing")
    if len(ref) > 100_000 or len(obs) > 2_000:
        return Alignment("no_match")
    if len(obs) < 8:
        return Alignment("insufficient_speech")

    positions: dict[tuple[str, ...], list[int]] = defaultdict(list)
    for index in range(len(ref) - 2):
        positions[tuple(ref[index : index + 3])].append(index)
    diagonals: set[int] = set()
    for index in range(len(obs) - 2):
        diagonals.update(
            position - index
            for position in positions.get(tuple(obs[index : index + 3]), [])
        )
        if len(diagonals) > 1_024:
            return Alignment("ambiguous_text")
    # Keep overlapping placements. Clustering nearby diagonals can merge two
    # equally valid repetitions into one falsely confident candidate.
    candidates = []
    seen_placements = set()
    for location in sorted(diagonals):
        lo, hi = max(0, location), min(len(ref), location + len(obs) + 12)
        blocks = SequenceMatcher(
            None, ref[lo:hi], obs, autojunk=False
        ).get_matching_blocks()
        pairs = {
            block.b + index: lo + block.a + index
            for block in blocks
            for index in range(block.size)
        }
        placement = tuple(pairs.items())
        if placement not in seen_placements:
            seen_placements.add(placement)
            candidates.append((len(pairs) / len(obs), pairs))
    candidates.sort(key=lambda item: item[0], reverse=True)
    if not candidates or candidates[0][0] < 0.70 or len(candidates[0][1]) < 10:
        return Alignment("no_match")
    coverage, pairs = candidates[0]
    # Cropping the same match may omit a prefix, but agrees on the surviving
    # word placements. A repeated passage instead maps those words elsewhere,
    # even when the two passages overlap in the reference.
    alternative = max(
        (
            score
            for score, other in candidates[1:]
            if sum(
                pairs[index] != other[index] for index in pairs.keys() & other.keys()
            )
            > max(2, min(len(pairs), len(other)) * 0.25)
        ),
        default=0,
    )
    if coverage - alternative < 0.15:
        return Alignment("ambiguous_text")

    deltas = []
    for observed, canonical in [(obs_starts, ref_starts), (obs_ends, ref_ends)]:
        for index, timestamp in observed.items():
            reference_index = pairs.get(index)
            if reference_index in canonical:
                deltas.append(
                    media_start
                    + timestamp * media_seconds_per_audio_second
                    - canonical[reference_index]
                )
    if len(deltas) < 2:
        return Alignment("insufficient_timing_anchors")
    if max(deltas) - min(deltas) > 1.2:
        return Alignment("inconsistent_timing")
    return Alignment("matched", round(median(deltas), 3))
