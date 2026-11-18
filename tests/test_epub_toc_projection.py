"""Provider TOC parity with span-backed titles, paths and ancestor targets."""

from contextlib import ExitStack
from io import BytesIO
import hashlib
import json
from random import Random
import tracemalloc

import pytest

from app.services.content_providers.epub.artifact_codec import (
    canonical_json_bytes,
    epub_package_from_payload,
)
from app.services.content_providers.epub.fragment_index import CanonicalFragmentIndex
from app.services.content_providers.epub.manifest_spans import validate_manifest
from app.services.content_providers.epub.package_spans import validate_package
from app.services.content_providers.epub.span_json import JsonWriter
from app.services.content_providers.epub.toc_projection import project_toc
from app.services.content_providers.epub_provider import EpubLoadResult, EpubProvider
from app.services.core.managed_storage import StorageError


def node(id, href=None, children=()):
    return {
        "id": str(id),
        "title": "Title " + str(id),
        "href": href,
        "children": list(children),
    }


def package(toc, opf="OEBPS"):
    return {
        "manifest": [],
        "spine": [],
        "opf_path": "OEBPS/book.opf",
        "opf_dir": opf,
        "toc": toc,
    }


def project(tmp_path, articles, toc, *, opf="OEBPS", maximum=32 * 1024**2):
    raw_package = package(toc, opf)
    raw_manifest = {
        "artifact_key": "a" * 64,
        "source_item_id": "book",
        "articles": articles,
        "images": [],
    }
    for name, value in (("package", raw_package), ("directory", raw_manifest)):
        (tmp_path / (name + ".json")).write_bytes(canonical_json_bytes(value))
    output = BytesIO()
    with ExitStack() as owners:
        directory, content = [
            owners.enter_context(
                CanonicalFragmentIndex(
                    tmp_path / (name + ".json"),
                    tmp_path / (name + ".sqlite"),
                    max_index_bytes=16 * 1024**2,
                )
            )
            for name in ("directory", "package")
        ]
        scratch = owners.enter_context((tmp_path / "path.bin").open("w+b", buffering=0))
        project_toc(
            directory,
            validate_manifest(directory),
            content,
            validate_package(content),
            output=JsonWriter(output, maximum=maximum),
            path_scratch=scratch,
            maximum_path_bytes=4 * 1024**2,
        )
    expected = EpubProvider()._build_toc_from_load(
        EpubLoadResult(
            "book.epub", epub_package_from_payload(raw_package), tuple(articles), {}
        ),
        "book",
    )
    assert json.loads(output.getvalue()) == expected
    assert not list(tmp_path.glob("*.sqlite"))
    return expected


def write_deep_package(path, depth):
    with path.open("wb") as output:
        output.write(
            b'{"manifest":[],"opf_dir":"OEBPS","opf_path":"book.opf","spine":[],"toc":['
        )
        for _ in range(depth):
            output.write(b'{"children":[')
        for ordinal in reversed(range(depth)):
            output.write(
                b'],"href":'
                + canonical_json_bytes("#f" if ordinal else "a")
                + b',"id":"n","title":"T"}'
            )
        output.write(b"]}")


def test_deep_toc_uses_disk_parent_links_and_releases_ancestor_rows(tmp_path):
    depth = 2000
    (tmp_path / "directory.json").write_bytes(
        canonical_json_bytes(
            {
                "artifact_key": "a" * 64,
                "source_item_id": "book",
                "images": [],
                "articles": [{"document_path": "a", "unit_model_version": 8}],
            }
        )
    )
    write_deep_package(tmp_path / "package.json", depth)
    expected = hashlib.sha256(b"[")
    for ordinal in range(depth):
        expected.update(
            b'{"id":"n","title":"T","href":'
            + canonical_json_bytes("#f" if ordinal else "a")
            + b',"children":['
        )
    for ordinal in reversed(range(depth)):
        expected.update(
            b"]"
            + (b',"fragment":"f"' if ordinal else b"")
            + b',"source_id":"epub:book@u8:0","chapter_index":0}'
        )
    expected.update(b"]")
    with ExitStack() as owners:
        directory, content = [
            owners.enter_context(
                CanonicalFragmentIndex(
                    tmp_path / (name + ".json"),
                    tmp_path / (name + ".sqlite"),
                    max_index_bytes=8 * 1024**2,
                )
            )
            for name in ("directory", "package")
        ]
        writer = JsonWriter(
            owners.enter_context((tmp_path / "toc.out").open("wb")), maximum=4 * 1024**2
        )
        scratch = owners.enter_context((tmp_path / "path.bin").open("w+b", buffering=0))
        tracemalloc.start()
        try:
            project_toc(
                directory,
                validate_manifest(directory),
                content,
                validate_package(content),
                output=writer,
                path_scratch=scratch,
                maximum_path_bytes=1024,
            )
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        assert writer.digest.hexdigest() == expected.hexdigest()
        assert peak < 2 * 1024**2
        assert (
            directory.connection.execute("SELECT count(*) FROM reader_toc").fetchone()[
                0
            ]
            == 0
        )
    assert not list(tmp_path.glob("*.sqlite"))


@pytest.mark.parametrize("stage", ["paths", "ancestors", "readonly"])
def test_real_sqlite_projection_failures_leave_only_caller_owned_partial_output(
    tmp_path, stage
):
    articles = (
        [{"document_path": f"chapter-{ordinal}"} for ordinal in range(1200)]
        if stage == "paths"
        else [{"document_path": "a"}]
    )
    (tmp_path / "directory.json").write_bytes(
        canonical_json_bytes(
            {
                "artifact_key": "a" * 64,
                "source_item_id": "book",
                "articles": articles,
                "images": [],
            }
        )
    )
    write_deep_package(tmp_path / "package.json", 1800 if stage == "ancestors" else 1)

    class CappedConnection:
        def __init__(self, connection):
            self.connection = connection
            self.completed = 0

        def executescript(self, text):
            result = self.connection.executescript(text)
            maximum = self.connection.execute("PRAGMA page_count").fetchone()[0]
            self.connection.execute(f"PRAGMA max_page_count={maximum}")
            if stage == "readonly":
                self.connection.execute("PRAGMA query_only=ON")
            return result

        def execute(self, text, parameters=()):
            result = self.connection.execute(text, parameters)
            if text.startswith(
                "INSERT INTO reader_toc"
                if stage == "ancestors"
                else "INSERT INTO reader_paths"
            ):
                self.completed += 1
            return result

    with ExitStack() as owners:
        directory, content = [
            owners.enter_context(
                CanonicalFragmentIndex(
                    tmp_path / (name + ".json"),
                    tmp_path / (name + ".sqlite"),
                    max_index_bytes=8 * 1024**2,
                )
            )
            for name in ("directory", "package")
        ]
        manifest, context = validate_manifest(directory), validate_package(content)
        probe = CappedConnection(directory.connection)
        directory.connection = probe
        with pytest.raises(StorageError) as error:
            project_toc(
                directory,
                manifest,
                content,
                context,
                output=JsonWriter(BytesIO(), maximum=4 * 1024**2),
                path_scratch=owners.enter_context((tmp_path / "path.bin").open("w+b")),
                maximum_path_bytes=1024,
            )
        assert error.value.code == (
            "storage.local_io_failed"
            if stage == "readonly"
            else "storage.capacity_exhausted"
        )
        if stage != "readonly":
            assert error.value.retryable and probe.completed > 0
    assert not list(tmp_path.glob("*.sqlite"))


def test_explicit_fragment_overrides_ordinary_first_wins_and_inheritance(tmp_path):
    articles = [
        {
            "title": "One",
            "document_path": "OEBPS/a.xhtml",
            "href": "a.xhtml",
            "unit_model_version": 1,
        },
        {
            "title": "Two",
            "document_path": "OEBPS/a.xhtml",
            "start_fragment": "f",
            "toc_href": "a.xhtml#f",
            "unit_model_version": 7,
        },
        {
            "title": "Three",
            "document_path": "OEBPS/a.xhtml",
            "start_fragment": "f",
            "href": "other.xhtml",
            "unit_model_version": 8,
        },
        {
            "title": "Four",
            "document_path": "OEBPS/other.xhtml",
            "unit_model_version": 8,
        },
    ]
    toc = [
        node(
            "exact",
            "OEBPS/a.xhtml#f",
            [
                node("fragment-only", "#missing"),
                node(
                    "intermediate",
                    None,
                    [
                        node("inherited", "unknown.xhtml#x"),
                        node("unmapped", "unknown.xhtml"),
                    ],
                ),
            ],
        ),
        node("relative", "a.xhtml#f"),
        node("plain", "a.xhtml"),
        node("empty-fragment", "a.xhtml#"),
        node("late-ordinary", "other.xhtml"),
        node("unmatched", "#f"),
    ]
    expected = project(tmp_path, articles, toc)
    assert expected[0]["chapter_index"] == 2
    assert expected[0]["children"][0]["chapter_index"] == 2
    assert "source_id" not in expected[0]["children"][1]
    assert expected[0]["children"][1]["children"][0]["chapter_index"] == 2
    assert "source_id" not in expected[0]["children"][1]["children"][1]
    assert expected[2]["source_id"] == "epub:book:0"
    assert "fragment" not in expected[3]
    assert expected[4]["chapter_index"] == 2


@pytest.mark.parametrize(
    "opf",
    [
        "",
        "/",
        "//",
        "///",
        "OEBPS",
        "OEBPS/",
        "/OEBPS/",
        "../base",
        "a/../b",
        "a\\b",
        "文/🍀",
    ],
)
def test_provider_alias_normalization_and_literal_href_rules(tmp_path, opf):
    values = [
        "a.xhtml",
        "./a.xhtml",
        "a/../b.xhtml",
        "../a.xhtml",
        "/a.xhtml",
        "//a.xhtml",
        "///a.xhtml",
        "a\\b.xhtml",
        "文/🍀",
        "a.xhtml#f/../g",
        "a.xhtml#literal%20fragment",
    ]
    articles = [
        {
            "title": str(i),
            "document_path": value,
            "source_id": value + "-source",
            "href": value,
            "start_fragment": "frag/../x\\y",
            "unit_model_version": i % 2 + 7,
        }
        for i, value in enumerate(values)
    ]
    toc = [node(str(i), value) for i, value in enumerate(values)]
    toc += [
        node("full" + str(i), opf + "/" + value + "#frag/../x\\y")
        for i, value in enumerate(values)
    ]
    toc += [
        node("fragment" + str(i), value + "#frag/../x\\y")
        for i, value in enumerate(values)
    ]
    project(tmp_path, articles, toc, opf=opf)


def test_empty_package_toc_falls_back_to_all_descriptors_without_unit_filtering(
    tmp_path,
):
    expected = project(
        tmp_path,
        [
            {"title": "", "document_path": "", "source_id": "source.xhtml"},
            {
                "title": "Second",
                "href": "not-used-in-fallback",
                "unit_model_version": 1,
            },
            {"unit_model_version": 7, "source_id": ""},
        ],
        [],
    )
    assert expected[0]["title"] == "Chapter 1" and expected[0]["href"] == "source.xhtml"
    assert expected[1]["href"] is None and expected[1]["source_id"] == "epub:book:1"
    assert expected[2]["href"] == "" and expected[2]["title"] == "Chapter 3"


def test_nonempty_unmapped_package_toc_never_uses_article_title_fallback(tmp_path):
    expected = project(
        tmp_path,
        [{"title": "A", "document_path": "a.xhtml"}],
        [node("not-mapped", "missing.xhtml")],
    )
    assert expected == [
        {
            "id": "not-mapped",
            "title": "Title not-mapped",
            "href": "missing.xhtml",
            "children": [],
        }
    ]


@pytest.mark.parametrize("seed", range(10))
def test_generated_nested_tocs_match_complete_provider_projection(tmp_path, seed):
    random = Random(seed)
    paths = [
        "a",
        "b",
        "OEBPS/a",
        "OEBPS/b",
        "../a",
        "./a",
        "a/../b",
        "a\\b",
        "a#x",
        "a#x/y",
        "/a",
        "//a",
        "",
        "文",
    ]
    fragments = ["", "x", "y", "x/y", "文", "x\\y"]
    articles = []
    for ordinal in range(12):
        entry = {"title": str(ordinal), "unit_model_version": random.choice([1, 2, 8])}
        for field in (
            "document_path",
            "source_id",
            "href",
            "toc_href",
            "start_fragment",
        ):
            if random.randrange(3):
                entry[field] = random.choice(
                    fragments if field == "start_fragment" else paths
                )
        articles.append(entry)

    def tree(depth):
        return [
            node(
                str(random.randrange(100000)),
                random.choice(paths) + random.choice(["", "#x", "#y", "#", "#x/y"]),
                tree(depth - 1) if depth else [],
            )
            for _ in range(random.randrange(1, 4))
        ]

    project(
        tmp_path,
        articles,
        tree(3),
        opf=random.choice(["", "OEBPS", "/OEBPS/", "a/..", "//", "./"]),
    )


def test_giant_title_fragment_and_path_are_not_assembled(tmp_path):
    # The package and descriptor share one giant exact fragment. A second entry
    # inherits that target without a matching physical document path.
    repeated = b"x/" * (16 * 1024)
    for name in ("directory", "package"):
        with (tmp_path / (name + ".json")).open("wb") as output:
            if name == "directory":
                output.write(
                    b'{"articles":[{"document_path":"a.xhtml","start_fragment":"'
                )
            else:
                output.write(
                    b'{"manifest":[],"opf_dir":"OEBPS","opf_path":"book.opf","spine":[],"toc":[{"children":[{"children":[],"href":"#child","id":"child","title":"Child"}],"href":"a.xhtml#'
                )
            for _ in range(128):
                output.write(repeated)
            if name == "directory":
                output.write(
                    b'","title":"Chapter","unit_model_version":8}],"artifact_key":"'
                    + b"a" * 64
                    + b'","images":[],"source_item_id":"book"}'
                )
            else:
                output.write(b'","id":"parent","title":"')
                for _ in range(128):
                    output.write(repeated)
                output.write(b'"}]}')
    tracemalloc.start()
    try:
        with ExitStack() as owners:
            directory, content = [
                owners.enter_context(
                    CanonicalFragmentIndex(
                        tmp_path / (name + ".json"),
                        tmp_path / (name + ".sqlite"),
                        max_index_bytes=1024**2,
                    )
                )
                for name in ("directory", "package")
            ]
            scratch = owners.enter_context(
                (tmp_path / "path.bin").open("w+b", buffering=0)
            )
            sink = owners.enter_context((tmp_path / "toc.json").open("wb", buffering=0))
            writer = JsonWriter(sink, maximum=32 * 1024**2)
            project_toc(
                directory,
                validate_manifest(directory),
                content,
                validate_package(content),
                output=writer,
                path_scratch=scratch,
                maximum_path_bytes=16 * 1024**2,
            )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 4 * 1024**2
    result = json.loads((tmp_path / "toc.json").read_bytes())
    assert (
        result[0]["source_id"]
        == result[0]["children"][0]["source_id"]
        == "epub:book@u8:0"
    )
    assert result[0]["fragment"] == repeated.decode() * 128
    assert not list(tmp_path.glob("*.sqlite"))


def test_output_capacity_failure_leaves_ownership_with_caller(tmp_path):
    with pytest.raises(StorageError) as error:
        project(
            tmp_path,
            [{"title": "One", "document_path": "a"}],
            [node("one", "a")],
            maximum=20,
        )
    assert error.value.code == "storage.capacity_exhausted" and error.value.retryable
    assert not list(tmp_path.glob("*.sqlite"))
