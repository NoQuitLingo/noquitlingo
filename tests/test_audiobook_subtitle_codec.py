from pathlib import Path

import pytest

from app.models.content.content_schemas import ContentBlock
from app.services.content.audiobook.subtitle_codec import (
    parse_subtitle_text,
    time_to_seconds,
)
from app.services.content_providers.audiobook_provider import AudiobookProvider


# Full serialized blocks pin defaults as well as timing, text and sentences.
def _expected_block(start: float, end: float, text: str) -> dict:
    return {
        "type": "audio_segment",
        "block_id": None,
        "anchor_id": None,
        "source_fragment": None,
        "page_index": None,
        "image_width": None,
        "image_height": None,
        "text": text,
        "sentences": [text],
        "sentence_spans": [],
        "inline_spans": [],
        "semantic_role": None,
        "white_space": "normal",
        "first_line_indent_em": None,
        "text_align": None,
        "list_kind": None,
        "list_level": None,
        "list_index": None,
        "image_path": None,
        "alt": None,
        "caption": None,
        "level": None,
        "start_time": start,
        "end_time": end,
    }


CASES = [
    pytest.param(
        ".srt",
        "\ufeff8\n01:02:03,125 --> 01:02:04,875\n  Café <i>&amp;</i>  \n  Repeat.\nRepeat.  \n\n"
        "3\n00:00:05,000 --> 00:00:04,000\nsame\n\n"
        "3\n00:00:05,000 --> 00:00:05,000\nsame\n\n"
        "4\n00:00:06,000 --> 00:00:07,000\n \t\n\n"
        "5\n00:00:08,000 --> 00:00:09,000\n",
        [
            (3723.125, 3724.875, "Café <i>&amp;</i>     Repeat. Repeat."),
            (5, 4, "same"),
            (5, 5, "same"),
            (6, 7, ""),
            (8, 9, ""),
        ],
        id="srt",
    ),
    pytest.param(
        ".vtt",
        "WEBVTT\n\ncue-id\n01:02:03.125 --> 01:02:04.875\n  Café <i>&amp;</i>  \n  Repeat.\nRepeat.  \n\n"
        "00:00:05.000 --> 00:00:04.000\nsame\n\n"
        "00:00:05.000 --> 00:00:05.000\nsame\n\n"
        "00:00:06.000 --> 00:00:07.000\n \t\n\n"
        "00:00:08.000 --> 00:00:09.000\n",
        [
            (3723.125, 3724.875, "Café <i>&amp;</i>     Repeat. Repeat."),
            (5, 4, "same"),
            (5, 5, "same"),
            (6, 7, ""),
            (8, 9, ""),
        ],
        id="vtt",
    ),
    pytest.param(
        ".lrc",
        "\ufeff[ar:Ignored]\n[00:04.25]  Café <b>&amp;</b>  \n\n"
        "[00:06]   \n[00:02:50]same\n[00:02.50]same\n"
        "[0:03] [00:09.00]literal\n[00:08.]No fraction\n"
        "[00:09:]Colon\n[00:11]last\n",
        [
            (4.25, 6, "Café <b>&amp;</b>"),
            (2.5, 2.5, "same"),
            (2.5, 3, "same"),
            (3, 8, "[00:09.00]literal"),
            (8, 9, "No fraction"),
            (9, 11, "Colon"),
            (11, 16, "last"),
        ],
        id="lrc",
    ),
]


@pytest.mark.parametrize("extension,content,expected", CASES)
def test_text_codec_preserves_exact_blocks(extension, content, expected):
    blocks = parse_subtitle_text(content, extension=extension)

    assert all(isinstance(block, ContentBlock) for block in blocks)
    assert [block.model_dump(mode="json") for block in blocks] == [
        _expected_block(*segment) for segment in expected
    ]


@pytest.mark.parametrize("extension,content,expected", CASES)
@pytest.mark.parametrize("newline", ["\n", "\r\n", "\r"], ids=["lf", "crlf", "cr"])
@pytest.mark.parametrize("uppercase", [False, True], ids=["lower", "upper"])
def test_provider_path_parity_and_universal_newlines(
    tmp_path: Path, extension, content, expected, newline, uppercase
):
    suffix = extension.upper() if uppercase else extension
    path = tmp_path / f"subtitle{suffix}"
    path.write_bytes(content.replace("\n", newline).encode("utf-8"))
    assert path.read_text(encoding="utf-8") == content
    provider = AudiobookProvider()
    blocks = parse_subtitle_text(content, extension=suffix)

    assert provider._parse_subtitle(path) == blocks
    # Explicit private methods must not depend on the path suffix.
    other_path = path.with_suffix(".txt")
    path.rename(other_path)
    assert getattr(provider, f"_parse_{extension[1:]}")(other_path) == blocks
    assert [block.model_dump(mode="json") for block in blocks] == [
        _expected_block(*segment) for segment in expected
    ]


@pytest.mark.parametrize("extension", [".srt", ".vtt", ".lrc"])
@pytest.mark.parametrize("content", ["", "\n\n \t\n", "not a subtitle", "\ufeff"])
def test_empty_or_unrecognized_text(extension, content):
    assert parse_subtitle_text(content, extension=extension) == []


@pytest.mark.parametrize(
    "extension,content",
    [
        (".srt", "00:00:01,000 --> 00:00:02,000\nno index"),
        (".srt", "1\n00:01,000 --> 00:02,000\nshort timestamp"),
        (".srt", "1\n00:00:01.000 --> 00:00:02.000\nwrong separator"),
        (".srt", "1\n00:00:01,000-->00:00:02,000\nno spaces"),
        (".vtt", "00:01.000 --> 00:02.000\nshort timestamp"),
        (".vtt", "00:00:01.000 --> 00:00:02.000 align:start\nsettings"),
        (".vtt", "00:00:01.00 --> 00:00:02.00\nshort fraction"),
        (".lrc", "[00:01.5]short fraction\n[00:02.123]long fraction"),
        (".lrc", "[100:00]long minutes\nprefix[00:02]late timestamp"),
    ],
)
def test_malformed_formats_are_not_made_more_forgiving(extension, content):
    assert parse_subtitle_text(content, extension=extension) == []


@pytest.mark.parametrize(
    "extension,content,expected",
    [
        (".srt", "\ufeff\ufeff1\n00:00:01,000 --> 00:00:02,000\nx", [(1, 2, "x")]),
        (".srt", "1\n00:00:01,000 --> 00:00:02,000\n\ufeffx", [(1, 2, "\ufeffx")]),
        (".vtt", "WEBVTT\n00:00:01.000 --> 00:00:02.000\nx", []),
        (".vtt", "\ufeffWEBVTT\n00:00:01.000 --> 00:00:02.000\nx", [(1, 2, "x")]),
        (".vtt", "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nx", [(1, 2, "x")]),
        (".vtt", "\ufeffWEBVTT\n\n00:00:01.000 --> 00:00:02.000\nx", [(1, 2, "x")]),
        (".lrc", "\ufeff[00:01]x", [(1, 6, "x")]),
        (".lrc", "\ufeff\ufeff[00:01]x", []),
        (".lrc", "[00:01]x\n\ufeff[00:02]y", [(1, 6, "x")]),
        (".lrc", "[00:01]x\n[00:02]", [(1, 2, "x")]),
        (".lrc", "[00:01]\n[00:02]", []),
        (
            ".lrc",
            "[00:99.99]outside clock range",
            [(99.99, 104.99, "outside clock range")],
        ),
    ],
)
def test_format_specific_bom_header_and_empty_timestamp_behavior(
    tmp_path: Path, extension, content, expected
):
    path = tmp_path / f"subtitle{extension}"
    path.write_bytes(content.encode("utf-8"))
    blocks = parse_subtitle_text(content, extension=extension)

    assert [block.model_dump(mode="json") for block in blocks] == [
        _expected_block(*segment) for segment in expected
    ]
    assert AudiobookProvider()._parse_subtitle(path) == blocks


@pytest.mark.parametrize("extension", ["", ".txt", ".ass", "srt", ".srt "])
def test_unsupported_extension_returns_no_blocks(extension):
    assert (
        parse_subtitle_text("1\n00:00:01,000 --> 00:00:02,000\nx", extension=extension)
        == []
    )


def test_provider_missing_or_unsupported_subtitle_does_not_read(tmp_path: Path):
    provider = AudiobookProvider()
    assert provider._parse_subtitle(None) == []
    assert provider._parse_subtitle(tmp_path / "missing.txt") == []


@pytest.mark.parametrize("extension", [".srt", ".vtt", ".lrc"])
def test_provider_preserves_utf8_and_file_errors(tmp_path: Path, extension):
    path = tmp_path / f"subtitle{extension}"
    provider = AudiobookProvider()
    with pytest.raises(FileNotFoundError):
        provider._parse_subtitle(path)
    path.write_bytes(b"\xff")
    with pytest.raises(UnicodeDecodeError):
        provider._parse_subtitle(path)


@pytest.mark.parametrize(
    "value,expected",
    [
        ("01:02:03,125", 3723.125),
        ("02:03.125", 123.125),
        ("2:3,5", 123.5),
        ("00:99:99,999", 6039.999),
        ("-1:02", -58),
        ("", 0),
        ("12.5", 0),
        ("1:2:3:4", 0),
    ],
)
def test_time_conversion_and_private_compatibility(value, expected):
    assert time_to_seconds(value) == expected
    assert AudiobookProvider()._time_to_seconds(value) == expected


@pytest.mark.parametrize("value", ["x:01", "00:x:01", "00:00:bad", "00:"])
def test_malformed_numeric_time_still_raises(value):
    with pytest.raises(ValueError):
        time_to_seconds(value)
    with pytest.raises(ValueError):
        AudiobookProvider()._time_to_seconds(value)
