"""Sparse ORIGINAL transport hints without changing content or image identity."""

from contextlib import ExitStack
import json
from types import SimpleNamespace
from urllib.parse import urlencode

import pytest

from app.models.content.content_publication_schemas import ZipMemberDelivery
from app.services.content.core.bundle_projection import build_core_bundle_payload
from app.services.content.core.original_image_hints import (
    ORIGINAL_IMAGE_HINT_MAX_BYTES as MAXIMUM,
    bounded_original_image_url,
)
from app.services.content.core.reading_cache_projection import project_reading_core
from app.services.content.reading.epub_prepared_read import preparation_plan
from app.services.content.reading.managed_epub_read import _project as small_project
from app.services.content_providers.epub import image_projection
from app.services.content_providers.epub.article_projection import project_article
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes
from app.services.content_providers.epub.delivery_manifest import (
    EpubDeliveryManifest,
    EpubImageResource,
    EpubPreparedImage,
    article_descriptor,
    image_resource_key,
)
from app.services.content_providers.epub.fragment_index import (
    CanonicalFragmentIndex,
    measure_fragment,
)
from app.services.content_providers.epub.span_json import JsonWriter
from tests.test_epub_article_projection import REVISION, SOURCE, context


def image(path, *, mime="image/png", size=100, compressed=None):
    return EpubImageResource(
        path=path,
        key=image_resource_key(path),
        media_type=mime,
        member=ZipMemberDelivery(
            method="deflate",
            offset=500,
            length=compressed,
            decoded_length=size,
            crc32=42,
        )
        if compressed is not None
        else None,
        prepared=EpubPreparedImage(sha256="b" * 64, size_bytes=size)
        if compressed is None
        else None,
    )


def image_url(path, *, item=731):
    return (
        f"/api/content/delivery/image/{item}/{image_resource_key(path)}?"
        + urlencode({"revision": REVISION})
    )


@pytest.mark.parametrize("mime", ["image/jpeg", "image/png", "image/webp"])
@pytest.mark.parametrize("member", [False, True])
def test_bounded_candidates_keep_exact_limit_and_revision(mime, member):
    selected = image(
        "OPS/a.png", mime=mime, size=MAXIMUM, compressed=MAXIMUM if member else None
    )
    assert image_projection._url(selected, item_id=731, revision=REVISION) == image_url(
        "OPS/a.png"
    )


@pytest.mark.parametrize(
    "mime,size,compressed",
    [
        ("image/gif", 100, None),
        ("image/svg+xml", 100, 90),
        ("image/avif", 100, None),
        ("image/png", 0, None),
        ("image/png", MAXIMUM + 1, None),
        ("image/png", MAXIMUM + 1, 100),
        ("image/png", 100, MAXIMUM + 1),
        ("image/png", 100, 0),
    ],
)
def test_unqualified_originals_keep_existing_transport(mime, size, compressed):
    assert (
        image_projection._url(
            image("OPS/a.png", mime=mime, size=size, compressed=compressed),
            item_id=731,
            revision=REVISION,
        )
        is None
    )


@pytest.mark.parametrize("item", [0, -1, True, "731", 2147483648])
def test_hints_never_infer_sql_item_identity(item):
    with pytest.raises(ValueError):
        image_projection._url(image("OPS/a.png"), item_id=item, revision=REVISION)


def test_comic_and_epub_revision_shapes_are_distinct():
    kwargs = dict(
        item_id=12,
        key="pages/0",
        media_type="image/jpeg",
        member=None,
        prepared_size=40,
    )
    assert bounded_original_image_url(**kwargs, revision="sha256:" + REVISION) == (
        "/api/content/delivery/image/12/pages/0?revision=sha256%3A" + REVISION
    )
    with pytest.raises(ValueError):
        bounded_original_image_url(**kwargs, revision=REVISION)


def inputs(paths, images):
    article = {
        "title": "Images",
        "full_text": "One. Two. Three.",
        "unit_model_version": 8,
        "document_path": "OPS/one.xhtml",
        "content_profile": "mixed",
        "progress_unit": "sentence",
        "blocks": [
            {
                "type": "paragraph",
                "text": "One. Two. Three.",
                "sentences": ["One.", "Two.", "Three."],
            },
            *[{"type": "image", "image_path": path} for path in paths],
            # A path on a non-image block is not a new resource demand.
            {
                "type": "heading",
                "image_path": "OPS/not-referenced.png",
                "text": "Heading",
            },
        ],
        "raw_images": paths,
    }
    directory, package = context(article)
    directory.update(
        opf_dir="OPS",
        images=[entry.model_dump(mode="json") for entry in images],
        articles=[article_descriptor(article, unit_model_version=8)],
    )
    return directory, package, article


def prepared_projection(
    tmp_path, raw, *, core=True, include_sentences=True, monkeypatch=None
):
    names = ("directory", "package", "article")
    for name, value in zip(names, raw, strict=True):
        (tmp_path / name).write_bytes(canonical_json_bytes(value))
    plan = preparation_plan(
        tuple(measure_fragment(tmp_path / name) for name in names),
        source_id=SOURCE,
        include_sentences=include_sentences,
    )
    with ExitStack() as owners:
        indexes = [
            owners.enter_context(
                CanonicalFragmentIndex(
                    tmp_path / name,
                    tmp_path / (name + ".sqlite"),
                    max_index_bytes=maximum,
                )
            )
            for name, maximum in zip(names, plan.index_bytes, strict=True)
        ]
        if monkeypatch is not None:

            def forbidden(*_args, **_kwargs):
                raise AssertionError(
                    "prepared hints must not hydrate the whole image map"
                )

            monkeypatch.setattr(EpubDeliveryManifest, "model_validate_json", forbidden)
            monkeypatch.setattr(image_projection, "image_aliases", forbidden)

        def writer(name, maximum):
            return JsonWriter(
                owners.enter_context((tmp_path / name).open("x+b", buffering=0)),
                maximum=maximum,
            )

        body = writer("body", plan.body_bytes)
        project_article(
            *indexes,
            filename="book.epub",
            chapter_index=0,
            artifact_key=REVISION,
            source_id=SOURCE,
            requested_source_id=SOURCE,
            core=core,
            output=body,
            blocks=writer("blocks", plan.block_bytes),
            sentences=writer("sentences", plan.sentence_bytes)
            if include_sentences
            else None,
            toc=writer("toc", plan.toc_bytes),
            path_scratch=owners.enter_context(
                (tmp_path / "path").open("x+b", buffering=0)
            ),
            maximum_path_bytes=plan.path_bytes,
            managed_item_id=731,
        )
        selected = (
            indexes[0]
            .connection.execute(
                "SELECT count(*) FROM reader_image_aliases WHERE selected=1"
            )
            .fetchone()[0]
        )
        assert all(
            index.connection.execute("PRAGMA page_count").fetchone()[0] * 4096
            <= index.maximum
            for index in indexes
        )
    assert not list(tmp_path.glob("*.sqlite"))
    return json.loads((tmp_path / "body").read_bytes()), selected


@pytest.mark.parametrize("core", [False, True])
@pytest.mark.parametrize("sentences", [False, True])
def test_prepared_and_small_hints_preserve_alias_precedence_and_content(
    tmp_path, core, sentences
):
    images = [
        image("OPS/a.png", compressed=40),
        image("OPS/dir/b.png"),
        image("OPS/one/c.png"),
        image("OPS/two/c.png"),
        image("OPS/not-referenced.png"),
        image("OPS/too-large.png", size=MAXIMUM + 1),
        image("OPS/expensive.png", compressed=MAXIMUM + 1),
        image("a.png", mime="image/gif"),  # Exact ineligible wins over OPF-relative.
        image("OPS/nested/z.png"),
        image("OPS/z.png", mime="image/gif"),  # Ineligible OPF-relative beats basename.
    ]
    paths = [
        "OPS/a.png",
        "a.png",
        "dir/b.png",
        "b.png",
        "OPS/one/c.png",
        "c.png",
        "z.png",
        "OPS/too-large.png",
        "OPS/expensive.png",
        "missing.png",
        "OPS/a.png",
    ]
    raw = inputs(paths, images)
    read = SimpleNamespace(
        indexed=SimpleNamespace(filename="book.epub", chapter_index=0),
        chapter=SimpleNamespace(item_id=731, revision=REVISION),
        source_id=SOURCE,
    )
    bundle = small_project(read, *(canonical_json_bytes(value) for value in raw))
    expected = build_core_bundle_payload(bundle, sentences)
    if core:
        expected = project_reading_core(expected, SOURCE).model_dump(
            mode="json", exclude_none=True
        )
    actual, selected = prepared_projection(
        tmp_path, raw, core=core, include_sentences=sentences
    )
    assert actual == expected
    assert actual["metadata"]["image_delivery_urls"] == {
        "OPS/a.png": image_url("OPS/a.png"),
        "OPS/one/c.png": image_url("OPS/one/c.png"),
        "dir/b.png": image_url("OPS/dir/b.png"),
        "b.png": image_url("OPS/dir/b.png"),
    }
    assert selected == 4
    assert [
        block["image_path"] for block in actual["blocks"] if block["type"] == "image"
    ] == paths


def test_no_candidates_omits_additive_metadata(tmp_path):
    raw = inputs(["big.png", "missing.png"], [image("OPS/big.png", size=MAXIMUM + 1)])
    value, selected = prepared_projection(tmp_path, raw)
    assert selected == 0
    assert "image_delivery_urls" not in value["metadata"]


def test_prepared_hint_index_keeps_large_paths_on_disk_and_giant_demands_unhinted(
    tmp_path, monkeypatch
):
    long = "d" * 65500 + "/page.png"
    raw = inputs(
        [long, "page.png", "x" * (2 * 1024**2)],
        [image(long), *[image(f"OPS/other/{i}.png") for i in range(100)]],
    )
    observed = []
    original = CanonicalFragmentIndex.string_chunks

    def chunks(index, span):
        for chunk in original(index, span):
            if span.size > 1024**2:
                observed.append(len(chunk))
            yield chunk

    monkeypatch.setattr(CanonicalFragmentIndex, "string_chunks", chunks)
    value, selected = prepared_projection(tmp_path, raw, monkeypatch=monkeypatch)
    assert value["metadata"]["image_delivery_urls"] == {
        long: image_url(long),
        "page.png": image_url(long),
    }
    assert selected == 2
    assert sum(observed) <= 65535 + 64 * 1024
    assert len(value["blocks"][3]["image_path"]) == 2 * 1024**2
