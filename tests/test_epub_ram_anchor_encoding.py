"""Canonical bytes and fallback contracts for builtin RAM anchor arrays."""

import pytest

from app.services.content_providers.epub.artifact_codec import (
    _AnchorEncodingCache,
    iter_canonical_json_bytes,
)


def field_bytes(value):
    return b"".join(
        iter_canonical_json_bytes({"previous_sentence_anchor_pairs": value})
    )


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (
            [None, -(2**63), 2**63 - 1],
            b'{"previous_sentence_anchor_pairs":[null,-9223372036854775808,9223372036854775807]}',
        ),
        (((0, 0), [7, 9]), b'{"previous_sentence_anchor_pairs":[[0,0],[7,9]]}'),
    ],
)
def test_ram_arrays_preserve_literal_bytes(value, expected):
    assert field_bytes(value) == expected


def test_same_cache_observes_flat_and_nested_mutation():
    cache = _AnchorEncodingCache()
    flat = [0, 1]
    assert cache.encoded(flat) == b"[0,1]"
    flat[1] = 8
    assert cache.encoded(flat) == b"[0,8]"
    pair = [2, 3]
    outer_tuple = (pair,)
    assert cache.encoded(outer_tuple) == b"[[2,3]]"
    pair[1] = 9
    assert cache.encoded(outer_tuple) == b"[[2,9]]"


def test_unsupported_bulk_shapes_keep_scalar_values_and_refusals():
    for value, expected in (
        ([False], b'{"previous_sentence_anchor_pairs":[false]}'),
        ([2**63], b'{"previous_sentence_anchor_pairs":[9223372036854775808]}'),
        ([{"other": 1}], b'{"previous_sentence_anchor_pairs":[{"other":1}]}'),
    ):
        assert field_bytes(value) == expected
    with pytest.raises(ValueError):
        field_bytes([float("nan")])


def test_nested_list_subclass_is_not_replayed_for_bulk_eligibility():
    class OncePair(list):
        seen = False

        def __iter__(self):
            if self.seen:
                raise AssertionError("nested sequence producer was replayed")
            self.seen = True
            yield from super().__iter__()

    assert field_bytes([OncePair([3, 4])]) == (
        b'{"previous_sentence_anchor_pairs":[[3,4]]}'
    )


def test_array_beyond_bulk_eligibility_is_complete_not_capped():
    values = [0] * 65537
    assert field_bytes(values) == (
        b'{"previous_sentence_anchor_pairs":[' + b"0," * 65536 + b"0]}"
    )


@pytest.mark.parametrize("nested", [False, True], ids=["outer", "nested"])
def test_foreign_list_metaclass_equality_is_not_part_of_bulk_admission(nested):
    class ComparisonTrap(type):
        __hash__ = type.__hash__

        def __eq__(cls, other):
            if other is list or other is tuple:
                raise AssertionError("metaclass equality hook was called")
            return type.__eq__(cls, other)

    class ForeignList(list, metaclass=ComparisonTrap):
        pass

    foreign = ForeignList([3, 4])
    value = [foreign] if nested else foreign
    expected = (
        b'{"previous_sentence_anchor_pairs":[[3,4]]}'
        if nested
        else b'{"previous_sentence_anchor_pairs":[3,4]}'
    )
    assert field_bytes(value) == expected
