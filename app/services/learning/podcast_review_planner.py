from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import datetime
import hashlib
import json
import math
from typing import Any, Iterable, Mapping

from app.models.content.transcript_timing import TranscriptTimedSpan, read_timed_spans


ALGORITHM_VERSION = "podcast-clip-plan-v5-practice-evidence"
MIN_SEMANTIC_WINDOW_SECONDS = 5.0
SHORT_CONTEXT_FRAGMENT_SECONDS = 3.0
TARGET_SEMANTIC_WINDOW_SECONDS = 12.0
MAX_CLIP_DURATION_SECONDS = 30.0
LEADING_PADDING_SECONDS = 0.25
TRAILING_PADDING_SECONDS = 0.35
SEMANTIC_PAUSE_SECONDS = 0.8
_TERMINAL_PUNCTUATION = (".", "!", "?", ";", "。", "！", "？", "；")
CLIP_COVERAGE_STEPS = (
    ("Essential", 0.28),
    ("Balanced", 0.53),
    ("Deep", 0.78),
    ("All", 1.0),
)
_WEIGHTS = {
    "manual_clip": 100.0,
    "unclear": 12.0,
    "bookmark": 4.5,
    "lookup": 3.0,
    "replay": 3.0,
    "slow_playback": 2.0,
    "subtitle_reveal": 2.5,
    "repeated_replay": 5.0,
    "practice_loop": 6.0,
}
_RETURN_WINDOW_SECONDS = 40


@dataclass(frozen=True, slots=True)
class TranscriptSegment:
    index: int
    start_seconds: float
    end_seconds: float
    text: str
    timed_spans: list[TranscriptTimedSpan] | None = None


@dataclass(frozen=True, slots=True)
class _PlaybackWindow:
    start_seconds: float
    end_seconds: float
    transcript_override: str | None = None
    first_segment_position: int | None = None
    last_segment_position: int | None = None


@dataclass(frozen=True, slots=True)
class ClipCandidate:
    candidate_key: str
    start_seconds: float
    end_seconds: float
    transcript: str
    previous_context: str | None
    next_context: str | None
    reasons: tuple[str, ...]
    score: float
    is_manual: bool
    minimum_coverage: int | None = None
    timed_spans: list[TranscriptTimedSpan] | None = None

    def to_dict(self) -> dict[str, Any]:
        data = {
            "candidate_key": self.candidate_key,
            "start_seconds": self.start_seconds,
            "end_seconds": self.end_seconds,
            "transcript": self.transcript,
            "previous_context": self.previous_context,
            "next_context": self.next_context,
            "reasons": list(self.reasons),
            "score": self.score,
            "is_manual": self.is_manual,
            "minimum_coverage": self.minimum_coverage,
        }
        if self.timed_spans:
            data["timed_spans"] = [span.model_dump() for span in self.timed_spans]
        return data


def normalize_transcript_segments(
    values: Iterable[Mapping[str, Any]] | None,
) -> list[TranscriptSegment]:
    normalized: list[TranscriptSegment] = []
    for fallback_index, raw in enumerate(values or []):
        start = raw.get("start_time", raw.get("start", raw.get("start_seconds")))
        end = raw.get("end_time", raw.get("end", raw.get("end_seconds")))
        try:
            start_seconds = max(0.0, float(start))
            end_seconds = float(end)
        except (TypeError, ValueError):
            continue
        raw_text = str(raw.get("text") or "")
        text = raw_text.strip()
        if (
            not math.isfinite(start_seconds)
            or not math.isfinite(end_seconds)
            or end_seconds <= start_seconds
            or not text
        ):
            continue
        try:
            index = int(raw.get("index", fallback_index))
        except (TypeError, ValueError):
            index = fallback_index
        spans = (
            read_timed_spans(
                raw.get("timed_spans"),
                text,
                start_ms=round(start_seconds * 1000),
                end_ms=round(end_seconds * 1000),
            )
            if text == raw_text
            else None
        )
        normalized.append(
            TranscriptSegment(index, start_seconds, end_seconds, text, spans)
        )
    normalized.sort(key=lambda item: (item.start_seconds, item.end_seconds, item.index))
    return normalized


def _number(value: Any) -> float | None:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def _segment_for_evidence(
    segments: list[TranscriptSegment], evidence: Mapping[str, Any]
) -> TranscriptSegment | None:
    sentence_index = evidence.get("sentence_index")
    if sentence_index is not None:
        try:
            wanted = int(sentence_index)
        except (TypeError, ValueError):
            wanted = -1
        for segment in segments:
            if segment.index == wanted:
                return segment
        if 0 <= wanted < len(segments):
            return segments[wanted]

    position = _number(evidence.get("position_seconds", evidence.get("start_seconds")))
    if position is None:
        return None
    containing = [
        segment
        for segment in segments
        if segment.start_seconds <= position <= segment.end_seconds
    ]
    if containing:
        return containing[0]
    return min(
        segments,
        key=lambda segment: min(
            abs(segment.start_seconds - position), abs(segment.end_seconds - position)
        ),
        default=None,
    )


def _bounded_window(
    *, start: float, end: float, episode_duration: float | None, max_duration: float
) -> tuple[float, float]:
    start = max(0.0, start)
    end = max(0.0, end)
    if episode_duration is not None and episode_duration > 0:
        start = min(start, episode_duration)
        end = min(end, episode_duration)
    if end <= start:
        start = max(0.0, end - min(0.25, max_duration))
    if end - start > max_duration:
        midpoint = (start + end) / 2
        start = midpoint - max_duration / 2
        end = midpoint + max_duration / 2
        if start < 0:
            end -= start
            start = 0
        if (
            episode_duration is not None
            and episode_duration > 0
            and end > episode_duration
        ):
            start = max(0.0, start - (end - episode_duration))
            end = episode_duration
    return round(start, 3), round(end, 3)


def _ends_semantic_unit(text: str) -> bool:
    return text.rstrip().endswith(_TERMINAL_PUNCTUATION)


def _segment_gap(left: TranscriptSegment, right: TranscriptSegment) -> float:
    return max(0.0, right.start_seconds - left.end_seconds)


def _has_boundary_before(segments: list[TranscriptSegment], position: int) -> bool:
    if position <= 0:
        return True
    previous = segments[position - 1]
    current = segments[position]
    return (
        _ends_semantic_unit(previous.text)
        or _segment_gap(previous, current) >= SEMANTIC_PAUSE_SECONDS
    )


def _has_boundary_after(segments: list[TranscriptSegment], position: int) -> bool:
    if position >= len(segments) - 1:
        return True
    current = segments[position]
    following = segments[position + 1]
    return (
        _ends_semantic_unit(current.text)
        or _segment_gap(current, following) >= SEMANTIC_PAUSE_SECONDS
    )


def _raw_span_bounds(
    segments: list[TranscriptSegment],
    first: int,
    last: int,
    *,
    episode_duration: float | None,
) -> tuple[float, float]:
    start = max(0.0, segments[first].start_seconds - LEADING_PADDING_SECONDS)
    end = segments[last].end_seconds + TRAILING_PADDING_SECONDS
    if episode_duration is not None and episode_duration > 0:
        start = min(start, episode_duration)
        end = min(end, episode_duration)
    return start, max(start, end)


def _span_fits(
    segments: list[TranscriptSegment],
    first: int,
    last: int,
    *,
    episode_duration: float | None,
) -> bool:
    start, end = _raw_span_bounds(
        segments, first, last, episode_duration=episode_duration
    )
    return end - start <= MAX_CLIP_DURATION_SECONDS + 1e-9


def _expand_window_to_minimum(
    *,
    start: float,
    end: float,
    episode_duration: float | None,
) -> tuple[float, float]:
    episode_end = (
        episode_duration
        if episode_duration is not None and episode_duration > 0
        else None
    )
    desired = min(MIN_SEMANTIC_WINDOW_SECONDS, episode_end or math.inf)
    if end - start >= desired:
        return round(start, 3), round(end, 3)

    missing = desired - (end - start)
    new_start = max(0.0, start - missing / 2)
    consumed_left = start - new_start
    new_end = end + (missing - consumed_left)
    if episode_end is not None and new_end > episode_end:
        overflow = new_end - episode_end
        new_end = episode_end
        new_start = max(0.0, new_start - overflow)
    if new_end - new_start < desired:
        new_start = max(0.0, new_end - desired)
    return round(new_start, 3), round(new_end, 3)


def _expansion_priority(
    *,
    direction: str,
    segments: list[TranscriptSegment],
    first: int,
    last: int,
    proposed_first: int,
    proposed_last: int,
    anchor_seconds: float,
    episode_duration: float | None,
) -> tuple[int, float, float, float, int]:
    question_context = 0
    if direction == "left":
        gap = _segment_gap(segments[first - 1], segments[first])
        if segments[first - 1].text.rstrip().endswith(("?", "？")):
            question_context = -1
    else:
        gap = _segment_gap(segments[last], segments[last + 1])
    start, end = _raw_span_bounds(
        segments,
        proposed_first,
        proposed_last,
        episode_duration=episode_duration,
    )
    balance = abs((anchor_seconds - start) - (end - anchor_seconds))
    return (
        question_context,
        gap,
        balance,
        end - start,
        0 if direction == "left" else 1,
    )


def _previous_semantic_unit_start(
    segments: list[TranscriptSegment], first: int
) -> int | None:
    if first <= 0:
        return None
    start = first - 1
    while start > 0 and not _has_boundary_before(segments, start):
        start -= 1
    return start


def _next_semantic_unit_end(segments: list[TranscriptSegment], last: int) -> int | None:
    if last >= len(segments) - 1:
        return None
    end = last + 1
    while end < len(segments) - 1 and not _has_boundary_after(segments, end):
        end += 1
    return end


def _overlong_segment_window(
    segment: TranscriptSegment,
    *,
    segment_position: int,
    anchor_seconds: float | None,
    episode_duration: float | None,
) -> _PlaybackWindow:
    text = segment.text.strip()
    duration = segment.end_seconds - segment.start_seconds
    # Some providers return paragraph-sized transcript units. Map punctuation
    # clauses proportionally onto the unit's timeline so one giant unit never
    # creates an invalid Clip. This is deterministic and needs no second STT.
    boundaries = [0]
    for index, character in enumerate(text):
        if character in _TERMINAL_PUNCTUATION and index + 1 < len(text):
            boundaries.append(index + 1)
    boundaries.append(len(text))
    clauses = [
        (boundaries[index], boundaries[index + 1])
        for index in range(len(boundaries) - 1)
        if text[boundaries[index] : boundaries[index + 1]].strip()
    ]
    anchor = anchor_seconds
    if anchor is None:
        anchor = (segment.start_seconds + segment.end_seconds) / 2
    anchor = min(segment.end_seconds, max(segment.start_seconds, anchor))
    anchor_ratio = min(1.0, max(0.0, (anchor - segment.start_seconds) / duration))
    anchor_character = int(anchor_ratio * max(1, len(text) - 1))
    selected = next(
        (item for item in clauses if item[0] <= anchor_character < item[1]),
        None,
    )
    if selected is not None:
        start_character, end_character = selected
        clause_start = segment.start_seconds + duration * start_character / len(text)
        clause_end = segment.start_seconds + duration * end_character / len(text)
        if (
            clause_end - clause_start
            <= MAX_CLIP_DURATION_SECONDS
            - LEADING_PADDING_SECONDS
            - TRAILING_PADDING_SECONDS
        ):
            start, end = _bounded_window(
                start=clause_start - LEADING_PADDING_SECONDS,
                end=clause_end + TRAILING_PADDING_SECONDS,
                episode_duration=episode_duration,
                max_duration=MAX_CLIP_DURATION_SECONDS,
            )
            start, end = _expand_window_to_minimum(
                start=start, end=end, episode_duration=episode_duration
            )
            return _PlaybackWindow(
                start_seconds=start,
                end_seconds=end,
                transcript_override=text[start_character:end_character].strip(),
                first_segment_position=segment_position,
                last_segment_position=segment_position,
            )

    start, end = _bounded_window(
        start=anchor - MAX_CLIP_DURATION_SECONDS / 2,
        end=anchor + MAX_CLIP_DURATION_SECONDS / 2,
        episode_duration=episode_duration,
        max_duration=MAX_CLIP_DURATION_SECONDS,
    )
    relative_start = max(0.0, start - segment.start_seconds) / duration
    relative_end = min(duration, end - segment.start_seconds) / duration
    start_character = int(relative_start * len(text))
    end_character = max(start_character + 1, int(relative_end * len(text)))
    return _PlaybackWindow(
        start_seconds=start,
        end_seconds=end,
        transcript_override=text[start_character:end_character].strip() or text,
        first_segment_position=segment_position,
        last_segment_position=segment_position,
    )


def _semantic_segment_window(
    segments: list[TranscriptSegment],
    *,
    segment_position: int,
    anchor_seconds: float | None,
    episode_duration: float | None,
) -> _PlaybackWindow:
    segment = segments[segment_position]
    duration = segment.end_seconds - segment.start_seconds
    if (
        duration
        > MAX_CLIP_DURATION_SECONDS - LEADING_PADDING_SECONDS - TRAILING_PADDING_SECONDS
    ):
        return _overlong_segment_window(
            segment,
            segment_position=segment_position,
            anchor_seconds=anchor_seconds,
            episode_duration=episode_duration,
        )

    anchor = anchor_seconds
    if anchor is None or not segment.start_seconds <= anchor <= segment.end_seconds:
        anchor = (segment.start_seconds + segment.end_seconds) / 2
    first = segment_position
    last = segment_position
    initial_start, initial_end = _raw_span_bounds(
        segments, first, last, episode_duration=episode_duration
    )
    initial_window_is_short = initial_end - initial_start < MIN_SEMANTIC_WINDOW_SECONDS

    # First finish the semantic unit containing the Anchor. Hard duration wins
    # if a provider emits an unusually long run without punctuation or pauses.
    while not (
        _has_boundary_before(segments, first) and _has_boundary_after(segments, last)
    ):
        span_start, span_end = _raw_span_bounds(
            segments, first, last, episode_duration=episode_duration
        )
        if span_end - span_start >= TARGET_SEMANTIC_WINDOW_SECONDS:
            break
        if (
            initial_window_is_short
            and (first != segment_position or last != segment_position)
            and span_end - span_start >= MIN_SEMANTIC_WINDOW_SECONDS
        ):
            break
        options: list[tuple[tuple[int, float, float, float, int], str, int, int]] = []
        if not _has_boundary_before(segments, first) and first > 0:
            proposed_first = first - 1
            if _span_fits(
                segments,
                proposed_first,
                last,
                episode_duration=episode_duration,
            ):
                options.append(
                    (
                        _expansion_priority(
                            direction="left",
                            segments=segments,
                            first=first,
                            last=last,
                            proposed_first=proposed_first,
                            proposed_last=last,
                            anchor_seconds=anchor,
                            episode_duration=episode_duration,
                        ),
                        "left",
                        proposed_first,
                        last,
                    )
                )
        if not _has_boundary_after(segments, last) and last < len(segments) - 1:
            proposed_last = last + 1
            if _span_fits(
                segments,
                first,
                proposed_last,
                episode_duration=episode_duration,
            ):
                options.append(
                    (
                        _expansion_priority(
                            direction="right",
                            segments=segments,
                            first=first,
                            last=last,
                            proposed_first=first,
                            proposed_last=proposed_last,
                            anchor_seconds=anchor,
                            episode_duration=episode_duration,
                        ),
                        "right",
                        first,
                        proposed_last,
                    )
                )
        if not options:
            break
        _, _, first, last = min(options, key=lambda item: item[0])

    # A semantically complete but extremely short ASR unit can still be an
    # unusable answer (for example, "No."). Add whole neighboring semantic
    # units for these fragments. Longer complete sentences only receive audio
    # edge padding below, avoiding needless overlap between nearby signals.
    semantic_content_duration = (
        segments[last].end_seconds - segments[first].start_seconds
    )
    while semantic_content_duration < SHORT_CONTEXT_FRAGMENT_SECONDS:
        start, end = _raw_span_bounds(
            segments, first, last, episode_duration=episode_duration
        )
        if end - start >= MIN_SEMANTIC_WINDOW_SECONDS:
            break
        options = []
        previous_start = _previous_semantic_unit_start(segments, first)
        if previous_start is not None and _span_fits(
            segments,
            previous_start,
            last,
            episode_duration=episode_duration,
        ):
            options.append(
                (
                    _expansion_priority(
                        direction="left",
                        segments=segments,
                        first=first,
                        last=last,
                        proposed_first=previous_start,
                        proposed_last=last,
                        anchor_seconds=anchor,
                        episode_duration=episode_duration,
                    ),
                    previous_start,
                    last,
                )
            )
        following_end = _next_semantic_unit_end(segments, last)
        if following_end is not None and _span_fits(
            segments,
            first,
            following_end,
            episode_duration=episode_duration,
        ):
            options.append(
                (
                    _expansion_priority(
                        direction="right",
                        segments=segments,
                        first=first,
                        last=last,
                        proposed_first=first,
                        proposed_last=following_end,
                        anchor_seconds=anchor,
                        episode_duration=episode_duration,
                    ),
                    first,
                    following_end,
                )
            )
        if not options:
            break
        _, first, last = min(options, key=lambda item: item[0])
        semantic_content_duration = (
            segments[last].end_seconds - segments[first].start_seconds
        )

    start, end = _raw_span_bounds(
        segments, first, last, episode_duration=episode_duration
    )
    start, end = _bounded_window(
        start=start,
        end=end,
        episode_duration=episode_duration,
        max_duration=MAX_CLIP_DURATION_SECONDS,
    )
    start, end = _expand_window_to_minimum(
        start=start, end=end, episode_duration=episode_duration
    )
    transcript = " ".join(
        segments[position].text for position in range(first, last + 1)
    ).strip()
    return _PlaybackWindow(
        start_seconds=start,
        end_seconds=end,
        transcript_override=transcript,
        first_segment_position=first,
        last_segment_position=last,
    )


def _candidate_for_evidence(
    *,
    evidence: Mapping[str, Any],
    segments: list[TranscriptSegment],
    episode_duration: float | None,
) -> _PlaybackWindow | None:
    position = _number(evidence.get("position_seconds"))
    explicit_start = _number(evidence.get("start_seconds"))
    explicit_end = _number(evidence.get("end_seconds"))
    if (
        evidence.get("kind") == "practice_loop"
        and evidence.get("sentence_index") is None
        and explicit_start is not None
        and explicit_end is not None
    ):
        position = (explicit_start + explicit_end) / 2
        evidence = {**evidence, "position_seconds": position}
    segment = _segment_for_evidence(segments, evidence)
    if segment is not None:
        if (
            episode_duration is not None
            and episode_duration > 0
            and segment.start_seconds >= episode_duration
        ):
            return None
        segment_position = segments.index(segment)
        return _semantic_segment_window(
            segments,
            segment_position=segment_position,
            anchor_seconds=position,
            episode_duration=episode_duration,
        )
    if explicit_start is not None and explicit_end is not None:
        start, end = explicit_start, explicit_end
    else:
        if position is None:
            return None
        start, end = max(0.0, position - 5.0), position + 5.0

    start, end = _bounded_window(
        start=start,
        end=end,
        episode_duration=episode_duration,
        max_duration=MAX_CLIP_DURATION_SECONDS,
    )
    start, end = _expand_window_to_minimum(
        start=start, end=end, episode_duration=episode_duration
    )
    return _PlaybackWindow(start_seconds=start, end_seconds=end)


def _context_for_window(
    segments: list[TranscriptSegment], start: float, end: float
) -> tuple[str, str | None, str | None]:
    indexes = [
        index
        for index, segment in enumerate(segments)
        if start <= (segment.start_seconds + segment.end_seconds) / 2 <= end
    ]
    if not indexes:
        return "", None, None
    first, last = indexes[0], indexes[-1]
    transcript = " ".join(segments[index].text for index in indexes).strip()
    previous = segments[first - 1].text if first > 0 else None
    following = segments[last + 1].text if last + 1 < len(segments) else None
    return transcript, previous, following


def _clip_timed_spans(
    candidate: ClipCandidate, segments: list[TranscriptSegment]
) -> list[TranscriptTimedSpan] | None:
    # The planner can join several segments or extract one clause. Only an
    # exact, unambiguous match can transfer source offsets to the Clip text.
    nearby = [
        segment
        for segment in segments
        if segment.start_seconds < candidate.end_seconds
        and segment.end_seconds > candidate.start_seconds
    ]
    if not any(segment.timed_spans for segment in nearby):
        return None
    source = " ".join(segment.text for segment in nearby)
    text_start = source.find(candidate.transcript)
    if text_start < 0 or source.find(candidate.transcript, text_start + 1) >= 0:
        return None
    text_end = text_start + len(candidate.transcript)
    clip_start = round(candidate.start_seconds * 1000)
    duration = round((candidate.end_seconds - candidate.start_seconds) * 1000)

    spans = []
    offset = 0
    for segment in nearby:
        for span in segment.timed_spans or []:
            start = offset + span.text_start
            end = offset + span.text_end
            start_ms = max(0, span.start_ms - clip_start)
            end_ms = min(duration, span.end_ms - clip_start)
            if text_start <= start < end <= text_end and start_ms < end_ms:
                spans.append(
                    TranscriptTimedSpan(
                        text_start=start - text_start,
                        text_end=end - text_start,
                        start_ms=start_ms,
                        end_ms=end_ms,
                    )
                )
        offset += len(segment.text) + 1
    return read_timed_spans(spans, candidate.transcript, end_ms=duration)


def _candidate_key(start: float, end: float, transcript: str) -> str:
    payload = json.dumps(
        [round(start, 3), round(end, 3), transcript],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return f"clip-v3:{hashlib.sha256(payload.encode('utf-8')).hexdigest()[:24]}"


def _merged_score(previous: ClipCandidate, candidate: ClipCandidate) -> float:
    previous_reasons = set(previous.reasons)
    candidate_reasons = set(candidate.reasons)
    # The same user action can be represented by both a Study Basket snapshot
    # and a structured analytics event. Preserve repeated evidence, but do not
    # let two projections of one signal instantly turn a weak moment into a
    # strong candidate. Three bookmarks or five replay/lookup signals still
    # become eligible through diminishing accumulation.
    if previous_reasons.issubset(candidate_reasons) or candidate_reasons.issubset(
        previous_reasons
    ):
        return round(
            max(previous.score, candidate.score)
            + min(previous.score, candidate.score) * 0.25,
            3,
        )
    return round(previous.score + candidate.score, 3)


def _is_eligible_candidate(candidate: ClipCandidate) -> bool:
    return (
        candidate.is_manual
        or "unclear" in candidate.reasons
        or candidate.score >= 6.0
        or len(candidate.reasons) >= 2
    )


def _merge_nearby_candidates(
    previous: ClipCandidate,
    candidate: ClipCandidate,
    *,
    segments: list[TranscriptSegment],
) -> ClipCandidate | None:
    near = candidate.start_seconds - previous.end_seconds < 2.0
    combined_start = min(previous.start_seconds, candidate.start_seconds)
    combined_end = max(previous.end_seconds, candidate.end_seconds)
    if not near or combined_end - combined_start > MAX_CLIP_DURATION_SECONDS:
        return None

    transcript, before, after = _context_for_window(
        segments, combined_start, combined_end
    )
    if not transcript:
        transcript = previous.transcript
        if candidate.transcript != previous.transcript:
            transcript = f"{transcript} {candidate.transcript}".strip()
        before = previous.previous_context
        after = candidate.next_context
    reasons = tuple(sorted(set((*previous.reasons, *candidate.reasons))))
    return ClipCandidate(
        candidate_key=_candidate_key(combined_start, combined_end, transcript),
        start_seconds=round(combined_start, 3),
        end_seconds=round(combined_end, 3),
        transcript=transcript,
        previous_context=before,
        next_context=after,
        reasons=reasons,
        score=_merged_score(previous, candidate),
        is_manual=previous.is_manual or candidate.is_manual,
    )


def _without_duplicate_returns(
    segments: list[TranscriptSegment], evidence: Iterable[Mapping[str, Any]]
) -> Iterable[Mapping[str, Any]]:
    observations = list(evidence)
    repeated_at_by_segment: dict[int, list[datetime]] = {}
    for item in observations:
        observed_at = item.get("observed_at")
        if item.get("kind") != "repeated_replay" or not isinstance(
            observed_at, datetime
        ):
            continue
        segment = _segment_for_evidence(segments, item)
        if segment is not None:
            repeated_at_by_segment.setdefault(segment.index, []).append(observed_at)

    for item in observations:
        observed_at = item.get("observed_at")
        if (
            repeated_at_by_segment
            and item.get("kind") == "replay"
            and str(item.get("evidence_key", "")).startswith("action:")
            and isinstance(observed_at, datetime)
        ):
            segment = _segment_for_evidence(segments, item)
            if segment is not None and any(
                -_RETURN_WINDOW_SECONDS
                <= (observed_at - repeated_at).total_seconds()
                <= 1
                for repeated_at in repeated_at_by_segment.get(segment.index, [])
            ):
                continue
        yield item


def build_clip_candidates(
    *,
    transcript_segments: Iterable[Mapping[str, Any]] | None,
    evidence: Iterable[Mapping[str, Any]],
    episode_duration: float | None = None,
) -> list[ClipCandidate]:
    segments = normalize_transcript_segments(transcript_segments)
    if episode_duration is not None and episode_duration > 0:
        # Observed media duration is authoritative when a provider leaves a
        # stale transcript tail beyond the playable file.
        segments = [
            segment for segment in segments if segment.start_seconds < episode_duration
        ]
    if not segments:
        return []

    raw: list[ClipCandidate] = []
    for item in _without_duplicate_returns(segments, evidence):
        kind = str(item.get("kind") or "")
        if kind not in _WEIGHTS:
            continue
        window = _candidate_for_evidence(
            evidence=item,
            segments=segments,
            episode_duration=episode_duration,
        )
        if window is None:
            continue
        start, end = window.start_seconds, window.end_seconds
        transcript, previous, following = _context_for_window(segments, start, end)
        if window.transcript_override:
            transcript = window.transcript_override
        if (
            window.first_segment_position is not None
            and window.last_segment_position is not None
        ):
            first = window.first_segment_position
            last = window.last_segment_position
            previous = segments[first - 1].text if first > 0 else None
            following = segments[last + 1].text if last + 1 < len(segments) else None
        if not transcript:
            continue
        count = max(1, min(int(item.get("occurrence_count") or 1), 20))
        multiplier = 1.0 + min(count - 1, 4) * 0.2
        score = _WEIGHTS[kind] * multiplier
        raw.append(
            ClipCandidate(
                candidate_key=_candidate_key(start, end, transcript),
                start_seconds=start,
                end_seconds=end,
                transcript=transcript,
                previous_context=previous,
                next_context=following,
                reasons=(kind,),
                score=round(score, 3),
                is_manual=kind == "manual_clip",
            )
        )

    raw.sort(key=lambda item: (item.start_seconds, item.end_seconds))
    merged: list[ClipCandidate] = []
    for index, candidate in enumerate(raw):
        if not merged:
            merged.append(candidate)
            continue
        previous = merged[-1]
        combined = _merge_nearby_candidates(previous, candidate, segments=segments)
        if combined is None:
            merged.append(candidate)
            continue

        # Wider semantic windows can make a weak leading signal consume the
        # 30-second merge budget and strand an otherwise eligible pair just
        # after it. Keep the boundary in that one case so expanding context
        # never removes a useful candidate solely because of greedy ordering.
        next_candidate = raw[index + 1] if index + 1 < len(raw) else None
        candidate_with_next = (
            _merge_nearby_candidates(candidate, next_candidate, segments=segments)
            if next_candidate is not None
            else None
        )
        combined_with_next = (
            _merge_nearby_candidates(combined, next_candidate, segments=segments)
            if next_candidate is not None
            else None
        )
        if (
            not _is_eligible_candidate(combined)
            and candidate_with_next is not None
            and _is_eligible_candidate(candidate_with_next)
            and combined_with_next is None
        ):
            merged.append(candidate)
        else:
            merged[-1] = combined

    # A single weak passive event should not silently become study material.
    eligible = [
        replace(item, timed_spans=_clip_timed_spans(item, segments))
        for item in merged
        if _is_eligible_candidate(item)
    ]
    return sorted(
        eligible,
        key=lambda item: (-int(item.is_manual), -item.score, item.start_seconds),
    )


def selected_candidate_count(
    *, total_candidates: int, manual_count: int, coverage: int
) -> int:
    safe_total = max(0, int(total_candidates))
    safe_manual = min(safe_total, max(0, int(manual_count)))
    _, ratio = CLIP_COVERAGE_STEPS[max(0, min(int(coverage), 3))]
    proportional = (
        0 if safe_total == 0 else max(1, math.floor(safe_total * ratio + 0.5))
    )
    return min(safe_total, max(safe_manual, proportional))


def select_clip_candidates(
    candidates: list[ClipCandidate], *, coverage: int
) -> list[ClipCandidate]:
    if all(item.minimum_coverage is not None for item in candidates):
        return [
            item
            for item in candidates
            if item.is_manual or item.minimum_coverage <= coverage
        ]
    manual = [item for item in candidates if item.is_manual]
    automatic = [item for item in candidates if not item.is_manual]
    count = selected_candidate_count(
        total_candidates=len(candidates),
        manual_count=len(manual),
        coverage=coverage,
    )
    return [*manual, *automatic[: max(0, count - len(manual))]]


def assign_cumulative_coverage(candidates: list[ClipCandidate]) -> list[ClipCandidate]:
    """Freeze coverage on the full pool before subtracting saved Clip windows."""
    minimum_coverage: dict[str, int] = {}
    for coverage in range(len(CLIP_COVERAGE_STEPS)):
        for candidate in select_clip_candidates(candidates, coverage=coverage):
            minimum_coverage.setdefault(candidate.candidate_key, coverage)
    return [
        replace(candidate, minimum_coverage=minimum_coverage[candidate.candidate_key])
        for candidate in candidates
    ]


def candidate_from_dict(value: Mapping[str, Any]) -> ClipCandidate:
    return ClipCandidate(
        candidate_key=str(value["candidate_key"]),
        start_seconds=float(value["start_seconds"]),
        end_seconds=float(value["end_seconds"]),
        transcript=str(value.get("transcript") or ""),
        previous_context=(
            str(value["previous_context"]) if value.get("previous_context") else None
        ),
        next_context=(
            str(value["next_context"]) if value.get("next_context") else None
        ),
        reasons=tuple(str(item) for item in value.get("reasons") or []),
        score=float(value.get("score") or 0),
        is_manual=bool(value.get("is_manual")),
        timed_spans=read_timed_spans(
            value.get("timed_spans"),
            str(value.get("transcript") or ""),
            end_ms=round(
                (float(value["end_seconds"]) - float(value["start_seconds"])) * 1000
            ),
        ),
        minimum_coverage=(
            int(value["minimum_coverage"])
            if value.get("minimum_coverage") is not None
            else None
        ),
    )
