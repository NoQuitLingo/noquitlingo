"""Explicit, transactional inclusion of previously unassigned operator inventory.

This command creates Library Entries, never a competing canonical owner column.
It does not touch files, parse content, change identities, assign managed uploads
or revive an entry that the account already removed.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
import hashlib
import json
import re
from typing import Any

from sqlalchemy import select

from app.core.db import AsyncSessionFactory, open_async_session
from app.core.datetime_utils import utc_now
from app.db.upsert import insert_for_session
from app.models.auth.user_orm import User
from app.models.content.content_orm import ContentSource, SourceItem
from app.models.content.content_upload_orm import ContentUploadAsset
from app.models.content.library_entry_orm import LibraryEntry

_LOCAL_TYPES = {
    "builtin:reading:local": "book",
    "builtin:audiobook:local": "audiobook_book",
    "builtin:visual-reading:local": "comic_book",
}


@dataclass
class OwnershipCounts:
    total: int = 0
    to_assign: int = 0
    already_owned: int = 0
    conflicts: int = 0
    excluded: int = 0


@dataclass(frozen=True)
class OwnershipAdoptionReport:
    owner_user_id: str
    fingerprint: str
    applied: bool
    assigned: int
    counts: OwnershipCounts
    sources: dict[str, OwnershipCounts] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class OwnershipAdoptionError(RuntimeError):
    def __init__(self, code: str, report: OwnershipAdoptionReport | None = None):
        self.code = code
        self.report = report
        super().__init__(code)


def _classification(row: dict[str, Any], target: str) -> str:
    if (
        row["item_type"] != _LOCAL_TYPES[row["source_id"]]
        or str(row["source_format"] or "").casefold() == "plain_text"
        or row["has_upload_asset"]
        or row["ingest_origin"] not in {None, "", "operator_import"}
        or row["upload_asset_sha256"]
        or str(row["item_id"]).startswith("managed-")
        or str(row["library_rel_path"] or "")
        .replace("\\", "/")
        .startswith("managed-uploads/")
    ):
        return "excluded"
    for owner in (
        *(user_id for user_id, _status in row["library_owners"]),
        row["detail_owner"],
        row["detail_user"],
    ):
        if owner is not None and str(owner) != target:
            return "conflicts"
    return "already_owned" if row["library_owners"] else "to_assign"


class LegacyOwnershipAdoption:
    def __init__(self, sessions: AsyncSessionFactory):
        self._sessions = sessions

    async def run(
        self,
        *,
        owner_user_id: int,
        apply: bool = False,
        expected_fingerprint: str | None = None,
    ) -> OwnershipAdoptionReport:
        if type(owner_user_id) is not int or owner_user_id < 1:
            raise OwnershipAdoptionError("ownership.invalid_account")
        if apply and (
            not expected_fingerprint
            or not re.fullmatch(r"[0-9a-f]{64}", expected_fingerprint)
        ):
            raise OwnershipAdoptionError("ownership.preview_required")
        target = str(owner_user_id)
        async with open_async_session(self._sessions) as db:
            user_query = select(User.id, User.is_active, User.deleted_at).where(
                User.id == owner_user_id
            )
            source_query = (
                select(ContentSource.id, ContentSource.source_id, ContentSource.status)
                .where(ContentSource.source_id.in_(_LOCAL_TYPES))
                .order_by(ContentSource.id)
            )
            if apply:
                user_query = user_query.with_for_update()
                source_query = source_query.with_for_update()
            user = (await db.execute(user_query)).first()
            if user is None or not user.is_active or user.deleted_at is not None:
                raise OwnershipAdoptionError("ownership.account_unavailable")
            sources = [dict(row) for row in (await db.execute(source_query)).mappings()]
            managed = (
                select(ContentUploadAsset.id)
                .where(ContentUploadAsset.source_item_id == SourceItem.id)
                .exists()
            )
            query = (
                select(
                    SourceItem.id,
                    SourceItem.source_db_id,
                    SourceItem.item_id,
                    SourceItem.item_type,
                    SourceItem.status,
                    SourceItem.title,
                    SourceItem.checksum,
                    SourceItem.active_epub_artifact_key,
                    ContentSource.source_id,
                    SourceItem.detail_json["source_format"]
                    .as_string()
                    .label("source_format"),
                    SourceItem.detail_json["ingest_origin"]
                    .as_string()
                    .label("ingest_origin"),
                    SourceItem.detail_json["owner_user_id"]
                    .as_string()
                    .label("detail_owner"),
                    SourceItem.detail_json["user_id"].as_string().label("detail_user"),
                    SourceItem.detail_json["upload_asset_sha256"]
                    .as_string()
                    .label("upload_asset_sha256"),
                    SourceItem.detail_json["library_rel_path"]
                    .as_string()
                    .label("library_rel_path"),
                    managed.label("has_upload_asset"),
                )
                .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
                .where(
                    SourceItem.source_db_id.in_([source["id"] for source in sources])
                )
                .order_by(SourceItem.id)
            )
            if apply:
                query = query.with_for_update(of=SourceItem)
            rows = [dict(row) for row in (await db.execute(query)).mappings()]
            # SourceItem locks above serialize with membership/publication owners.
            # Include removed entries as history: this adoption command cannot
            # silently resurrect them or assign their content to another account.
            owners: dict[int, list[tuple[str, str]]] = {}
            owner_rows = await db.execute(
                select(
                    LibraryEntry.source_item_id,
                    LibraryEntry.user_id,
                    LibraryEntry.status,
                )
                .join(SourceItem, SourceItem.id == LibraryEntry.source_item_id)
                .where(
                    SourceItem.source_db_id.in_([source["id"] for source in sources])
                )
                .order_by(LibraryEntry.source_item_id, LibraryEntry.user_id)
            )
            for item_id, user_id, status in owner_rows:
                owners.setdefault(item_id, []).append((user_id, status))
            for row in rows:
                row["library_owners"] = owners.get(row["id"], [])
            counts = OwnershipCounts()
            by_source = {source: OwnershipCounts() for source in _LOCAL_TYPES}
            pending_ids: list[int] = []
            fingerprint_rows = []
            for row in rows:
                classification = _classification(row, target)
                for counter in (counts, by_source[row["source_id"]]):
                    counter.total += 1
                    setattr(
                        counter, classification, getattr(counter, classification) + 1
                    )
                if classification == "to_assign":
                    pending_ids.append(row["id"])
                # Preview/apply/rerun share an identity, but an intervening
                # removal remains a material inventory change.
                normalized = dict(row)
                if classification == "to_assign":
                    normalized["library_owners"] = [(target, "active")]
                fingerprint_rows.append(normalized)
            digest = hashlib.sha256(
                json.dumps(
                    {
                        "version": 2,
                        "owner_user_id": target,
                        "sources": sources,
                        "items": fingerprint_rows,
                    },
                    sort_keys=True,
                    separators=(",", ":"),
                    ensure_ascii=True,
                ).encode("utf-8")
            ).hexdigest()
            report = OwnershipAdoptionReport(
                target, digest, False, 0, counts, by_source
            )
            if not apply:
                # No commit (including a caller-supplied session's pending state).
                return report
            if counts.conflicts:
                raise OwnershipAdoptionError("ownership.conflict", report)
            if digest != expected_fingerprint:
                raise OwnershipAdoptionError("ownership.inventory_changed", report)
            # Bounded parameter lists for SQLite, one transaction for all chunks.
            assigned = 0
            instant = utc_now()
            for offset in range(0, len(pending_ids), 100):
                result = await db.scalars(
                    insert_for_session(db, LibraryEntry)
                    .values(
                        [
                            {
                                "user_id": target,
                                "source_item_id": item_id,
                                "status": "active",
                                "created_at": instant,
                                "updated_at": instant,
                            }
                            for item_id in pending_ids[offset : offset + 100]
                        ]
                    )
                    .on_conflict_do_nothing(
                        index_elements=[
                            LibraryEntry.user_id,
                            LibraryEntry.source_item_id,
                        ]
                    )
                    .returning(LibraryEntry.source_item_id)
                )
                assigned += len(result.all())
            if assigned != len(pending_ids):
                raise OwnershipAdoptionError("ownership.inventory_changed", report)
            await db.commit()
            return OwnershipAdoptionReport(
                target, digest, True, assigned, counts, by_source
            )
