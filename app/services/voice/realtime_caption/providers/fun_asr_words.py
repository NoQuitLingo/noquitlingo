"""Project Fun-ASR native word times onto its final text without inventing timing."""

import math
import re
import unicodedata

from app.services.voice.shared.errors import ProviderProtocolError
from ..models import CaptionWord


def _letters(value: str) -> str:
    return "".join(
        char.casefold() for char in value if unicodedata.category(char)[0] in {"L", "N"}
    )


def project_final_words(sentence: dict) -> tuple[CaptionWord, ...]:
    text = sentence.get("text", "")
    raw_words = sentence.get("words")
    if (
        not isinstance(text, str)
        or not isinstance(raw_words, list)
        or len(raw_words) > 2_000
    ):
        raise ProviderProtocolError("Missing word timing")
    words = []
    previous_end = 0.0
    for raw in raw_words:
        if not isinstance(raw, dict) or not isinstance(raw.get("text"), str):
            raise ProviderProtocolError("Invalid timing token")
        if not _letters(raw["text"]):
            continue
        start, end = raw.get("begin_time"), raw.get("end_time")
        if (
            isinstance(start, bool)
            or isinstance(end, bool)
            or not isinstance(start, (int, float))
            or not isinstance(end, (int, float))
            or not math.isfinite(start)
            or not math.isfinite(end)
            or start < previous_end
            or end < start
        ):
            raise ProviderProtocolError("Invalid word timing")
        words.append(CaptionWord(raw["text"], start / 1000, end / 1000))
        previous_end = end

    folded, positions = [], []
    for index, char in enumerate(text):
        if unicodedata.category(char)[0] in {"L", "N"}:
            normalized = char.casefold()
            folded.extend(normalized)
            positions.extend([index] * len(normalized))
    canonical = "".join(folded)
    cursor, spans = 0, []
    for word in words:
        value = _letters(word.text)
        if not canonical.startswith(value, cursor):
            raise ProviderProtocolError("Timing and text disagree")
        end = cursor + len(value)
        spans.append((positions[cursor], positions[end - 1] + 1))
        cursor = end
    if not spans or cursor != len(canonical):
        raise ProviderProtocolError("Incomplete word timing")

    result = []
    group_start = text_start = 0
    for index, word in enumerate(words):
        text_end = len(text)
        if index + 1 < len(words):
            gap_start, gap_end = spans[index][1], spans[index + 1][0]
            whitespace = re.search(r"\s+", text[gap_start:gap_end])
            if whitespace is None:
                continue
            text_end = gap_start + whitespace.start()
        result.append(
            CaptionWord(
                text[text_start:text_end].strip(),
                words[group_start].start_time,
                word.end_time,
            )
        )
        group_start, text_start = index + 1, text_end
    return tuple(result)
