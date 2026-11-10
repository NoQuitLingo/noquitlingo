"""One receipt-only rebuild attempt; activation and eligibility belong to the caller.

The caller snapshots an active publication in SQL, closes that session, and keeps
its fencing/identity checks for the final atomic domain activation. No discovery,
upload staging, account choices, retries or index writes belong in this scope.
"""

from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
from functools import partial
import hashlib
import os
import subprocess

from app.services.content.audiobook import audiobook_import as audio
from app.services.content.audiobook.delivery_manifest import decode_delivery_manifest
from app.services.content.audiobook.managed_audiobook_read import (
    directory_memory_charge,
)
from app.services.content.comic import comic_import as comic
from app.services.content.core.content_publications import ContentResourceRead
from app.services.content.core.managed_resource_read import write_resource
from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.content.reading import book_conversion_service as conversion
from app.services.content.reading import epub_import_builder as epub
from app.services.content.reading import pdf_import as pdf
from app.services.content.reading.epub_import_publication import publish_epub_candidate
from app.services.content.reading.epub_parse_report_files import (
    PARSE_REPORT_NAME,
    capture_failed_parse_report,
)
from app.services.content.upload.audiobook_preparation import (
    AUDIOBOOK_PREPARATION_OVERHEAD,
)
from app.services.content.upload.reading_preparation import (
    READING_PREPARATION_BYTES,
    ReadingPreparationError,
)
from app.services.content.upload.validation import validate_upload_file
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes
from app.services.core.managed_storage import (
    CHUNK_BYTES,
    FileIdentity,
    StorageError,
    fingerprint,
)
from app.services.core.process_isolation import run_in_fresh_process


@dataclass(frozen=True)
class ManagedRebuildInput:
    item_id: int
    item_key: str
    kind: str
    source_format: str | None
    filename: str
    epub_item_key: str | None
    title: str
    converter_version: int | None
    resources: tuple[ContentResourceRead, ...]
    # Determined by the existing reference-migration owner, never by this seam.
    include_migration_texts: bool = False


def _resources(source):
    resources = {read.resource.key: read for read in source.resources}
    if (
        not resources
        or len(resources) != len(source.resources)
        or len({(read.publication_id, read.revision) for read in source.resources}) != 1
        or any(
            read.item_id != source.item_id or read.kind != source.kind
            for read in source.resources
        )
        or source.kind not in {"epub", "pdf", "comic", "audiobook"}
    ):
        raise StorageError("storage.invalid_request")
    identities = {}
    for read in source.resources:
        identity = (read.object_sha256, read.object_size)
        if identities.setdefault(read.resource.object_id, identity) != identity:
            raise StorageError("storage.integrity_failed")
    return resources


def _whole(resources, key, role):
    read = resources.get(key)
    if (
        read is None
        or read.resource.role != role
        or read.resource.delivery.kind != "object"
        or read.object_size < 0
        or (read.object_size == 0 and role != "subtitle")
    ):
        raise StorageError("storage.integrity_failed")
    return read


def _identity(read):
    return FileIdentity(size_bytes=read.object_size, sha256=read.object_sha256)


def _make_parent(path):
    path.parent.mkdir(parents=True, exist_ok=True)


async def _stage(files, read, path, staged, *, link=False):
    """One download and whole digest verification per exact byte receipt.

    Aliased components use create-only links inside this same admitted workspace,
    never a copy of a verified materialization or a link to historical paths.
    """
    key = (read.resource.object_id, read.object_sha256, read.object_size)
    await files.work.run(_make_parent, path)
    previous = staged.get(key)
    if previous is not None:
        if link and previous != path:
            await files.work.run(os.link, previous, path)
        return previous
    await write_resource(files, read, path, maximum=read.object_size)
    # write_resource checks whole-object length, not its SHA. fingerprint streams
    # bounded chunks off-loop; no snapshot/copy or provider HEAD/second GET.
    with files.read_cache.reserve(2 * CHUNK_BYTES):
        if await files.work.run(fingerprint, path) != _identity(read):
            raise StorageError("storage.integrity_failed")
    staged[key] = path
    return path


def _convert(original, render, *, format_name, binary, timeout):
    # Reuse Reading's validator and converter resolution/command, but not its
    # intake-owned original copy. Our verified immutable input is already owned.
    validated = validate_upload_file(
        original, original_filename=f"document.{format_name}"
    )
    if not validated.ok:
        raise ReadingPreparationError(
            validated.error_code or "content_upload.index_failed"
        )
    try:
        result = subprocess.run(
            [
                conversion._resolve_converter_binary(binary),
                str(original),
                str(render),
                "--flow-size",
                "0",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=timeout,
            check=False,
        )
        if result.returncode or not render.is_file():
            raise conversion.BookConversionError("conversion failed")
    except (OSError, subprocess.TimeoutExpired, conversion.BookConversionError):
        raise ReadingPreparationError(
            "content_upload.index_failed", retryable=True
        ) from None
    if not validate_upload_file(render, original_filename="document.epub").ok:
        raise ReadingPreparationError("content_upload.index_failed", retryable=True)


def _build_epub(
    original, render, output, *, source, convert, binary, timeout, cover_path=None
):
    if convert:
        _convert(
            original,
            render,
            format_name=source.source_format,
            binary=binary,
            timeout=timeout,
        )
    return epub.build_epub_import_candidate(
        render,
        output,
        filename=source.filename,
        source_item_id=source.epub_item_key,
        include_migration_texts=source.include_migration_texts,
        cover_path=cover_path,
        report_path=output.parent / PARSE_REPORT_NAME,
    )


def _build_comic(path, output, *, item_key, filename, title, limits):
    # Configuration is applied only in the isolated native process.
    for name, value in limits.items():
        setattr(comic.settings, name, value)
    return comic.build_comic_import_candidate(
        path, output, item_id=item_key, filename=filename, fallback_title=title
    )


def _metadata_charge(output, kind):
    names = {
        "epub": (
            (epub.INDEX_NAME, epub.MAX_INDEX_BYTES),
            (epub.MAP_NAME, epub.MAX_RESOURCE_BYTES),
            (epub.RESOURCE_NAME, epub.MAX_RESOURCE_BYTES),
        ),
        "pdf": ((pdf.PDF_MANIFEST_NAME, pdf.PDF_MANIFEST_MAX_BYTES),),
        "comic": ((comic.COMIC_CANDIDATE_NAME, comic.COMIC_DIRECTORY_MAX_BYTES),),
    }[kind]
    size = 0
    for name, maximum in names:
        measured = (output / name).stat().st_size
        if not 0 < measured <= maximum:
            raise StorageError("storage.integrity_failed")
        size += measured
    # Same size-proportional control decode/projection allowance as EPUB delivery
    # context, not a reservation of every format's maximum metadata envelope.
    return 32 * size + 256 * 1024


def _load_audio(path, directory, source, resources):
    if not 0 < directory.object_size <= audio.AUDIOBOOK_MANIFEST_MAX_BYTES:
        raise StorageError("storage.integrity_failed")
    with path.open("rb") as stream:
        encoded = stream.read(directory.object_size + 1)
    if (
        len(encoded) != directory.object_size
        or hashlib.sha256(encoded).hexdigest() != directory.object_sha256
    ):
        raise StorageError("storage.integrity_failed")
    manifest = decode_delivery_manifest(encoded)
    if (manifest.book_id, manifest.fingerprint) != (
        source.item_key,
        directory.revision,
    ):
        raise StorageError("storage.integrity_failed")
    for component in manifest.components:
        role = {
            "audio": "audio",
            "subtitle": "subtitle",
            "generated_subtitle": "subtitle",
            "cover": "cover",
            "metadata": "source",
        }[component.kind]
        read = _whole(resources, component.key, role)
        if (component.sha256, component.size_bytes, component.media_type) != (
            read.object_sha256,
            read.object_size,
            read.resource.media_type,
        ):
            raise StorageError("storage.integrity_failed")
        if component.kind == "audio":
            alias = _whole(resources, "source/" + component.key, "source")
            if (
                alias.resource.object_id,
                alias.object_sha256,
                alias.object_size,
                alias.resource.media_type,
            ) != (
                read.resource.object_id,
                read.object_sha256,
                read.object_size,
                read.resource.media_type,
            ):
                raise StorageError("storage.integrity_failed")
    return manifest


def _write_audio(manifest, output):
    # Strict retained directory is the authority for accepted fingerprint, order,
    # titles, recording IDs and clipping. Only the import recipe is refreshed.
    current = manifest.model_copy(
        update={
            "build_fingerprint": audio.audiobook_delivery_build_fingerprint(manifest)
        }
    )
    encoded = canonical_json_bytes(current.model_dump(mode="json"))
    if len(encoded) > audio.AUDIOBOOK_MANIFEST_MAX_BYTES:
        raise StorageError("storage.integrity_failed")
    with (output / audio.AUDIOBOOK_MANIFEST_NAME).open("xb") as stream:
        stream.write(encoded)
    return audio.AudiobookImportSummary(
        manifest.book_id,
        manifest.fingerprint,
        len(manifest.tracks),
        hashlib.sha256(encoded).hexdigest(),
        len(encoded),
    )


@asynccontextmanager
async def _prepare_audio(files, session_factory, *, operation_key, source, resources):
    directory = _whole(resources, "resources", "resource_manifest")
    if directory.object_size > audio.AUDIOBOOK_MANIFEST_MAX_BYTES:
        raise StorageError("storage.integrity_failed")
    async with files.workspaces.acquire(directory.object_size) as raw:
        path = await _stage(files, directory, raw.root / "directory.json", {})
        with files.read_cache.reserve(directory_memory_charge(directory.object_size)):
            manifest = candidate = None
            try:
                manifest = await files.work.run(
                    _load_audio, path, directory, source, resources
                )
                ceiling = (
                    sum(component.size_bytes for component in manifest.components)
                    + AUDIOBOOK_PREPARATION_OVERHEAD
                )
                async with files.workspaces.acquire(ceiling) as work:
                    staged = {}
                    for component in manifest.components:
                        await _stage(
                            files,
                            resources[component.key],
                            work.root / component.key,
                            staged,
                            link=True,
                        )
                    summary = await files.work.run(_write_audio, manifest, work.root)
                    manifest = None
                    async with audio.publish_audiobook_candidate(
                        files,
                        session_factory,
                        operation_key=operation_key,
                        work_dir=work.root,
                        summary=summary,
                    ) as candidate:
                        yield candidate
                    candidate = None
            except BaseException as exc:
                manifest = candidate = None
                discard_reader_failure_frames(exc)
                raise


@asynccontextmanager
async def prepare_managed_rebuild(
    files,
    session_factory,
    *,
    operation_key: str,
    source: ManagedRebuildInput,
    config,
    on_parse_failure=None,
):
    """Yield the existing Published*Candidate while every input owner stays alive.

    No item/unit identity is allocated and no active publication is changed here.
    The caller must finish its fenced atomic index + publication activation before
    leaving. Capacity/integrity/native/provider failure is one terminal attempt;
    the previous publication is unaffected. Do not retain candidate graphs beyond
    this scope's metadata admission.
    """
    if files.workspaces is None:
        raise StorageError("storage.workspace_unconfigured")
    if not isinstance(operation_key, str) or not 1 <= len(operation_key) <= 120:
        raise StorageError("storage.invalid_request")
    resources = _resources(source)
    if source.kind == "audiobook":
        async with _prepare_audio(
            files,
            session_factory,
            operation_key=operation_key,
            source=source,
            resources=resources,
        ) as candidate:
            try:
                yield candidate
            finally:
                candidate = None
        return

    original = _whole(
        resources, "document" if source.kind == "pdf" else "source", "source"
    )
    render = None
    convert = False
    if source.kind == "epub":
        if not source.epub_item_key or source.source_format not in {
            "epub",
            "mobi",
            "azw",
            "azw3",
        }:
            raise StorageError("storage.invalid_request")
        convert = (
            source.source_format != "epub"
            and source.converter_version
            != conversion.LOCAL_BOOK_MATERIALIZATION_VERSION
        )
        # Even converter upgrades require a complete retained publication. A
        # parser-only rebuild never substitutes source or reruns the converter.
        render = _whole(resources, "render", "render_input")
    cover = (
        _whole(resources, "cover-source", "cover")
        if "cover-source" in resources and source.kind in {"epub", "pdf"}
        else None
    )
    needed = {original.resource.object_id: original.object_size}
    if cover is not None:
        needed[cover.resource.object_id] = cover.object_size
    if render is not None and not convert:
        needed[render.resource.object_id] = render.object_size
    overhead = (
        2 * config.COMIC_ARCHIVE_MAX_PAGE_BYTES + 64 * 1024**2
        if source.kind == "comic"
        else READING_PREPARATION_BYTES
    )
    async with (
        files.workspaces.acquire(sum(needed.values()) + overhead) as workspace,
        capture_failed_parse_report(files, workspace.root, on_parse_failure),
    ):
        staged = {}
        input_name = (
            f"original.{source.source_format}" if source.kind == "epub" else "original"
        )
        original_path = await _stage(
            files, original, workspace.root / input_name, staged
        )
        output = workspace.root / "candidate"
        cover_path = (
            await _stage(files, cover, workspace.root / "cover-source.bin", staged)
            if cover is not None
            else None
        )
        if source.kind == "epub":
            render_path = (
                workspace.root / "render.epub"
                if convert
                else await _stage(files, render, workspace.root / "render.epub", staged)
            )
            # Do not send the potentially large SQL resource snapshot through IPC.
            build_source = replace(source, resources=())
            build = partial(
                _build_epub,
                original_path,
                render_path,
                output,
                source=build_source,
                convert=convert,
                binary=config.EBOOK_CONVERT_BINARY,
                timeout=config.EBOOK_CONVERT_TIMEOUT_SECONDS,
                cover_path=cover_path,
            )
        elif source.kind == "pdf":
            build = partial(
                pdf.build_pdf_import_candidate,
                original_path,
                output,
                item_id=source.item_key,
                filename=source.filename,
                title=source.title,
                cover_path=cover_path,
            )
        else:
            limits = {
                name: getattr(config, name)
                for name in type(config).model_fields
                if name.startswith("COMIC_ARCHIVE_")
            }
            build = partial(
                _build_comic,
                original_path,
                output,
                item_key=source.item_key,
                filename=source.filename,
                title=source.title,
                limits=limits,
            )
        summary = await run_in_fresh_process(
            build,
            timeout_seconds=max(120, config.EBOOK_CONVERT_TIMEOUT_SECONDS + 120)
            if convert
            else 120,
            max_rss_bytes=768 * 1024**2,
            workspace=workspace,
        )
        charge = await files.work.run(_metadata_charge, output, source.kind)
        with files.read_cache.reserve(charge):
            candidate = None
            try:
                if source.kind == "epub":
                    scope = publish_epub_candidate(
                        files,
                        session_factory,
                        operation_key=operation_key,
                        original_path=original_path,
                        original_identity=_identity(original),
                        original_media_type=original.resource.media_type,
                        render_path=render_path,
                        output_dir=output,
                    )
                elif source.kind == "pdf":
                    scope = pdf.publish_pdf_candidate(
                        files,
                        session_factory,
                        operation_key=operation_key,
                        source=original_path,
                        output_dir=output,
                        summary=summary,
                    )
                else:
                    scope = comic.publish_comic_candidate(
                        files,
                        session_factory,
                        operation_key=operation_key,
                        source=original_path,
                        output_dir=output,
                        summary=summary,
                    )
                # Comic publication owns one fallback page's working charge,
                # including native preparation, provider work and teardown.
                async with scope as candidate:
                    yield candidate
                candidate = None
            except BaseException as exc:
                candidate = None
                discard_reader_failure_frames(exc)
                raise
