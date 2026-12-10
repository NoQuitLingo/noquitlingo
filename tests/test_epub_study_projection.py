"""Private study reduction keeps domain parity without an aggregate decoded history."""

from dataclasses import dataclass
import json
import tracemalloc
import weakref

import pytest

from app.services.content.core import content_bundle_overlay_service as overlays
from app.services.content.reading import epub_study_projection as projection
from app.services.core.managed_storage import StorageError
from app.services.content_providers.epub.span_json import JsonWriter, Object
from tests.helpers.epub_study import decode_study


@dataclass(frozen=True)
class Transport:
    rows: tuple
    json_columns: tuple

    @property
    def row_count(self):
        return len(self.rows)

    def iter_decoded(self):
        for row in self.rows:
            yield tuple(
                json.loads(value)
                if index in self.json_columns and value is not None
                else value
                for index, value in enumerate(row)
            )


def snapshots(global_rows, lookup_rows, unclear_rows):
    return tuple(
        Transport(
            tuple(
                tuple(
                    json.dumps(value, ensure_ascii=False) if index in columns else value
                    for index, value in enumerate(row)
                )
                for row in rows
            ),
            columns,
        )
        for rows, columns in zip(
            (global_rows, lookup_rows, unclear_rows), ((0, 1), (), (3,)), strict=True
        )
    )


def reduce(tmp_path, inputs, *, cap=3000):
    sizing = projection._measure(inputs)
    path = tmp_path / "study.sqlite"
    output = projection._write(path, inputs, sizing)
    assert path.stat().st_size <= sizing.disk_bytes
    prepared = projection.PreparedStudyProjection(
        path, output, len(inputs[1].rows) >= cap
    )
    result = {
        **decode_study(prepared),
        "lookup_count": output.lookup_count,
        "lookup_count_capped": prepared.lookup_count_capped,
    }
    # No native connection/cursor may survive either blocking operation.
    path.rename(path.with_suffix(".closed"))
    return result, sizing, output


@pytest.mark.parametrize("cap", [1, 3, 3000])
def test_reduced_projection_preserves_normalization_lookup_provenance_and_unclear_order(
    tmp_path, cap
):
    global_rows = [
        (
            [" Ａlpha ", "two words", "alpha", ""],
            ["Cool\u00a0 phrase", "They’re ready"],
        ),
        (None, None),
        ([None, 1, "\ufdfa🙂", "THEY’RE READY"], ["same"]),
    ]
    lookup_rows = [
        ("ALPHA", "current"),
        (" Ａlpha ", "legacy"),
        ("fresh", "current"),
        ("", "current"),
        (None, "current"),
    ]
    unclear_rows = [
        (
            9,
            "unclear",
            "grammar",
            [
                {"action": "simplify_stage", "stage": 2},
                {"action": "ignored", "stage": 9},
                {"action": "simplify_stage", "stage": 1},
            ],
        ),
        (1, "unclear", None, []),
        (3, "unclear", "🙂" * 1000, None),
    ]
    expected = overlays.exclude_mastered_study_highlights(
        overlays.project_study_overlay(
            global_rows, lookup_rows, unclear_rows, max_scan_rows=cap
        ),
        set(),
    )
    actual, sizing, output = reduce(
        tmp_path, snapshots(global_rows, lookup_rows, unclear_rows), cap=cap
    )
    expected.pop("lookup_highlight_indices")  # Only emitted by /reading/state.
    assert actual == expected
    assert output.lookup_count == 2
    assert output.highlight_count < sizing.text_count
    assert output.unclear_count == 3


@pytest.mark.parametrize("reverse", [False, True])
def test_highlight_order_is_canonical_across_reducers_and_mastery(tmp_path, reverse):
    words = [f"word{index:03}" for index in range(128)]
    phrases = ["cool phrase", "they're ready", "🙂 phrase"]
    expected = sorted([*words, *phrases])
    selected = list(reversed(words)) if reverse else words
    global_rows = [(selected, phrases), (words[:20], phrases)]
    lookup_rows = [(word, "current") for word in reversed(words)]
    ordinary = overlays.project_study_overlay(global_rows, lookup_rows, [])
    reduced, _, _ = reduce(tmp_path, snapshots(global_rows, lookup_rows, []))
    assert ordinary["study_highlights"] == expected
    assert reduced == {
        key: value for key, value in ordinary.items() if key != "lookup_terms"
    }
    # The final second normalization/exclusion cannot restore set iteration order.
    # It accepts the exact same identities in either reader's traversal order.
    for candidate_order in (expected, list(reversed(expected))):
        visible = overlays.exclude_mastered_study_highlights(
            {**ordinary, "study_highlights": candidate_order},
            {("word", "word007")},
        )
        assert visible["study_highlights"] == [
            value for value in expected if value != "word007"
        ]
        assert visible["lookup_count"] == len(words)
        assert [
            visible["study_highlights"][index]
            for index in visible["lookup_highlight_indices"]
        ] == [word for word in words if word != "word007"]


def test_empty_histories_have_no_synthetic_highlight_or_unclear_record(tmp_path):
    result, _, output = reduce(tmp_path, snapshots([], [], []))
    assert result == {
        "study_highlights": [],
        "unclear_sentences": [],
        "lookup_count": 0,
        "lookup_count_capped": False,
    }
    assert output.working_bytes == 2 * 1024**2 + 64 * 1024


@pytest.mark.parametrize(
    "events",
    [
        [None],
        [{"action": "simplify_stage", "stage": "2"}],
        [{"action": "simplify_stage", "stage": None}],
    ],
)
def test_malformed_event_behavior_is_not_silently_replaced_with_empty_state(
    tmp_path, events
):
    rows = [(1, "unclear", "grammar", events)]
    with pytest.raises((AttributeError, TypeError)) as original:
        overlays.project_study_overlay([], [], rows)
    with pytest.raises(type(original.value)):
        projection._measure(snapshots([], [], rows))
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("stage", ["input-sizing", "measure", "write"])
def test_decoded_click_row_and_last_batch_retire_before_next_decode(tmp_path, stage):
    class TrackedList(list):
        pass

    class TrackedDict(dict):
        pass

    class CheckedRows:
        def iter_decoded(self):
            for _ in range(2):
                values = TrackedList(TrackedDict() for _ in range(300))
                row_ref, tail_ref = weakref.ref(values), weakref.ref(values[-1])
                values.append("alpha")
                yield values, []
                values = None
                # The consumer owns one decoded row, not current + previous.
                # This also catches the final ignored values held by a batch.
                assert row_ref() is None and tail_ref() is None

    inputs = (CheckedRows(), Transport((), ()), Transport((), (3,)))
    if stage == "input-sizing":
        assert projection.measure_study_input_working_bytes(inputs) > 0
    else:
        sizing = projection._measure(inputs)
        assert sizing.text_count == 2
        if stage == "write":
            output = projection._write(tmp_path / "study.sqlite", inputs, sizing)
            assert output.highlight_count == 1


def test_repetitive_histories_have_small_reduced_output_and_bounded_python_working_memory(
    tmp_path,
):
    values = [f"Word{index}" for index in range(40)]
    inputs = snapshots(
        [(values, ["Cool phrase"])] * 3000, [("WORD0", "current")] * 3000, []
    )
    tracemalloc.start()
    try:
        result, sizing, output = reduce(tmp_path, inputs)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert len(result["study_highlights"]) == 41
    assert result["lookup_count"] == 1 and result["lookup_count_capped"]
    assert output.highlight_count == 41
    assert output.working_bytes < 3 * 1024**2
    assert sizing.text_count == 126000
    # Traced Python objects only. This is not a SQLite-native/RSS claim.
    assert peak < 1024**2


def test_large_distinct_arrays_encode_without_aggregate_python_hydration(tmp_path):
    words = [f"distinct{index:06}" for index in range(20000)]
    unclear = [(index, "unclear", None, []) for index in range(6000)]
    inputs = snapshots(
        [(words[index : index + 20], []) for index in range(0, len(words), 20)],
        [(words[index], "current") for index in (0, 183, 183, 19999)],
        unclear,
    )
    sizing = projection._measure(inputs)
    path = tmp_path / "study.sqlite"
    output = projection._write(path, inputs, sizing)
    prepared = projection.PreparedStudyProjection(path, output, False)
    assert output.working_bytes < 3 * 1024**2
    target = tmp_path / "state.json"
    tracemalloc.start()
    try:
        with (
            target.open("xb", buffering=0) as stream,
            projection.study_json_fields(prepared, reading_state=True) as fields,
        ):
            writer = JsonWriter(stream, maximum=output.output_bytes)
            writer.value(Object(fields.items()))
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    # Python allocations for encoding only, not SQLite-native/RSS or test parsing.
    assert peak < 1024**2
    actual = json.loads(target.read_bytes())
    assert actual["study_highlights"] == words
    assert actual["lookup_highlight_indices"] == [0, 183, 19999]
    assert actual["unclear_sentences"] == [
        {"sentence_index": index, "max_simplify_stage": 0} for index in range(6000)
    ]
    assert target.stat().st_size == writer.size
    path.rename(path.with_suffix(".closed"))


def test_exclusive_preparation_never_adopts_or_removes_a_preexisting_database(tmp_path):
    inputs = snapshots([(["alpha"], [])], [], [])
    path = tmp_path / "study.sqlite"
    path.write_bytes(b"preexisting")
    with pytest.raises(FileExistsError):
        projection._write(path, inputs, projection._measure(inputs))
    assert path.read_bytes() == b"preexisting"


def test_sqlite_page_quota_failure_removes_closed_owned_output(tmp_path, monkeypatch):
    inputs = snapshots([(["alpha"], [])], [], [])
    monkeypatch.setattr(
        projection.StudyScratchSizing, "disk_bytes", property(lambda self: 4096)
    )
    with pytest.raises(StorageError) as caught:
        projection._write(
            tmp_path / "study.sqlite", inputs, projection._measure(inputs)
        )
    assert caught.value.code == "storage.capacity_exhausted" and caught.value.retryable
    assert not list(tmp_path.iterdir())


def test_changed_reduction_size_cannot_exceed_its_admitted_plan(tmp_path):
    original = snapshots([(["alpha"], [])], [], [])
    changed = snapshots([(["alpha", "beta"], [])], [], [])
    with pytest.raises(StorageError) as caught:
        projection._write(
            tmp_path / "study.sqlite", changed, projection._measure(original)
        )
    assert caught.value.code == "storage.integrity_failed"
    assert not list(tmp_path.iterdir())
