"""Sparse original-image transport hints for ordinary and file-backed chapters.

No SQL admission or byte/provider IO belongs here. The prepared path indexes
alias text in the already reserved, private directory SQLite database, retaining
one bounded manifest image/path at a time rather than a whole-book image dict.
Image selection preserves exact / OPF-relative / unique-basename precedence,
including ineligible images shadowing a lower-precedence eligible alias.
"""

from contextlib import closing
import posixpath
import sqlite3

from app.services.content.core.original_image_hints import bounded_original_image_url
from app.services.content_providers.epub.delivery_manifest import (
    EpubImageResource,
    image_aliases,
)
from app.services.content_providers.epub.span_json import Object
from app.services.core.managed_storage import StorageError


# These are the existing manifest's path/control bounds, not chapter limits.
_MAX_PATH_CHARS = 65535
_MAX_IMAGE_JSON_BYTES = 1024 * 1024


def _url(image, *, item_id, revision):
    return bounded_original_image_url(
        item_id=item_id,
        key=image.key,
        revision=revision,
        media_type=image.media_type,
        member=image.member,
        prepared_size=image.prepared.size_bytes if image.prepared is not None else None,
    )


def project_image_alias_urls(manifest, *, item_id):
    """All qualified aliases for a separately byte-admitted immutable context.

    Resolve precedence before qualification: an ineligible exact image still
    shadows a qualified OPF-relative/basename alias. Never infer permission here.
    """
    aliases = image_aliases(manifest.images, manifest.opf_dir)
    urls = {
        image.key: _url(image, item_id=item_id, revision=manifest.artifact_key)
        for image in manifest.images
    }
    return {path: urls[key] for path, key in aliases.items() if urls[key] is not None}


def project_image_urls(manifest, blocks, *, item_id):
    """Small-reader projection; its caller already owns all decoded models."""
    aliases = image_aliases(manifest.images, manifest.opf_dir)
    images = {image.key: image for image in manifest.images}
    result = {}
    for block in blocks:
        if block.type.value != "image" or block.image_path in result:
            continue
        key = aliases.get(block.image_path)
        if key is not None:
            url = _url(images[key], item_id=item_id, revision=manifest.artifact_key)
            if url is not None:
                result[block.image_path] = url
    return dict(sorted(result.items()))


def _aliases(image, opf_dir):
    yield image.path, 0
    if opf_dir and image.path.startswith(opf_dir + "/"):
        yield image.path[len(opf_dir) + 1 :], 1
    yield posixpath.basename(image.path), 2


def _bounded_path(index, span):
    """A giant valid block path simply cannot match the bounded image directory."""
    size = 0
    parts = []
    with closing(index.string_chunks(span)) as chunks:
        for chunk in chunks:
            size += len(chunk)
            if size > _MAX_PATH_CHARS:
                return None
            parts.append(chunk)
    return "".join(parts)


def project_image_url_spans(directory, manifest, article, *, item_id):
    """Return one streamed metadata object, or None when nothing is advertised.

    Run after complete article/block validation. The caller retains both indexes
    through final JSON emission. Index page ceilings include the alias table;
    output admission includes all selected path/URL pairs. No handle escapes its
    blocking workspace owner. Inspection-only state paths never call this.
    """
    connection = directory.connection
    try:
        connection.execute("""
            CREATE TABLE reader_image_aliases (
                path TEXT PRIMARY KEY, priority INTEGER NOT NULL,
                url TEXT, selected INTEGER NOT NULL DEFAULT 0
            ) WITHOUT ROWID
        """)
        with closing(directory.children(manifest.images)) as images:
            for node in images:
                # validate_manifest already applied this exact record bound and
                # strict model. Retain it for this independent bounded re-read.
                if node.size > _MAX_IMAGE_JSON_BYTES:
                    raise ValueError("invalid managed image record")
                image = EpubImageResource.model_validate_json(
                    b"".join(directory.raw_chunks(node))
                )
                url = _url(image, item_id=item_id, revision=manifest.artifact_key)
                for path, priority in _aliases(image, manifest.opf_dir):
                    connection.execute(
                        "INSERT INTO reader_image_aliases(path,priority,url) VALUES(?,?,?) "
                        "ON CONFLICT(path) DO UPDATE SET "
                        "url=CASE WHEN excluded.priority < priority THEN excluded.url "
                        "WHEN priority=2 AND excluded.priority=2 THEN NULL ELSE url END, "
                        "priority=min(priority,excluded.priority)",
                        (path, priority, url),
                    )
        blocks = article.field(article.root, "blocks")
        if blocks is not None and blocks.kind == "array":
            with closing(article.children(blocks)) as entries:
                for block in entries:
                    kind = article.field(block, "type")
                    if (
                        kind is None
                        or kind.size != 7
                        or b"".join(article.raw_chunks(kind)) != b'"image"'
                    ):
                        continue
                    path = article.field(block, "image_path")
                    if path is None or path.kind != "string":
                        continue
                    text = _bounded_path(article, path)
                    if text is not None:
                        connection.execute(
                            "UPDATE reader_image_aliases SET selected=1 "
                            "WHERE path=? AND url IS NOT NULL",
                            (text,),
                        )
        if (
            connection.execute(
                "SELECT 1 FROM reader_image_aliases WHERE selected=1 LIMIT 1"
            ).fetchone()
            is None
        ):
            return None
    except sqlite3.Error as exc:
        if getattr(exc, "sqlite_errorcode", None) == sqlite3.SQLITE_FULL:
            raise StorageError("storage.capacity_exhausted", retryable=True) from None
        raise

    def entries():
        # PRIMARY KEY ordering avoids a second unreserved sorting workspace.
        with closing(
            connection.execute(
                "SELECT path,url FROM reader_image_aliases WHERE selected=1 ORDER BY path"
            )
        ) as cursor:
            yield from cursor

    return Object(entries())
