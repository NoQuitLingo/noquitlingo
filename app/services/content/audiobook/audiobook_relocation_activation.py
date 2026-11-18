"""Exact SQL-control additions for the offline retained-audiobook journal.

Preparation and byte verification are elsewhere. The journal owns item-first
locking, the complete before/after fence, private choices, commit and rollback.
No ordinary read invokes this adapter and no legacy index is re-projected.
"""

from copy import deepcopy
from dataclasses import asdict
from datetime import datetime
import hashlib
import json

from sqlalchemy import delete, update

from app.models.content.audiobook_orm import AudiobookPreparedTranscript as Publication
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.services.content.audiobook.audiobook_identity import (
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.audiobook_import import AudiobookImportError
from app.services.content.audiobook.delivery_manifest import RetainedAudiobookManifest
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptDocumentReference,
    TranscriptIdentity,
)
from app.services.content.audiobook.transcript_relocation import (
    RetainedTranscript,
    normalize_retained_transcript,
    publish_retained_default,
)
from app.services.content.index.managed_build_policy import current_managed_build_policy


def _encode(value):
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False
    )


def _conflict():
    return AudiobookImportError("content.retained_identity_changed")


def _extend(before, additions):
    result = dict(before or {})
    for key, value in additions.items():
        if key in result and result[key] != value:
            raise _conflict()
        result[key] = value
    return result


def _retained(row):
    return RetainedTranscript(
        row["id"],
        TranscriptIdentity(row["book_id"], row["track_id"], row["source_revision"]),
        row["language"],
        row["transcript_revision"],
        row["storage_key"],
        row["segment_count"],
        datetime.fromisoformat(row["created_at"]),
        datetime.fromisoformat(row["updated_at"]),
        row["document_id"],
    )


def prepare_audiobook_controls(before, candidate, *, run_id, instant):
    manifest = candidate.manifest
    if not isinstance(manifest, RetainedAudiobookManifest):
        raise _conflict()
    item = before["item"][0]
    if item["checksum"] not in (None, manifest.fingerprint):
        raise _conflict()
    old_detail = json.loads(item["detail_json"]) if item["detail_json"] else {}
    if old_detail.get("storage_mode") not in (None, ""):
        raise _conflict()
    detail = _extend(
        {**old_detail, "storage_mode": "managed"},
        {
            "managed_build_policy": current_managed_build_policy(
                "audiobook"
            ).fingerprint,
        },
    )
    # Preserve an old technical fingerprint too; an explicit later rebuild may
    # refresh it without touching old unit/business metadata.
    detail.setdefault("index_fingerprint", manifest.build_fingerprint)
    components = {component.key: component for component in manifest.components}
    documents = dict(candidate.transcripts)
    if len(documents) != len(candidate.transcripts) or set(documents) != {
        c.key
        for c in manifest.components
        if c.kind in {"subtitle", "generated_subtitle"}
    }:
        raise _conflict()
    included = [
        row
        for row in before["units"]
        if row["source_type"] == "audiobook"
        and (row["status"] == "active" or item["status"] == "inactive")
    ]
    units = {row["unit_index"]: row for row in included}
    if len(units) != len(included) or set(units) != {
        track.index for track in manifest.tracks
    }:
        raise _conflict()
    publications = {}
    for row in before["transcripts"]:
        key = tuple(
            row[field]
            for field in (
                "book_id",
                "track_id",
                "source_revision",
                "language",
                "transcript_revision",
            )
        )
        if key in publications:
            raise _conflict()
        publications[key] = row
    bindings = []
    unit_controls = {}
    for track in manifest.tracks:
        unit = units[track.index]
        default_id = None
        identity = TranscriptIdentity(
            manifest.book_id,
            build_local_audiobook_track_id(manifest.book_id, track.index),
            manifest.fingerprint,
        )
        if track.subtitle_path is not None:
            document = documents[track.subtitle_path]
            original = publications.get(
                (
                    identity.book_id,
                    identity.track_id,
                    identity.source_revision,
                    track.subtitle_language,
                    track.subtitle_revision,
                )
            )
            if original is not None:
                retained = _retained(original)
                if (
                    retained.segment_count != document.segment_count
                    or retained.document_id not in (None, document.id)
                ):
                    raise _conflict()
                if retained.document_id is None and retained.storage_key is None:
                    raise _conflict()
                changed = {**original, "document_id": document.id}
            else:
                default_id = hashlib.sha256(
                    _encode(
                        {
                            "run": run_id,
                            "identity": asdict(identity),
                            "language": track.subtitle_language,
                            "revision": track.subtitle_revision,
                        }
                    ).encode()
                ).hexdigest()[:32]
                changed = {
                    "id": default_id,
                    **asdict(identity),
                    "language": track.subtitle_language,
                    "transcript_revision": track.subtitle_revision,
                    "storage_key": None,
                    "document_id": document.id,
                    "segment_count": document.segment_count,
                    "created_at": instant,
                    "updated_at": instant,
                }
            default_id = changed["id"]
            bindings.append({"row": changed, "document": asdict(document)})
        media = components[track.media_path]
        prior = json.loads(unit["detail_json"]) if unit["detail_json"] else {}
        changed = _extend(
            prior,
            {
                "package_fingerprint": manifest.fingerprint,
                "media_sha256": media.sha256,
                "media_size_bytes": media.size_bytes,
                "media_duration": media.duration,
                "normalized_transcript_version": 1,
                "imported_transcript_publication_id": default_id,
                "imported_transcript_status": track.subtitle_status,
            },
        )
        unit_controls[str(unit["id"])] = _encode(changed)
    controls = {
        "checksum": manifest.fingerprint,
        "detail_json": _encode(detail),
        "units": unit_controls,
        "bindings": bindings,
    }
    # A retained current-source private choice must remain readable. Never
    # replace it with the shared default or infer a file from an unreviewed path.
    after = apply_audiobook_controls(before, controls)
    publications = {row["id"]: row for row in after["transcripts"]}
    for selected in after["selections"]:
        if selected["source_revision"] == manifest.fingerprint:
            chosen = publications.get(selected["publication_id"])
            if chosen is None or chosen["document_id"] is None:
                raise AudiobookImportError(
                    "content.retained_selection_requires_conversion"
                )
    return controls


def apply_audiobook_controls(before, controls):
    result = deepcopy(before)
    result["item"][0]["checksum"] = controls["checksum"]
    result["item"][0]["detail_json"] = controls["detail_json"]
    for row in result["units"]:
        if str(row["id"]) in controls["units"]:
            row["detail_json"] = controls["units"][str(row["id"])]
    rows = {row["id"]: row for row in result["transcripts"]}
    for binding in controls["bindings"]:
        rows[binding["row"]["id"]] = deepcopy(binding["row"])
    result["transcripts"] = sorted(rows.values(), key=lambda row: row["id"])
    return result


async def activate_audiobook_controls(db, before, controls):
    previous = {row["id"]: row for row in before["transcripts"]}
    for binding in controls["bindings"]:
        row = binding["row"]
        document = TranscriptDocumentReference(**binding["document"])
        old = previous.get(row["id"])
        if old is None:
            await publish_retained_default(
                db,
                publication_id=row["id"],
                identity=TranscriptIdentity(
                    row["book_id"], row["track_id"], row["source_revision"]
                ),
                language=row["language"],
                transcript_revision=row["transcript_revision"],
                document=document,
                instant=datetime.fromisoformat(row["created_at"]),
            )
        elif old["document_id"] is None:
            await normalize_retained_transcript(
                db, expected=_retained(old), document=document
            )
    item = before["item"][0]
    await db.execute(
        update(SourceItem)
        .where(SourceItem.id == item["id"])
        .values(
            checksum=controls["checksum"],
            detail_json=json.loads(controls["detail_json"]),
            updated_at=datetime.fromisoformat(item["updated_at"]),
        )
    )
    for unit in before["units"]:
        changed = controls["units"].get(str(unit["id"]))
        if changed is not None:
            await db.execute(
                update(SourceItemUnit)
                .where(SourceItemUnit.id == unit["id"])
                .values(
                    detail_json=json.loads(changed),
                    updated_at=datetime.fromisoformat(unit["updated_at"]),
                )
            )
    await db.flush()


async def rollback_audiobook_controls(db, before, controls):
    previous = {row["id"]: row for row in before["transcripts"]}
    for binding in controls["bindings"]:
        row = binding["row"]
        old = previous.get(row["id"])
        if old is None:
            await db.execute(delete(Publication).where(Publication.id == row["id"]))
        elif old["document_id"] != row["document_id"]:
            await db.execute(
                update(Publication)
                .where(Publication.id == row["id"])
                .values(document_id=old["document_id"])
            )
    item = before["item"][0]
    await db.execute(
        update(SourceItem)
        .where(SourceItem.id == item["id"])
        .values(
            checksum=item["checksum"],
            detail_json=json.loads(item["detail_json"])
            if item["detail_json"]
            else None,
            updated_at=datetime.fromisoformat(item["updated_at"]),
        )
    )
    for unit in before["units"]:
        if str(unit["id"]) in controls["units"]:
            await db.execute(
                update(SourceItemUnit)
                .where(SourceItemUnit.id == unit["id"])
                .values(
                    detail_json=json.loads(unit["detail_json"])
                    if unit["detail_json"]
                    else None,
                    updated_at=datetime.fromisoformat(unit["updated_at"]),
                )
            )
    await db.flush()
