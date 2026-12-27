from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from app.api.routers.learning import reading_review as reading_review_router
from app.api.routers.learning import review as review_router
from app.core.datetime_utils import utc_now
from app.models.orm import (
    ContentNote,
    ContentProgress,
    ContentProgressCursor,
    LibraryEntry,
    ReadingReviewEvidence,
    ReadingReviewItem,
    ReadingReviewSession,
    ReadingReviewSessionSignal,
    ContentSource,
    DesktopLocalMutation,
    SentenceReviewItem,
    SourceItem,
    SourceItemUnit,
)
from app.services import desktop_local_mutation_service
from app.services.content.reading.epub_unit_migration import (
    EpubReviewReferenceMigrationError,
    build_epub_unit_alias_payload,
    build_epub_unit_identity_signatures,
    merge_epub_unit_alias_payload,
    migrate_epub_unit_references_or_raise,
    resolve_epub_unit_alias,
)
from app.services.content_providers.epub.document_parser import parse_epub_document
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION
from app.services.learning.reading_review_service import build_reading_evidence_key
from tests.review_test_factory import reading_review_item, sentence_review_item


def _unit(
    source_id: str,
    unit_index: int,
    *,
    document_path: str,
    start: int,
    end: int,
    title: str = "Chapter",
) -> dict:
    return {
        "source_id": source_id,
        "source_type": "epub",
        "unit_index": unit_index,
        "title": title,
        "progress_unit": "sentence",
        "progress_total": end - start,
        "detail_json": {
            "document_path": document_path,
            "href": document_path,
            "physical_sentence_start": start,
            "physical_sentence_end": end,
        },
    }


def _alias_entry(
    target: str, *, old_start: int, old_end: int, new_start: int, new_total: int
):
    return {
        "progress_unit": "sentence",
        "old_total": old_end,
        "default_source_id": target,
        "segments": [
            {
                "old_start": old_start,
                "old_end": old_end,
                "source_id": target,
                "new_start": new_start,
                "new_total": new_total,
            }
        ],
    }


def test_alias_resolution_translates_anchor_through_every_retained_hop():
    payload = {
        "schema_version": 1,
        "aliases": {
            "epub:book@u2:0": _alias_entry(
                "epub:book@u3:1",
                old_start=10,
                old_end=60,
                new_start=20,
                new_total=100,
            ),
            "epub:book@u3:1": _alias_entry(
                "epub:book@u4:2",
                old_start=20,
                old_end=80,
                new_start=5,
                new_total=50,
            ),
        },
    }

    resolved = resolve_epub_unit_alias(payload, "epub:book@u2:0", 30)

    assert resolved is not None
    assert resolved.source_id == "epub:book@u4:2"
    assert resolved.anchor_index == 25
    assert resolved.total == 50


def test_retained_alias_chain_resolves_across_split_then_merge():
    v2_units = [
        _unit("epub:book@u2:0", 0, document_path="Text/a.xhtml", start=0, end=100)
    ]
    v3_units = [
        _unit("epub:book@u3:0", 0, document_path="Text/a.xhtml", start=0, end=40),
        _unit("epub:book@u3:1", 1, document_path="Text/a.xhtml", start=40, end=100),
    ]
    v4_units = [
        _unit("epub:book@u4:0", 0, document_path="Text/a.xhtml", start=0, end=100)
    ]
    v2_to_v3 = build_epub_unit_alias_payload(v2_units, v3_units)
    v3_to_v4 = build_epub_unit_alias_payload(v3_units, v4_units)
    retained_aliases = merge_epub_unit_alias_payload(v2_to_v3, v3_to_v4)

    resolved = resolve_epub_unit_alias(retained_aliases, "epub:book@u2:0", 70)

    assert resolved is not None
    assert resolved.source_id == "epub:book@u4:0"
    assert resolved.anchor_index == 70


def test_legacy_image_page_identity_uses_stable_locator_mapping():
    old = {
        "source_id": "epub:book@u7:0",
        "source_type": "epub",
        "unit_index": 0,
        "title": "Page 1",
        "progress_unit": "page",
        "progress_total": 1,
        "detail_json": {
            "document_path": "Text/page-1.xhtml",
            "href": "Text/page-1.xhtml",
        },
    }
    current = {
        **old,
        "source_id": f"epub:book@u{EPUB_UNIT_MODEL_VERSION}:0",
    }

    payload = build_epub_unit_alias_payload([old], [current])

    alias = payload["aliases"][old["source_id"]]
    assert payload["target_unit_model_version"] == EPUB_UNIT_MODEL_VERSION
    assert alias["default_source_id"] == current["source_id"]
    assert alias["segments"] == [
        {
            "old_start": 0,
            "old_end": 1,
            "source_id": current["source_id"],
            "new_start": 0,
            "new_total": 1,
            "reason": "stable_locator",
            "document_path": "Text/page-1.xhtml",
            "href": "Text/page-1.xhtml",
        }
    ]


def test_v6_to_v7_cjk_sentence_change_is_explicitly_approximate():
    old = _unit(
        "epub:book@u6:0",
        0,
        document_path="Text/chapter.xhtml",
        start=0,
        end=1,
    )
    current = _unit(
        "epub:book@u7:0",
        0,
        document_path="Text/chapter.xhtml",
        start=0,
        end=3,
    )

    payload = build_epub_unit_alias_payload([old], [current])

    alias = payload["aliases"][old["source_id"]]
    assert alias["default_source_id"] == current["source_id"]
    assert alias["segments"][0]["reason"] == "approximate_sentence_position"
    assert alias["segments"][0]["mapping_mode"] == "proportional"
    assert payload["stats"]["approximate_sentence_anchors"] == 1


def test_v7_to_v8_css_hidden_sentence_migration_keeps_exact_visible_anchors():
    document = parse_epub_document(
        (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<html xmlns="http://www.w3.org/1999/xhtml"><head><style>'
            ".hidden { display: none; }"
            "</style></head><body>"
            "<p>First retained sentence.</p>"
            '<p class="hidden">Removed hidden sentence.</p>'
            "<p>Last retained sentence.</p>"
            "</body></html>"
        ).encode(),
        document_path="Text/a.xhtml",
        spine_index=0,
    )
    old = _unit(
        "epub:book@u7:0",
        0,
        document_path="Text/a.xhtml",
        start=0,
        end=3,
    )
    current = _unit(
        "epub:book@u8:0",
        0,
        document_path="Text/a.xhtml",
        start=0,
        end=2,
    )
    # Keep this historical v7 -> v8 policy fixture independent of the current
    # parser, whose previous stream is now v8 rather than v7.
    current["detail_json"]["previous_unit_model_version"] = 7
    current["detail_json"]["previous_sentence_anchor_pairs"] = [[0, 0], [2, 1]]

    payload = build_epub_unit_alias_payload([old], [current])
    first = resolve_epub_unit_alias(payload, old["source_id"], 0, strict_anchor=True)
    removed = resolve_epub_unit_alias(payload, old["source_id"], 1, strict_anchor=True)
    last = resolve_epub_unit_alias(payload, old["source_id"], 2, strict_anchor=True)

    assert document.previous_unit_model_version == 8
    assert document.previous_sentence_count == 2
    assert document.previous_sentence_anchor_pairs == ((0, 0), (1, 1))
    assert document.text == "First retained sentence. Last retained sentence."
    assert first is not None and first.anchor_index == 0
    assert removed is not None and removed.anchor_index in {0, 1}
    assert last is not None and last.anchor_index == 1
    assert payload["stats"]["mapped_sentence_anchors"] == 3
    assert payload["stats"]["approximate_sentence_anchors"] == 1


def test_alias_resolution_rejects_cycles_and_excessive_depth():
    cycle_payload = {
        "schema_version": 1,
        "aliases": {
            "epub:book@u2:0": _alias_entry(
                "epub:book@u3:0",
                old_start=0,
                old_end=1,
                new_start=0,
                new_total=1,
            ),
            "epub:book@u3:0": _alias_entry(
                "epub:book@u2:0",
                old_start=0,
                old_end=1,
                new_start=0,
                new_total=1,
            ),
        },
    }
    max_hops = max(8, EPUB_UNIT_MODEL_VERSION)
    deep_aliases = {}
    for version in range(2, max_hops + 3):
        deep_aliases[f"epub:book@u{version}:0"] = _alias_entry(
            f"epub:book@u{version + 1}:0",
            old_start=0,
            old_end=1,
            new_start=0,
            new_total=1,
        )
    deep_payload = {"schema_version": 1, "aliases": deep_aliases}
    max_depth_aliases = {
        source_id: alias
        for source_id, alias in deep_aliases.items()
        if source_id != f"epub:book@u{max_hops + 2}:0"
    }
    max_depth_unmapped_payload = {
        "schema_version": 1,
        "aliases": max_depth_aliases,
        "unmapped_source_ids": [f"epub:book@u{max_hops + 2}:0"],
    }
    broken_payload = {
        "schema_version": 1,
        "aliases": {
            "epub:book@u2:0": _alias_entry(
                "epub:book@u3:0",
                old_start=0,
                old_end=1,
                new_start=0,
                new_total=1,
            ),
            "epub:book@u3:0": None,
        },
    }
    unmapped_target_payload = {
        "schema_version": 1,
        "aliases": {
            "epub:book@u2:0": _alias_entry(
                "epub:book@u3:0",
                old_start=0,
                old_end=1,
                new_start=0,
                new_total=1,
            ),
        },
        "unmapped_source_ids": ["epub:book@u3:0"],
    }

    assert resolve_epub_unit_alias(cycle_payload, "epub:book@u2:0", 0) is None
    assert resolve_epub_unit_alias(deep_payload, "epub:book@u2:0", 0) is None
    assert (
        resolve_epub_unit_alias(max_depth_unmapped_payload, "epub:book@u2:0", 0) is None
    )
    assert resolve_epub_unit_alias(broken_payload, "epub:book@u2:0", 0) is None
    assert resolve_epub_unit_alias(unmapped_target_payload, "epub:book@u2:0", 0) is None


def test_aliases_map_split_and_reordered_units_by_physical_sentence():
    old = [_unit("epub:book@u2:4", 4, document_path="Text/a.xhtml", start=0, end=100)]
    new = [
        _unit("epub:book@u3:9", 9, document_path="Text/a.xhtml", start=40, end=100),
        _unit("epub:book@u3:8", 8, document_path="Text/a.xhtml", start=0, end=40),
    ]

    payload = build_epub_unit_alias_payload(old, new)

    first = resolve_epub_unit_alias(payload, "epub:book@u2:4", 12)
    second = resolve_epub_unit_alias(payload, "epub:book@u2:4", 70)
    default = resolve_epub_unit_alias(payload, "epub:book@u2:4")
    assert first is not None
    assert first.source_id == "epub:book@u3:8"
    assert first.anchor_index == 12
    assert first.physical_sentence_index == 12
    assert second is not None
    assert second.source_id == "epub:book@u3:9"
    assert second.anchor_index == 30
    assert second.physical_sentence_index == 70
    assert default is not None
    assert default.source_id == "epub:book@u3:9"
    assert default.anchor_index == 0
    assert payload["stats"] == {
        "old_units": 1,
        "mapped_units": 1,
        "unmapped_units": 0,
        "mapped_sentence_anchors": 100,
        "total_sentence_anchors": 100,
    }


def test_aliases_never_fall_back_to_same_ordinal_for_different_content():
    old = [
        _unit(
            "epub:book@u2:0",
            0,
            document_path="Text/a.xhtml",
            start=0,
            end=20,
            title="A",
        )
    ]
    new = [
        _unit(
            "epub:book@u3:0",
            0,
            document_path="Text/b.xhtml",
            start=0,
            end=20,
            title="B",
        )
    ]

    payload = build_epub_unit_alias_payload(old, new)

    assert resolve_epub_unit_alias(payload, "epub:book@u2:0", 5) is None
    assert payload["unmapped_source_ids"] == ["epub:book@u2:0"]


def test_aliases_map_each_old_spine_document_into_a_merged_unit():
    old = [
        _unit("epub:book@u3:4", 4, document_path="Text/part_000.xhtml", start=0, end=3),
        _unit("epub:book@u3:5", 5, document_path="Text/part_001.xhtml", start=0, end=4),
    ]
    merged = _unit(
        "epub:book@u4:2",
        2,
        document_path="Text/part_000.xhtml",
        start=0,
        end=7,
    )
    merged["detail_json"]["document_spans"] = [
        {
            "document_path": "Text/part_000.xhtml",
            "physical_start": 0,
            "physical_end": 3,
            "logical_start": 0,
            "logical_end": 3,
        },
        {
            "document_path": "Text/part_001.xhtml",
            "physical_start": 0,
            "physical_end": 4,
            "logical_start": 3,
            "logical_end": 7,
        },
    ]

    payload = build_epub_unit_alias_payload(old, [merged])

    first = resolve_epub_unit_alias(payload, "epub:book@u3:4", 2)
    second = resolve_epub_unit_alias(payload, "epub:book@u3:5", 2)
    assert first is not None
    assert first.source_id == "epub:book@u4:2"
    assert first.anchor_index == 2
    assert second is not None
    assert second.source_id == "epub:book@u4:2"
    assert second.anchor_index == 5
    assert second.physical_sentence_index == 2
    assert second.locator_context["document_path"] == "Text/part_001.xhtml"


def _economics_v4_v5_units(*, include_previous_map: bool = False) -> tuple[dict, dict]:
    old = _unit(
        "epub:book@u4:1",
        1,
        document_path="text/part0004_split_000.html",
        start=0,
        end=73,
        title="What is Economics?",
    )
    old["detail_json"]["document_spans"] = [
        {
            "document_path": f"text/part0004_split_{index:03d}.html",
            "physical_start": 0,
            "physical_end": count,
            "logical_start": logical_start,
            "logical_end": logical_start + count,
        }
        for index, (logical_start, count) in enumerate(
            [(0, 6), (6, 15), (21, 8), (29, 7), (36, 37)]
        )
    ]
    new = _unit(
        "epub:book@u5:1",
        1,
        document_path="text/part0004_split_000.html",
        start=0,
        end=74,
        title="What is Economics?",
    )
    new["detail_json"]["document_spans"] = [
        {
            "document_path": f"text/part0004_split_{index:03d}.html",
            "physical_start": 0,
            "physical_end": count,
            "logical_start": logical_start,
            "logical_end": logical_start + count,
        }
        for index, (logical_start, count) in enumerate(
            [(0, 6), (6, 15), (21, 8), (29, 8), (37, 37)]
        )
    ]
    if include_previous_map:
        changed_span = new["detail_json"]["document_spans"][3]
        changed_span["previous_unit_model_version"] = 4
        changed_span["previous_sentence_anchor_map"] = [0, 1, 2, 4, 5, 6, 7]
    return old, new


def test_aliases_approximately_fill_changed_document_gaps():
    old, new = _economics_v4_v5_units()

    payload = build_epub_unit_alias_payload([old], [new])

    before_change = resolve_epub_unit_alias(
        payload, old["source_id"], 28, strict_anchor=True
    )
    changed_document = resolve_epub_unit_alias(
        payload, old["source_id"], 31, strict_anchor=True
    )
    after_change = resolve_epub_unit_alias(
        payload, old["source_id"], 37, strict_anchor=True
    )
    final_anchor = resolve_epub_unit_alias(
        payload, old["source_id"], 72, strict_anchor=True
    )

    assert before_change is not None
    assert before_change.anchor_index == 28
    assert changed_document is not None
    assert changed_document.anchor_index == 31
    assert after_change is not None
    assert after_change.anchor_index == 38
    assert after_change.physical_sentence_index == 1
    assert final_anchor is not None
    assert final_anchor.anchor_index == 73
    assert payload["stats"]["mapped_sentence_anchors"] == 73
    assert payload["stats"]["total_sentence_anchors"] == 73
    assert payload["stats"]["approximate_sentence_anchors"] == 7


def test_aliases_use_explicit_previous_model_map_for_changed_document():
    old, new = _economics_v4_v5_units(include_previous_map=True)

    payload = build_epub_unit_alias_payload([old], [new])
    shifted = resolve_epub_unit_alias(payload, old["source_id"], 32, strict_anchor=True)

    assert shifted is not None
    assert shifted.anchor_index == 33
    assert shifted.physical_sentence_index == 4
    assert payload["stats"]["mapped_sentence_anchors"] == 73


def test_compacted_wrappers_keep_parser_v7_evidence_usable_for_aliases():
    document = parse_epub_document(
        (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>'
            "<span>First sentence.</span> "
            '<span data-wr-id="second">Second sentence.</span>'
            "</p></body></html>"
        ).encode(),
        document_path="Text/a.xhtml",
        spine_index=0,
    )
    old = _unit(
        "epub:book@u7:0",
        0,
        document_path="Text/a.xhtml",
        start=0,
        end=2,
    )
    current = _unit(
        "epub:book@u8:0",
        0,
        document_path="Text/a.xhtml",
        start=0,
        end=2,
    )
    current["detail_json"]["previous_unit_model_version"] = 7
    current["detail_json"]["previous_sentence_anchor_pairs"] = [
        list(pair) for pair in document.previous_sentence_anchor_pairs
    ]

    payload = build_epub_unit_alias_payload([old], [current])
    resolved = resolve_epub_unit_alias(
        payload,
        old["source_id"],
        1,
        strict_anchor=True,
    )

    assert document.previous_sentence_count == 2
    assert document.previous_sentence_anchor_pairs == ((0, 0), (1, 1))
    assert resolved is not None
    assert resolved.source_id == current["source_id"]
    assert resolved.anchor_index == 1


def test_aliases_use_exact_v5_to_v6_pairs_across_changed_split_units():
    old = _unit(
        "epub:book@u5:0",
        0,
        document_path="Text/a.xhtml",
        start=0,
        end=4,
    )
    old["detail_json"]["document_spans"] = [
        {
            "document_path": "Text/a.xhtml",
            "physical_start": 0,
            "physical_end": 4,
            "logical_start": 0,
            "logical_end": 4,
        }
    ]
    new_first = _unit(
        "epub:book@u6:0",
        0,
        document_path="Text/a.xhtml",
        start=0,
        end=3,
    )
    new_second = _unit(
        "epub:book@u6:1",
        1,
        document_path="Text/a.xhtml",
        start=3,
        end=5,
    )
    previous_pairs = [[0, 0], [1, 2], [2, 3], [3, 4]]
    for target, physical_start, physical_end in (
        (new_first, 0, 3),
        (new_second, 3, 5),
    ):
        target["detail_json"]["document_spans"] = [
            {
                "document_path": "Text/a.xhtml",
                "physical_start": physical_start,
                "physical_end": physical_end,
                "logical_start": 0,
                "logical_end": physical_end - physical_start,
                "previous_unit_model_version": 5,
                "previous_sentence_anchor_pairs": previous_pairs,
            }
        ]

    payload = build_epub_unit_alias_payload([old], [new_first, new_second])

    first = resolve_epub_unit_alias(payload, old["source_id"], 1, strict_anchor=True)
    second = resolve_epub_unit_alias(payload, old["source_id"], 2, strict_anchor=True)
    assert first is not None
    assert first.source_id == new_first["source_id"]
    assert first.anchor_index == 2
    assert second is not None
    assert second.source_id == new_second["source_id"]
    assert second.anchor_index == 0
    assert payload["stats"]["mapped_sentence_anchors"] == 4


def test_aliases_approximately_map_changed_v5_sentence_positions():
    old = _unit(
        "epub:book@u5:0",
        0,
        document_path="Text/a.xhtml",
        start=0,
        end=54,
    )
    new = _unit(
        "epub:book@u6:0",
        0,
        document_path="Text/a.xhtml",
        start=0,
        end=53,
    )
    new["detail_json"]["previous_unit_model_version"] = 5
    new["detail_json"]["previous_sentence_anchor_pairs"] = []

    payload = build_epub_unit_alias_payload([old], [new])

    first = resolve_epub_unit_alias(payload, old["source_id"], 0, strict_anchor=True)
    middle = resolve_epub_unit_alias(payload, old["source_id"], 27, strict_anchor=True)
    completed = resolve_epub_unit_alias(
        payload, old["source_id"], 53, strict_anchor=True
    )

    assert first is not None
    assert first.source_id == new["source_id"]
    assert first.anchor_index == 0
    assert middle is not None
    assert middle.anchor_index == 26
    assert completed is not None
    assert completed.anchor_index == 52
    assert payload["stats"]["approximate_sentence_anchors"] == 54
    assert payload["aliases"][old["source_id"]]["segments"] == [
        {
            "old_start": 0,
            "old_end": 54,
            "source_id": new["source_id"],
            "new_start": 0,
            "new_total": 53,
            "reason": "approximate_sentence_position",
            "mapping_mode": "proportional",
            "mapping_old_start": 0,
            "mapping_old_end": 54,
            "document_path": "Text/a.xhtml",
            "href": "Text/a.xhtml",
            "physical_sentence_start": 0,
        }
    ]


def test_aliases_keep_exact_pairs_and_approximately_fill_their_gaps():
    old = _unit(
        "epub:book@u5:0",
        0,
        document_path="Text/a.xhtml",
        start=0,
        end=5,
    )
    new = _unit(
        "epub:book@u6:0",
        0,
        document_path="Text/a.xhtml",
        start=0,
        end=6,
    )
    new["detail_json"]["previous_unit_model_version"] = 5
    new["detail_json"]["previous_sentence_anchor_pairs"] = [[0, 0], [4, 5]]

    payload = build_epub_unit_alias_payload([old], [new])

    exact_first = resolve_epub_unit_alias(
        payload, old["source_id"], 0, strict_anchor=True
    )
    approximate_middle = resolve_epub_unit_alias(
        payload, old["source_id"], 2, strict_anchor=True
    )
    exact_last = resolve_epub_unit_alias(
        payload, old["source_id"], 4, strict_anchor=True
    )

    assert exact_first is not None
    assert exact_first.anchor_index == 0
    assert approximate_middle is not None
    assert approximate_middle.anchor_index == 3
    assert exact_last is not None
    assert exact_last.anchor_index == 5
    assert payload["stats"]["mapped_sentence_anchors"] == 5
    assert payload["stats"]["approximate_sentence_anchors"] == 3


def test_aliases_fail_closed_for_ambiguous_previous_sentence_pairs():
    old = _unit(
        "epub:book@u5:0",
        0,
        document_path="Text/a.xhtml",
        start=0,
        end=3,
    )
    new = _unit(
        "epub:book@u6:0",
        0,
        document_path="Text/a.xhtml",
        start=0,
        end=4,
    )
    new["detail_json"]["previous_unit_model_version"] = 5
    new["detail_json"]["previous_sentence_anchor_pairs"] = [
        [0, 0],
        [1, 2],
        [2, 1],
    ]

    payload = build_epub_unit_alias_payload([old], [new])

    assert resolve_epub_unit_alias(payload, old["source_id"], 1) is None
    assert payload["stats"]["mapped_sentence_anchors"] == 0


def test_identity_signatures_include_sentence_anchor_digests():
    old = _unit("epub:book@u5:0", 0, document_path="Text/a.xhtml", start=0, end=3)
    new = _unit("epub:book@u5:0", 0, document_path="Text/a.xhtml", start=0, end=3)
    old["detail_json"]["sentence_anchor_digest"] = "old"
    new["detail_json"]["sentence_anchor_digest"] = "new"

    assert build_epub_unit_identity_signatures(
        [old]
    ) != build_epub_unit_identity_signatures([new])


@pytest.mark.asyncio
async def test_merged_v4_to_v5_migration_preserves_safe_references_and_gaps(
    db_session,
):
    old, new = _economics_v4_v5_units(include_previous_map=True)
    aliases = build_epub_unit_alias_payload([old], [new])
    now = utc_now()
    db_session.add_all(
        [
            ContentProgress(
                user_id="safe",
                source_type="epub",
                source_id=old["source_id"],
                anchor_kind="sentence",
                anchor_index=71,
                word_counted_anchor_index=71,
                word_counted_total=500,
                is_completed=False,
            ),
            ContentProgress(
                user_id="changed",
                source_type="epub",
                source_id=old["source_id"],
                anchor_kind="sentence",
                anchor_index=32,
                word_counted_total=0,
                is_completed=False,
            ),
            ContentProgressCursor(
                user_id="safe",
                source_type="epub",
                content_id=old["source_id"],
                track_index=0,
                position_seconds=73,
                duration_seconds=73,
                is_finished=False,
                locator={"kind": "sentence", "sentence_index": 72},
            ),
            ContentProgressCursor(
                user_id="changed",
                source_type="epub",
                content_id=old["source_id"],
                track_index=0,
                position_seconds=33,
                duration_seconds=73,
                is_finished=False,
                locator={"kind": "sentence", "sentence_index": 32},
            ),
            sentence_review_item(
                user_id="safe",
                source_id=old["source_id"],
                sentence_index=37,
                sentence_text="Without scarcity there would be no need.",
                due_at=now,
            ),
            sentence_review_item(
                user_id="safe",
                source_id=old["source_id"],
                sentence_index=42,
                sentence_text="Resources are factors of production.",
                due_at=now,
            ),
            reading_review_item(
                user_id="safe",
                unit_source_id=old["source_id"],
                title="What is Economics?",
                due_at=now,
                metadata_json={},
            ),
        ]
    )
    await db_session.flush()

    stats = await migrate_epub_unit_references_or_raise(db_session, aliases)
    await db_session.flush()

    progress_rows = {
        row.user_id: row
        for row in (await db_session.scalars(select(ContentProgress))).all()
    }
    cursor_rows = {
        row.user_id: row
        for row in (await db_session.scalars(select(ContentProgressCursor))).all()
    }
    reviews = list(
        (
            await db_session.scalars(
                select(SentenceReviewItem).order_by(SentenceReviewItem.id)
            )
        ).all()
    )
    reading_review = await db_session.scalar(select(ReadingReviewItem))

    assert progress_rows["safe"].source_id == new["source_id"]
    assert progress_rows["safe"].anchor_index == 72
    assert progress_rows["safe"].word_counted_anchor_index == 72
    assert progress_rows["changed"].source_id == new["source_id"]
    assert progress_rows["changed"].anchor_index == 33
    assert cursor_rows["safe"].content_id == new["source_id"]
    assert cursor_rows["safe"].locator["sentence_index"] == 73
    assert cursor_rows["changed"].content_id == new["source_id"]
    assert cursor_rows["changed"].locator["sentence_index"] == 33
    assert [review.source_id for review in reviews] == [new["source_id"]] * 2
    assert [review.sentence_index for review in reviews] == [38, 43]
    assert reading_review is not None
    assert reading_review.unit_source_id == new["source_id"]
    assert stats.migrated_progress == 2
    assert stats.unmapped_progress == 0
    assert stats.migrated_cursors == 2
    assert stats.unmapped_cursors == 0
    assert stats.migrated_review_items == 2


@pytest.mark.asyncio
async def test_epub_reindex_keeps_sentence_and_reading_reviews_visible(
    db_session, caplog
):
    caplog.set_level("INFO", logger="app.services.content.reading.epub_unit_migration")
    old = [_unit("epub:book@u2:4", 4, document_path="Text/a.xhtml", start=0, end=100)]
    new = [
        _unit("epub:book@u4:8", 8, document_path="Text/a.xhtml", start=0, end=40),
        _unit("epub:book@u4:9", 9, document_path="Text/a.xhtml", start=40, end=100),
    ]
    aliases = build_epub_unit_alias_payload(old, new)
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Test Book",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    source_item = SourceItem(
        source_db_id=source.id,
        item_id="book",
        title="Test Book",
        item_type="book",
        status="active",
        active_epub_artifact_key="a" * 64,
        detail_json={},
    )
    db_session.add(source_item)
    await db_session.flush()
    db_session.add(
        LibraryEntry(user_id="u1", source_item_id=source_item.id, status="active")
    )
    db_session.add_all(
        [
            SourceItemUnit(
                source_item_id=source_item.id,
                source_id=unit["source_id"],
                source_type="epub",
                unit_index=unit["unit_index"],
                title=unit["title"],
                progress_unit="sentence",
                progress_total=unit["progress_total"],
                status="active",
                detail_json=unit["detail_json"],
            )
            for unit in new
        ]
    )
    now = utc_now()
    db_session.add(
        sentence_review_item(
            user_id="u1",
            source_id="epub:book@u2:4",
            sentence_index=70,
            sentence_text="Target sentence.",
            due_at=now,
        )
    )
    db_session.add(
        reading_review_item(
            user_id="u1",
            unit_source_id="epub:book@u2:4",
            title="Legacy chapter",
            due_at=now,
            metadata_json={},
        )
    )
    await db_session.flush()

    stats = await migrate_epub_unit_references_or_raise(db_session, aliases)
    await db_session.flush()
    sentence_queue = await review_router.get_review_queue(
        user_id="u1",
        limit=20,
        db=db_session,
    )
    reading_queue = await reading_review_router.get_reading_review_queue(
        user_id="u1",
        limit=20,
        db=db_session,
    )

    assert stats.migrated_review_items == 1
    assert stats.migrated_reading_review_items == 1
    assert sentence_queue.count == 1
    assert sentence_queue.items[0].source_id == "epub:book@u4:9"
    assert sentence_queue.items[0].sentence_index == 30
    assert reading_queue.due_count == 1
    assert reading_queue.items[0].unit_source_id == "epub:book@u4:9"

    successes = [
        record
        for record in caplog.records
        if getattr(record, "event", None) == "epub_review_reference_migration_succeeded"
    ]
    assert len(successes) == 2
    sentence_success = next(
        record for record in successes if record.entity_type == "sentence_review_item"
    )
    assert sentence_success.old_source_id == "epub:book@u2:4"
    assert sentence_success.old_sentence_index == 70
    assert sentence_success.target_source_id == "epub:book@u4:9"
    assert sentence_success.target_sentence_index == 30
    assert sentence_success.resolution_method == "unit_alias"
    assert len(sentence_success.migration_run_id) == 32

    totals = next(
        record
        for record in caplog.records
        if getattr(record, "event", None) == "epub_review_reference_migration_totals"
    )
    assert totals.migration_run_id == sentence_success.migration_run_id
    assert totals.succeeded_count == 2
    assert totals.failed_count == 0
    assert totals.skipped_count == 0

    report = next(
        record
        for record in caplog.records
        if getattr(record, "event", None)
        == "epub_review_reference_migration_unresolved_report"
    )
    assert report.migration_run_id == sentence_success.migration_run_id
    assert report.unresolved_count == 0
    assert report.unresolved_items == []


def _historical_reading_aliases():
    sources = (
        "epub:book@u7:0",
        "epub:book@u21:4",
        f"epub:book@u{EPUB_UNIT_MODEL_VERSION}:2",
    )
    units = [
        _unit(source, index, document_path="Text/a.xhtml", start=0, end=5)
        for index, source in enumerate(sources)
    ]
    aliases = merge_epub_unit_alias_payload(
        build_epub_unit_alias_payload(units[:1], units[1:2]),
        build_epub_unit_alias_payload(units[1:2], units[2:]),
    )
    return (*sources, aliases)


def _reading_evidence(item, source, *, index=2, query="example"):
    now = datetime(2026, 7, 13, tzinfo=UTC)
    return ReadingReviewEvidence(
        review_item=item,
        evidence_key=build_reading_evidence_key(
            unit_source_id=source, sentence_index=index, query=query, query_type="word"
        ),
        sentence_index=index,
        sentence_text="Retained sentence.",
        query_type="word",
        normalized_query=query,
        occurrence_count=3,
        first_observed_at=now,
        last_observed_at=now,
    )


@pytest.mark.asyncio
async def test_reading_migration_reconciles_proven_historical_keys_without_replaying_history(
    db_session,
):
    historical, current, target, aliases = _historical_reading_aliases()
    item = reading_review_item(unit_source_id=current, title="Retained chapter")
    legacy = _reading_evidence(item, historical)
    canonical = _reading_evidence(item, current, index=3, query="current")
    active = ReadingReviewSession(
        review_item=item,
        status="unfinished",
        progress_state={"sentence_index": 3, "scroll_top": 42},
    )
    completed = ReadingReviewSession(
        review_item=item,
        status="completed",
        progress_state={"sentence_index": 4},
        completed_response={"rating": "Hard", "retained": True},
    )
    db_session.add_all([item, legacy, canonical, active, completed])
    await db_session.flush()
    signals = [
        ReadingReviewSessionSignal(
            session=session,
            evidence_id=legacy.id,
            signal_key=legacy.evidence_key,
            sentence_index=2,
            sentence_text="Retained sentence.",
            query_type="word",
            normalized_query="example",
            observed_at=datetime(2026, 7, 13, tzinfo=UTC),
        )
        for session in (active, completed)
    ]
    db_session.add_all(signals)
    await db_session.flush()
    identities = (
        item.id,
        item.schedule_id,
        legacy.id,
        canonical.id,
        active.id,
        completed.id,
    )
    due_at = item.schedule.due_at
    historical_key = legacy.evidence_key

    stats = await migrate_epub_unit_references_or_raise(db_session, aliases)
    await db_session.flush()

    assert stats.migrated_reading_review_items == 1
    assert item.unit_source_id == target
    assert (
        item.id,
        item.schedule_id,
        legacy.id,
        canonical.id,
        active.id,
        completed.id,
    ) == identities
    assert item.schedule.due_at == due_at
    assert legacy.evidence_key == f'reading-evidence-v1:["{target}",2,"word","example"]'
    assert (
        canonical.evidence_key == f'reading-evidence-v1:["{target}",3,"word","current"]'
    )
    assert (legacy.sentence_text, legacy.occurrence_count) == ("Retained sentence.", 3)
    assert active.progress_state == {"sentence_index": 3, "scroll_top": 42}
    assert signals[0].signal_key == legacy.evidence_key
    assert signals[1].signal_key == historical_key
    assert completed.progress_state == {"sentence_index": 4}
    assert completed.completed_response == {"rating": "Hard", "retained": True}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "problem",
    ["unrelated_source", "unproved", "shifted_key", "collision", "unproved_progress"],
)
async def test_reading_historical_keys_still_fail_closed_without_complete_proof(
    db_session, problem
):
    historical, current, _, aliases = _historical_reading_aliases()
    item = reading_review_item(unit_source_id=current, title="Retained chapter")
    source = historical
    if problem == "unrelated_source":
        source = "epub:another-book@u7:0"
        aliases["aliases"][source] = aliases["aliases"][historical]
    if problem == "unproved":
        aliases["aliases"][historical]["segments"][0]["mapping_mode"] = "proportional"
    evidence = _reading_evidence(
        item, source, index=1 if problem == "shifted_key" else 2
    )
    evidence.sentence_index = 2
    db_session.add_all([item, evidence])
    if problem == "collision":
        db_session.add(_reading_evidence(item, current))
    if problem == "unproved_progress":
        aliases["aliases"][historical]["segments"][0]["old_end"] = 3
        db_session.add(
            ReadingReviewSession(
                review_item=item,
                status="unfinished",
                progress_state={"sentence_index": 4},
            )
        )
    await db_session.flush()
    old_key = evidence.evidence_key

    with pytest.raises(
        EpubReviewReferenceMigrationError, match="unmapped_reading_review_items=1"
    ):
        await migrate_epub_unit_references_or_raise(db_session, aliases)

    assert item.unit_source_id == current
    assert evidence.evidence_key == old_key
    assert evidence.sentence_index == 2


@pytest.mark.asyncio
async def test_review_migration_prefers_unique_exact_target_sentence_text(db_session):
    old = [_unit("epub:book@u5:0", 0, document_path="Text/a.xhtml", start=0, end=100)]
    current = [
        _unit("epub:book@u6:0", 0, document_path="Text/a.xhtml", start=0, end=40)
    ]
    aliases = build_epub_unit_alias_payload(old, current)
    target_sentences = [f"Sentence {index}." for index in range(40)]
    target_sentences[12] = "Target sentence."
    db_session.add(
        sentence_review_item(
            user_id="u1",
            source_id=old[0]["source_id"],
            sentence_index=70,
            sentence_text="  Target   sentence. ",
            due_at=datetime(2026, 7, 13, tzinfo=UTC),
        )
    )
    await db_session.flush()

    stats = await migrate_epub_unit_references_or_raise(
        db_session,
        aliases,
        target_sentence_texts={current[0]["source_id"]: target_sentences},
    )
    await db_session.flush()
    review = await db_session.scalar(select(SentenceReviewItem))

    assert review is not None
    assert review.source_id == current[0]["source_id"]
    assert review.sentence_index == 12
    assert stats.migrated_review_items == 1
    assert stats.exact_text_review_items == 1


@pytest.mark.asyncio
async def test_review_migration_uses_exact_text_to_avoid_proportional_collisions(
    db_session,
):
    old = [_unit("epub:book@u5:0", 0, document_path="Text/a.xhtml", start=0, end=100)]
    current = [
        _unit("epub:book@u6:0", 0, document_path="Text/a.xhtml", start=0, end=40)
    ]
    aliases = build_epub_unit_alias_payload(old, current)
    target_sentences = [f"Sentence {index}." for index in range(40)]
    target_sentences[12] = "First reviewed sentence."
    target_sentences[13] = "Second reviewed sentence."
    db_session.add_all(
        [
            sentence_review_item(
                user_id="u1",
                source_id=old[0]["source_id"],
                sentence_index=old_index,
                sentence_text=sentence_text,
                due_at=datetime(2026, 7, 13, tzinfo=UTC),
            )
            for old_index, sentence_text in (
                (70, "First reviewed sentence."),
                (71, "Second reviewed sentence."),
            )
        ]
    )
    await db_session.flush()

    stats = await migrate_epub_unit_references_or_raise(
        db_session,
        aliases,
        target_sentence_texts={current[0]["source_id"]: target_sentences},
    )
    await db_session.flush()
    reviews = list(
        (
            await db_session.scalars(
                select(SentenceReviewItem).order_by(
                    SentenceReviewItem.sentence_index.asc()
                )
            )
        ).all()
    )

    assert [review.source_id for review in reviews] == [
        current[0]["source_id"],
        current[0]["source_id"],
    ]
    assert [review.sentence_index for review in reviews] == [12, 13]
    assert stats.migrated_review_items == 2
    assert stats.exact_text_review_items == 2
    assert stats.conflicted_review_items == 0


@pytest.mark.asyncio
async def test_review_migration_preserves_canonical_conflicts(db_session, caplog):
    old = [_unit("epub:book@u3:2", 2, document_path="Text/a.xhtml", start=0, end=20)]
    current = [
        _unit("epub:book@u4:9", 9, document_path="Text/a.xhtml", start=0, end=20)
    ]
    aliases = build_epub_unit_alias_payload(old, current)
    now = utc_now()
    db_session.add_all(
        [
            sentence_review_item(
                user_id="u1",
                source_id=source_id,
                sentence_index=5,
                sentence_text="Target sentence.",
                due_at=now,
            )
            for source_id in ("epub:book@u3:2", "epub:book@u4:9")
        ]
    )
    db_session.add_all(
        [
            reading_review_item(
                user_id="u1",
                unit_source_id=source_id,
                title="Chapter",
                due_at=now,
                metadata_json={},
            )
            for source_id in ("epub:book@u3:2", "epub:book@u4:9")
        ]
    )
    db_session.add(
        ContentProgress(
            user_id="u1",
            source_type="epub",
            source_id="epub:book@u3:2",
            anchor_kind="sentence",
            anchor_index=5,
            word_counted_total=0,
            is_completed=False,
        )
    )
    await db_session.flush()

    transaction = await db_session.begin_nested()
    with pytest.raises(
        EpubReviewReferenceMigrationError,
        match="conflicted_review_items=1",
    ):
        await migrate_epub_unit_references_or_raise(db_session, aliases)
    await transaction.rollback()

    blocked = next(
        record
        for record in caplog.records
        if getattr(record, "event", None) == "epub_review_reference_migration_blocked"
        and getattr(record, "entity_type", None) == "sentence_review_item"
    )
    assert blocked.reason == "target_locator_conflict"
    assert blocked.old_source_id == "epub:book@u3:2"
    assert blocked.old_sentence_index == 5
    assert blocked.target_source_id == "epub:book@u4:9"
    assert blocked.target_sentence_index == 5
    assert blocked.conflicting_entity_id is not None
    assert len(blocked.migration_run_id) == 32

    review_ids = set(
        (await db_session.scalars(select(SentenceReviewItem.source_id))).all()
    )
    reading_review_ids = set(
        (await db_session.scalars(select(ReadingReviewItem.unit_source_id))).all()
    )
    progress = await db_session.scalar(select(ContentProgress))
    assert review_ids == {"epub:book@u3:2", "epub:book@u4:9"}
    assert reading_review_ids == {"epub:book@u3:2", "epub:book@u4:9"}
    assert progress is not None
    assert progress.source_id == "epub:book@u3:2"
    assert progress.anchor_index == 5


@pytest.mark.asyncio
async def test_review_migration_approximately_maps_changed_sentence_anchor(db_session):
    old = [_unit("epub:book@u3:2", 2, document_path="Text/a.xhtml", start=0, end=100)]
    current = [
        _unit("epub:book@u4:9", 9, document_path="Text/a.xhtml", start=0, end=40)
    ]
    aliases = build_epub_unit_alias_payload(old, current)
    db_session.add(
        sentence_review_item(
            user_id="u1",
            source_id="epub:book@u3:2",
            sentence_index=70,
            sentence_text="Removed sentence.",
            due_at=utc_now(),
        )
    )
    await db_session.flush()

    stats = await migrate_epub_unit_references_or_raise(db_session, aliases)
    await db_session.flush()
    review = await db_session.scalar(select(SentenceReviewItem))

    assert review is not None
    assert review.source_id == "epub:book@u4:9"
    assert review.sentence_index == 28
    assert stats.migrated_review_items == 1
    assert stats.unmapped_review_items == 0


@pytest.mark.asyncio
async def test_review_migration_rejects_unmapped_reading_review(db_session, caplog):
    caplog.set_level("INFO", logger="app.services.content.reading.epub_unit_migration")
    old = [
        _unit(
            "epub:book@u3:2",
            2,
            document_path="Text/removed.xhtml",
            start=0,
            end=20,
            title="Removed",
        )
    ]
    current = [
        _unit(
            "epub:book@u4:9",
            9,
            document_path="Text/current.xhtml",
            start=0,
            end=20,
            title="Current",
        )
    ]
    aliases = build_epub_unit_alias_payload(old, current)
    db_session.add(
        reading_review_item(
            user_id="u1",
            unit_source_id="epub:book@u3:2",
            title="Removed chapter",
            due_at=utc_now(),
            metadata_json={},
        )
    )
    await db_session.flush()

    transaction = await db_session.begin_nested()
    with pytest.raises(
        EpubReviewReferenceMigrationError,
        match="unmapped_reading_review_items=1",
    ):
        await migrate_epub_unit_references_or_raise(db_session, aliases)
    await transaction.rollback()

    blocked = next(
        record
        for record in caplog.records
        if getattr(record, "event", None) == "epub_review_reference_migration_blocked"
        and getattr(record, "entity_type", None) == "reading_review_item"
    )
    assert blocked.reason == "unmapped_unit_source"
    assert blocked.old_source_id == "epub:book@u3:2"
    assert len(blocked.migration_run_id) == 32

    totals = next(
        record
        for record in caplog.records
        if getattr(record, "event", None) == "epub_review_reference_migration_totals"
    )
    assert totals.migration_run_id == blocked.migration_run_id
    assert totals.succeeded_count == 0
    assert totals.failed_count == 1
    assert totals.skipped_count == 0

    report = next(
        record
        for record in caplog.records
        if getattr(record, "event", None)
        == "epub_review_reference_migration_unresolved_report"
    )
    assert report.migration_run_id == blocked.migration_run_id
    assert report.unresolved_count == 1
    assert report.unresolved_items == [
        {
            "entity_type": "reading_review_item",
            "entity_id": blocked.entity_id,
            "user_id": "u1",
            "old_source_id": "epub:book@u3:2",
            "reason": "unmapped_unit_source",
        }
    ]

    review = await db_session.scalar(select(ReadingReviewItem))
    assert review is not None
    assert review.unit_source_id == "epub:book@u3:2"


@pytest.mark.asyncio
async def test_progress_and_cursor_migrate_through_split_unit(db_session):
    old = [_unit("epub:book@u2:4", 4, document_path="Text/a.xhtml", start=0, end=100)]
    new = [
        _unit("epub:book@u3:8", 8, document_path="Text/a.xhtml", start=0, end=40),
        _unit("epub:book@u3:9", 9, document_path="Text/a.xhtml", start=40, end=100),
    ]
    aliases = build_epub_unit_alias_payload(old, new)
    now = datetime(2026, 7, 13, tzinfo=UTC)
    db_session.add(
        ContentProgress(
            user_id="u1",
            source_type="epub",
            source_id="epub:book@u2:4",
            anchor_kind="sentence",
            anchor_index=70,
            word_counted_anchor_index=65,
            word_counted_total=300,
            is_completed=False,
            created_at=now,
            updated_at=now,
        )
    )
    db_session.add(
        ContentProgressCursor(
            user_id="u1",
            source_type="epub",
            content_id="epub:book@u2:4",
            track_index=0,
            position_seconds=71,
            duration_seconds=100,
            is_finished=False,
            last_mode="reading",
            locator={
                "kind": "sentence",
                "source_id": "epub:book@u2:4",
                "sentence_index": 70,
                "total_sentences": 100,
            },
            created_at=now,
            updated_at=now,
        )
    )
    await db_session.flush()

    stats = await migrate_epub_unit_references_or_raise(db_session, aliases)
    await db_session.flush()

    progress = await db_session.scalar(select(ContentProgress))
    cursor = await db_session.scalar(select(ContentProgressCursor))
    assert stats.migrated_progress == 1
    assert stats.migrated_cursors == 1
    assert stats.unmapped_progress == 0
    assert stats.unmapped_cursors == 0
    assert progress is not None
    assert progress.source_id == "epub:book@u3:9"
    assert progress.anchor_index == 30
    assert progress.word_counted_anchor_index == 25
    assert cursor is not None
    assert cursor.content_id == "epub:book@u3:9"
    assert cursor.position_seconds == 31
    assert cursor.duration_seconds == 60
    assert cursor.locator == {
        "kind": "sentence",
        "source_id": "epub:book@u3:9",
        "sentence_index": 30,
        "total_sentences": 60,
        "document_path": "Text/a.xhtml",
        "href": "Text/a.xhtml",
        "physical_sentence_index": 70,
    }


@pytest.mark.asyncio
async def test_progress_migration_preserves_user_activity_timestamps(db_session):
    old = [_unit("epub:book@u7:0", 0, document_path="Text/a.xhtml", start=0, end=8)]
    current = [_unit("epub:book@u8:0", 0, document_path="Text/a.xhtml", start=0, end=8)]
    aliases = build_epub_unit_alias_payload(old, current)
    activity_at = datetime(2026, 5, 7, 8, 30, tzinfo=UTC)
    db_session.add_all(
        [
            ContentProgress(
                user_id="u1",
                source_type="epub",
                source_id=old[0]["source_id"],
                anchor_kind="sentence",
                anchor_index=3,
                created_at=activity_at,
                updated_at=activity_at,
                last_activity_at=activity_at,
            ),
            ContentProgressCursor(
                user_id="u1",
                source_type="epub",
                content_id=old[0]["source_id"],
                track_index=0,
                position_seconds=4,
                duration_seconds=8,
                is_finished=False,
                last_mode="reading",
                locator={
                    "kind": "sentence",
                    "source_id": old[0]["source_id"],
                    "sentence_index": 3,
                    "total_sentences": 8,
                },
                created_at=activity_at,
                updated_at=activity_at,
                last_activity_at=activity_at,
            ),
        ]
    )
    await db_session.flush()

    await migrate_epub_unit_references_or_raise(db_session, aliases)
    await db_session.flush()

    progress = await db_session.scalar(select(ContentProgress))
    cursor = await db_session.scalar(select(ContentProgressCursor))
    assert progress is not None
    assert cursor is not None
    assert progress.last_activity_at.replace(tzinfo=UTC) == activity_at
    assert cursor.last_activity_at.replace(tzinfo=UTC) == activity_at
    assert progress.updated_at.replace(tzinfo=UTC) > activity_at
    assert cursor.updated_at.replace(tzinfo=UTC) > activity_at


@pytest.mark.asyncio
async def test_completed_progress_remains_at_completed_target_anchor(db_session):
    old = [_unit("epub:book@u5:0", 0, document_path="Text/a.xhtml", start=0, end=100)]
    current = [
        _unit("epub:book@u6:0", 0, document_path="Text/a.xhtml", start=0, end=40)
    ]
    aliases = build_epub_unit_alias_payload(old, current)
    now = datetime(2026, 7, 13, tzinfo=UTC)
    db_session.add_all(
        [
            ContentProgress(
                user_id="u1",
                source_type="epub",
                source_id=old[0]["source_id"],
                anchor_kind="sentence",
                anchor_index=70,
                word_counted_total=0,
                is_completed=True,
                completed_at=now,
                created_at=now,
                updated_at=now,
            ),
            ContentProgressCursor(
                user_id="u1",
                source_type="epub",
                content_id=old[0]["source_id"],
                track_index=0,
                position_seconds=71,
                duration_seconds=100,
                is_finished=True,
                last_mode="reading",
                locator={
                    "kind": "sentence",
                    "source_id": old[0]["source_id"],
                    "sentence_index": 70,
                    "total_sentences": 100,
                },
                created_at=now,
                updated_at=now,
            ),
        ]
    )
    await db_session.flush()

    stats = await migrate_epub_unit_references_or_raise(db_session, aliases)
    await db_session.flush()

    progress = await db_session.scalar(select(ContentProgress))
    cursor = await db_session.scalar(select(ContentProgressCursor))
    assert stats.migrated_progress == 1
    assert stats.migrated_cursors == 1
    assert progress is not None
    assert progress.source_id == current[0]["source_id"]
    assert progress.anchor_index == 39
    assert progress.is_completed is True
    assert progress.completed_at is not None
    assert progress.completed_at.replace(tzinfo=UTC) == now
    assert cursor is not None
    assert cursor.content_id == current[0]["source_id"]
    assert cursor.position_seconds == 40
    assert cursor.duration_seconds == 40
    assert cursor.is_finished is True
    assert cursor.locator["sentence_index"] == 39


@pytest.mark.asyncio
async def test_progress_migration_merges_multiple_old_units_into_one_target(db_session):
    old = [
        _unit("epub:book@u3:4", 4, document_path="Text/a.xhtml", start=0, end=3),
        _unit("epub:book@u3:5", 5, document_path="Text/b.xhtml", start=0, end=4),
    ]
    new = _unit("epub:book@u4:2", 2, document_path="Text/a.xhtml", start=0, end=7)
    new["detail_json"]["document_spans"] = [
        {
            "document_path": "Text/a.xhtml",
            "physical_start": 0,
            "physical_end": 3,
            "logical_start": 0,
            "logical_end": 3,
        },
        {
            "document_path": "Text/b.xhtml",
            "physical_start": 0,
            "physical_end": 4,
            "logical_start": 3,
            "logical_end": 7,
        },
    ]
    aliases = build_epub_unit_alias_payload(old, [new])
    now = datetime(2026, 7, 13, tzinfo=UTC)
    for source_id, anchor in [(old[0]["source_id"], 2), (old[1]["source_id"], 3)]:
        db_session.add(
            ContentProgress(
                user_id="u1",
                source_type="epub",
                source_id=source_id,
                anchor_kind="sentence",
                anchor_index=anchor,
                word_counted_total=0,
                is_completed=False,
                created_at=now,
                updated_at=now,
            )
        )
    await db_session.flush()

    stats = await migrate_epub_unit_references_or_raise(db_session, aliases)
    await db_session.flush()
    rows = list((await db_session.scalars(select(ContentProgress))).all())

    assert len(rows) == 1
    assert rows[0].source_id == "epub:book@u4:2"
    assert rows[0].anchor_index == 6
    assert stats.merged_progress == 1


@pytest.mark.asyncio
async def test_unmapped_progress_blocks_activation_and_is_preserved(db_session):
    old = [
        _unit(
            "epub:book@u2:0",
            0,
            document_path="Text/missing.xhtml",
            start=0,
            end=20,
            title="Missing",
        )
    ]
    new = [
        _unit(
            "epub:book@u3:0",
            0,
            document_path="Text/different.xhtml",
            start=0,
            end=20,
            title="Different",
        )
    ]
    aliases = build_epub_unit_alias_payload(old, new)
    db_session.add(
        ContentProgress(
            user_id="u1",
            source_type="epub",
            source_id="epub:book@u2:0",
            anchor_kind="sentence",
            anchor_index=10,
            word_counted_total=0,
            is_completed=False,
        )
    )
    await db_session.flush()

    transaction = await db_session.begin_nested()
    with pytest.raises(
        EpubReviewReferenceMigrationError,
        match="unmapped_progress=1",
    ):
        await migrate_epub_unit_references_or_raise(db_session, aliases)
    await transaction.rollback()
    progress = await db_session.scalar(select(ContentProgress))

    assert progress is not None
    assert progress.source_id == "epub:book@u2:0"
    assert progress.anchor_index == 10


@pytest.mark.asyncio
async def test_text_range_note_locator_migrates_through_split_unit(
    db_session,
    monkeypatch,
):
    monkeypatch.setattr(
        desktop_local_mutation_service.settings,
        "NOQUITLINGO_LOCAL_DATABASE_PATH",
        "local-test.sqlite",
    )
    old = [_unit("epub:book@u5:0", 0, document_path="Text/a.xhtml", start=0, end=100)]
    current = [
        _unit("epub:book@u6:0", 0, document_path="Text/a.xhtml", start=0, end=40),
        _unit("epub:book@u6:1", 1, document_path="Text/a.xhtml", start=40, end=100),
    ]
    aliases = build_epub_unit_alias_payload(old, current)
    sentence = "A bright moon rose."
    note = ContentNote(
        id="11111111-1111-4111-8111-111111111111",
        user_id="u1",
        source_type="epub",
        source_id=old[0]["source_id"],
        item_id="book",
        body="Remember the imagery.",
        quote="bright",
        locator={
            "kind": "text_range",
            "version": 1,
            "sentence_index": 70,
            "total_sentences": 100,
            "sentence_text": sentence,
            "start_offset": 2,
            "end_offset": 8,
            "offset_unit": "unicode_code_point",
            "exact": "bright",
            "prefix": "A ",
            "suffix": " moon rose.",
            "document_path": "Text/a.xhtml",
            "physical_sentence_index": 70,
            "render_hint": {"block_id": "legacy-b9"},
        },
        version=1,
    )
    db_session.add(note)
    await db_session.flush()
    target_sentences = {
        current[0]["source_id"]: [f"First {index}." for index in range(40)],
        current[1]["source_id"]: [f"Second {index}." for index in range(60)],
    }
    target_sentences[current[1]["source_id"]][30] = sentence

    stats = await migrate_epub_unit_references_or_raise(
        db_session,
        aliases,
        target_sentence_texts=target_sentences,
    )
    await db_session.flush()

    assert stats.migrated_notes == 1
    assert stats.conflicted_notes == 0
    assert stats.unmapped_notes == 0
    assert note.source_id == current[1]["source_id"]
    assert note.version == 2
    assert note.quote == "bright"
    assert note.locator == {
        "kind": "text_range",
        "version": 1,
        "sentence_index": 30,
        "total_sentences": 60,
        "sentence_text": sentence,
        "document_path": "Text/a.xhtml",
        "href": "Text/a.xhtml",
        "physical_sentence_index": 70,
        "start_offset": 2,
        "end_offset": 8,
        "offset_unit": "unicode_code_point",
        "exact": "bright",
        "prefix": "A ",
        "suffix": " moon rose.",
    }
    mutation = await db_session.scalar(select(DesktopLocalMutation))
    assert mutation is not None
    assert mutation.entity_type == "note"
    assert mutation.operation == "update"
    assert mutation.base_version == "1"
    assert mutation.payload_json["source_id"] == current[1]["source_id"]
    assert mutation.payload_json["version"] == 2


@pytest.mark.asyncio
async def test_note_migration_prefers_unique_sentence_and_clears_stale_hints(
    db_session,
):
    old = [_unit("epub:book@u5:0", 0, document_path="Text/a.xhtml", start=0, end=100)]
    current = [
        _unit("epub:book@u6:0", 0, document_path="Text/a.xhtml", start=0, end=40)
    ]
    aliases = build_epub_unit_alias_payload(old, current)
    sentence = "The only silver lantern flickered."
    note = ContentNote(
        id="22222222-2222-4222-8222-222222222222",
        user_id="u1",
        source_type="epub",
        source_id=old[0]["source_id"],
        item_id="book",
        body="Motif",
        quote="silver lantern",
        locator={
            "kind": "text_range",
            "version": 1,
            "sentence_index": 70,
            "total_sentences": 100,
            "sentence_text": sentence,
            "start_offset": 9,
            "end_offset": 23,
            "offset_unit": "unicode_code_point",
            "exact": "silver lantern",
            "prefix": "The only ",
            "suffix": " flickered.",
            "render_hint": {"anchor_id": "legacy-anchor"},
        },
        version=4,
    )
    db_session.add(note)
    await db_session.flush()
    target_sentences = [f"Sentence {index}." for index in range(40)]
    target_sentences[12] = sentence

    stats = await migrate_epub_unit_references_or_raise(
        db_session,
        aliases,
        target_sentence_texts={current[0]["source_id"]: target_sentences},
    )
    await db_session.flush()

    assert stats.migrated_notes == 1
    assert note.source_id == current[0]["source_id"]
    assert note.version == 5
    assert note.locator["sentence_index"] == 12
    assert note.locator["start_offset"] == 9
    assert note.locator["end_offset"] == 23
    assert "render_hint" not in note.locator
    assert "physical_sentence_index" not in note.locator
    assert "document_path" not in note.locator


@pytest.mark.asyncio
async def test_chapter_note_split_blocks_epub_activation_and_is_preserved(db_session):
    old = [_unit("epub:book@u5:0", 0, document_path="Text/a.xhtml", start=0, end=100)]
    current = [
        _unit("epub:book@u6:0", 0, document_path="Text/a.xhtml", start=0, end=40),
        _unit("epub:book@u6:1", 1, document_path="Text/a.xhtml", start=40, end=100),
    ]
    aliases = build_epub_unit_alias_payload(old, current)
    note = ContentNote(
        id="33333333-3333-4333-8333-333333333333",
        user_id="u1",
        source_type="epub",
        source_id=old[0]["source_id"],
        item_id="book",
        body="A chapter-wide thought",
        quote=None,
        locator={"kind": "chapter", "version": 1},
        version=1,
    )
    db_session.add(note)
    await db_session.flush()

    transaction = await db_session.begin_nested()
    with pytest.raises(
        EpubReviewReferenceMigrationError,
        match="conflicted_notes=1",
    ):
        await migrate_epub_unit_references_or_raise(
            db_session,
            aliases,
            target_sentence_texts={
                current[0]["source_id"]: ["First"] * 40,
                current[1]["source_id"]: ["Second"] * 60,
            },
        )
    await transaction.rollback()
    await db_session.refresh(note)

    assert note.source_id == old[0]["source_id"]
    assert note.locator == {"kind": "chapter", "version": 1}
    assert note.version == 1


@pytest.mark.asyncio
async def test_note_migration_uses_selector_context_for_repeated_quote(db_session):
    old = [_unit("epub:book@u5:0", 0, document_path="Text/a.xhtml", start=0, end=3)]
    current = [_unit("epub:book@u6:0", 0, document_path="Text/a.xhtml", start=0, end=3)]
    aliases = build_epub_unit_alias_payload(old, current)
    sentence = "light then light again."
    note = ContentNote(
        id="45454545-4545-4545-8545-454545454545",
        user_id="u1",
        source_type="epub",
        source_id=old[0]["source_id"],
        item_id="book",
        body="The second occurrence",
        quote="light",
        locator={
            "kind": "text_range",
            "version": 1,
            "sentence_index": 1,
            "total_sentences": 3,
            "sentence_text": sentence,
            "start_offset": 11,
            "end_offset": 16,
            "offset_unit": "unicode_code_point",
            "exact": "light",
            "prefix": "light then ",
            "suffix": " again.",
        },
        version=1,
    )
    db_session.add(note)
    await db_session.flush()

    stats = await migrate_epub_unit_references_or_raise(
        db_session,
        aliases,
        target_sentence_texts={
            current[0]["source_id"]: ["First.", sentence, "Last."],
        },
    )
    await db_session.flush()

    assert stats.migrated_notes == 1
    assert note.locator["start_offset"] == 11
    assert note.locator["end_offset"] == 16
    assert note.locator["prefix"] == "light then "
    assert note.locator["suffix"] == " again."


@pytest.mark.asyncio
async def test_missing_selected_quote_blocks_note_locator_migration(db_session):
    old = [_unit("epub:book@u5:0", 0, document_path="Text/a.xhtml", start=0, end=3)]
    current = [_unit("epub:book@u6:0", 0, document_path="Text/a.xhtml", start=0, end=3)]
    aliases = build_epub_unit_alias_payload(old, current)
    note = ContentNote(
        id="44444444-4444-4444-8444-444444444444",
        user_id="u1",
        source_type="epub",
        source_id=old[0]["source_id"],
        item_id="book",
        body="Remember this selection",
        quote="vanished phrase",
        locator={
            "kind": "text_range",
            "version": 1,
            "sentence_index": 1,
            "total_sentences": 3,
            "sentence_text": "The vanished phrase was here.",
            "start_offset": 4,
            "end_offset": 19,
            "offset_unit": "unicode_code_point",
            "exact": "vanished phrase",
        },
        version=1,
    )
    db_session.add(note)
    await db_session.flush()

    transaction = await db_session.begin_nested()
    with pytest.raises(
        EpubReviewReferenceMigrationError,
        match="conflicted_notes=1",
    ):
        await migrate_epub_unit_references_or_raise(
            db_session,
            aliases,
            target_sentence_texts={
                current[0]["source_id"]: ["First.", "A replacement.", "Last."],
            },
        )
    await transaction.rollback()
    await db_session.refresh(note)

    assert note.source_id == old[0]["source_id"]
    assert note.version == 1
