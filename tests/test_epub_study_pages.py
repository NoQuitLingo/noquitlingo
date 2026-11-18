"""Private spool framing preserves raw SQL cells without a second DB traversal."""

import json

import pytest

from app.services.content.core.reader_sql_snapshot import ReaderSqlTransportRows
from app.services.content.reading import epub_study_pages as pages
from app.services.core.managed_storage import StorageError


def source(tmp_path, *, count=2, columns=2, json_columns=(0,)):
    result = pages.StudySpoolRows(
        tmp_path / "raw.jsonl",
        count,
        columns,
        json_columns,
        maximum_frame_bytes=4096,
        maximum_file_bytes=8192,
    )
    pages._create_spools((result,))
    return result


def transport(rows):
    return ReaderSqlTransportRows(tuple(rows), frozenset({0}), len(rows), 0, 0)


def test_raw_cells_replay_in_captured_not_database_return_order(tmp_path):
    raw = source(tmp_path)
    rows = transport(
        [
            (json.dumps(["界🙂", '\\quoted"', "\0"]), "second", 2),
            (json.dumps(["Ａlpha", None, 1]), "first", 1),
        ]
    )
    pages._append_page(raw, rows, ((1, 100), (2, 100)))
    expected = ((["Ａlpha", None, 1], "first"), (["界🙂", '\\quoted"', "\0"], "second"))
    assert tuple(raw.iter_decoded()) == expected
    assert tuple(raw.iter_decoded()) == expected
    raw.path.rename(raw.path.with_suffix(".closed"))


@pytest.mark.parametrize("ids", [(1,), (1, 1), (1, 3)])
def test_missing_duplicate_or_unselected_rows_cannot_be_spooled(tmp_path, ids):
    raw = source(tmp_path)
    with pytest.raises(StorageError) as caught:
        pages._append_page(
            raw,
            transport([(None, "text", identity) for identity in ids]),
            ((1, 20), (2, 20)),
        )
    assert caught.value.code == "storage.busy" and caught.value.retryable
    assert raw.path.read_bytes() == b""


@pytest.mark.parametrize(
    "corruption", ["truncated", "extra", "oversized", "wrong-shape"]
)
def test_replay_checks_bounded_frame_shape_count_and_eof(tmp_path, corruption):
    raw = source(tmp_path, count=1)
    raw.path.write_bytes(
        {
            "truncated": b'[null,"text"]',
            "extra": b'[null,"text"]\n[null,"extra"]\n',
            "oversized": b'"' + b"x" * 4096 + b'"\n',
            "wrong-shape": b"[null]\n",
        }[corruption]
    )
    with pytest.raises(StorageError) as caught:
        tuple(raw.iter_decoded())
    assert caught.value.code == "storage.integrity_failed"
    raw.path.rename(raw.path.with_suffix(".closed"))


def test_spool_is_create_only_and_append_ceiling_is_enforced_before_write(tmp_path):
    raw = source(tmp_path, count=1)
    with pytest.raises(FileExistsError):
        pages._create_spools((raw,))
    with pytest.raises(StorageError):
        pages._append_page(raw, transport([(None, "x" * 4096, 1)]), ((1, 1),))
    assert raw.path.read_bytes() == b""
    raw.path.rename(raw.path.with_suffix(".closed"))
