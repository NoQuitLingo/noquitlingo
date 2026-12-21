"""Language evidence for one recording and one selected timed-text track."""

from collections import Counter
from collections.abc import Sequence
from typing import Any

from app.language_core import normalize_tag
from app.language_core.material import material_language


def subtitle_sample_indices(count: int) -> range | list[int]:
    # A bounded sample spanning the entire track, including its endpoints.
    if count <= 64:
        return range(count)
    return [i * (count - 1) // 63 for i in range(64)]


def subtitle_language(
    revision: str | None,
    *,
    language: str | None,
    audio_language: str | None = None,
    samples: Sequence[str] = (),
) -> dict[str, Any]:
    audio = normalize_tag(audio_language)
    decision = material_language(
        revision,
        tags=[language],
        parent=audio,
        text=" ".join(dict.fromkeys(text[:512].strip() for text in samples)),
    )
    return {"audio_language": audio, **decision}


def podcast_language(episode, feed=None) -> dict[str, Any]:
    segments = episode.transcript_segments or []
    snippets = []
    weights: Counter[str] = Counter()
    for index in subtitle_sample_indices(len(segments)):
        segment = segments[index]
        if not isinstance(segment, dict):
            continue
        text = str(segment.get("text") or "")[:512].strip()
        if not text or text in snippets:
            continue
        snippets.append(text)
        language = segment.get("language")
        tag = normalize_tag(language) if isinstance(language, str) else "und"
        if tag != "und":
            weights[tag] += len(text)
    leaders = weights.most_common(2)
    recognition = (
        leaders[0][0]
        if leaders and (len(leaders) == 1 or leaders[0][1] > leaders[1][1])
        else None
    )
    audio = (
        getattr(episode, "language", None)
        or recognition
        or getattr(feed, "language", None)
    )
    return subtitle_language(
        getattr(episode, "transcript_revision", None),
        language=recognition,
        audio_language=audio,
        samples=snippets,
    )
