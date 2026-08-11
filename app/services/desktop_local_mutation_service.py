from __future__ import annotations

import json
import hashlib
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db.capabilities import dialect_name_from_session
from app.models.core.local_sync_orm import DesktopLocalMutation


@dataclass(frozen=True)
class DesktopLocalMutationClass:
    class_id: str
    label: str
    merge_rule: str
    upload_policy: str
    preview_bucket: str


MUTATION_CLASSES: dict[str, DesktopLocalMutationClass] = {
    "append_only_event": DesktopLocalMutationClass(
        class_id="append_only_event",
        label="Append-only event",
        merge_rule="dedupe_by_client_mutation_id_and_event_identity",
        upload_policy="mergeable",
        preview_bucket="canMerge",
    ),
    "current_position_state": DesktopLocalMutationClass(
        class_id="current_position_state",
        label="Current-position state",
        merge_rule="deterministic_latest_or_furthest_position",
        upload_policy="mergeable",
        preview_bucket="canMerge",
    ),
    "versioned_user_authored_record": DesktopLocalMutationClass(
        class_id="versioned_user_authored_record",
        label="Versioned user-authored record",
        merge_rule="version_or_updated_at_conflict_detection",
        upload_policy="mergeable",
        preview_bucket="canMerge",
    ),
    "metadata_only_resource": DesktopLocalMutationClass(
        class_id="metadata_only_resource",
        label="Metadata-only resource",
        merge_rule="sync_metadata_and_hashes_without_file_bodies",
        upload_policy="metadata_only",
        preview_bucket="metadataOnly",
    ),
    "local_only_artifact": DesktopLocalMutationClass(
        class_id="local_only_artifact",
        label="Local-only artifact",
        merge_rule="never_upload_default_export_only_on_explicit_media_archive",
        upload_policy="local_only",
        preview_bucket="localOnly",
    ),
    "provider_job": DesktopLocalMutationClass(
        class_id="provider_job",
        label="Provider job",
        merge_rule="store_job_state_locally_provider_upload_requires_configuration",
        upload_policy="optional_upload",
        preview_bucket="optionalUpload",
    ),
}

SYNC_STATES = {"pending", "merged", "conflict", "ignored", "failed"}


def _utc_iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat()


def _payload_bytes(payload: Any) -> int:
    return len(
        json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str).encode(
            "utf-8"
        )
    )


def _empty_bucket() -> dict[str, int]:
    return {"count": 0, "bytes": 0}


def _canonical_json(value: Any) -> str:
    return json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )


def _json_safe_payload(payload: dict[str, Any] | None) -> dict[str, Any]:
    return json.loads(_canonical_json(payload or {}))


def is_desktop_local_mutation_outbox_enabled(db: AsyncSession) -> bool:
    return bool(settings.LUMORALINGO_LOCAL_DATABASE_PATH) and (
        dialect_name_from_session(db) == "sqlite"
    )


def build_desktop_local_client_mutation_id(
    *,
    user_id: str,
    mutation_class: str,
    domain: str,
    entity_type: str,
    operation: str,
    entity_id: str | None = None,
    payload: dict[str, Any] | None = None,
    base_version: str | None = None,
) -> str:
    body = {
        "user_id": user_id,
        "mutation_class": mutation_class,
        "domain": domain,
        "entity_type": entity_type,
        "operation": operation,
        "entity_id": entity_id,
        "payload": payload or {},
        "base_version": base_version,
    }
    digest = hashlib.sha256(_canonical_json(body).encode("utf-8")).hexdigest()
    return f"dlm:{digest}"


def _mutation_to_payload(
    mutation: DesktopLocalMutation,
    *,
    duplicate: bool = False,
) -> dict[str, Any]:
    return {
        "id": mutation.id,
        "user_id": mutation.user_id,
        "client_mutation_id": mutation.client_mutation_id,
        "mutation_class": mutation.mutation_class,
        "domain": mutation.domain,
        "entity_type": mutation.entity_type,
        "entity_id": mutation.entity_id,
        "operation": mutation.operation,
        "payload": mutation.payload_json or {},
        "base_version": mutation.base_version,
        "merge_rule": mutation.merge_rule,
        "upload_policy": mutation.upload_policy,
        "sync_state": mutation.sync_state,
        "conflict": mutation.conflict_json,
        "created_at": _utc_iso(mutation.created_at),
        "updated_at": _utc_iso(mutation.updated_at),
        "duplicate": duplicate,
    }


def list_desktop_local_mutation_classes() -> list[dict[str, str]]:
    return [
        {
            "class_id": item.class_id,
            "label": item.label,
            "merge_rule": item.merge_rule,
            "upload_policy": item.upload_policy,
            "preview_bucket": item.preview_bucket,
        }
        for item in MUTATION_CLASSES.values()
    ]


async def append_desktop_local_mutation(
    db: AsyncSession,
    *,
    user_id: str,
    client_mutation_id: str,
    mutation_class: str,
    domain: str,
    entity_type: str,
    operation: str,
    entity_id: str | None = None,
    payload: dict[str, Any] | None = None,
    base_version: str | None = None,
    commit: bool = True,
) -> dict[str, Any]:
    normalized_class = mutation_class.strip()
    definition = MUTATION_CLASSES.get(normalized_class)
    if definition is None:
        allowed = ", ".join(MUTATION_CLASSES)
        raise ValueError(
            f"Unknown desktop local mutation_class. Expected one of: {allowed}"
        )

    existing = await db.scalar(
        select(DesktopLocalMutation).where(
            DesktopLocalMutation.user_id == user_id,
            DesktopLocalMutation.client_mutation_id == client_mutation_id,
        )
    )
    if existing is not None:
        return _mutation_to_payload(existing, duplicate=True)

    mutation = DesktopLocalMutation(
        user_id=user_id,
        client_mutation_id=client_mutation_id.strip(),
        mutation_class=definition.class_id,
        domain=domain.strip(),
        entity_type=entity_type.strip(),
        entity_id=entity_id.strip() if entity_id else None,
        operation=operation.strip(),
        payload_json=_json_safe_payload(payload),
        base_version=base_version.strip() if base_version else None,
        merge_rule=definition.merge_rule,
        upload_policy=definition.upload_policy,
        sync_state="pending",
    )
    db.add(mutation)
    if commit:
        await db.commit()
    else:
        await db.flush()
    await db.refresh(mutation)
    return _mutation_to_payload(mutation)


async def record_desktop_local_mutation_if_enabled(
    db: AsyncSession,
    *,
    user_id: str,
    mutation_class: str,
    domain: str,
    entity_type: str,
    operation: str,
    entity_id: str | None = None,
    payload: dict[str, Any] | None = None,
    base_version: str | None = None,
    client_mutation_id: str | None = None,
    commit: bool = True,
) -> dict[str, Any] | None:
    if not is_desktop_local_mutation_outbox_enabled(db):
        return None

    resolved_client_mutation_id = (
        client_mutation_id
        or build_desktop_local_client_mutation_id(
            user_id=user_id,
            mutation_class=mutation_class,
            domain=domain,
            entity_type=entity_type,
            operation=operation,
            entity_id=entity_id,
            payload=payload,
            base_version=base_version,
        )
    )
    return await append_desktop_local_mutation(
        db,
        user_id=user_id,
        client_mutation_id=resolved_client_mutation_id,
        mutation_class=mutation_class,
        domain=domain,
        entity_type=entity_type,
        entity_id=entity_id,
        operation=operation,
        payload=payload,
        base_version=base_version,
        commit=commit,
    )


async def append_desktop_local_mutation_without_commit(
    db: AsyncSession,
    *,
    user_id: str,
    mutation_class: str,
    domain: str,
    entity_type: str,
    operation: str,
    entity_id: str | None = None,
    payload: dict[str, Any] | None = None,
    base_version: str | None = None,
    command_id: str | None = None,
) -> dict[str, Any] | None:
    if not is_desktop_local_mutation_outbox_enabled(db):
        return None
    return await append_desktop_local_mutation(
        db,
        user_id=user_id,
        client_mutation_id=command_id or f"wordbook:{uuid.uuid4()}",
        mutation_class=mutation_class,
        domain=domain,
        entity_type=entity_type,
        operation=operation,
        entity_id=entity_id,
        payload=payload,
        base_version=base_version,
        commit=False,
    )


async def list_desktop_local_mutations(
    db: AsyncSession,
    *,
    user_id: str,
    sync_state: str | None = "pending",
    limit: int = 100,
) -> list[dict[str, Any]]:
    statement = select(DesktopLocalMutation).where(
        DesktopLocalMutation.user_id == user_id
    )
    if sync_state:
        normalized_state = sync_state.strip()
        if normalized_state not in SYNC_STATES:
            allowed = ", ".join(sorted(SYNC_STATES))
            raise ValueError(
                f"Unknown desktop local sync_state. Expected one of: {allowed}"
            )
        statement = statement.where(DesktopLocalMutation.sync_state == normalized_state)
    statement = statement.order_by(
        DesktopLocalMutation.created_at, DesktopLocalMutation.id
    ).limit(max(1, min(int(limit or 100), 500)))
    result = await db.execute(statement)
    return [_mutation_to_payload(item) for item in result.scalars().all()]


async def build_desktop_local_mutation_merge_preview(
    db: AsyncSession,
    *,
    user_id: str,
) -> dict[str, Any]:
    preview = {
        "canMerge": _empty_bucket(),
        "metadataOnly": _empty_bucket(),
        "localOnly": _empty_bucket(),
        "optionalUpload": _empty_bucket(),
        "pendingMutationCount": 0,
        "conflictCount": 0,
    }
    result = await db.execute(
        select(DesktopLocalMutation).where(DesktopLocalMutation.user_id == user_id)
    )
    rows = result.scalars().all()
    if not rows:
        return preview

    for mutation in rows:
        definition = MUTATION_CLASSES.get(mutation.mutation_class)
        bucket_name = definition.preview_bucket if definition else "canMerge"
        bucket = preview[bucket_name]
        bucket["count"] += 1
        bucket["bytes"] += _payload_bytes(mutation.payload_json or {})
        if mutation.sync_state == "pending":
            preview["pendingMutationCount"] += 1
        if mutation.sync_state == "conflict":
            preview["conflictCount"] += 1

    return preview


async def count_desktop_local_mutations(
    db: AsyncSession,
    *,
    user_id: str,
) -> int:
    count = await db.scalar(
        select(func.count(DesktopLocalMutation.id)).where(
            DesktopLocalMutation.user_id == user_id
        )
    )
    return int(count or 0)
