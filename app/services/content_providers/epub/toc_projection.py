"""Stream the existing provider TOC policy over validated package/directory spans.

Article path bindings and ancestor targets live in the directory's private,
page-limited SQLite index. One caller-owned path scratch handle handles arbitrary
components without retaining path strings or a depth-sized navigation stack.
No source/archive/provider access or account state belongs in this projection.
"""

from contextlib import closing
import hashlib
import sqlite3

from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    canonical_json_bytes,
)
from app.services.content_providers.epub.manifest_spans import ManifestSpans
from app.services.content_providers.epub.package_spans import (
    PackageSpans,
    iter_toc_events,
)
from app.services.content_providers.epub.path_projection import (
    PathSlice,
    normalize_posix_path,
    path_chunks,
    path_digest,
    write_path,
)
from app.services.content_providers.epub.span_json import JsonWriter, Object, Ref
from app.services.core.managed_storage import StorageError
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION, build_epub_source_id


def _invalid():
    return EpubArtifactCodecError("invalid EPUB TOC projection context")


def _text(index, span, *, replace=False):
    for value in index.string_chunks(span):
        yield value.replace("\\", "/") if replace else value


def _trim_slashes(parts):
    started = False
    pending = 0
    for value in parts:
        if not started:
            value = value.lstrip("/")
        tail = value.rstrip("/")
        if tail:
            while pending:
                size = min(pending, 64 * 1024)
                yield "/" * size
                pending -= size
            yield tail
            started = True
            pending = len(value) - len(tail)
        elif started:
            pending += len(value)


def _starts_with(file, value, prefix):
    consumed = 0
    for part in prefix:
        encoded = part.encode("utf-8")
        for start in range(0, len(encoded), 64 * 1024):
            chunk = encoded[start : start + 64 * 1024]
            if consumed + len(chunk) > value.length:
                return None
            file.seek(value.start + consumed)
            actual = file.read(len(chunk))
            if len(actual) != len(chunk):
                raise StorageError("storage.local_io_failed")
            if actual != chunk:
                return None
            consumed += len(chunk)
    return consumed


def _prefix_slash(parts):
    yield from parts
    yield "/"


def _absolute(file, value):
    return bool(value.length and _starts_with(file, value, ("/",)) == 1)


def _joined(prefix, path, *, absolute):
    if not absolute:
        last = ""
        for part in prefix:
            if part:
                last = part[-1]
                yield part
        if last and last != "/":
            yield "/"
    yield from path


def _key(file, value, fragment=None):
    if fragment is None:
        return path_digest(file, value)
    digest = hashlib.sha256()
    for chunk in path_chunks(file, value):
        digest.update(chunk)
    digest.update(b"#")
    for chunk in fragment:
        digest.update(chunk.encode("utf-8"))
    return digest.digest()


def _paths(directory, manifest, package, context, scratch, maximum):
    connection = directory.connection
    connection.executescript("""
        CREATE TABLE reader_paths (path BLOB PRIMARY KEY, ordinal INTEGER NOT NULL);
        CREATE TABLE reader_toc (node INTEGER PRIMARY KEY, target INTEGER, carry INTEGER, fragment INTEGER NOT NULL);
    """)

    def bind(value, ordinal, *, fragment=None, overwrite=False):
        connection.execute(
            "INSERT INTO reader_paths(path, ordinal) VALUES (?, ?) "
            + (
                "ON CONFLICT(path) DO UPDATE SET ordinal=excluded.ordinal"
                if overwrite
                else "ON CONFLICT(path) DO NOTHING"
            ),
            (_key(scratch, value, fragment), ordinal),
        )

    def opf(*, trimmed=False):
        parts = _text(package, context.opf_dir)
        yield from _trim_slashes(parts) if trimmed else parts

    with closing(opf(trimmed=True)) as parts:
        trimmed_opf = bool(next(parts, ""))
    with closing(directory.children(manifest.articles)) as descriptors:
        for ordinal, descriptor in enumerate(descriptors):
            for name in ("document_path", "source_id", "href", "toc_href"):
                field = directory.field(descriptor, name)
                if field is None or field.size == 2:
                    continue
                value = write_path(
                    scratch, _text(directory, field, replace=True), maximum=maximum
                )
                bind(value, ordinal)
                if (
                    context.opf_dir.size > 2
                    and _starts_with(scratch, value, _prefix_slash(opf())) is None
                ):
                    absolute = _absolute(scratch, value)
                    value = write_path(
                        scratch,
                        _joined(
                            opf(),
                            _text(directory, field, replace=True),
                            absolute=absolute,
                        ),
                        maximum=maximum,
                    )
                    bind(normalize_posix_path(scratch, value), ordinal)
            document = directory.field(descriptor, "document_path")
            fragment = directory.field(descriptor, "start_fragment")
            if (
                document is None
                or fragment is None
                or document.size == 2
                or fragment.size == 2
            ):
                continue
            value = write_path(
                scratch, _text(directory, document, replace=True), maximum=maximum
            )
            normalized = normalize_posix_path(scratch, value)
            bind(
                normalized, ordinal, fragment=_text(directory, fragment), overwrite=True
            )
            if not trimmed_opf:
                continue
            prefix_size = _starts_with(
                scratch, normalized, _prefix_slash(opf(trimmed=True))
            )
            if prefix_size is not None:
                relative = PathSlice(
                    normalized.start + prefix_size, normalized.length - prefix_size
                )
                bind(
                    relative,
                    ordinal,
                    fragment=_text(directory, fragment),
                    overwrite=True,
                )
            else:
                absolute = _absolute(scratch, normalized)
                # norm(join(base, norm(path))) == norm(join(base, path)). Re-read
                # the original span instead of retaining/duplicating a giant
                # normalized component while replacing this scratch value.
                value = write_path(
                    scratch,
                    _joined(
                        opf(trimmed=True),
                        _text(directory, document, replace=True),
                        absolute=absolute,
                    ),
                    maximum=maximum,
                )
                bind(
                    normalize_posix_path(scratch, value),
                    ordinal,
                    fragment=_text(directory, fragment),
                    overwrite=True,
                )


def _source_id(directory, manifest, ordinal):
    descriptor = directory.child_at(manifest.articles, ordinal)
    version = directory.field(descriptor, "unit_model_version")
    if version is None:
        number = EPUB_UNIT_MODEL_VERSION
    else:
        # Already validated integer; no descriptor text is hydrated here.
        number = int(b"".join(directory.raw_chunks(version)))
    return build_epub_source_id(
        manifest.source_item_id, ordinal, unit_model_version=number
    )


def _href_target(directory, package, href, scratch, maximum):
    if href is None or href.kind == "null" or href.size == 2:
        return None, False
    value = write_path(scratch, _text(package, href), maximum=maximum)
    separator = None
    offset = 0
    for chunk in path_chunks(scratch, value):
        found = chunk.find(b"#")
        if found >= 0:
            separator = offset + found
            break
        offset += len(chunk)
    path = value if separator is None else PathSlice(value.start, separator)
    fragment = separator is not None and separator + 1 < value.length

    def lookup(part):
        row = directory.connection.execute(
            "SELECT ordinal FROM reader_paths WHERE path=?",
            (path_digest(scratch, part),),
        ).fetchone()
        return row[0] if row else None

    target = lookup(value) if path.length and fragment else None
    if target is None and path.length:
        target = lookup(path)
    return target, fragment


def _fragment(output, package, href):
    output.write(b'"')
    found = False
    for value in package.string_chunks(href):
        if not found:
            _, separator, value = value.partition("#")
            if not separator:
                continue
            found = True
        output.write(canonical_json_bytes(value)[1:-1])
    output.write(b'"')


def project_toc(
    directory,
    manifest: ManifestSpans,
    package,
    context: PackageSpans,
    *,
    output: JsonWriter,
    path_scratch,
    maximum_path_bytes: int,
) -> None:
    """Emit a complete TOC array, preserving authoritative unmapped package TOCs.

    Both inputs must have passed their semantic validators. This single-use
    operation adds workspace-only tables to the directory's page-limited index;
    the caller still owns all handles/indexes and partial outputs on failure.
    """
    try:
        _project(
            directory,
            manifest,
            package,
            context,
            output=output,
            scratch=path_scratch,
            maximum=maximum_path_bytes,
        )
    except sqlite3.OperationalError as exc:
        if getattr(exc, "sqlite_errorcode", None) == sqlite3.SQLITE_FULL:
            raise StorageError("storage.capacity_exhausted", retryable=True) from None
        raise StorageError("storage.local_io_failed") from None


def _project(directory, manifest, package, context, *, output, scratch, maximum):
    if package.child_count(context.toc) == 0:
        output.write(b"[")
        with closing(directory.children(manifest.articles)) as articles:
            for ordinal, descriptor in enumerate(articles):
                title = directory.field(descriptor, "title")
                path = directory.field(descriptor, "document_path")
                if path is None or path.size == 2:
                    path = directory.field(descriptor, "source_id")
                if ordinal:
                    output.write(b",")
                output.value(
                    Object(
                        (
                            ("id", f"chapter-{ordinal}"),
                            (
                                "title",
                                Ref(directory, title)
                                if title is not None and title.size > 2
                                else f"Chapter {ordinal + 1}",
                            ),
                            (
                                "href",
                                Ref(directory, path) if path is not None else None,
                            ),
                            ("source_id", _source_id(directory, manifest, ordinal)),
                            ("chapter_index", ordinal),
                            ("children", []),
                        )
                    )
                )
        output.write(b"]")
        return
    _paths(directory, manifest, package, context, scratch, maximum)
    connection = directory.connection
    output.write(b"[")
    for enter, node in iter_toc_events(package, context.toc):
        href = package.field(node, "href")
        if enter:
            container = package.parent(node)
            if package.child_at(container, 0) != node:
                output.write(b",")
            inherited = None
            if container != context.toc:
                parent = package.parent(container)
                row = connection.execute(
                    "SELECT carry FROM reader_toc WHERE node=?", (parent.id,)
                ).fetchone()
                if row is None:
                    raise _invalid()
                inherited = row[0]
            target, fragment = _href_target(directory, package, href, scratch, maximum)
            if target is None and fragment:
                target = inherited
            carry = target if target is not None else inherited
            connection.execute(
                "INSERT INTO reader_toc(node,target,carry,fragment) VALUES(?,?,?,?)",
                (node.id, target, carry, int(fragment)),
            )
            output.write(b'{"id":')
            output.value(Ref(package, package.field(node, "id")))
            output.write(b',"title":')
            output.value(Ref(package, package.field(node, "title")))
            output.write(b',"href":')
            output.value(Ref(package, href) if href is not None else None)
            output.write(b',"children":[')
        else:
            target, fragment = connection.execute(
                "SELECT target,fragment FROM reader_toc WHERE node=?", (node.id,)
            ).fetchone()
            output.write(b"]")
            if fragment:
                output.write(b',"fragment":')
                _fragment(output, package, href)
            if target is not None:
                output.write(b',"source_id":')
                output.value(_source_id(directory, manifest, target))
                output.write(b',"chapter_index":')
                output.value(target)
            output.write(b"}")
            connection.execute("DELETE FROM reader_toc WHERE node=?", (node.id,))
    output.write(b"]")
