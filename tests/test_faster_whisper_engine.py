from types import SimpleNamespace

from app.services.transcription.faster_whisper_engine import FasterWhisperEngine


def _word(start: float, end: float, text: str):
    return SimpleNamespace(start=start, end=end, word=text, probability=0.99)


def _segment(start: float, end: float, text: str, words: list[object]):
    return SimpleNamespace(
        start=start,
        end=end,
        text=text,
        avg_logprob=-0.1,
        words=words,
    )


def test_faster_whisper_regroups_word_timestamps_into_sentence_segments():
    raw_segments = [
        _segment(
            25.46,
            29.98,
            "First up, I started thinking about obsession and why no one",
            [
                _word(25.46, 25.70, "First"),
                _word(25.70, 25.88, "up,"),
                _word(26.88, 26.96, "I"),
                _word(26.96, 27.22, "started"),
                _word(27.22, 27.50, "thinking"),
                _word(27.50, 27.84, "about"),
                _word(27.84, 28.38, "obsession"),
                _word(28.38, 28.84, "and"),
                _word(28.84, 29.26, "why"),
                _word(29.26, 29.76, "no"),
                _word(29.76, 29.98, "one"),
            ],
        ),
        _segment(
            29.98,
            35.04,
            "understands obsession. I think literally no one understands why obsession is the way it is.",
            [
                _word(29.98, 30.50, "understands"),
                _word(30.50, 30.94, "obsession."),
                _word(31.60, 31.60, "I"),
                _word(31.60, 31.92, "think"),
                _word(31.92, 32.70, "literally"),
                _word(32.70, 33.06, "no"),
                _word(33.06, 33.20, "one"),
                _word(33.20, 33.68, "understands"),
                _word(33.68, 33.96, "why"),
                _word(33.96, 34.30, "obsession"),
                _word(34.30, 34.50, "is"),
                _word(34.50, 34.62, "the"),
                _word(34.62, 34.72, "way"),
                _word(34.72, 34.84, "it"),
                _word(34.84, 35.04, "is."),
            ],
        ),
    ]

    segments = FasterWhisperEngine._parse_raw_segments(raw_segments, language="en")

    assert [segment.text for segment in segments] == [
        "First up, I started thinking about obsession and why no one understands obsession.",
        "I think literally no one understands why obsession is the way it is.",
    ]
    assert segments[0].start_time == 25.46
    assert segments[0].end_time == 30.94
