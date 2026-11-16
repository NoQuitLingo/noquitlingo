from app.services.core.source_id import (
    EPUB_UNIT_MODEL_VERSION,
    build_epub_source_id,
    derive_epub_artifact_key,
    get_source_type,
    parse_epub_source_id,
    parse_podcast_episode_source_id,
    parse_strict_source_id,
    parse_source_id,
)


def test_derive_epub_artifact_key_accepts_trustworthy_unit_ids():
    assert (
        derive_epub_artifact_key("epub:0123456789abcdef@u2:0")
        == "epub:0123456789abcdef"
    )
    assert (
        derive_epub_artifact_key("epub:0123456789abcdef@u4:12")
        == "epub:0123456789abcdef"
    )
    assert (
        derive_epub_artifact_key("epub:0123456789abcdef@u12:3")
        == "epub:0123456789abcdef"
    )
    assert (
        derive_epub_artifact_key("epub:0123456789abcdef:7") == "epub:0123456789abcdef"
    )


def test_derive_epub_artifact_key_rejects_ambiguous_or_malformed_ids():
    invalid_values = [
        "",
        "comic:0123456789abcdef:0",
        "epub:book.epub:0",
        "epub:0123456789ABCDEf:0",
        "epub:0123456789abcde:0",
        "epub:0123456789abcdef0:0",
        "epub:book.epub@u2:0",
        "epub:Chapter One@u3:0",
        "epub:7@u4:0",
        "epub:0123456789abcdef@u2@u4:0",
        "epub:0123456789abcdef@u1:0",
        "epub:0123456789abcdef@u01:0",
        "epub:0123456789abcdef@u:0",
        "epub:0123456789abcdef@u4:-1",
        "epub:0123456789abcdef@u4:01",
        "epub:0123456789abcdef@u4:0:extra",
    ]

    for value in invalid_values:
        assert derive_epub_artifact_key(value) is None


def test_parse_source_id_valid():
    parsed = parse_source_id("epub:book.epub:3")

    assert parsed is not None
    assert parsed.source_type == "epub"
    assert parsed.item_id == "book.epub"
    assert parsed.unit_index == 3


def test_parse_source_id_ignores_extra_parts_after_index():
    parsed = parse_source_id("epub:book.epub:3:extra")

    assert parsed is not None
    assert parsed.source_type == "epub"
    assert parsed.item_id == "book.epub"
    assert parsed.unit_index == 3


def test_parse_strict_source_id_accepts_exact_canonical_shape():
    parsed = parse_strict_source_id("comic:comic-item:0")

    assert parsed is not None
    assert parsed.source_type == "comic"
    assert parsed.item_id == "comic-item"
    assert parsed.unit_index == 0


def test_parse_strict_source_id_rejects_extra_or_malformed_parts():
    invalid_values = [
        "",
        "comic:comic-item",
        "comic:comic-item:0:extra",
        ":comic-item:0",
        "comic::0",
        "comic:comic-item:not-a-number",
    ]

    for value in invalid_values:
        assert parse_strict_source_id(value) is None


def test_parse_source_id_normalizes_epub_v2_item_marker():
    parsed = parse_source_id("epub:stable-book@u2:4")

    assert parsed is not None
    assert parsed.source_type == "epub"
    assert parsed.item_id == "stable-book"
    assert parsed.unit_index == 4
    assert parsed.unit_model_version == 2


def test_parse_source_id_normalizes_epub_v3_item_marker():
    parsed = parse_source_id("epub:stable-book@u3:7")

    assert parsed is not None
    assert parsed.source_type == "epub"
    assert parsed.item_id == "stable-book"
    assert parsed.unit_index == 7
    assert parsed.unit_model_version == 3


def test_build_epub_source_id_uses_v41_and_can_address_legacy_versions():
    assert EPUB_UNIT_MODEL_VERSION == 41
    assert build_epub_source_id("stable-book", 4) == "epub:stable-book@u41:4"
    assert (
        build_epub_source_id("stable-book", 4, unit_model_version=40)
        == "epub:stable-book@u40:4"
    )
    assert (
        build_epub_source_id("stable-book", 4, unit_model_version=39)
        == "epub:stable-book@u39:4"
    )
    assert (
        build_epub_source_id("stable-book", 4, unit_model_version=26)
        == "epub:stable-book@u26:4"
    )
    assert (
        build_epub_source_id("stable-book", 4, unit_model_version=2)
        == "epub:stable-book@u2:4"
    )
    assert (
        build_epub_source_id("stable-book", 4, unit_model_version=1)
        == "epub:stable-book:4"
    )


def test_parse_source_id_invalid_cases_return_none():
    invalid_values = [
        "",
        "epub:book.epub",
        ":book.epub:1",
        "epub::1",
        "epub:book.epub:not-a-number",
    ]

    for value in invalid_values:
        assert parse_source_id(value) is None


def test_parse_epub_source_id_only_accepts_epub_and_valid_shape():
    assert parse_epub_source_id("epub:book.epub:10") == ("book.epub", 10)
    assert parse_epub_source_id("podcast:feed-1:2") is None
    assert parse_epub_source_id("epub:book.epub") is None


def test_parse_epub_source_id_accepts_v2_logical_unit_item_ids():
    assert parse_epub_source_id("epub:stable-book@u2:4") == ("stable-book", 4)


def test_parse_podcast_episode_source_id_accepts_legacy_and_canonical_shapes():
    assert parse_podcast_episode_source_id("20599") == 20599
    assert parse_podcast_episode_source_id("podcast:20599") == 20599
    assert parse_podcast_episode_source_id("podcast:20599:79") == 20599


def test_parse_podcast_episode_source_id_rejects_other_sources():
    assert parse_podcast_episode_source_id("epub:20599:79") is None
    assert parse_podcast_episode_source_id("podcast:not-a-number:79") is None


def test_get_source_type_extracts_prefixed_source_type():
    assert get_source_type("epub:book.epub:10") == "epub"
    assert get_source_type("podcast:42") == "podcast"


def test_get_source_type_handles_blank_or_unprefixed_values():
    assert get_source_type("") is None
    assert get_source_type("   ") is None
    assert get_source_type(None) is None
    assert get_source_type("legacy-source") is None
    assert get_source_type(":missing") is None


def test_get_source_type_uses_default_for_invalid_values():
    assert get_source_type("legacy-source", default="unknown") == "unknown"
    assert get_source_type(None, default="unknown") == "unknown"
    assert get_source_type(":missing", default="unknown") == "unknown"
