from scripts.benchmarks.review_passage_boundaries import (
    adjacent_preceding_occurrence,
    source_endpoints_bound,
)


def test_repeated_toc_heading_is_resolved_only_by_adjacent_source_prose():
    source = "CHAPTER I CHAPTER II CHAPTER I The actual first paragraph."
    assert (
        adjacent_preceding_occurrence(
            source,
            source.index("The actual"),
            "CHAPTER I",
            [(4, 0), (81, 21)],
        )
        == 81
    )


def test_intervening_unmatched_content_does_not_choose_the_nearest_heading():
    source = "CHAPTER I Source paragraph missing from Reading. Anchored prose."
    assert (
        adjacent_preceding_occurrence(
            source, source.index("Anchored"), "CHAPTER I", [(0, 0)]
        )
        is None
    )


def test_source_coordinate_zero_and_leading_separator_are_supported():
    assert adjacent_preceding_occurrence("I Prose.", 1, "I", [(0, 0)]) == 0
    assert adjacent_preceding_occurrence("Earlier. I Prose.", 10, "I", [(9, 8)]) == 9


def test_distinct_source_nodes_at_the_same_text_position_remain_ambiguous():
    assert adjacent_preceding_occurrence("I Prose.", 2, "I", [(3, 0), (4, 0)]) is None


def test_outer_endpoint_proof_is_independent_of_window_partitioning():
    assert source_endpoints_bound(
        "ordered-adjacent-source-opening-prefix", "document-end"
    )
    assert not source_endpoints_bound(
        "OPEN-ambiguous-or-unlocated-opening-prefix", "document-end"
    )
    assert not source_endpoints_bound(
        "expanded-physical-context", "expanded-physical-context"
    )
    assert not source_endpoints_bound(
        "ordered-source-text-and-image-occurrences", "document-end"
    )
