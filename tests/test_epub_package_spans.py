"""Package-codec acceptance and caller-owned, bounded TOC span traversal."""

from dataclasses import FrozenInstanceError, fields
from io import BytesIO
import json
from pathlib import Path
import tracemalloc

import pytest

from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    canonical_json_bytes,
    epub_package_from_payload,
)
from app.services.content_providers.epub.fragment_index import (
    CanonicalFragmentIndex,
    JsonSpan,
)
from app.services.content_providers.epub.package_spans import (
    PackageSpans,
    iter_toc_events,
    validate_package,
)

_MISSING = object()
_REQUIRED_STRINGS = (
    ("opf_path",),
    ("opf_dir",),
    *(
        (collection, 0, name)
        for collection in ("manifest", "spine")
        for name in ("item_id", "href", "normalized_path")
    ),
    ("toc", 0, "id"),
    ("toc", 0, "title"),
    ("toc", 0, "children", 0, "id"),
    ("toc", 0, "children", 0, "title"),
)
_OPTIONAL_STRINGS = (
    ("title",),
    ("layout",),
    ("cover_resource_id",),
    ("manifest", 0, "media_type"),
    ("spine", 0, "media_type"),
    ("toc", 0, "href"),
    ("toc", 0, "children", 0, "href"),
)
_ARRAYS = (
    ("manifest",),
    ("spine",),
    ("toc",),
    ("manifest", 0, "properties"),
    ("toc", 0, "children"),
    ("toc", 0, "children", 0, "children"),
)


def node(identifier, children=None):
    return {
        "id": identifier,
        "title": f"Title {identifier}",
        "href": "chapter.xhtml#" + identifier,
        "children": [] if children is None else children,
    }


def package():
    resource = {
        "item_id": "chapter",
        "href": "chapter.xhtml",
        "normalized_path": "OEBPS/chapter.xhtml",
        "media_type": "application/xhtml+xml",
    }
    return {
        "opf_path": "OEBPS/book.opf",
        "opf_dir": "OEBPS",
        "title": "Book",
        "layout": "reflowable",
        "cover_resource_id": None,
        "manifest": [{**resource, "properties": ["nav", ""]}],
        "spine": [{**resource, "linear": True}],
        "toc": [node("a", [node("b")]), node("c")],
    }


def replace(payload, path, value):
    parent = payload
    for key in path[:-1]:
        parent = parent[key]
    if value is _MISSING:
        del parent[path[-1]]
    else:
        parent[path[-1]] = value


def open_index(tmp_path, payload):
    source = tmp_path / "package.json"
    source.write_bytes(canonical_json_bytes(payload))
    return CanonicalFragmentIndex(
        source, tmp_path / "index.sqlite", max_index_bytes=16 * 1024**2
    )


def decoded(index, span):
    output = BytesIO()
    index.copy(span, output)
    return json.loads(output.getvalue())


def assert_acceptance(tmp_path, payload, accepted):
    if accepted:
        expected = epub_package_from_payload(payload)
    else:
        with pytest.raises(EpubArtifactCodecError):
            epub_package_from_payload(payload)
    owner = open_index(tmp_path, payload)
    with owner as index:
        handles = tuple(index._handles)
        if accepted:
            result = validate_package(index)
            assert result.opf_dir == index.field(index.root, "opf_dir")
            assert result.toc == index.field(index.root, "toc")
            assert decoded(index, result.opf_dir) == expected.opf_dir
            assert decoded(index, result.toc) == payload["toc"]
        else:
            with pytest.raises(EpubArtifactCodecError):
                validate_package(index)
        # Even failure inside a manifest/property cursor must release it now,
        # not merely when the caller eventually closes its index.
        assert tuple(index._handles) == handles
        assert index.connection.execute("SELECT 1").fetchone() == (1,)
        assert owner.path.exists()
    assert owner.source.exists() and not owner.path.exists()
    assert not owner._handles


@pytest.mark.parametrize("path", _REQUIRED_STRINGS)
@pytest.mark.parametrize(
    "value",
    [_MISSING, None, False, 1, 1.5, [], {}, ""],
    ids=["missing", "null", "bool", "int", "float", "array", "object", "empty"],
)
def test_required_strings_match_codec(tmp_path, path, value):
    payload = package()
    replace(payload, path, value)
    assert_acceptance(tmp_path, payload, path == ("opf_dir",) and value == "")


@pytest.mark.parametrize("value", [" ", "\x00", '\n\\"', "文🍀"])
def test_nonempty_strings_are_not_trimmed_or_normalized(tmp_path, value):
    payload = package()
    for path in _REQUIRED_STRINGS + _OPTIONAL_STRINGS:
        replace(payload, path, value)
    assert_acceptance(tmp_path, payload, True)


@pytest.mark.parametrize("path", _OPTIONAL_STRINGS)
@pytest.mark.parametrize(
    "value",
    [_MISSING, None, "", "text", False, 1, 1.5, [], {}],
    ids=["missing", "null", "empty", "text", "bool", "int", "float", "array", "object"],
)
def test_optional_strings_match_codec(tmp_path, path, value):
    payload = package()
    replace(payload, path, value)
    accepted = value is _MISSING or value is None or isinstance(value, str)
    assert_acceptance(tmp_path, payload, accepted)


@pytest.mark.parametrize("path", _ARRAYS)
@pytest.mark.parametrize(
    "value",
    [_MISSING, None, False, 0, "", {}, []],
    ids=["missing", "null", "bool", "int", "string", "object", "empty-list"],
)
def test_required_collections_match_codec(tmp_path, path, value):
    payload = package()
    replace(payload, path, value)
    assert_acceptance(tmp_path, payload, isinstance(value, list))


@pytest.mark.parametrize(
    "path", [("manifest",), ("spine",), ("toc",), ("toc", 0, "children")]
)
@pytest.mark.parametrize("value", [None, False, 1, "text", [], {}])
def test_bad_entries_after_valid_entries_are_not_dropped(tmp_path, path, value):
    payload = package()
    target = payload
    for key in path:
        target = target[key]
    target.append(value)
    assert_acceptance(tmp_path, payload, False)


@pytest.mark.parametrize("value", [None, False, 1, [], {}, "", "arbitrary-property"])
def test_every_manifest_property_must_be_a_string(tmp_path, value):
    payload = package()
    payload["manifest"][0]["properties"].append(value)
    assert_acceptance(tmp_path, payload, isinstance(value, str))


@pytest.mark.parametrize(
    "value",
    [_MISSING, None, False, True, 0, -1, 0.5, "", "false", [], [0], {}, {"a": []}],
)
def test_spine_linear_accepts_every_json_type_and_absence(tmp_path, value):
    payload = package()
    replace(payload, ("spine", 0, "linear"), value)
    assert_acceptance(tmp_path, payload, True)
    assert epub_package_from_payload(payload).spine[0].linear == (
        True if value is _MISSING else bool(value)
    )


def test_unknown_fields_are_ignored_at_every_level_without_provider_policy(tmp_path):
    payload = package()
    ignored = {"children": [False, {}], "title": [], "properties": None}
    for target in (
        payload,
        payload["manifest"][0],
        payload["spine"][0],
        payload["toc"][0],
        payload["toc"][0]["children"][0],
        payload["toc"][1],
    ):
        target["unknown"] = ignored
    payload["children"] = False
    payload["resources_by_path"] = [None]
    payload["manifest"][0]["children"] = "not a list"
    payload["spine"][0]["properties"] = [False]
    payload["toc"][0]["media_type"] = {"not": "a string"}
    # The codec checks types, not path safety, ID uniqueness, resource existence,
    # layout/property enums, or TOC normalization. Those are not this seam's job.
    payload["opf_dir"] = "../unsafe\\path"
    payload["layout"] = "unknown-layout"
    payload["cover_resource_id"] = "missing-resource"
    payload["manifest"].append({**payload["manifest"][0], "href": "../changed"})
    payload["spine"].append({**payload["spine"][0], "item_id": "not-in-manifest"})
    payload["toc"].append(node("a"))
    assert_acceptance(tmp_path, payload, True)


def test_minimal_package_and_empty_toc_return_a_small_frozen_snapshot(tmp_path):
    payload = {
        "manifest": [],
        "spine": [],
        "toc": [],
        "opf_path": "book.opf",
        "opf_dir": "",
    }
    assert_acceptance(tmp_path, payload, True)
    with open_index(tmp_path, payload) as index:
        result = validate_package(index)
        assert isinstance(result, PackageSpans)
        assert [field.name for field in fields(result)] == ["opf_dir", "toc"]
        assert isinstance(result.opf_dir, JsonSpan) and isinstance(result.toc, JsonSpan)
        with pytest.raises(FrozenInstanceError):
            result.opf_dir = result.toc
        assert list(iter_toc_events(index, result.toc)) == []


@pytest.mark.parametrize("payload", [None, False, 0, "", [], [None]])
def test_nonobject_package_is_rejected(tmp_path, payload):
    with pytest.raises(AttributeError):  # The old codec expects a Mapping caller.
        epub_package_from_payload(payload)
    with open_index(tmp_path, payload) as index:
        with pytest.raises(EpubArtifactCodecError):
            validate_package(index)


def test_toc_event_order_is_exact_depth_first_and_ignores_other_objects(tmp_path):
    payload = package()
    payload["toc"] = [
        node("a", [node("b"), node("c", [node("d"), node("e")])]),
        node("f", [node("g")]),
        node("h"),
    ]
    payload["toc"][0]["ignored"] = {"children": [node("not-in-toc")]}
    with open_index(tmp_path, payload) as index:
        result = validate_package(index)
        actual = [
            (enter, decoded(index, index.field(span, "id")))
            for enter, span in iter_toc_events(index, result.toc)
        ]
        assert actual == [
            (True, "a"),
            (True, "b"),
            (False, "b"),
            (True, "c"),
            (True, "d"),
            (False, "d"),
            (True, "e"),
            (False, "e"),
            (False, "c"),
            (False, "a"),
            (True, "f"),
            (True, "g"),
            (False, "g"),
            (False, "f"),
            (True, "h"),
            (False, "h"),
        ]


def test_early_event_exit_never_takes_index_ownership(tmp_path):
    owner = open_index(tmp_path, package())
    with owner as index:
        result = validate_package(index)
        handles = tuple(index._handles)
        events = iter_toc_events(index, result.toc)
        assert next(events) == (True, index.child_at(result.toc, 0))
        assert tuple(index._handles) == handles
        events.close()
        assert tuple(index._handles) == handles
        assert validate_package(index) == result
        # Also leave a suspended generator when its caller's context exits.
        events = iter_toc_events(index, result.toc)
        next(events)
    assert owner.source.exists() and not owner.path.exists() and not owner._handles
    events.close()  # No delayed cursor finalizer may touch the now closed DB.


def test_giant_selected_strings_and_ignored_scalars_are_never_read_or_assembled(
    tmp_path, monkeypatch
):
    source = tmp_path / "package.json"
    part = ("文 " * 8192).encode("utf-8")
    repeats = 64
    prefixes = (
        b'"manifest":[{"href":"',
        b'","item_id":"item","normalized_path":"chapter.xhtml","properties":["","',
        b'"]}],"opf_dir":"',
        b'","opf_path":"book.opf","spine":[{"href":"',
        b'","item_id":"item","linear":"',
        b'","normalized_path":"chapter.xhtml"}],"title":"',
        b'","toc":[{"children":[],"href":"',
        b'","id":"node","title":"',
        b'"}],"unknown":"',
    )
    with source.open("wb") as output:
        output.write(b'{"ignored":')
        output.write(b"8" * 20000)  # No int conversion, even beyond its digit guard.
        output.write(b",")
        for prefix in prefixes:
            output.write(prefix)
            for _ in range(repeats):
                output.write(part)
        output.write(b'"}')
    assert source.stat().st_size > 16 * 1024**2
    with CanonicalFragmentIndex(
        source, tmp_path / "index.sqlite", max_index_bytes=1024**2
    ) as index:

        def forbidden(*args, **kwargs):
            raise AssertionError("package validation must use spans, not read payloads")

        with monkeypatch.context() as patch:
            for method in ("string_chunks", "raw_chunks", "copy"):
                patch.setattr(index, method, forbidden)
            patch.setattr(json, "loads", forbidden)
            patch.setattr(Path, "open", forbidden)
            # Measure this helper, not the separately tested canonical scanner.
            tracemalloc.start()
            try:
                result = validate_package(index)
                assert result.opf_dir.size == len(part) * repeats + 2
                assert sum(1 for _ in iter_toc_events(index, result.toc)) == 2
                _, peak = tracemalloc.get_traced_memory()
            finally:
                tracemalloc.stop()
    assert peak < 256 * 1024
    assert source.exists() and not (tmp_path / "index.sqlite").exists()


@pytest.mark.parametrize("collection", ["manifest", "spine", "toc", "properties"])
def test_broad_collections_do_not_accumulate_entries(tmp_path, collection):
    source = tmp_path / "package.json"
    count = 4000
    resource = package()["manifest"][0]
    prefix, entry, suffix = {
        "manifest": (
            b'{"manifest":[',
            canonical_json_bytes(resource),
            b'],"opf_dir":"","opf_path":"book.opf","spine":[],"toc":[]}',
        ),
        "spine": (
            b'{"manifest":[],"opf_dir":"","opf_path":"book.opf","spine":[',
            canonical_json_bytes(package()["spine"][0]),
            b'],"toc":[]}',
        ),
        "toc": (
            b'{"manifest":[],"opf_dir":"","opf_path":"book.opf","spine":[],"toc":[',
            canonical_json_bytes(node("entry")),
            b"]}",
        ),
        "properties": (
            b'{"manifest":[{"href":"a","item_id":"a","normalized_path":"a","properties":[',
            b'"property"',
            b']}],"opf_dir":"","opf_path":"book.opf","spine":[],"toc":[]}',
        ),
    }[collection]
    with source.open("wb") as output:
        output.write(prefix)
        for ordinal in range(count):
            if ordinal:
                output.write(b",")
            output.write(entry)
        output.write(suffix)
    with CanonicalFragmentIndex(
        source, tmp_path / "index.sqlite", max_index_bytes=32 * 1024**2
    ) as index:
        tracemalloc.start()
        try:
            result = validate_package(index)
            entered = sum(enter for enter, _ in iter_toc_events(index, result.toc))
            assert entered == (count if collection == "toc" else 0)
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
    assert peak < 256 * 1024


def deep_index(tmp_path, depth, leaf):
    source = tmp_path / "package.json"
    with source.open("wb") as output:
        output.write(
            b'{"manifest":[],"opf_dir":"","opf_path":"book.opf","spine":[],"toc":['
        )
        for _ in range(depth - 1):
            output.write(b'{"children":[')
        output.write(canonical_json_bytes(leaf))
        for _ in range(depth - 1):
            output.write(b'],"href":null,"id":"branch","title":"Branch"}')
        output.write(b"]}")
    return CanonicalFragmentIndex(
        source, tmp_path / "index.sqlite", max_index_bytes=16 * 1024**2
    )


def test_deep_toc_uses_no_python_recursion_or_depth_sized_stack(tmp_path):
    # This helper accepts deeper trees than the recursive codec; this is NOT a
    # claim that the existing provider or future TOC mapper supports such books.
    depth = 1800
    with deep_index(tmp_path, depth, node("leaf")) as index:
        tracemalloc.start()
        try:
            result = validate_package(index)
            count = 0
            for enter, span in iter_toc_events(index, result.toc):
                assert span.kind == "object"
                assert enter == (count < depth)
                count += 1
            assert count == depth * 2
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
    assert peak < 256 * 1024


@pytest.mark.parametrize(
    "leaf",
    [
        None,
        {"children": [], "id": "missing-title"},
        {"id": "x", "title": "No children"},
    ],
)
def test_malformed_deep_children_and_missing_fields_fail_without_recursion(
    tmp_path, leaf
):
    owner = deep_index(tmp_path, 1200, leaf)
    with owner as index:
        handles = tuple(index._handles)
        with pytest.raises(EpubArtifactCodecError):
            validate_package(index)
        assert tuple(index._handles) == handles
        assert index.connection.execute("SELECT 1").fetchone() == (1,)
    assert owner.source.exists() and not owner.path.exists() and not owner._handles
