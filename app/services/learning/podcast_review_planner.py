from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import math
from typing import Any, Iterable, Mapping


ALGORITHM_VERSION = "podcast-clip-plan-v2-semantic"
MAX_CLIP_DURATION_SECONDS = 30.0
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
}


@dataclass(frozen=True, slots=True)
class TranscriptSegment:
    index: int
    start_seconds: float
    end_seconds: float
    text: str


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

    def to_dict(self) -> dict[str, Any]:
        return {
            "candidate_key": self.candidate_key,
            "start_seconds": self.start_seconds,
            "end_seconds": self.end_seconds,
            "transcript": self.transcript,
            "previous_context": self.previous_context,
            "next_context": self.next_context,
            "reasons": list(self.reasons),
            "score": self.score,
            "is_manual": self.is_manual,
        }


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
        text = str(raw.get("text") or "").strip()
        if end_seconds <= start_seconds or not text:
            continue
        try:
            index = int(raw.get("index", fallback_index))
        except (TypeError, ValueError):
            index = fallback_index
        normalized.append(TranscriptSegment(index, start_seconds, end_seconds, text))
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


def _semantic_segment_window(
    segment: TranscriptSegment,
    *,
    anchor_seconds: float | None,
    episode_duration: float | None,
) -> tuple[float, float, str | None]:
    """Keep a complete sentence when possible; split only overlong transcript units."""
    duration = segment.end_seconds - segment.start_seconds
    if duration <= MAX_CLIP_DURATION_SECONDS - 0.6:
        start, end = _bounded_window(
            start=segment.start_seconds - 0.25,
            end=segment.end_seconds + 0.35,
            episode_duration=episode_duration,
            max_duration=MAX_CLIP_DURATION_SECONDS,
        )
        return start, end, segment.text.strip()

    text = segment.text.strip()
    # Some providers return paragraph-sized transcript units. Map punctuation
    # clauses proportionally onto the unit's timeline so one giant unit never
    # creates an invalid Clip. This is deterministic and needs no second STT.
    boundaries = [0]
    for index, character in enumerate(text):
        if character in ".!?;。！？；" and index + 1 < len(text):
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
        if clause_end - clause_start <= MAX_CLIP_DURATION_SECONDS - 0.6:
            start, end = _bounded_window(
                start=clause_start - 0.25,
                end=clause_end + 0.35,
                episode_duration=episode_duration,
                max_duration=MAX_CLIP_DURATION_SECONDS,
            )
            return start, end, text[start_character:end_character].strip()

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
    return start, end, text[start_character:end_character].strip() or text


def _candidate_for_evidence(
    *,
    evidence: Mapping[str, Any],
    segments: list[TranscriptSegment],
    episode_duration: float | None,
) -> tuple[float, float, str | None] | None:
    position = _number(evidence.get("position_seconds"))
    explicit_start = _number(evidence.get("start_seconds"))
    explicit_end = _number(evidence.get("end_seconds"))
    segment = _segment_for_evidence(segments, evidence)
    if segment is not None:
        if (
            episode_duration is not None
            and episode_duration > 0
            and segment.start_seconds >= episode_duration
        ):
            return None
        return _semantic_segment_window(
            segment,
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
    return start, end, None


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


def _candidate_key(start: float, end: float, transcript: str) -> str:
    payload = json.dumps(
        [round(start, 3), round(end, 3), transcript],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return f"clip-v2:{hashlib.sha256(payload.encode('utf-8')).hexdigest()[:24]}"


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


def build_clip_candidates(
    *,
    transcript_segments: Iterable[Mapping[str, Any]] | None,
    evidence: Iterable[Mapping[str, Any]],
    episode_duration: float | None = None,
) -> list[ClipCandidate]:
    segments = normalize_transcript_segments(transcript_segments)
    if not segments:
        return []

    raw: list[ClipCandidate] = []
    for item in evidence:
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
        start, end, transcript_override = window
        transcript, previous, following = _context_for_window(segments, start, end)
        if transcript_override:
            transcript = transcript_override
            anchor_segment = _segment_for_evidence(segments, item)
            if anchor_segment is not None:
                anchor_index = segments.index(anchor_segment)
                previous = segments[anchor_index - 1].text if anchor_index > 0 else None
                following = (
                    segments[anchor_index + 1].text
                    if anchor_index + 1 < len(segments)
                    else None
                )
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
    for candidate in raw:
        if not merged:
            merged.append(candidate)
            continue
        previous = merged[-1]
        near = candidate.start_seconds - previous.end_seconds < 2.0
        combined_start = min(previous.start_seconds, candidate.start_seconds)
        combined_end = max(previous.end_seconds, candidate.end_seconds)
        if near and combined_end - combined_start <= MAX_CLIP_DURATION_SECONDS:
            transcript, before, after = _context_for_window(
                segments, combined_start, combined_end
            )
            reasons = tuple(sorted(set((*previous.reasons, *candidate.reasons))))
            merged[-1] = ClipCandidate(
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
        else:
            merged.append(candidate)

    # A single weak passive event should not silently become study material.
    eligible = [
        item
        for item in merged
        if item.is_manual
        or "unclear" in item.reasons
        or item.score >= 6.0
        or len(item.reasons) >= 2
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
    manual = [item for item in candidates if item.is_manual]
    automatic = [item for item in candidates if not item.is_manual]
    count = selected_candidate_count(
        total_candidates=len(candidates),
        manual_count=len(manual),
        coverage=coverage,
    )
    return [*manual, *automatic[: max(0, count - len(manual))]]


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
    )
