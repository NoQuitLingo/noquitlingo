from __future__ import annotations

import gzip
import hashlib
import io
import json
import pickle
import asyncio
import random

from app.services.content_providers.epub import (
    document_parser,
    artifact as artifact_module,
)
from app.services.content_providers.epub.scratch import EpubScratch
from app.services.content.reading.epub_worker import epub_worker_slot

import pytest

from app.services.content_providers.epub.access_scan import (
    scan_access_metadata,
    _CanonicalReader,
)
from app.services.content_providers.epub.artifact import build_parsed_epub_artifact
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    iter_artifact_envelope_bytes,
)
from app.services.content_providers.epub.artifact_store import (
    FilesystemEpubArtifactStore,
)
from app.services.content_providers.epub.document_spool import EpubDocumentSpool
from app.services.content_providers.epub.package_reader import read_epub_package
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)


@pytest.fixture
def artifacts(tmp_path):
    source = write_epub_fixture(
        tmp_path / "book.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id=f"chapter{i}",
                    href=f"Text/{i}.xhtml",
                    title=f"Chapter {i}",
                    body=f"<h1>Chapter {i}</h1><p>First sentence. Second sentence. 第三句。</p>",
                )
                for i in range(3)
            ],
            spine_ids=[f"chapter{i}" for i in range(3)],
        ),
    )
    package = read_epub_package(source)
    return (
        build_parsed_epub_artifact(package),
        build_parsed_epub_artifact(package, spill_documents=True),
    )


def test_spilling_documents_preserves_exact_artifact_identity(artifacts):
    normal, spilled = artifacts
    assert isinstance(spilled.documents, EpubDocumentSpool)
    assert normal.artifact_key == spilled.artifact_key
    assert b"".join(iter_artifact_envelope_bytes(normal)) == b"".join(
        iter_artifact_envelope_bytes(spilled)
    )
    # Repeated passes must not consume the spool or retain decoded documents.
    assert list(normal.documents) == list(spilled.documents)
    assert list(normal.documents) == list(spilled.documents)


def test_access_scan_matches_codec_layout_without_whole_artifact_load(
    tmp_path, monkeypatch, artifacts
):
    artifact, _ = artifacts
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact, publish_access=False)
    path = store.root / artifact.artifact_key[:2] / f"{artifact.artifact_key}.json.gz"
    layouts = []
    list(iter_artifact_envelope_bytes(artifact, layout_callback=layouts.append))
    metadata, layout, _ = scan_access_metadata(path, artifact.artifact_key)
    assert layout == layouts[0]
    assert metadata.source_item_id == artifact.source_item_id
    assert len(metadata.articles) == len(artifact.articles)
    assert all("blocks" not in article for article in metadata.articles)

    def no_load(*args, **kwargs):
        pytest.fail("backfill must not decode the complete rich artifact")

    monkeypatch.setattr(store, "load", no_load)
    if store.can_publish_access_sidecars():
        assert store.backfill_access_sidecar(artifact.artifact_key).status == "created"


@pytest.mark.parametrize(
    "body",
    [
        "<style>:root { text-decoration:underline } :scope p:last-child { vertical-align:super } "
        "section:has(p:last-child) > p:first-child { font-weight:bold } "
        "p + p { font-style:italic } .hidden { display:none } "
        ".hide { visibility:hidden } .show { visibility:visible }</style>"
        "<section><p><span><span>First sentence.</span></span> Second sentence. 第三句。</p>"
        '<p class="hidden">Hidden legacy sentence.</p><p class="hide">Hidden <span class="show">Visible again.</span></p></section>',
        '<a name="chapter"/><h1>Chapter One</h1><p>One. Two. Three.</p>'
        '<div>Before <img src="image.png" alt="caption"/> after.</div>'
        '<h1 id="two">Chapter Two</h1><p>Four. Five. Six.</p>'
        '<ol start="4"><li>A sentence.<ul><li>Nested text.</li></ul>Tail.</li><li value="9">Last sentence.</li></ol>'
        "<pre>\n  indentation\n\tretained\n</pre><!-- not body text -->",
        '<h1>Broken markup</h1><p><a href="#n">One.<p>Two.</a> Three.</p>',
        'Loose text. Another sentence. Third sentence.<img src="image.png" alt="image"/>',
    ],
)
def test_disk_dom_and_record_spilling_preserve_canonical_bytes(
    tmp_path, monkeypatch, body
):
    source = write_epub_fixture(
        tmp_path / "parity.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="body", href="body.xhtml", title="Parity", body=body
                )
            ],
            spine_ids=["body"],
        ),
    )
    package = read_epub_package(source)
    normal = build_parsed_epub_artifact(package)
    monkeypatch.setattr(document_parser, "EPUB_DISK_DOM_THRESHOLD_BYTES", 0)
    monkeypatch.setattr(artifact_module, "EPUB_DISK_DOM_THRESHOLD_BYTES", 0)
    spilled = build_parsed_epub_artifact(package, spill_documents=True)
    assert normal.artifact_key == spilled.artifact_key
    assert b"".join(iter_artifact_envelope_bytes(normal)) == b"".join(
        iter_artifact_envelope_bytes(spilled)
    )
    from app.services.content.core.content_catalog_service import (
        _build_valid_epub_articles,
    )
    from app.services.content_providers.epub_provider import EpubProvider

    provider = EpubProvider()

    def project(value, indexing):
        return _build_valid_epub_articles(
            provider,
            "parity.epub",
            include_index_metadata=True,
            articles_payload=list(
                artifact_module.project_artifact_articles(value, for_indexing=indexing)
            ),
        )

    expected = project(normal, False)
    actual = project(spilled, True)
    assert expected == actual
    # No SQLite connection, handle or worker-private sequence may cross IPC.
    assert pickle.loads(pickle.dumps(actual)) == expected


def test_index_materialization_does_not_clone_whole_book_reports_per_unit(artifacts):
    from app.services.content.core.content_catalog_service import (
        _build_valid_epub_articles,
    )
    from app.services.content_providers.epub_provider import EpubProvider

    articles = list(
        artifact_module.project_artifact_articles(artifacts[1], for_indexing=True)
    )
    report = articles[0]["parse_report"]
    assert all(article["parse_report"] is report for article in articles)
    units = _build_valid_epub_articles(
        EpubProvider(),
        "book.epub",
        include_index_metadata=True,
        articles_payload=articles,
    )
    # A small report is enough to detect the alias break which becomes quadratic
    # for real books with thousands of physical documents and logical units.
    assert all(unit["epub_parse_report"] is report for unit in units)
    assert isinstance(
        units[0]["document_spans"][0]["previous_sentence_anchor_pairs"], list
    )
    assert pickle.loads(pickle.dumps(units)) == units
    json.dumps(units)  # The shared report is already plain JSON, not worker storage.


def test_reference_ledger_materializes_worker_private_values(artifacts, monkeypatch):
    from scripts.benchmarks._epub_reference_ledger import build_noquitlingo_ledger
    from pathlib import Path

    path = Path(artifacts[0].package.epub_path)
    normal = build_noquitlingo_ledger(path)
    monkeypatch.setattr(document_parser, "EPUB_DISK_DOM_THRESHOLD_BYTES", 0)
    monkeypatch.setattr(artifact_module, "EPUB_DISK_DOM_THRESHOLD_BYTES", 0)
    spilled = build_noquitlingo_ledger(path)
    normal.pop("elapsed_seconds")
    spilled.pop("elapsed_seconds")
    assert spilled == normal


def test_disk_dom_repeated_ancestors_do_not_repeat_parent_queries():
    from app.services.content_providers.epub.disk_dom import (
        dispose_dom,
        parse_disk_dom,
    )

    soup = parse_disk_dom(
        (
            "<html><body><div><div>" + "<p>A.</p>" * 16 + "</div></div></body></html>"
        ).encode()
    )
    try:
        paragraphs = soup.find_all("p")
        statements = []
        soup._dom.db.set_trace_callback(statements.append)
        for _ in range(4):
            for paragraph in paragraphs:
                names = []
                current = paragraph
                while current is not None:
                    names.append(current.name)
                    current = current.parent
                assert names == ["p", "div", "div", "body", "html", "[document]"]
        parent_queries = [
            sql
            for sql in statements
            if "".join(sql.upper().split()).startswith("SELECTPARENTFROMNODESWHEREID=")
        ]
        # Sixteen paragraphs + two wrappers + body/html/document, not one
        # SELECT per step of every repeated ancestry walk.
        assert len(parent_queries) <= 21
    finally:
        soup._dom.db.set_trace_callback(None)
        dispose_dom(soup)


def test_disk_dom_parent_metadata_survives_partial_unwrap_and_id_reuse(monkeypatch):
    from app.services.content_providers.epub.disk_dom import (
        dispose_dom,
        node_identity,
        parse_disk_dom,
    )

    soup = parse_disk_dom(
        b'<html><body><div id="outer"><span id="wrapper">'
        b'<b id="child">text</b></span></div></body></html>'
    )
    try:
        outer = soup.find(id="outer")
        wrapper = soup.find(id="wrapper")
        child = soup.find(id="child")
        text = child.contents[0]
        assert child.parent is wrapper and text.parent is child
        connection = soup._dom.db

        class FailDelete:
            def execute(self, sql, *args):
                if sql == "DELETE FROM nodes WHERE id=?":
                    raise RuntimeError("injected delete failure")
                return connection.execute(sql, *args)

        with monkeypatch.context() as change:
            change.setattr(soup._dom, "db", FailDelete())
            with pytest.raises(RuntimeError, match="injected delete failure"):
                wrapper.unwrap()
        # The UPDATE succeeded before DELETE failed: neither live proxy may
        # keep the old parent, and the still-present wrapper is not detached.
        assert child.parent is outer and wrapper.parent is outer
        child.clear()
        assert text.parent is None
        replacement = child.append("replacement")
        assert node_identity(replacement) == node_identity(text)
        assert replacement.parent is child and text.parent is child
    finally:
        dispose_dom(soup)


def test_disk_dom_parent_metadata_stays_bounded_and_retires_with_tree():
    from app.services.content_providers.epub.disk_dom import _Dom, dispose_dom

    dom = _Dom()
    try:
        parent = dom.add(None, "tag", "div")
        children = [dom.add(parent, "text", text="x") for _ in range(4097)]
        for child in children:
            assert dom.relative(child)._node_id == parent
        assert len(dom._parent_ids) <= 4096
        dispose_dom(dom.node(parent))
        assert not dom._parent_ids
    finally:
        dom.scratch.close()


@pytest.mark.parametrize("legacy", [True, False])
def test_disk_projection_reuses_only_current_ancestor_views(legacy):
    import gc

    from app.services.content_providers.epub.disk_dom import (
        dispose_dom,
        node_identity,
        parse_xhtml_dom,
    )

    count = 16
    soup = parse_xhtml_dom(
        (
            '<html xmlns="http://www.w3.org/1999/xhtml" id="outer"><body>'
            + "<div>" * 3
            + "<p><strong>A.</strong></p>" * count
            + "</div>" * 3
            + "</body></html>"
        ).encode(),
        from_encoding="utf-8",
        disk_backed=True,
    )
    node_queries = 0

    def count_node_queries(statement):
        nonlocal node_queries
        if "".join(statement.upper().split()).startswith(
            "SELECTKIND,NAME,ATTRS,TEXTFROMNODESWHEREID="
        ):
            node_queries += 1

    try:
        root = soup.find("body")
        wrapper_ids = [node_identity(tag) for tag in soup.find_all("div")]
        paths = document_parser._build_tag_paths(root)
        soup._dom.db.set_trace_callback(count_node_queries)
        blocks = document_parser._extract_rich_blocks(
            root,
            document_path="body.xhtml",
            tag_paths=paths,
            _legacy_v8=legacy,
        )
        soup._dom.db.set_trace_callback(None)
        assert len(blocks) == count
        assert all(
            block["text"] == "A."
            and block["source_fragment"] == "outer"
            and any(
                span.kind == "strong" and span.start == 0 and span.end == 2
                for span in block["inline_spans"]
            )
            for block in blocks
        )
        # Repeated predicates must not reload each ancestor's JSON per walk.
        # Allow setup/ownership overhead without pinning an exact SQL count.
        assert node_queries <= 4 * count + 16
        gc.collect()
        # Payloads and the returned function frame retain no ancestor wrappers.
        assert all(soup._dom.cache.get(identity) is None for identity in wrapper_ids)
    finally:
        soup._dom.db.set_trace_callback(None)
        dispose_dom(soup)


@pytest.mark.parametrize(
    ("legacy", "excluded_attribute"),
    [(False, 'hidden="hidden"'), (True, 'aria-hidden="true"')],
)
def test_first_projected_text_reuses_and_releases_excluded_ancestor(
    legacy, excluded_attribute
):
    import gc

    from app.services.content_providers.epub.disk_dom import (
        dispose_dom,
        node_identity,
        parse_disk_dom,
    )

    soup = parse_disk_dom(
        (
            '<html><body><p id="target"><span '
            + excluded_attribute
            + ">"
            + "<em>Excluded.</em>" * 16
            + "</span>Visible tail.</p></body></html>"
        ).encode()
    )
    try:
        target = soup.find(id="target")
        orders = {
            node_identity(node): index for index, node in enumerate(target.descendants)
        }
        shared_id = soup._dom.db.execute(
            "SELECT id FROM nodes WHERE name='span'"
        ).fetchone()[0]
        materializations = 0

        def count_materializations(statement):
            nonlocal materializations
            sql = "".join(statement.upper().split())
            if sql.startswith("SELECTKIND,NAME,ATTRS,TEXTFROMNODES") and sql.endswith(
                f"WHEREID={shared_id}"
            ):
                materializations += 1

        soup._dom.db.set_trace_callback(count_materializations)
        order = document_parser._first_projected_text_order(
            target,
            dom_order=orders,
            skip_nested_blocks=True,
            _legacy_v8=legacy,
        )
        soup._dom.db.set_trace_callback(None)
        assert order == max(orders.values())  # Only the final text is visible.
        # Do not decode the shared excluded ancestor again for every text leaf.
        assert materializations <= 2
        gc.collect()
        assert soup._dom.cache.get(shared_id) is None
    finally:
        soup._dom.db.set_trace_callback(None)
        dispose_dom(soup)


def test_disk_dom_subtree_traversal_does_not_scan_following_chapters():
    from app.services.content_providers.epub.disk_dom import iter_tags

    content = (
        "<html><body>" + "<p><em>Text.</em></p>" * 200 + "</body></html>"
    ).encode()
    soup, _, _ = document_parser._parse_markup(content, disk_backed=True)
    paragraph = soup.find("p")
    statements = []
    paragraph._dom.db.set_trace_callback(statements.append)
    assert [tag.name for tag in iter_tags(paragraph)] == ["em"]
    # CSS hiding/inheritance traverses individual subtrees repeatedly. This
    # work must depend on the selected subtree, not the rest of the chapter.
    assert len(statements) < 20


@pytest.mark.parametrize("encoding", ["utf-8", "utf-16", "windows-1252"])
def test_disk_dom_preserves_declared_encoding_and_whitespace(encoding):
    content = (
        f'<?xml version="1.0" encoding="{encoding}"?>'
        "<html><head><title>Café</title></head><body>"
        "<pre>\n  Café\n\tindented\n</pre><p>First <em>sentence</em>. Last.</p>"
        "</body></html>"
    ).encode(encoding)
    normal, mode, warnings = document_parser._parse_markup(content)
    disk, disk_mode, disk_warnings = document_parser._parse_markup(
        content, disk_backed=True
    )
    assert (disk_mode, disk_warnings) == (mode, warnings)
    assert disk.get_text() == normal.get_text()
    assert disk.find("pre").get_text() == normal.find("pre").get_text()


def test_disk_legacy_alignment_matches_in_memory_with_duplicates_and_gaps():
    randomizer = random.Random(42)
    scratch = EpubScratch()
    vocabulary = ["A.", "B.", "Repeated.", "é.", "漢字。", "\x00"]
    for _ in range(200):
        previous = tuple(
            randomizer.choice(vocabulary) for _ in range(randomizer.randrange(20))
        )
        current = tuple(
            randomizer.choice(vocabulary) for _ in range(randomizer.randrange(20))
        )
        expected = document_parser._ordered_unique_sentence_pairs(previous, current)
        actual = document_parser._ordered_unique_sentence_pairs(
            scratch.sequence(previous), scratch.sequence(current), scratch=scratch
        )
        assert tuple(actual) == expected


@pytest.mark.parametrize("word", ["a.", "A."])
def test_current_boundary_checks_do_not_replay_full_prefix(monkeypatch, word):
    text = " ".join([word] * 512)
    context_characters = 0
    original = document_parser._is_protected_boundary

    def counted(before, after, *, start):
        nonlocal context_characters
        context_characters += len(before)
        return original(before, after, start=start)

    monkeypatch.setattr(document_parser, "_is_protected_boundary", counted)
    spans = document_parser.split_sentence_spans(text)
    assert [(span.start, span.end) for span in spans] == [(0, len(text))]
    # Keep the existing duplicate-period rules' 160-character suffix, not a
    # fresh copy of the entire growing sentence at every protected initial.
    assert context_characters <= 160 * 512


@pytest.mark.parametrize("word", ["a.", "A."])
def test_frozen_boundary_checks_do_not_replay_full_prefix(monkeypatch, word):
    from app.services.content_providers.epub import legacy_v8

    text = " ".join([word] * 256)
    before_characters = 0
    original = legacy_v8._is_protected_boundary

    def counted(before, after, *, start):
        nonlocal before_characters
        before_characters += len(before)
        return original(before, after, start=start)

    monkeypatch.setattr(legacy_v8, "_is_protected_boundary", counted)
    spans = legacy_v8.split_sentence_spans_v8(text)
    assert [(span.start, span.end) for span in spans] == [(0, len(text))]
    # A lowercase continuation or initial chain must not repeatedly copy and
    # search its entire growing sentence prefix.
    assert before_characters <= 2 * len(text)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("éDr. Smith arrived.", ["éDr.", "Smith arrived."]),
        ("終。Dr. Smith arrived.", ["終。", "Dr. Smith arrived."]),
        (
            "We waited on " + "A" * 200 + " St. John arrived.",
            ["We waited on " + "A" * 200 + " St.", "John arrived."],
        ),
    ],
)
def test_frozen_boundary_window_preserves_slice_start_and_street_context(
    text, expected
):
    from app.services.content_providers.epub.legacy_v8 import split_sentence_spans_v8

    spans = split_sentence_spans_v8(text)
    assert [text[span.start : span.end] for span in spans] == expected


@pytest.mark.parametrize("disk", [False, True])
@pytest.mark.parametrize(
    ("body", "expected"),
    [
        (
            "<h1>Heading.</h1><ol><li>First sentence.</li>"
            "<li>Second sentence.</li></ol><pre>Not an anchor.</pre>",
            ["First sentence.", "Second sentence."],
        ),
        ("<h1>Heading.</h1><pre>Not an anchor.</pre>", []),
        ("First sentence. Second sentence.", ["First sentence.", "Second sentence."]),
    ],
)
def test_v8_stream_omits_unused_metadata_without_changing_fallback(
    monkeypatch, disk, body, expected
):
    monkeypatch.setattr(
        document_parser, "EPUB_DISK_DOM_THRESHOLD_BYTES", 0 if disk else 10**12
    )

    def unused(*args, **kwargs):
        pytest.fail("v8 sentence projection must not derive unused block metadata")

    monkeypatch.setattr(document_parser, "_build_tag_paths", unused)
    monkeypatch.setattr(document_parser, "_list_metadata", unused)
    content = ("<html><body>" + body + "</body></html>").encode()
    assert (
        list(
            document_parser._extract_v8_sentence_stream(
                content,
                document_path="body.xhtml",
                stylesheet_loader=None,
                scratch=None,
            )
        )
        == expected
    )


def test_scratch_sequences_preserve_slices_sorting_and_unicode_text():
    scratch = EpubScratch()
    values = scratch.sequence([{"order": 2}, {"order": 0}, {"order": 1}])
    values.sort(key=lambda value: value["order"])
    assert list(values[::-1]) == [{"order": 2}, {"order": 1}, {"order": 0}]
    assert list(values[1:][::-1]) == [{"order": 2}, {"order": 1}]
    values.append({"order": 3})
    assert list(values) == [{"order": index} for index in range(4)]
    text = scratch.joined_text(['quoted " text', "漢字\n", "😀"])
    from app.services.content_providers.epub.artifact_codec import (
        iter_canonical_json_bytes,
        canonical_json_bytes,
    )

    assert b"".join(iter_canonical_json_bytes(text)) == canonical_json_bytes(str(text))


@pytest.mark.asyncio
async def test_epub_worker_slot_serializes_jobs_and_releases_after_cancellation():
    entered = asyncio.Event()
    second_entered = asyncio.Event()
    finished = asyncio.Event()

    async def wait(signal):
        async with epub_worker_slot():
            signal.set()
            await finished.wait()

    first = asyncio.create_task(wait(entered))
    await entered.wait()
    second = asyncio.create_task(wait(second_entered))
    await asyncio.sleep(0)
    assert not second_entered.is_set()
    second.cancel()
    with pytest.raises(asyncio.CancelledError):
        await second
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first
    async with asyncio.timeout(1):
        async with epub_worker_slot():
            pass


def test_access_projection_does_not_assemble_large_discarded_strings():
    from app.services.content_providers.epub.artifact_codec import canonical_json_bytes

    encoded = canonical_json_bytes(
        {"full_text": '漢字 😀 quoted " text\\\n' * 100000, "title": "Kept"}
    )

    class Reader(_CanonicalReader):
        maximum_buffer = 0

        def fill(self):
            result = super().fill()
            self.maximum_buffer = max(self.maximum_buffer, len(self.buffer))
            return result

    reader = Reader(io.StringIO(encoded.decode("utf-8")))
    assert reader.projected_value(fields={"title"}) == {"title": "Kept"}
    assert not reader.peek()
    assert reader.envelope_digest.digest() == hashlib.sha256(encoded).digest()
    assert reader.maximum_buffer <= 64 * 1024 + 5


@pytest.mark.parametrize("chunk_size", [1, 2, 3, 5, 7])
def test_discarded_string_validation_handles_escape_chunk_boundaries(chunk_size):
    from app.services.content_providers.epub.artifact_codec import canonical_json_bytes

    encoded = canonical_json_bytes('漢字 😀 " \\ \n \t \r \x00 \b')

    class Stream(io.StringIO):
        def read(self, size=-1):
            return super().read(min(size, chunk_size))

    reader = _CanonicalReader(Stream(encoded.decode("utf-8")))
    assert reader.projected_value(retain=False) is None
    assert not reader.peek()
    assert reader.envelope_digest.digest() == hashlib.sha256(encoded).digest()


@pytest.mark.parametrize(
    "encoded", [r'"\/"', r'"\u0041"', r'"\ud800"', '"unfinished', '"\n"', r'"bad\q"']
)
def test_discarded_strings_still_reject_invalid_or_noncanonical_json(encoded):
    with pytest.raises(EpubArtifactCodecError):
        _CanonicalReader(io.StringIO(encoded)).projected_value(retain=False)


@pytest.mark.parametrize("damage", ["payload", "header", "trailing", "truncated"])
def test_access_scan_rejects_corruption(tmp_path, artifacts, damage):
    artifact, _ = artifacts
    encoded = b"".join(iter_artifact_envelope_bytes(artifact))
    if damage == "payload":
        encoded = encoded.replace(b"First sentence", b"Wrong sentence")
    elif damage == "header":
        encoded = encoded.replace(artifact.artifact_key.encode(), b"f" * 64, 1)
    elif damage == "trailing":
        encoded += b"{}"
    else:
        encoded = encoded[:-8]
    path = tmp_path / "broken.gz"
    path.write_bytes(gzip.compress(encoded))
    with pytest.raises(EpubArtifactCodecError):
        scan_access_metadata(path, artifact.artifact_key)


def test_unsorted_scratch_nested_ranges_preserve_canonical_bytes():
    from app.services.content_providers.epub.artifact_codec import (
        canonical_json_bytes,
        iter_canonical_json_bytes,
    )

    scratch = EpubScratch()
    values = [{"ordinal": i, "text": "Repeated. 漢字 α."} for i in range(32)]
    try:
        sequence = scratch.sequence(values)
        for window in (slice(9, 24), slice(5, 5), slice(13, None), slice(3, 30, 2)):
            selected = sequence[window][1:-1]
            expected = values[window][1:-1]
            assert list(selected) == expected
            assert b"".join(
                iter_canonical_json_bytes(selected)
            ) == canonical_json_bytes(expected)
    finally:
        scratch.close()


@pytest.mark.parametrize("disk_backed", [False, True])
def test_tag_paths_preserve_sibling_counts_fragments_and_subtree_bounds(disk_backed):
    from app.services.content_providers.epub.disk_dom import dispose_dom

    markup = (
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:x="urn:test"><body>'
        '<div id="s"><p id="one">A.</p><aside><p xml:id="sub">B.</p></aside>'
        '<P id="   " xml:id="ignored">C.</P><x:P>D.</x:P></div>'
        "tail<!--boundary--><p>Outside.</p></body></html>"
    ).encode()
    soup, _, _ = document_parser._parse_markup(markup, disk_backed=disk_backed)
    try:
        root = soup.find("body")
        assert list(document_parser._build_tag_paths(root).values()) == [
            "body",
            "body/div#s",
            "body/div#s/p#one",
            "body/div#s/aside:1",
            "body/div#s/aside:1/p#sub",
            "body/div#s/p:2",
            "body/div#s/p:3",
            "body/p:1",
        ]
        assert list(document_parser._build_tag_paths(root.find("div")).values()) == [
            "body",
            "body/p#one",
            "body/aside:1",
            "body/aside:1/p#sub",
            "body/p:2",
            "body/p:3",
        ]
    finally:
        dispose_dom(soup)


def test_disk_tag_paths_handle_unwrapped_roots_and_append_fallback():
    from app.services.content_providers.epub.disk_dom import (
        dispose_dom,
        iter_preorder_tag_parents,
    )

    soup, _, _ = document_parser._parse_markup(
        b"<html><body><span><p>A.</p></span><p>B.</p></body></html>",
        disk_backed=True,
    )
    try:
        root = soup.find("body")
        deleted = root.find("span").unwrap()
        rows = iter_preorder_tag_parents(root)
        assert rows is not None
        try:
            assert len(list(rows)) == 2
        finally:
            rows.close()
        assert iter_preorder_tag_parents(deleted) is None
        assert list(document_parser._build_tag_paths(deleted).values()) == ["body"]
        expected = ["body", "body/p:1", "body/p:2"]
        assert list(document_parser._build_tag_paths(root).values()) == expected
        root.find("p").append(" after parse")
        assert iter_preorder_tag_parents(root) is None
        assert list(document_parser._build_tag_paths(root).values()) == expected
    finally:
        dispose_dom(soup)


def test_scratch_reader_stops_after_store_close_with_prefetched_records():
    import sqlite3

    scratch = EpubScratch()
    iterator = iter(scratch.sequence(range(300)))
    assert next(iterator) == 0
    scratch.close()
    try:
        with pytest.raises(sqlite3.ProgrammingError):
            next(iterator)
    finally:
        iterator.close()


def test_scratch_reader_encoded_pages_are_bounded_and_allow_one_large_record(
    monkeypatch,
):
    import sqlite3
    from app.services.content_providers.epub import scratch as scratch_module

    observed_pages = []

    class Cursor(sqlite3.Cursor):
        def fetchmany(self, size=1):
            rows = super().fetchmany(size)
            if rows:
                observed_pages.append([len(row[0]) for row in rows])
            return rows

        def fetchone(self):
            row = super().fetchone()
            if row is not None and isinstance(row[0], bytes):
                observed_pages.append([len(row[0])])
            return row

    class Connection(sqlite3.Connection):
        def execute(self, *args, **kwargs):
            return self.cursor(Cursor).execute(*args, **kwargs)

    monkeypatch.setattr(
        scratch_module,
        "open_scratch_database",
        lambda: sqlite3.connect(":memory:", factory=Connection),
    )
    scratch = EpubScratch()
    try:
        for expected in (
            [("row", i, "x" * 2000) for i in range(200)],
            ["large" * 30000, "small", "last"],
        ):
            sequence = scratch.sequence(expected)
            assert list(sequence) == expected
            assert list(sequence[1:-1]) == expected[1:-1]
        assert observed_pages
        for lengths in observed_pages:
            assert len(lengths) == 1 or sum(lengths) <= 64 * 1024
    finally:
        scratch.close()


def test_scratch_sequence_creation_streams_same_store_values_and_recovers_from_failure():
    scratch = EpubScratch()
    try:
        source = scratch.sequence([2, 4, 6])
        copied = scratch.sequence(value + 1 for value in source)
        assert list(copied) == [3, 5, 7]
        assert len(copied) == 3
        assert list(source) == [2, 4, 6]
        assert list(scratch.sequence(iter(()))) == []

        def broken():
            yield "first"
            raise ValueError("producer failed")

        with pytest.raises(ValueError, match="producer failed"):
            scratch.sequence(broken())
        assert list(scratch.sequence(["still usable"])) == ["still usable"]
        assert list(source) == [2, 4, 6]
    finally:
        scratch.close()
