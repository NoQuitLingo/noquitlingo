from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any, Callable

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import AsyncSessionLocal
from app.db.upsert import (
    insert_for_session,
    on_conflict_do_nothing_for_session,
    with_for_update_if_supported,
)
from app.models.content.source_subscription_schemas import (
    LibraryCollectionMatchRules,
    LocalSourceLibraryCollection,
)
from app.models.orm import (
    ContentSource,
    LibraryCollectionGenerationState,
    SourceItem,
    UserLibraryCollection,
)
from app.services.content.core.library_entries import active_library_entry_clause
from app.services.content.reading.instance_library_access import (
    is_instance_library_reading_book,
)
from app.services.core.llm import llm_service


AUTO_COLLECTION_ORIGINS = {"fallback", "llm"}
INTENT_COLLECTION_ORIGIN = "intent_llm"
SYSTEM_COLLECTION_ORIGIN = "system"
UNCLASSIFIED_COLLECTION_KEY = "system:unclassified"
MAX_LLM_GROUPS = 40

LIBRARY_COLLECTIONS_JSON_TOOL: dict[str, Any] = {
    "name": "return_library_collections",
    "description": "Return user-facing collections for local library folder paths.",
    "parameters": {
        "type": "object",
        "properties": {
            "collections": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "title": {"type": "string"},
                        "folder_prefixes": {
                            "type": "array",
                            "items": {"type": "string"},
                        },
                        "folder_keys": {
                            "type": "array",
                            "items": {"type": "string"},
                        },
                    },
                    "required": ["title", "folder_prefixes", "folder_keys"],
                    "additionalProperties": False,
                },
            }
        },
        "required": ["collections"],
        "additionalProperties": False,
    },
}


@dataclass(frozen=True)
class LibraryCollectionSpec:
    collection_key: str
    title: str
    summary: str | None
    match_rules: dict[str, list[str]]
    origin: str


ScheduleCollectionGeneration = Callable[[str, str, str, tuple[str, ...]], None]


async def ensure_source_library_collections(
    db: AsyncSession,
    *,
    user_id: str,
    source: ContentSource,
    items: list[SourceItem],
    folder_counts: dict[str, int] | None = None,
    item_folder_keys: dict[str, str | None] | None = None,
    schedule_generation: ScheduleCollectionGeneration | None = None,
) -> list[LocalSourceLibraryCollection]:
    # Callers supply already-admitted items/counts; never derive these from an
    # instance-wide inventory. The owned fallback loader applies SQL admission.
    visible_items = (
        [item for item in items if is_instance_library_reading_book(source, item)]
        if source.source_type == "reading"
        else items
    )
    folder_counts = (
        folder_counts if folder_counts is not None else _folder_counts(visible_items)
    )
    active_collections = await _load_active_collections(
        db,
        user_id=user_id,
        source_id=source.source_id,
    )
    has_confirmed_intent_scheme = any(
        collection.origin == INTENT_COLLECTION_ORIGIN
        for collection in active_collections
    )

    # A confirmed intent scheme replaces automatic folder grouping. Folder groups
    # remain the zero-configuration fallback until the user confirms an AI preview.
    if folder_counts and not has_confirmed_intent_scheme:
        folder_keys = tuple(sorted(folder_counts))
        fingerprint = _folder_fingerprint(folder_keys)
        state = await _get_generation_state(
            db,
            user_id=user_id,
            source_id=source.source_id,
        )
        if _needs_auto_sync(state, active_collections, fingerprint):
            # Concurrent Home/Sources first reads may both observe no state.
            # Claim one account/source row before touching any collection rows.
            # SQLite uses the business engine's transaction-wide writer fence.
            state = await _lock_generation_state(
                db, user_id=user_id, source_id=source.source_id
            )
            active_collections = await _load_active_collections(
                db, user_id=user_id, source_id=source.source_id
            )
            if not _needs_auto_sync(state, active_collections, fingerprint):
                await db.commit()
            else:
                await _initialize_auto_collections(
                    db,
                    user_id=user_id,
                    source=source,
                    fingerprint=fingerprint,
                    folder_counts=folder_counts,
                    schedule_generation=schedule_generation,
                )
                active_collections = await _load_active_collections(
                    db, user_id=user_id, source_id=source.source_id
                )

    resolved_item_folder_keys = item_folder_keys
    if resolved_item_folder_keys is None:
        resolved_item_folder_keys = await _load_active_item_folder_keys(
            db, source=source, user_id=user_id
        )
    return _collection_payloads(
        active_collections,
        folder_counts,
        item_folder_keys=resolved_item_folder_keys,
    )


def _needs_auto_sync(
    state: LibraryCollectionGenerationState | None,
    collections: list[UserLibraryCollection],
    fingerprint: str,
) -> bool:
    if any(collection.origin == INTENT_COLLECTION_ORIGIN for collection in collections):
        return False
    return (
        state is None
        or state.folder_fingerprint != fingerprint
        or not any(
            collection.origin in AUTO_COLLECTION_ORIGINS for collection in collections
        )
    )


async def _lock_generation_state(
    db: AsyncSession, *, user_id: str, source_id: str
) -> LibraryCollectionGenerationState:
    insert = insert_for_session(db, LibraryCollectionGenerationState).values(
        user_id=user_id, source_id=source_id, folder_fingerprint=""
    )
    await db.execute(
        on_conflict_do_nothing_for_session(
            insert,
            db,
            constraint="uq_library_collection_generation_source",
            index_elements=["user_id", "source_id"],
        )
    )
    result = await db.execute(
        with_for_update_if_supported(
            select(LibraryCollectionGenerationState)
            .where(
                LibraryCollectionGenerationState.user_id == user_id,
                LibraryCollectionGenerationState.source_id == source_id,
            )
            .execution_options(populate_existing=True),
            db,
        )
    )
    return result.scalar_one()


async def _initialize_auto_collections(
    db: AsyncSession,
    *,
    user_id: str,
    source: ContentSource,
    fingerprint: str,
    folder_counts: dict[str, int],
    schedule_generation: ScheduleCollectionGeneration | None,
) -> None:
    fallback_specs = build_fallback_library_collection_specs(folder_counts)
    llm_available = llm_service.get_async_client() is not None
    can_schedule_llm = llm_available and schedule_generation is not None
    await _sync_auto_collections(
        db,
        user_id=user_id,
        source=source,
        fingerprint=fingerprint,
        specs=fallback_specs,
    )
    await _upsert_generation_state(
        db,
        user_id=user_id,
        source_id=source.source_id,
        fingerprint=fingerprint,
        strategy="fallback",
        status="pending_llm" if can_schedule_llm else "fallback",
        model=llm_service.model_name if llm_available else None,
        groups=fallback_specs,
        last_error=_generation_unavailable_reason(
            llm_available=llm_available,
            can_schedule_llm=can_schedule_llm,
        ),
    )
    await db.commit()
    if can_schedule_llm:
        schedule_generation(
            user_id, source.source_id, fingerprint, tuple(sorted(folder_counts))
        )


async def regenerate_library_collections_with_llm_in_new_session(
    user_id: str,
    source_id: str,
    fingerprint: str,
    folder_keys: tuple[str, ...],
) -> None:
    async with AsyncSessionLocal() as db:
        source_result = await db.execute(
            select(ContentSource)
            .where(ContentSource.source_id == source_id)
            .where(ContentSource.status == "active")
        )
        source = source_result.scalars().first()
        if source is None:
            return

        state = await _get_generation_state(
            db,
            user_id=user_id,
            source_id=source_id,
        )
        if state is None or state.folder_fingerprint != fingerprint:
            return
        active_collections = await _load_active_collections(
            db,
            user_id=user_id,
            source_id=source_id,
        )
        if any(
            collection.origin == INTENT_COLLECTION_ORIGIN
            for collection in active_collections
        ):
            return

        try:
            specs = await _generate_llm_collection_specs(folder_keys)
            await _sync_auto_collections(
                db,
                user_id=user_id,
                source=source,
                fingerprint=fingerprint,
                specs=specs,
            )
            await _upsert_generation_state(
                db,
                user_id=user_id,
                source_id=source_id,
                fingerprint=fingerprint,
                strategy="llm",
                status="completed",
                model=llm_service.model_name,
                groups=specs,
                last_error=None,
            )
            await commit_collection_sync(db)
        except Exception as exc:  # pragma: no cover - network/provider dependent
            await _upsert_generation_state(
                db,
                user_id=user_id,
                source_id=source_id,
                fingerprint=fingerprint,
                strategy="fallback",
                status="fallback",
                model=llm_service.model_name,
                groups=build_fallback_library_collection_specs(
                    {folder_key: 1 for folder_key in folder_keys}
                ),
                last_error=str(exc)[:2000],
            )
            await commit_collection_sync(db)


async def commit_collection_sync(db: AsyncSession) -> bool:
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        return False
    return True


def _generation_unavailable_reason(
    *,
    llm_available: bool,
    can_schedule_llm: bool,
) -> str | None:
    if can_schedule_llm:
        return None
    if llm_available:
        return "LLM generation scheduler is not available."
    return "Primary LLM client is not configured."


def build_fallback_library_collection_specs(
    folder_counts: dict[str, int],
) -> list[LibraryCollectionSpec]:
    folder_keys = sorted(key for key in folder_counts if key.strip())
    if not folder_keys:
        return []

    prefix_counts: dict[str, int] = {}
    for folder_key in folder_keys:
        parts = _folder_parts(folder_key)
        for depth in range(1, len(parts)):
            prefix = "/".join(parts[:depth])
            prefix_counts[prefix] = prefix_counts.get(prefix, 0) + 1

    grouped: dict[tuple[str, str], list[str]] = {}
    for folder_key in folder_keys:
        prefix = _deepest_shared_prefix(folder_key, prefix_counts)
        if prefix:
            grouped.setdefault(("prefix", prefix), []).append(folder_key)
        else:
            grouped.setdefault(("exact", folder_key), []).append(folder_key)

    specs: list[LibraryCollectionSpec] = []
    for (kind, value), _grouped_keys in grouped.items():
        if kind == "prefix":
            match_rules = {"folder_prefixes": [value]}
            title = _folder_title(value)
            summary = _format_folder_label(value)
        else:
            match_rules = {"folder_keys": [value]}
            title = _folder_title(value)
            summary = _format_folder_label(value)
        specs.append(
            LibraryCollectionSpec(
                collection_key=_collection_key(match_rules),
                title=title,
                summary=summary if summary != title else None,
                match_rules=match_rules,
                origin="fallback",
            )
        )

    return sorted(specs, key=lambda spec: spec.title.lower())


def _folder_counts(items: list[SourceItem]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for item in items:
        detail = item.detail_json if isinstance(item.detail_json, dict) else {}
        folder_key = detail.get("library_folder_key")
        if not isinstance(folder_key, str) or not folder_key.strip():
            continue
        key = folder_key.strip()
        counts[key] = counts.get(key, 0) + 1
    return counts


async def _load_active_item_folder_keys(
    db: AsyncSession,
    *,
    source: ContentSource,
    user_id: str,
) -> dict[str, str | None]:
    result = await db.execute(
        select(
            SourceItem.item_id,
            SourceItem.item_type,
            SourceItem.detail_json["local_book_id"].as_string().label("local_book_id"),
            SourceItem.detail_json["source_format"].as_string().label("source_format"),
            SourceItem.detail_json["library_folder_key"]
            .as_string()
            .label("folder_key"),
        )
        .where(SourceItem.source_db_id == source.id)
        .where(active_library_entry_clause(user_id))
        .where(SourceItem.status == "active")
    )
    item_folder_keys: dict[str, str | None] = {}
    for row in result:
        item = SimpleNamespace(
            item_type=row.item_type,
            detail_json={
                "local_book_id": row.local_book_id,
                "source_format": row.source_format,
            },
        )
        if source.source_type == "reading" and not is_instance_library_reading_book(
            source, item
        ):
            continue
        folder_key = row.folder_key
        item_folder_keys[str(row.item_id)] = (
            folder_key.strip()
            if isinstance(folder_key, str) and folder_key.strip()
            else None
        )
    return item_folder_keys


def _folder_fingerprint(folder_keys: tuple[str, ...]) -> str:
    payload = json.dumps(folder_keys, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _folder_parts(folder_key: str) -> list[str]:
    return [part.strip() for part in folder_key.split("/") if part.strip()]


def _deepest_shared_prefix(
    folder_key: str,
    prefix_counts: dict[str, int],
) -> str | None:
    parts = _folder_parts(folder_key)
    for depth in range(len(parts) - 1, 0, -1):
        prefix = "/".join(parts[:depth])
        if prefix_counts.get(prefix, 0) >= 2:
            return prefix
    return None


def _folder_title(folder_key: str) -> str:
    parts = _folder_parts(folder_key)
    return parts[-1] if parts else "Library Collection"


def _format_folder_label(folder_key: str) -> str:
    return " / ".join(_folder_parts(folder_key)) or folder_key


def _collection_key(match_rules: dict[str, list[str]]) -> str:
    payload = json.dumps(match_rules, ensure_ascii=False, sort_keys=True)
    return f"auto:{hashlib.sha1(payload.encode('utf-8')).hexdigest()[:16]}"


async def _get_generation_state(
    db: AsyncSession,
    *,
    user_id: str,
    source_id: str,
) -> LibraryCollectionGenerationState | None:
    result = await db.execute(
        select(LibraryCollectionGenerationState).where(
            LibraryCollectionGenerationState.user_id == user_id,
            LibraryCollectionGenerationState.source_id == source_id,
        )
    )
    return result.scalars().first()


async def _load_active_collections(
    db: AsyncSession,
    *,
    user_id: str,
    source_id: str,
) -> list[UserLibraryCollection]:
    result = await db.execute(
        select(UserLibraryCollection)
        .where(UserLibraryCollection.user_id == user_id)
        .where(UserLibraryCollection.source_id == source_id)
        .where(UserLibraryCollection.status == "active")
        .execution_options(populate_existing=True)
        .order_by(
            UserLibraryCollection.pinned_home.desc(),
            UserLibraryCollection.home_sort_order.asc(),
            UserLibraryCollection.title.asc(),
            UserLibraryCollection.id.asc(),
        )
    )
    return list(result.scalars().all())


async def _sync_auto_collections(
    db: AsyncSession,
    *,
    user_id: str,
    source: ContentSource,
    fingerprint: str,
    specs: list[LibraryCollectionSpec],
) -> None:
    result = await db.execute(
        select(UserLibraryCollection)
        .where(UserLibraryCollection.user_id == user_id)
        .where(UserLibraryCollection.source_id == source.source_id)
    )
    existing = list(result.scalars().all())
    if any(
        collection.origin == INTENT_COLLECTION_ORIGIN and collection.status == "active"
        for collection in existing
    ):
        return
    existing_by_key = {collection.collection_key: collection for collection in existing}
    active_auto_keys: set[str] = set()

    for spec in specs:
        collection = existing_by_key.get(spec.collection_key)
        if collection is not None and collection.customized_at is not None:
            continue
        if collection is None:
            collection = UserLibraryCollection(
                user_id=user_id,
                source_db_id=source.id,
                source_id=source.source_id,
                collection_key=spec.collection_key,
            )
            db.add(collection)
        collection.source_db_id = source.id
        collection.title = spec.title
        collection.summary = spec.summary
        collection.match_rules_json = spec.match_rules
        collection.origin = spec.origin
        collection.fingerprint = fingerprint
        collection.status = "active"
        active_auto_keys.add(spec.collection_key)

    for collection in existing:
        if collection.customized_at is not None:
            continue
        if (
            collection.origin in AUTO_COLLECTION_ORIGINS
            and collection.collection_key not in active_auto_keys
        ):
            collection.status = "inactive"

    await db.flush()


async def _upsert_generation_state(
    db: AsyncSession,
    *,
    user_id: str,
    source_id: str,
    fingerprint: str,
    strategy: str,
    status: str,
    model: str | None,
    groups: list[LibraryCollectionSpec],
    last_error: str | None,
) -> None:
    state = await _get_generation_state(db, user_id=user_id, source_id=source_id)
    if state is None:
        state = LibraryCollectionGenerationState(
            user_id=user_id,
            source_id=source_id,
            folder_fingerprint=fingerprint,
        )
        db.add(state)
    state.folder_fingerprint = fingerprint
    state.strategy = strategy
    state.status = status
    state.model = model
    state.groups_json = {"collections": [_spec_to_json(spec) for spec in groups]}
    state.last_error = last_error
    await db.flush()


def _collection_payloads(
    collections: list[UserLibraryCollection],
    folder_counts: dict[str, int],
    *,
    item_folder_keys: dict[str, str | None] | None = None,
) -> list[LocalSourceLibraryCollection]:
    payloads: list[LocalSourceLibraryCollection] = []
    for collection in collections:
        rules = _clean_match_rules(collection.match_rules_json)
        item_count = _count_matching_items(
            folder_counts,
            rules,
            item_folder_keys=item_folder_keys,
        )
        if item_count <= 0:
            continue
        payloads.append(
            LocalSourceLibraryCollection(
                collection_db_id=collection.id,
                collection_key=collection.collection_key,
                title=collection.title,
                summary=collection.summary,
                item_count=item_count,
                origin=collection.origin,
                pinned_home=collection.pinned_home,
                home_sort_order=collection.home_sort_order,
                match_rules=LibraryCollectionMatchRules(**rules),
            )
        )
    return payloads


def _clean_match_rules(raw: Any) -> dict[str, list[str]]:
    raw_dict = raw if isinstance(raw, dict) else {}
    rules: dict[str, list[str]] = {}
    for key in ("folder_keys", "folder_prefixes", "item_ids"):
        values = raw_dict.get(key)
        cleaned = (
            [
                value.strip()
                for value in values
                if isinstance(value, str) and value.strip()
            ]
            if isinstance(values, list)
            else []
        )
        if cleaned:
            rules[key] = sorted(dict.fromkeys(cleaned))
    return rules


def _count_matching_items(
    folder_counts: dict[str, int],
    rules: dict[str, list[str]],
    *,
    item_folder_keys: dict[str, str | None] | None = None,
) -> int:
    if item_folder_keys is not None:
        return sum(
            1
            for item_id, folder_key in item_folder_keys.items()
            if source_item_matches_rules(
                item_id=item_id,
                folder_key=folder_key,
                rules=rules,
            )
        )
    if rules.get("item_ids"):
        return 0
    return sum(
        count
        for folder_key, count in folder_counts.items()
        if _folder_matches_rules(folder_key, rules)
    )


def source_item_matches_rules(
    *,
    item_id: str,
    folder_key: str | None,
    rules: dict[str, list[str]],
) -> bool:
    if item_id in set(rules.get("item_ids", [])):
        return True
    return bool(folder_key and _folder_matches_rules(folder_key, rules))


def _folder_matches_rules(folder_key: str, rules: dict[str, list[str]]) -> bool:
    if folder_key in set(rules.get("folder_keys", [])):
        return True
    for prefix in rules.get("folder_prefixes", []):
        if folder_key == prefix or folder_key.startswith(f"{prefix}/"):
            return True
    return False


async def _generate_llm_collection_specs(
    folder_keys: tuple[str, ...],
) -> list[LibraryCollectionSpec]:
    if llm_service.get_async_client() is None:
        raise RuntimeError("Primary LLM client is not configured.")

    response = await llm_service.create_primary_json_completion(
        messages=[
            {
                "role": "system",
                "content": (
                    "You group local ebook library folder paths into user-facing collections. "
                    "Return strict JSON only. Prefer meaningful series, source, or topic folders. "
                    "Use folder_prefixes for shared parent paths and folder_keys for exact single folders."
                ),
            },
            {
                "role": "user",
                "content": json.dumps(
                    {
                        "schema": {
                            "collections": [
                                {
                                    "title": "short display title",
                                    "folder_prefixes": ["optional shared parent path"],
                                    "folder_keys": ["optional exact folder path"],
                                }
                            ]
                        },
                        "folders": list(folder_keys),
                    },
                    ensure_ascii=False,
                ),
            },
        ],
        temperature=0,
        max_tokens=3000,
        json_tool=LIBRARY_COLLECTIONS_JSON_TOOL,
        empty_content_retries=1,
    )
    data = json.loads(response)
    groups = data.get("collections") or data.get("groups")
    specs = _validate_llm_groups(groups, folder_keys)
    if not specs:
        raise ValueError("LLM returned no valid library collections.")
    return specs


def _validate_llm_groups(
    groups: Any,
    folder_keys: tuple[str, ...],
) -> list[LibraryCollectionSpec]:
    if not isinstance(groups, list):
        return []

    folder_key_set = set(folder_keys)
    specs: list[LibraryCollectionSpec] = []
    seen_keys: set[str] = set()
    covered: set[str] = set()

    for group in groups[:MAX_LLM_GROUPS]:
        if not isinstance(group, dict):
            continue
        title = group.get("title")
        if not isinstance(title, str) or not title.strip():
            continue
        rules = _clean_match_rules(group)
        exact_keys = [
            key for key in rules.get("folder_keys", []) if key in folder_key_set
        ]
        prefixes = [
            prefix
            for prefix in rules.get("folder_prefixes", [])
            if any(
                key == prefix or key.startswith(f"{prefix}/") for key in folder_key_set
            )
        ]
        clean_rules: dict[str, list[str]] = {}
        if exact_keys:
            clean_rules["folder_keys"] = exact_keys
        if prefixes:
            clean_rules["folder_prefixes"] = prefixes
        if not clean_rules:
            continue
        collection_key = _collection_key(clean_rules)
        if collection_key in seen_keys:
            continue
        seen_keys.add(collection_key)
        for folder_key in folder_keys:
            if _folder_matches_rules(folder_key, clean_rules):
                covered.add(folder_key)
        specs.append(
            LibraryCollectionSpec(
                collection_key=collection_key,
                title=title.strip(),
                summary=None,
                match_rules=clean_rules,
                origin="llm",
            )
        )

    uncovered = {key: 1 for key in folder_keys if key not in covered}
    specs.extend(build_fallback_library_collection_specs(uncovered))
    return specs


def _spec_to_json(spec: LibraryCollectionSpec) -> dict[str, Any]:
    return {
        "collection_key": spec.collection_key,
        "title": spec.title,
        "summary": spec.summary,
        "match_rules": spec.match_rules,
        "origin": spec.origin,
    }
