"""Short SQL phases for managed rebuilds; never discover or parse local files.

The existing item lock serializes intake, withdrawal and publication activation.
One bounded last-attempt record lives beside the item's build policy. It is not a
new serving identity, account grant, resumable upload or permission to retry PUT.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import re

from sqlalchemy import and_, func, select

from app.core.datetime_utils import utc_now
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublication as Publication,
    ContentPublicationResource as Resource,
)
from app.models.content.content_publication_schemas import ContentResourceSpec
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import ManagedObject
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import (
    ContentPublicationError,
    ContentResourceRead,
    _indexed_revision_clause,
    activate_content_publication,
    prepare_content_publication,
)
from app.services.content.core.library_entries import (
    LibraryEntryError,
    active_library_entry_clause,
    imported_content_clause,
    lock_imported_item,
)
from app.services.content.index.managed_build_candidates import ManagedBuildCandidate
from app.services.content.index.managed_build_policy import current_managed_build_policy

ATTEMPT_KEY = "managed_rebuild"
_SCOPES = {
    "all": ("epub", "pdf", "comic", "audiobook"),
    "reading": ("epub", "pdf"),
    "pdf": ("pdf",),
    "visual-reading": ("comic",),
    "audiobook": ("audiobook",),
}


@dataclass(frozen=True)
class RebuildClaim:
    candidate: ManagedBuildCandidate
    operation_key: str
    input_fingerprint: str
    checksum: str
    previous_index: str | None
    previous_artifact: str | None


def rebuild_kinds(scope: str) -> tuple[str, ...]:
    if scope not in _SCOPES:
        raise ValueError("Unsupported managed rebuild scope")
    return _SCOPES[scope]


def _input_identity(item: SourceItem) -> str:
    detail = item.detail_json or {}
    payload = [
        item.item_id,
        item.title,
        item.checksum,
        item.active_epub_artifact_key,
        detail.get("index_fingerprint"),
        detail.get("source_format"),
        detail.get("filename"),
        detail.get("epub_filename"),
        detail.get("indexed_epub_book_id"),
        detail.get("managed_converter_version"),
    ]
    return hashlib.sha256(
        json.dumps(payload, separators=(",", ":"), ensure_ascii=True).encode("ascii")
    ).hexdigest()


def _attempt(item):
    value = (item.detail_json or {}).get(ATTEMPT_KEY)
    return value if isinstance(value, dict) else {}


def _put_attempt(item, value):
    item.detail_json = {**(item.detail_json or {}), ATTEMPT_KEY: value}


async def _active(db, item, candidate) -> bool:
    if item.status != "active":
        return False
    return bool(
        await db.scalar(
            select(Publication.id)
            .join(SourceItem, SourceItem.id == Publication.source_item_id)
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .where(
                SourceItem.id == item.id,
                ContentSource.status == "active",
                Publication.id == candidate.publication_id,
                Publication.state == "active",
                Publication.kind == candidate.kind,
                Publication.revision == candidate.revision,
                _indexed_revision_clause(),
                select(LibraryEntry.source_item_id)
                .where(
                    LibraryEntry.source_item_id == item.id,
                    LibraryEntry.status == "active",
                )
                .exists(),
            )
        )
    )


async def claim_managed_rebuild(
    db,
    *,
    candidate: ManagedBuildCandidate,
    operation_key: str,
    retry_failed: bool = False,
) -> RebuildClaim | None:
    """Caller commits before slow work. A running claim is never stolen by age."""
    if not re.fullmatch(r"rebuild:[0-9a-f]{32}", operation_key):
        raise ValueError("Invalid rebuild operation")
    try:
        item = await lock_imported_item(db, candidate.item_id)
    except LibraryEntryError:
        return None
    await get_source_item_content(db, item.id)
    detail = item.detail_json or {}
    if not await _active(db, item, candidate):
        return None
    target = current_managed_build_policy(
        candidate.kind, source_format=detail.get("source_format")
    ).fingerprint
    if (
        target != candidate.target_policy
        or target == detail.get("managed_build_policy")
        or candidate.previous_policy != detail.get("managed_build_policy")
    ):
        return None
    attempt = _attempt(item)
    identity = _input_identity(item)
    if attempt.get("status") == "running":
        return None
    if ATTEMPT_KEY in detail and (
        attempt.get("version") != 1
        or attempt.get("status") not in {"failed", "completed"}
    ):
        return None  # Unknown maintenance history requires explicit diagnosis.
    if (
        not retry_failed
        and attempt.get("publication_id") == candidate.publication_id
        and attempt.get("target_policy") == target
        and attempt.get("input_fingerprint") == identity
    ):
        return None
    claim = RebuildClaim(
        candidate,
        operation_key,
        identity,
        item.checksum,
        detail.get("index_fingerprint"),
        item.active_epub_artifact_key,
    )
    _put_attempt(
        item,
        {
            "version": 1,
            "operation_key": operation_key,
            "publication_id": candidate.publication_id,
            "target_policy": target,
            "input_fingerprint": identity,
            "status": "running",
            "started_at": utc_now().isoformat(),
        },
    )
    await db.flush()
    return claim


async def _recheck(db, claim):
    item = await lock_imported_item(db, claim.candidate.item_id)
    await get_source_item_content(db, item.id)
    detail = item.detail_json or {}
    attempt = _attempt(item)
    if (
        attempt.get("operation_key") != claim.operation_key
        or attempt.get("status") != "running"
        or attempt.get("input_fingerprint") != claim.input_fingerprint
        or _input_identity(item) != claim.input_fingerprint
        or detail.get("managed_build_policy") != claim.candidate.previous_policy
        or current_managed_build_policy(
            claim.candidate.kind, source_format=detail.get("source_format")
        ).fingerprint
        != claim.candidate.target_policy
        or not await _active(db, item, claim.candidate)
    ):
        raise ContentPublicationError("content.revision_changed")
    return item


async def load_rebuild_input(db, claim):
    """Snapshot only required immutable inputs, not every chapter/image mapping."""
    from app.services.content.index.managed_rebuild_preparation import (
        ManagedRebuildInput,
    )
    from app.services.content.reading.reading_content_indexer import (
        EPUB_UNIT_MODEL_VERSION,
    )
    from app.services.core.source_id import parse_source_id

    item = await _recheck(db, claim)
    kind = claim.candidate.kind
    roles = {
        "epub": ("source", "render_input"),
        "pdf": ("source",),
        "comic": ("source",),
        "audiobook": ("source", "audio", "subtitle", "cover", "resource_manifest"),
    }[kind]
    input_clause = Resource.role.in_(roles)
    if kind in {"epub", "pdf"}:
        input_clause = input_clause | and_(
            Resource.role == "cover", Resource.resource_key == "cover-source"
        )
    # Accepted Audiobook caps: 2,048 audio + their source aliases, 4,096
    # subtitles, cover, retained metadata and directory (8,195 rows). Select
    # one sentinel beyond that, never narrow the supported package profile.
    # Image/chapter fan-out of EPUB/Comic is deliberately not loaded here.
    rows = (
        await db.execute(
            select(Resource, ManagedObject.size_bytes, ManagedObject.sha256)
            .join(ManagedObject, ManagedObject.id == Resource.object_id)
            .where(
                Resource.publication_id == claim.candidate.publication_id,
                input_clause,
                ManagedObject.state == "ready",
            )
            .order_by(Resource.resource_key)
            .limit(8196)
        )
    ).all()
    if not rows or len(rows) == 8196:
        raise ContentPublicationError("content.incomplete_publication")
    resources = tuple(
        ContentResourceRead(
            claim.candidate.publication_id,
            item.id,
            kind,
            claim.candidate.revision,
            ContentResourceSpec(
                key=resource.resource_key,
                role=resource.role,
                object_id=resource.object_id,
                media_type=resource.media_type,
                delivery=resource.delivery_json,
            ),
            size,
            sha,
        )
        for resource, size, sha in rows
    )
    detail = item.detail_json or {}
    migrate = False
    if kind == "epub":
        originals = [read for read in resources if read.resource.role == "source"]
        if (
            len(originals) != 1
            or originals[0].resource.key != "source"
            or claim.checksum != "sha256:" + originals[0].object_sha256
        ):
            raise ContentPublicationError("content.revision_changed")
        identities = await db.scalars(
            select(SourceItemUnit.source_id)
            .where(
                SourceItemUnit.source_item_id == item.id,
                SourceItemUnit.status == "active",
            )
            .limit(5001)
        )
        ids = list(identities)
        if not ids or len(ids) > 5000:
            raise ContentPublicationError("content.invalid_publication")
        for source_id in ids:
            parsed = parse_source_id(source_id)
            if parsed is None or parsed.source_type != "epub":
                raise ContentPublicationError("content.invalid_publication")
            migrate |= int(parsed.unit_model_version or 1) < EPUB_UNIT_MODEL_VERSION
    return ManagedRebuildInput(
        item_id=item.id,
        item_key=item.item_id,
        kind=kind,
        source_format=detail.get("source_format"),
        filename=str(
            (detail.get("epub_filename") if kind == "epub" else None)
            or detail.get("filename")
            or (f"{item.item_id}.epub" if kind == "epub" else item.item_id)
        ),
        epub_item_key=detail.get("indexed_epub_book_id"),
        title=item.title,
        converter_version=detail.get("managed_converter_version"),
        resources=resources,
        include_migration_texts=migrate,
    )


async def activate_rebuild(db, *, claim, candidate) -> None:
    from app.services.content.reading.reading_content_indexer import (
        activate_managed_epub_index,
    )
    from app.services.content.reading.pdf_import import activate_managed_pdf_index
    from app.services.content.comic.comic_import import activate_managed_comic_index
    from app.services.content.audiobook.audiobook_import import (
        activate_managed_audiobook_index,
    )

    await _recheck(db, claim)
    if candidate.spec.kind != claim.candidate.kind:
        raise ContentPublicationError("content.invalid_publication")
    if candidate.spec.kind == "epub":
        await activate_managed_epub_index(
            db,
            item_id=claim.candidate.item_id,
            candidate=candidate.index,
            expected_artifact_key=claim.previous_artifact,
            expected_source_checksum=claim.checksum,
            build_fingerprint=candidate.spec.build_fingerprint,
            cover_variants=candidate.cover_variants,
            has_cover=candidate.has_cover,
        )
    else:
        activate = {
            "pdf": activate_managed_pdf_index,
            "comic": activate_managed_comic_index,
            "audiobook": activate_managed_audiobook_index,
        }[candidate.spec.kind]
        await activate(
            db,
            item_id=claim.candidate.item_id,
            candidate=candidate,
            expected_index_fingerprint=claim.previous_index,
        )
    publication_id = await prepare_content_publication(
        db,
        item_id=claim.candidate.item_id,
        operation_key=claim.operation_key,
        spec=candidate.spec,
    )
    await activate_content_publication(
        db, item_id=claim.candidate.item_id, publication_id=publication_id, user_id=None
    )
    await finish_attempt(db, claim=claim, status="completed")


async def finish_attempt(db, *, claim, status: str, parse_report=None) -> None:
    if status not in {"completed", "failed"}:
        raise ValueError("Invalid rebuild outcome")
    try:
        item = await lock_imported_item(db, claim.candidate.item_id)
    except LibraryEntryError:
        return
    await get_source_item_content(db, item.id)
    attempt = _attempt(item)
    # A late failure/ambiguous commit cannot overwrite a committed activation or
    # the evidence from another operation. Never change the active build policy.
    if (
        attempt.get("operation_key") == claim.operation_key
        and attempt.get("status") == "running"
    ):
        attempt = {**attempt, "status": status, "completed_at": utc_now().isoformat()}
        if status == "failed" and isinstance(parse_report, dict):
            from app.db.content_parse_reports_v1 import warning_count
            from app.services.content.reading.epub_parse_reports import (
                retain_parse_report,
            )

            attempt["parse_report_id"] = await retain_parse_report(
                db, item, parse_report, operation_key=claim.operation_key
            )
            attempt["parse_quality_status"] = parse_report.get("quality_status")
            attempt["parse_warning_count"] = warning_count(parse_report)
        _put_attempt(item, attempt)
        await db.flush()


async def managed_rebuild_status(db, *, user_id: str, scope: str) -> dict:
    kinds = rebuild_kinds(scope)
    attempt = SourceItem.detail_json[ATTEMPT_KEY]
    # Reuse the same expression/bind parameters in SELECT and GROUP BY. Two
    # separately constructed JSON paths are not equal expressions in PostgreSQL.
    status = attempt["status"].as_string()
    rows = await db.execute(
        select(status, func.count())
        .join(Publication, Publication.source_item_id == SourceItem.id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            SourceItem.status == "active",
            ContentSource.status == "active",
            imported_content_clause(),
            active_library_entry_clause(user_id),
            Publication.state == "active",
            Publication.kind.in_(kinds),
            attempt["publication_id"].as_string() == Publication.id,
        )
        .group_by(status)
    )
    counts = dict(rows.all())
    running, failed = counts.get("running", 0), counts.get("failed", 0)
    return {
        "schema_version": "1.0",
        "scope": scope,
        "status": "running" if running else "failed" if failed else "idle",
        "rerun_requested": False,
        "generation": 0,
        "started_at": None,
        "completed_at": None,
        "last_error": None,
        "stats": {"running": running, "failed": failed},
    }
