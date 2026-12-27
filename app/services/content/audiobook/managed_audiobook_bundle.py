"""Live-admitted normalized audiobook bundles with request-owned file transport.

Admission/default selection are short SQL phases. Immutable directories and text
are spooled, validated/projected off-loop and re-admitted before headers. Neither
source audio nor mutable subtitle paths are opened. No account output is cached.
"""

from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import dataclass, field, replace
import hashlib

from sqlalchemy import select

from app.core.db import open_async_session
from app.db.pragmas import begin_sqlite_write
from app.models.content.content_orm import SourceItemUnit
from app.models.learning.learning_orm import ContentProgressCursor
from app.services.content.audiobook.audiobook_access import (
    lock_local_audiobook_publication,
)
from app.services.content.audiobook.audiobook_identity import (
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.bundle_streaming import write_audiobook_bundle
from app.services.content.audiobook.managed_audiobook_read import (
    DIRECTORY_MODEL_RAM,
    AudiobookMediaRead,
    audiobook_media_error,
    directory_memory_charge,
    load_audiobook_directory,
    require_audiobook_files,
    resolve_audiobook_media,
)
from app.services.content.audiobook.normalized_transcripts import (
    NormalizedTranscriptPublication,
    TranscriptIdentity,
    TranscriptPublicationError,
    ensure_transcript_selection,
    get_normalized_transcript_publication,
    selected_transcript,
)
from app.services.content.audiobook.transcript_document import InvalidTranscriptDocument
from app.services.content.audiobook.transcript_preparation import PreparedTranscriptFile
from app.services.content.audiobook.transcript_read import spool_transcript_document
from app.services.content.core.managed_byte_response import (
    ManagedStreamingResponse,
    _storage_error,
)
from app.services.content.core.managed_resource_read import write_resource
from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.core.managed_storage import StorageError

_CHUNK = 64 * 1024
# Only bounded directory/control models enter RAM, not transcript text. The
# bounded V1/V2 controls (4096 tracks, 2048 recordings, original/retained default
# sidecars within the directory envelope) have decode/project regressions.
# Include encode/model headroom; release spool transport before projection.
_PROJECT_RAM = DIRECTORY_MODEL_RAM


def projection_charge(read):
    # Small books need not monopolize the whole read budget. The base covers
    # streaming scanners/copies; directory graph expansion is separately charged,
    # capped at the measured maximum of the existing supported control schema.
    return directory_memory_charge(read.media.directory.object_size)


@dataclass(frozen=True)
class AudiobookBundleRead:
    media: AudiobookMediaRead
    unit_id: int
    start_time: float
    end_time: float | None
    default: NormalizedTranscriptPublication | None
    selected: NormalizedTranscriptPublication | None
    personal_state: tuple[tuple[str, object], ...] = field(default=(), compare=False)
    retained_core: bool = field(default=False, compare=False)

    @property
    def local_content_revision(self):
        return hashlib.sha256(
            f"player-core-v3:{self.media.directory.revision}:{self.media.track_index}:{self.selected.transcript_revision if self.selected else 'missing'}:{self.selected.language if self.selected else 'und'}".encode()
        ).hexdigest()

    @property
    def binding(self):
        return self.media, self.unit_id, self.start_time, self.end_time, self.default


async def resolve_audiobook_bundle(
    db, *, user_id, book_id, track_index, include_progress=False
) -> AudiobookBundleRead | None:
    """SQL-only snapshot. None is exclusively an admitted, genuinely legacy book."""
    media = await resolve_audiobook_media(
        db,
        user_id=user_id,
        book_id=book_id,
        purpose="audio",
        track_index=track_index,
        include_cover=True,
    )
    if media is None:
        return None
    row = (
        await db.execute(
            select(
                SourceItemUnit.id,
                SourceItemUnit.detail_json["track_id"].as_string(),
                SourceItemUnit.detail_json[
                    "normalized_transcript_version"
                ].as_integer(),
                SourceItemUnit.detail_json[
                    "imported_transcript_publication_id"
                ].as_string(),
                SourceItemUnit.detail_json["has_subtitles"].as_boolean(),
                SourceItemUnit.detail_json["start_time"].as_float(),
                SourceItemUnit.detail_json["end_time"].as_float(),
            ).where(
                SourceItemUnit.source_item_id == media.directory.item_id,
                SourceItemUnit.source_type == "audiobook",
                SourceItemUnit.unit_index == track_index,
                SourceItemUnit.status == "active",
            )
        )
    ).one_or_none()
    if row is None:
        raise FileNotFoundError("Audiobook not found")
    unit_id, track_id, version, default_id, has_subtitles, start, end = row
    if (
        version != 1
        or track_id != build_local_audiobook_track_id(book_id, track_index)
        or has_subtitles is None
        or bool(default_id) != has_subtitles
        or start is None
    ):
        raise audiobook_media_error("content.resource.integrity.failed", 502)
    try:
        identity = TranscriptIdentity(book_id, track_id, media.directory.revision)
        default = (
            await get_normalized_transcript_publication(
                db, publication_id=default_id, identity=identity
            )
            if default_id is not None
            else None
        )
        selected = await selected_transcript(db, user_id=user_id, identity=identity)
    except TranscriptPublicationError:
        raise audiobook_media_error("content.resource.integrity.failed", 502) from None
    personal_state = ()
    if include_progress:
        progress = (
            await db.execute(
                select(
                    ContentProgressCursor.position_seconds,
                    ContentProgressCursor.track_index,
                    ContentProgressCursor.is_finished,
                    ContentProgressCursor.last_mode,
                ).where(
                    ContentProgressCursor.user_id == user_id,
                    ContentProgressCursor.source_type == "audiobook",
                    ContentProgressCursor.content_id == book_id,
                )
            )
        ).one_or_none()
        if progress is not None:
            personal_state = tuple(
                zip(
                    ("current_position", "current_track", "is_finished", "last_mode"),
                    progress,
                    strict=True,
                )
            )
    return AudiobookBundleRead(
        media, unit_id, start, end, default, selected, personal_state
    )


async def initialize_audiobook_transcript_default(session_factory, read, user_id):
    if read.selected is not None or read.default is None:
        return read
    # The measured read-session helper eagerly checks out a connection, which
    # starts a transaction. SQLite's writer must be acquired before that happens.
    async with session_factory() as db:
        if db.get_bind().dialect.name == "sqlite":
            await begin_sqlite_write(db)
        await lock_local_audiobook_publication(
            db,
            user_id=user_id,
            book_id=read.media.book_id,
            track_index=read.media.track_index,
        )
        current = await resolve_audiobook_bundle(
            db,
            user_id=user_id,
            book_id=read.media.book_id,
            track_index=read.media.track_index,
        )
        if current is None or current.binding != read.binding:
            raise audiobook_media_error("audiobook.chapter.changed", 409)
        selected = await ensure_transcript_selection(
            db, user_id=user_id, default=current.default
        )
        await db.commit()
    # A concurrent explicit choice wins over this initialization, never vice versa.
    return AudiobookBundleRead(
        read.media,
        read.unit_id,
        read.start_time,
        read.end_time,
        read.default,
        selected,
        read.personal_state,
        read.retained_core,
    )


async def recheck_audiobook_bundle(db, *, user_id, read):
    current = await resolve_audiobook_bundle(
        db,
        user_id=user_id,
        book_id=read.media.book_id,
        track_index=read.media.track_index,
    )
    if current != read:
        raise audiobook_media_error("audiobook.chapter.changed", 409)


def _project(read, directory_path, transcript, output, maximum):
    # Full hydration is limited to the already-bounded immutable directory. The
    # arbitrarily larger normalized document remains a file through projection.
    manifest = load_audiobook_directory(directory_path, read.media)
    track = manifest.tracks[read.media.track_index]
    if (track.start_time, track.end_time) != (read.start_time, read.end_time) or (
        track.subtitle_path is not None
    ) != (read.default is not None):
        raise StorageError("storage.integrity_failed")
    return write_audiobook_bundle(
        manifest,
        output,
        track_index=read.media.track_index,
        transcript=transcript,
        selected_language=read.selected.language if read.selected else None,
        transcript_revision=read.selected.transcript_revision
        if read.selected
        else "missing",
        maximum=maximum,
        personal_state=dict(read.personal_state),
        retained_core_revision=read.local_content_revision
        if read.retained_core
        else None,
    )


@asynccontextmanager
async def prepare_audiobook_bundle(files, session_factory, read):
    """Caller retains the completed output through final send and every ASGI exit."""
    if files.workspaces is None:
        raise StorageError("storage.workspace_unconfigured")
    document = read.selected.document if read.selected is not None else None
    raw_size = read.media.directory.object_size + (
        document.size_bytes if document else 0
    )
    # Text occurs in block.text, sentences[0], and full_text. Per-cue framing and
    # all track/control metadata are reserved separately, not per text character.
    maximum = (
        (3 * document.size_bytes + 1024 * document.segment_count if document else 0)
        + 4 * read.media.directory.object_size
        + 64 * 1024
    )
    async with AsyncExitStack() as output_owners:
        async with files.workspaces.acquire(raw_size) as raw:
            directory = raw.root / "directory.json"
            await write_resource(
                files,
                read.media.directory,
                directory,
                maximum=read.media.directory.object_size,
            )
            transcript = None
            if document is not None:
                path = raw.root / "transcript.json"
                await spool_transcript_document(
                    files, session_factory, document, path, maximum=document.size_bytes
                )
                transcript = PreparedTranscriptFile(
                    path,
                    document.id,
                    document.size_bytes,
                    document.segment_count,
                    document.format_version,
                )
            output = await output_owners.enter_async_context(
                files.workspaces.acquire(maximum)
            )
            with files.read_cache.reserve(projection_charge(read)):
                try:
                    content = await files.work.run(
                        _project,
                        read,
                        directory,
                        transcript,
                        output.root / "bundle.json",
                        maximum,
                    )
                except BaseException as exc:
                    discard_reader_failure_frames(exc)
                    raise
        # Raw SQL/directory files and projection RAM are gone before final admission.
        yield content


class _BundleBody:
    def __init__(self, files, read, session_factory, user_id):
        self.files, self.read = files, read
        self.session_factory, self.user_id = session_factory, user_id
        self.owners = AsyncExitStack()
        self.response = None
        self.iterator = self._bytes()

    def __aiter__(self):
        return self

    async def __anext__(self):
        return await anext(self.iterator)

    async def aclose(self):
        try:
            try:
                await self.iterator.aclose()
            finally:
                await self.owners.aclose()
        except Exception as exc:
            raise _storage_error(exc) from None
        finally:
            self.response = None

    async def _bytes(self):
        try:
            self.owners.enter_context(self.files.read_cache.reserve(3 * _CHUNK))
            self.read = await initialize_audiobook_transcript_default(
                self.session_factory, self.read, self.user_id
            )
            content = await self.owners.enter_async_context(
                prepare_audiobook_bundle(self.files, self.session_factory, self.read)
            )
            async with open_async_session(self.session_factory) as db:
                await recheck_audiobook_bundle(db, user_id=self.user_id, read=self.read)
            self.response.headers["Content-Length"] = str(content.size_bytes)
            if self.read.retained_core:
                from app.services.content.core.retained_json import retained_json_key
                from app.services.content.core.local_retention import (
                    local_retention_headers,
                )

                self.response.headers.update(
                    local_retention_headers(
                        key=retained_json_key(
                            "player-core",
                            f"audiobook:{self.read.media.book_id}:{self.read.media.track_index}",
                        ),
                        revision=self.read.local_content_revision,
                    )
                )
                self.response.headers["ETag"] = f'"{content.sha256}"'
            source = await self.owners.enter_async_context(
                self.files.work.resource(
                    content.path.open,
                    "rb",
                    buffering=0,
                    close=lambda stream: stream.close(),
                )
            )
            remaining = content.size_bytes
            while remaining:
                chunk = await self.files.work.run(source.read, min(_CHUNK, remaining))
                if not isinstance(chunk, bytes) or not 0 < len(chunk) <= min(
                    _CHUNK, remaining
                ):
                    raise StorageError("storage.integrity_failed")
                remaining -= len(chunk)
                if not remaining and await self.files.work.run(source.read, 1):
                    raise StorageError("storage.integrity_failed")
                yield chunk
        except FileNotFoundError:
            raise audiobook_media_error("content.resource.unavailable", 404) from None
        except (TranscriptPublicationError, InvalidTranscriptDocument):
            raise audiobook_media_error(
                "content.resource.integrity.failed", 502
            ) from None
        except Exception as exc:
            raise _storage_error(exc) from None


def audiobook_bundle_response(
    files, read, *, session_factory, user_id, retained_core=False
):
    """Lazy private JSON; conditional headers never validate another account's state."""
    require_audiobook_files(files)
    body = _BundleBody(
        files, replace(read, retained_core=retained_core), session_factory, user_id
    )
    response = ManagedStreamingResponse(
        body,
        media_type="application/json",
        headers={
            "Cache-Control": "private, no-store",
            "Content-Encoding": "identity",
            "Vary": "Authorization, X-NoQuitLingo-Local-Profile-ID, Accept-Encoding",
            "X-Content-Type-Options": "nosniff",
        },
    )
    body.response = response
    return response
