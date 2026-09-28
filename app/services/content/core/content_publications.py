"""Immutable typed maps and transactional activation over managed files.

No provider/file work runs here. Importers prepare bytes outside the transaction,
then commit maps, index pointers and Library Entries together. Account admission
and byte liveness are deliberately different relationships.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
from uuid import uuid4

from pydantic import ValidationError
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.db.upsert import insert_for_session, with_for_update_if_supported
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublication as Publication,
    ContentPublicationResource as Resource,
    ContentPublicationUnit as Unit,
)
from app.models.content.content_publication_schemas import (
    ContentPublicationSpec,
    ContentResourceSpec,
    WholeObjectDelivery,
)
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import ManagedObject
from app.services.content.core.library_entries import (
    active_library_entry_clause,
    imported_content_clause,
    include_verified_item,
    lock_imported_item,
    remove_library_entry,
)
from app.services.core.managed_files import ManagedFiles


class ContentPublicationError(ValueError):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class ContentResourceRead:
    publication_id: str
    item_id: int
    kind: str
    revision: str
    resource: ContentResourceSpec
    object_size: int
    object_sha256: str


def _fingerprint(item_id: int, spec: ContentPublicationSpec) -> str:
    payload = spec.model_dump(mode="json")
    payload["source_item_id"] = item_id
    payload["resources"].sort(key=lambda resource: resource["key"])
    payload["units"].sort(key=lambda unit: unit["unit_index"])
    return hashlib.sha256(
        json.dumps(
            payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False
        ).encode()
    ).hexdigest()


def _indexed_revision_clause():
    return or_(
        and_(
            Publication.kind == "epub",
            SourceItem.active_epub_artifact_key == Publication.revision,
        ),
        and_(
            Publication.kind == "pdf",
            SourceItem.checksum == Publication.revision,
            SourceItem.detail_json["indexed_pdf_revision"].as_string()
            == Publication.revision,
        ),
        and_(
            Publication.kind == "comic",
            SourceItem.detail_json["document_revision"].as_string()
            == Publication.revision,
        ),
        and_(
            Publication.kind == "audiobook",
            SourceItem.checksum == Publication.revision,
        ),
    )


def _indexed_unit_revision_clause():
    return or_(
        and_(
            Publication.kind == "epub",
            SourceItemUnit.detail_json["artifact_key"].as_string()
            == Publication.revision,
        ),
        and_(
            Publication.kind.in_(("pdf", "comic")),
            SourceItemUnit.detail_json["document_revision"].as_string()
            == Publication.revision,
        ),
        and_(
            Publication.kind == "audiobook",
            SourceItemUnit.detail_json["package_fingerprint"].as_string()
            == Publication.revision,
        ),
    )


def _resource_spec(row: Resource) -> ContentResourceSpec:
    try:
        return ContentResourceSpec.model_validate(
            {
                "key": row.resource_key,
                "role": row.role,
                "object_id": row.object_id,
                "media_type": row.media_type,
                "delivery": row.delivery_json,
            }
        )
    except ValidationError as exc:
        raise ContentPublicationError("content.invalid_publication") from exc


async def _object_ids(db: AsyncSession, publication_id: str) -> list[str]:
    return list(
        (
            await db.scalars(
                select(Resource.object_id)
                .where(Resource.publication_id == publication_id)
                .distinct()
                .order_by(Resource.object_id)
            )
        ).all()
    )


async def _attach_objects(db: AsyncSession, publication_id: str) -> None:
    # Different items can share several objects. Global ordering prevents two
    # item owners from acquiring those object locks in opposite directions.
    for object_id in await _object_ids(db, publication_id):
        await ManagedFiles.attach(
            db,
            object_id,
            owner_kind="content_publication",
            owner_id=publication_id,
            role="object:" + object_id,
        )


async def _detach_objects(db: AsyncSession, publication_id: str) -> None:
    for object_id in await _object_ids(db, publication_id):
        await ManagedFiles.detach(
            db,
            object_id,
            owner_kind="content_publication",
            owner_id=publication_id,
            role="object:" + object_id,
        )


async def prepare_content_publication(
    db: AsyncSession,
    *,
    item_id: int,
    operation_key: str,
    spec: ContentPublicationSpec,
) -> str:
    """Persist a complete, import-verified map; never activate partially ready data.

    Caller owns commit/rollback. A repeated operation must have the same complete
    map. This does not turn an upload hash into a package/edition identity.
    Release the managed-file preparation operations in this transaction after
    this typed publication has acquired its own liveness references.
    """
    if not isinstance(operation_key, str) or not 1 <= len(operation_key) <= 200:
        raise ContentPublicationError("content.invalid_operation")
    item = await lock_imported_item(db, item_id)
    expected_type = {
        "epub": "book",
        "pdf": "book",
        "comic": "comic_book",
        "audiobook": "audiobook_book",
    }[spec.kind]
    if item.item_type != expected_type:
        raise ContentPublicationError("content.invalid_publication")
    digest = _fingerprint(item_id, spec)
    prior = await db.scalar(
        select(Publication).where(Publication.operation_key == operation_key)
    )
    if prior is not None:
        if prior.source_item_id != item_id or prior.fingerprint != digest:
            raise ContentPublicationError("content.operation_conflict")
        return prior.id
    object_ids = {resource.object_id for resource in spec.resources}
    active_id = await db.scalar(
        select(Publication.id).where(
            Publication.source_item_id == item_id, Publication.state == "active"
        )
    )
    if active_id is not None:
        object_ids.update(await _object_ids(db, active_id))
    objects = {
        row.id: row
        for row in (
            await db.scalars(
                with_for_update_if_supported(
                    select(ManagedObject)
                    .where(ManagedObject.id.in_(sorted(object_ids)))
                    .order_by(ManagedObject.id)
                    .execution_options(populate_existing=True),
                    db,
                )
            )
        ).all()
    }
    for resource in spec.resources:
        obj = objects.get(resource.object_id)
        if obj is None or obj.state not in {"ready", "retired"} or not obj.receipt_json:
            raise ContentPublicationError("content.incomplete_publication")
        delivery = resource.delivery
        if (
            not isinstance(delivery, WholeObjectDelivery)
            and delivery.offset + delivery.length > obj.size_bytes
        ):
            raise ContentPublicationError("content.invalid_publication")
        if (
            spec.kind in {"pdf", "comic"}
            and resource.role == "source"
            and spec.revision != "sha256:" + obj.sha256
        ):
            raise ContentPublicationError("content.revision_changed")
    publication_id = uuid4().hex
    inserted = await db.scalar(
        insert_for_session(db, Publication)
        .values(
            id=publication_id,
            source_item_id=item_id,
            operation_key=operation_key,
            kind=spec.kind,
            revision=spec.revision,
            format_version=spec.format_version,
            build_fingerprint=spec.build_fingerprint,
            fingerprint=digest,
            state="prepared",
        )
        .on_conflict_do_nothing(index_elements=[Publication.operation_key])
        .returning(Publication.id)
    )
    if inserted is None:
        raise ContentPublicationError("content.operation_conflict")
    db.add_all(
        [
            Resource(
                publication_id=publication_id,
                resource_key=resource.key,
                role=resource.role,
                object_id=resource.object_id,
                media_type=resource.media_type,
                delivery_json=resource.delivery.model_dump(mode="json"),
            )
            for resource in spec.resources
        ]
    )
    await db.flush()
    db.add_all(
        [
            Unit(
                publication_id=publication_id,
                source_id=unit.source_id,
                unit_index=unit.unit_index,
                resource_key=unit.resource_key,
            )
            for unit in spec.units
        ]
    )
    await db.flush()
    await _attach_objects(db, publication_id)
    return publication_id


async def activate_content_publication(
    db: AsyncSession,
    *,
    item_id: int,
    publication_id: str,
    user_id: str | None,
) -> None:
    """Commit with index activation; old publication survives rollback.

    None grants nobody: intake orchestration can consume its independently fenced
    pending claims in the same transaction before activating. With no remaining
    entries, the complete publication stays recorded but bytes retire normally.
    """
    item = await lock_imported_item(db, item_id)
    publication = await db.scalar(
        select(Publication)
        .where(Publication.id == publication_id, Publication.source_item_id == item_id)
        .execution_options(populate_existing=True)
    )
    if publication is None or publication.state == "retired":
        raise ContentPublicationError("content.publication_unavailable")
    if item.status != "active":
        raise ContentPublicationError("content.index_not_ready")
    matches_revision = await db.scalar(
        select(Publication.id)
        .join(SourceItem, SourceItem.id == Publication.source_item_id)
        .where(Publication.id == publication_id, _indexed_revision_clause())
    )
    if not matches_revision:
        raise ContentPublicationError("content.revision_changed")
    indexed = set(
        (
            await db.execute(
                select(SourceItemUnit.source_id, SourceItemUnit.unit_index).where(
                    SourceItemUnit.source_item_id == item_id,
                    SourceItemUnit.status == "active",
                    SourceItemUnit.source_type == publication.kind,
                )
            )
        ).all()
    )
    mapped = set(
        (
            await db.execute(
                select(Unit.source_id, Unit.unit_index).where(
                    Unit.publication_id == publication_id
                )
            )
        ).all()
    )
    if not mapped or indexed != mapped:
        raise ContentPublicationError("content.unit_map_changed")
    matching_revision_count = await db.scalar(
        select(func.count())
        .select_from(SourceItemUnit)
        .join(Publication, Publication.source_item_id == SourceItemUnit.source_item_id)
        .where(
            Publication.id == publication_id,
            SourceItemUnit.status == "active",
            SourceItemUnit.source_type == publication.kind,
            _indexed_unit_revision_clause(),
        )
    )
    if matching_revision_count != len(mapped):
        raise ContentPublicationError("content.revision_changed")
    # Reattach first, including replay after the last entry was removed. If
    # deletion already won, activation fails instead of reviving missing bytes.
    # Lock all old/new objects once in sorted order before attach/detach phases.
    previous = await db.scalar(
        select(Publication).where(
            Publication.source_item_id == item_id,
            Publication.state == "active",
            Publication.id != publication_id,
        )
    )
    ids = set(await _object_ids(db, publication_id))
    if previous is not None:
        ids.update(await _object_ids(db, previous.id))
    await db.execute(
        with_for_update_if_supported(
            select(ManagedObject.id)
            .where(ManagedObject.id.in_(sorted(ids)))
            .order_by(ManagedObject.id),
            db,
        )
    )
    await _attach_objects(db, publication_id)
    instant = utc_now()
    if previous is not None:
        previous.state, previous.retired_at = "retired", instant
        await db.flush()  # release the partial unique active-item slot first
        await _detach_objects(db, previous.id)
    publication.state = "active"
    publication.activated_at = publication.activated_at or instant
    await db.flush()
    if user_id is not None:
        await include_verified_item(db, user_id=user_id, item_id=item_id)
    elif not await db.scalar(
        select(LibraryEntry.source_item_id)
        .where(LibraryEntry.source_item_id == item_id, LibraryEntry.status == "active")
        .limit(1)
    ):
        await _detach_objects(db, publication_id)


async def withdraw_content_entry(db: AsyncSession, *, item_id: int, user_id: str):
    """Account-only removal with last-entry byte retirement; never erase learning."""
    membership = await remove_library_entry(db, user_id=user_id, item_id=item_id)
    count = await db.scalar(
        select(func.count())
        .select_from(LibraryEntry)
        .where(LibraryEntry.source_item_id == item_id, LibraryEntry.status == "active")
    )
    if not count:
        active = await db.scalar(
            select(Publication.id).where(
                Publication.source_item_id == item_id, Publication.state == "active"
            )
        )
        if active is not None:
            await _detach_objects(db, active)
    return membership


async def retire_prepared_publication(
    db: AsyncSession, *, item_id: int, publication_id: str
) -> None:
    """Explicit failed/canceled candidate cleanup, not a retry or bucket sweep."""
    await lock_imported_item(db, item_id)
    publication = await db.scalar(
        select(Publication)
        .where(Publication.id == publication_id, Publication.source_item_id == item_id)
        .execution_options(populate_existing=True)
    )
    if publication is None or publication.state == "active":
        raise ContentPublicationError("content.publication_unavailable")
    publication.state = "retired"
    publication.retired_at = publication.retired_at or utc_now()
    await _detach_objects(db, publication_id)


async def resolve_content_resource(
    db: AsyncSession,
    *,
    user_id: str,
    item_id: int,
    resource_key: str | None = None,
    source_id: str | None = None,
    expected_revision: str | None = None,
) -> ContentResourceRead:
    """One authorized exact resource, without hydrating the book/unit map.

    Exactly one selector is accepted. This is a domain read, not an object-id or
    caller-supplied range API. Close the session before acquiring byte leases.
    """
    if (resource_key is None) == (source_id is None):
        raise ContentPublicationError("content.invalid_request")
    query = (
        select(Publication, Resource, ManagedObject.size_bytes, ManagedObject.sha256)
        .join(Resource, Resource.publication_id == Publication.id)
        .join(ManagedObject, ManagedObject.id == Resource.object_id)
        .join(SourceItem, SourceItem.id == Publication.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            SourceItem.id == item_id,
            SourceItem.status == "active",
            ContentSource.status == "active",
            imported_content_clause(),
            active_library_entry_clause(user_id),
            Publication.state == "active",
            ManagedObject.state == "ready",
            _indexed_revision_clause(),
        )
    )
    if resource_key is not None:
        query = query.where(Resource.resource_key == resource_key)
    else:
        query = (
            query.join(
                Unit,
                (Unit.publication_id == Publication.id)
                & (Unit.resource_key == Resource.resource_key),
            )
            .join(
                SourceItemUnit,
                (SourceItemUnit.source_item_id == SourceItem.id)
                & (SourceItemUnit.source_id == Unit.source_id)
                & (SourceItemUnit.unit_index == Unit.unit_index),
            )
            .where(
                Unit.source_id == source_id,
                SourceItemUnit.status == "active",
                SourceItemUnit.source_type == Publication.kind,
                _indexed_unit_revision_clause(),
            )
        )
    row = (await db.execute(query)).one_or_none()
    if row is None:
        raise ContentPublicationError("content.not_found")
    publication, resource, size, sha256 = row
    if expected_revision is not None and expected_revision != publication.revision:
        raise ContentPublicationError("content.revision_changed")
    spec = _resource_spec(resource)
    if (
        not isinstance(spec.delivery, WholeObjectDelivery)
        and spec.delivery.offset + spec.delivery.length > size
    ):
        raise ContentPublicationError("content.invalid_publication")
    return ContentResourceRead(
        publication.id,
        item_id,
        publication.kind,
        publication.revision,
        spec,
        size,
        sha256,
    )
