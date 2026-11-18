"""One imported sidecar at a time, from verified original to immutable SQL text.

The outer upload owns received bytes, package validation and operation fencing.
This scope adds a separately admitted temporary normalized output, releases it
before the next sidecar, and never creates a generated-SRT authority.
"""

from functools import partial
from pathlib import Path

from app.services.content.audiobook.delivery_manifest import AudiobookDeliveryComponent
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptDocumentReference,
)
from app.services.content.audiobook.transcript_preparation import (
    prepare_imported_transcript,
)
from app.services.content.audiobook.transcript_publication import (
    persist_transcript_file,
)
from app.services.core.managed_storage import StorageError
from app.services.core.process_isolation import run_in_fresh_process


async def publish_imported_transcript(
    files,
    session_factory,
    *,
    operation_key: str,
    source: Path,
    component: AudiobookDeliveryComponent,
) -> TranscriptDocumentReference:
    if component.kind not in {"subtitle", "generated_subtitle"}:
        raise StorageError("storage.invalid_request")
    if files.workspaces is None:
        raise StorageError("storage.workspace_unconfigured")
    # Existing sidecars are <=8 MiB. Canonical escaping plus one fixed record per
    # source timestamp fits this conservative reservation; it is not a new size
    # policy. Only one such output exists at a time, not every package sidecar.
    maximum = 32 * component.size_bytes + 64 * 1024
    async with files.workspaces.acquire(maximum) as workspace:
        prepared = await run_in_fresh_process(
            partial(
                prepare_imported_transcript,
                source,
                workspace.root / "transcript.json",
                expected_sha256=component.sha256,
                expected_size=component.size_bytes,
                extension=Path(component.key).suffix,
                maximum_output=maximum,
            ),
            timeout_seconds=10 * 60.0,
            max_rss_bytes=1024 * 1024**2,
            workspace=workspace,
        )
        return await persist_transcript_file(
            files, session_factory, operation_key=operation_key, prepared=prepared
        )
