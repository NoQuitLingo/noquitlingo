import hashlib
import random
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any

from sqlalchemy import JSON, Text, and_, case, cast, false, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import AsyncSessionLocal
from app.models.content.source_subscription_schemas import (
    ContentSourceSummaryResponse,
    CoverResource,
    LibraryFolderMetadata,
    LocalSourceLibraryCollection,
    LocalSourceLibraryItem,
    LocalSourceLibraryResponse,
    LocalSourceLibrarySource,
    SourceCollectionPreviewItem,
    SourceCollectionSummary,
)
from app.models.orm import ContentIndexState, ContentSource, SourceItem
from app.models.content.podcast_orm import PodcastFeedSubscription
from app.services.content.core.source_item_reads import (
    SourceItemSummary,
    source_item_summary_columns,
    source_item_summary_from_row,
)
from app.services.content.core.library_entries import (
    accessible_indexed_item_clause,
    active_library_entry_clause,
    library_membership_cache_token,
)
from app.services.content.reading.instance_library_access import (
    is_instance_library_reading_book,
)
from app.services.content.subscription import (
    library_collection_intent_service,
    library_collection_service,
    source_subscription_service,
)
from app.services.content.podcast.podcast_service import podcast_service
from app.services.core.cache_service import cache_service
from app.services.core.swr_cache import swr_cache


COLLECTION_IDS = ("reading", "podcast", "audiobook", "visual-reading")
SOURCE_SUMMARY_CACHE_FRESH_SECONDS = 30
SOURCE_SUMMARY_CACHE_STALE_SECONDS = 15 * 60
SOURCE_SUMMARY_INDEX_SCOPES = {
    "reading": ("reading",),
    "audiobook": ("audiobook",),
    "visual-reading": ("visual-reading",),
}
LOCAL_SOURCE_IDS = (
    "builtin:reading:local",
    "builtin:visual-reading:local",
    "builtin:audiobook:local",
)


@dataclass(slots=True)
class _SummarySourceItemView:
    id: int
    source_db_id: int
    item_id: str
    item_type: str
    capabilities_json: dict[str, Any]
    detail_json: dict[str, Any]


@dataclass(frozen=True, slots=True)
class _PreviewSourceItem:
    source: SourceItemSummary
    metadata: dict[str, Any]


@dataclass(frozen=True, slots=True)
class _ShelfSourceItem:
    source: SourceItemSummary
    metadata: dict[str, Any]
    resources: dict[str, Any]


# These response fields are not in the stored catalog. Keep this finite profile
# explicit; never fall back to the full detail payload when a value is absent.
_SHELF_DETAIL_KEYS = (
    "published_at",
    "index_error",
    "indexed_units",
    "library_root_kind",
    "library_rel_path",
    "original_parent_dirs",
)


def _shelf_source_item_columns() -> tuple[Any, ...]:
    return (
        *source_item_summary_columns(for_navigation=True),
        SourceItem.resources_json.label("source_item__resources"),
        *(
            SourceItem.detail_json[key].label(f"shelf__{key}")
            for key in _SHELF_DETAIL_KEYS
        ),
    )


def _shelf_source_item_from_row(row: Mapping[str, Any]) -> _ShelfSourceItem:
    source = source_item_summary_from_row(row)
    return _ShelfSourceItem(
        source=source,
        metadata={
            **{key: row[f"shelf__{key}"] for key in _SHELF_DETAIL_KEYS},
            "library_folder_key": source.library_folder_key,
        },
        resources=(
            dict(row["source_item__resources"])
            if isinstance(row["source_item__resources"], dict)
            else {}
        ),
    )


@dataclass(slots=True)
class _LocalSourceInventory:
    item_ids: set[str]
    item_folder_keys: dict[str, str | None]
    folder_counts: dict[str, int]


def _empty_collections() -> dict[str, SourceCollectionSummary]:
    return {key: SourceCollectionSummary() for key in COLLECTION_IDS}


def _can_open_reading_item(item: SourceItem) -> bool:
    capabilities = source_subscription_service.parse_mode_capabilities(
        item.capabilities_json
    )
    if not capabilities:
        return True
    reading = capabilities.get(source_subscription_service.LearningMode.READING)
    sentence_study = capabilities.get(
        source_subscription_service.LearningMode.SENTENCE_STUDY
    )
    if reading is None and sentence_study is None:
        return True
    unsupported = source_subscription_service.ModeCapabilityState.UNSUPPORTED
    return reading != unsupported or sentence_study != unsupported


def _is_failed_source_item_detail(detail_raw: Any) -> bool:
    detail = detail_raw if isinstance(detail_raw, dict) else {}
    return detail.get("index_status") == "failed"


def _reading_item_problem(detail_raw: Any) -> dict[str, Any] | None:
    detail = detail_raw if isinstance(detail_raw, dict) else {}
    if detail.get("index_status") != "migration_blocked":
        return None
    problem_detail = (
        "Saved reading and review positions are being migrated. "
        "Your learning data is preserved; try this book again after indexing finishes."
    )
    return {
        "summary": problem_detail,
        "stat": "Learning migration",
        "is_problem": True,
        "problem_label": "Learning migration",
        "problem_detail": problem_detail,
    }


def _sample_preview_id(
    samples: list[int], item_id: int, seen_count: int, limit: int
) -> None:
    if limit <= 0:
        return
    if len(samples) < limit:
        samples.append(item_id)
        return
    index = random.randrange(seen_count)
    if index < limit:
        samples[index] = item_id


async def _summary_source_item_rows(
    db: AsyncSession,
    source_db_ids: list[int],
    *,
    user_id: str,
):
    if not source_db_ids:
        return []
    result = await db.execute(
        select(
            SourceItem.id,
            SourceItem.source_db_id,
            SourceItem.item_id,
            SourceItem.item_type,
            SourceItem.capabilities_json,
            SourceItem.catalog_metadata_json["index_status"].label("index_status"),
            SourceItem.catalog_metadata_json["local_book_id"].label("local_book_id"),
            SourceItem.catalog_metadata_json["source_format"].label("source_format"),
        )
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(accessible_indexed_item_clause(user_id))
        .where(ContentSource.status == "active")
        .where(SourceItem.source_db_id.in_(source_db_ids))
        .where(SourceItem.status == "active")
        .order_by(SourceItem.id.asc())
    )
    return result.all()


async def _preview_source_items_by_id(
    db: AsyncSession,
    item_ids: list[int],
    *,
    user_id: str,
) -> dict[int, _PreviewSourceItem]:
    if not item_ids:
        return {}
    result = await db.execute(
        select(
            *source_item_summary_columns(),
            SourceItem.detail_json["page_count"].as_integer().label("page_count"),
            SourceItem.detail_json["format"].as_string().label("format"),
            SourceItem.detail_json["canonical_id"].as_string().label("canonical_id"),
            SourceItem.detail_json["track_count"].as_integer().label("track_count"),
            SourceItem.detail_json["author"].label("author"),
            SourceItem.detail_json["metadata"]["problem_label"]
            .as_string()
            .label("problem_label"),
            SourceItem.detail_json["metadata"]["problem_detail"]
            .as_string()
            .label("problem_detail"),
            SourceItem.detail_json["metadata"]["error"]
            .as_string()
            .label("metadata_error"),
        )
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(accessible_indexed_item_clause(user_id))
        .where(ContentSource.status == "active", SourceItem.status == "active")
        .where(SourceItem.id.in_(item_ids))
    )
    items: dict[int, _PreviewSourceItem] = {}
    for row in result.mappings():
        source = source_item_summary_from_row(row)
        items[source.id] = _PreviewSourceItem(
            source=source,
            metadata={
                "source_format": source.source_format,
                "index_status": source.index_status,
                **{
                    key: row[key]
                    for key in (
                        "page_count",
                        "format",
                        "canonical_id",
                        "track_count",
                        "author",
                    )
                },
                "metadata": {
                    "problem_label": row["problem_label"],
                    "problem_detail": row["problem_detail"],
                    "error": row["metadata_error"],
                },
            },
        )
    return items


async def _ensure_preview_cover_resource(
    db: AsyncSession,
    item: SourceItemSummary,
) -> tuple[SourceItemSummary, CoverResource | None, bool]:
    del db
    return item, item.cover, False


async def _source_item_inventories(
    db: AsyncSession,
    sources: list[ContentSource],
    *,
    user_id: str,
) -> dict[int, _LocalSourceInventory]:
    inventories = {
        source.id: _LocalSourceInventory(
            item_ids=set(),
            item_folder_keys={},
            folder_counts={},
        )
        for source in sources
    }
    if not sources:
        return inventories

    source_by_id = {source.id: source for source in sources}
    result = await db.execute(
        select(
            SourceItem.source_db_id,
            SourceItem.item_id,
            SourceItem.item_type,
            SourceItem.catalog_metadata_json["local_book_id"].label("local_book_id"),
            SourceItem.catalog_metadata_json["source_format"].label("source_format"),
            SourceItem.library_folder_key,
        )
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(accessible_indexed_item_clause(user_id))
        .where(ContentSource.status == "active")
        .where(SourceItem.source_db_id.in_(source_by_id))
        .where(SourceItem.status == "active")
    )
    for row in result.all():
        source = source_by_id.get(row.source_db_id)
        if source is None:
            continue
        expected_item_type = (
            library_collection_intent_service.collection_source_item_type(source)
        )
        if expected_item_type and row.item_type != expected_item_type:
            continue
        if source.source_type == "reading":
            item_view = SimpleNamespace(
                item_type=row.item_type,
                detail_json={
                    "local_book_id": row.local_book_id,
                    "source_format": row.source_format,
                },
            )
            if not is_instance_library_reading_book(source, item_view):
                continue

        inventory = inventories[source.id]
        item_id = str(row.item_id)
        folder_key = (
            row.library_folder_key.strip()
            if isinstance(row.library_folder_key, str)
            and row.library_folder_key.strip()
            else None
        )
        inventory.item_ids.add(item_id)
        inventory.item_folder_keys[item_id] = folder_key
        if folder_key is not None:
            inventory.folder_counts[folder_key] = (
                inventory.folder_counts.get(folder_key, 0) + 1
            )
    return inventories


def _static_query_literal(value: str | int):
    """Inline fixed shelf-query values so PostgreSQL can use expression indexes."""
    return literal(value, literal_execute=True)


def _source_item_detail_text(key: str):
    key_literal = literal(
        key,
        type_=JSON.JSONStrIndexType(),
        literal_execute=True,
    )
    return SourceItem.detail_json[key_literal].as_string()


def _catalog_string_condition(key: str):
    # Casting JSON (not ->>/as_string text) retains JSON string quotes on both
    # SQLite and PostgreSQL. Reject coerced numbers/bools before count/pagination.
    key_literal = literal(key, type_=JSON.JSONStrIndexType(), literal_execute=True)
    return cast(SourceItem.catalog_metadata_json[key_literal], Text).like(
        _static_query_literal('"%"')
    )


def _source_item_visibility_conditions(
    source: ContentSource, user_id: str
) -> list[Any]:
    conditions: list[Any] = [
        active_library_entry_clause(user_id),
        SourceItem.source_db_id == source.id,
        SourceItem.status == _static_query_literal("active"),
    ]
    if source.source_type != "reading":
        expected_item_type = (
            library_collection_intent_service.collection_source_item_type(source)
        )
        if expected_item_type:
            conditions.append(
                SourceItem.item_type == _static_query_literal(expected_item_type)
            )
        return conditions
    if source.source_id != "builtin:reading:local":
        return [*conditions, false()]

    local_book_id = func.trim(SourceItem.local_book_id)
    source_format = func.lower(func.trim(SourceItem.source_format))
    return [
        *conditions,
        SourceItem.item_type == _static_query_literal("book"),
        _catalog_string_condition("local_book_id"),
        _catalog_string_condition("source_format"),
        local_book_id.is_not(None),
        local_book_id != _static_query_literal(""),
        source_format.is_not(None),
        source_format != _static_query_literal(""),
        source_format != _static_query_literal("plain_text"),
    ]


def _escape_like_pattern(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _source_item_collection_condition(
    collection: LocalSourceLibraryCollection,
):
    rules = collection.match_rules.model_dump(exclude_none=True)
    predicates: list[Any] = []
    item_ids = rules.get("item_ids", [])
    if item_ids:
        predicates.append(SourceItem.item_id.in_(item_ids))

    folder_key = func.trim(SourceItem.library_folder_key)
    folder_keys = rules.get("folder_keys", [])
    if folder_keys:
        predicates.append(folder_key.in_(folder_keys))
    for prefix in rules.get("folder_prefixes", []):
        escaped_prefix = _escape_like_pattern(prefix)
        predicates.append(
            or_(
                folder_key == prefix,
                folder_key.like(f"{escaped_prefix}/%", escape="\\"),
            )
        )
    return or_(*predicates) if predicates else false()


def _source_item_page_conditions(
    *,
    user_id: str,
    source: ContentSource,
    item_id: str | None,
    collection: LocalSourceLibraryCollection | None,
    library_kind: str | None,
) -> list[Any]:
    conditions = _source_item_visibility_conditions(source, user_id)
    if item_id is not None:
        conditions.append(SourceItem.item_id == item_id)
    if collection is not None:
        conditions.append(_source_item_collection_condition(collection))
    if library_kind in {"pdf", "reading"}:
        source_format = func.lower(func.trim(SourceItem.source_format))
        pdf_format = _static_query_literal("pdf")
        conditions.append(
            source_format == pdf_format
            if library_kind == "pdf"
            else source_format != pdf_format
        )
    return conditions


def _source_item_sort_rank_expression():
    index_status = func.trim(SourceItem.index_status)
    index_error = func.lower(
        func.coalesce(
            _source_item_detail_text("index_error"),
            _static_query_literal(""),
        )
    )
    return case(
        (
            and_(
                index_status == _static_query_literal("failed"),
                index_error.like(_static_query_literal("%drm%")),
            ),
            _static_query_literal(100),
        ),
        (
            index_status == _static_query_literal("pending_materialization"),
            _static_query_literal(90),
        ),
        (
            index_status == _static_query_literal("failed"),
            _static_query_literal(85),
        ),
        (
            index_status == _static_query_literal("too_many_units"),
            _static_query_literal(80),
        ),
        (
            index_status.in_(
                tuple(
                    _static_query_literal(value)
                    for value in ("discovered", "queued", "indexing", "pending")
                )
            ),
            _static_query_literal(20),
        ),
        else_=_static_query_literal(0),
    )


def _source_item_order_by():
    return (
        _source_item_sort_rank_expression().asc(),
        SourceItem.created_at.desc().nulls_last(),
        SourceItem.id.desc(),
    )


def _source_item_search_terms(search_query: str | None) -> tuple[str, ...]:
    if not search_query:
        return ()
    normalized = unicodedata.normalize("NFKC", search_query).casefold()
    return tuple(normalized.split())


def _source_item_search_projection_matches(
    row: Any,
    search_terms: tuple[str, ...],
) -> bool:
    parent_dirs = row.original_parent_dirs
    searchable_values = [
        row.title,
        row.summary,
        row.item_id,
        row.source_format,
        row.library_folder_key,
        row.library_rel_path,
        *(parent_dirs if isinstance(parent_dirs, list) else []),
    ]
    searchable_text = unicodedata.normalize(
        "NFKC",
        " ".join(value for value in searchable_values if isinstance(value, str)),
    ).casefold()
    return all(term in searchable_text for term in search_terms)


async def _searched_source_item_page(
    db: AsyncSession,
    *,
    conditions: list[Any],
    search_terms: tuple[str, ...],
    items_limit: int | None,
    items_offset: int,
) -> tuple[list[_ShelfSourceItem], int]:
    result = await db.execute(
        select(
            SourceItem.id,
            SourceItem.item_id,
            SourceItem.title,
            SourceItem.summary,
            SourceItem.source_format,
            SourceItem.library_folder_key,
            SourceItem.detail_json["library_rel_path"]
            .as_string()
            .label("library_rel_path"),
            SourceItem.detail_json["original_parent_dirs"].label(
                "original_parent_dirs"
            ),
        )
        .where(*conditions)
        .order_by(*_source_item_order_by())
    )
    matching_ids = [
        row.id
        for row in result.all()
        if _source_item_search_projection_matches(row, search_terms)
    ]
    total = len(matching_ids)
    offset = max(items_offset, 0)
    page_ids = (
        matching_ids[offset:]
        if items_limit is None
        else matching_ids[offset : offset + items_limit]
    )
    if not page_ids:
        return [], total

    page_result = await db.execute(
        select(*_shelf_source_item_columns()).where(
            SourceItem.id.in_(page_ids), *conditions
        )
    )
    page_items = [_shelf_source_item_from_row(row) for row in page_result.mappings()]
    item_by_id = {item.source.id: item for item in page_items}
    return [item_by_id[item_id] for item_id in page_ids if item_id in item_by_id], total


async def _source_item_page(
    db: AsyncSession,
    *,
    user_id: str,
    source: ContentSource,
    item_id: str | None,
    collection: LocalSourceLibraryCollection | None,
    items_limit: int | None,
    items_offset: int,
    library_kind: str | None = None,
    search_query: str | None = None,
) -> tuple[list[_ShelfSourceItem], int]:
    conditions = _source_item_page_conditions(
        user_id=user_id,
        source=source,
        item_id=item_id,
        collection=collection,
        library_kind=library_kind,
    )
    search_terms = _source_item_search_terms(search_query)
    if search_terms:
        return await _searched_source_item_page(
            db,
            conditions=conditions,
            search_terms=search_terms,
            items_limit=items_limit,
            items_offset=items_offset,
        )

    total = int(
        await db.scalar(select(func.count(SourceItem.id)).where(*conditions)) or 0
    )
    stmt = (
        select(*_shelf_source_item_columns())
        .where(*conditions)
        .order_by(*_source_item_order_by())
    )
    offset = max(items_offset, 0)
    if offset:
        stmt = stmt.offset(offset)
    if items_limit is not None:
        stmt = stmt.limit(max(items_limit, 0))
    result = await db.execute(stmt)
    return [_shelf_source_item_from_row(row) for row in result.mappings()], total


async def _active_sources_by_collection(
    db: AsyncSession,
    target_collections: set[str],
) -> list[ContentSource]:
    source_types = [
        source_type
        for source_type in target_collections
        if source_type in {"reading", "audiobook", "visual-reading"}
    ]
    if not source_types:
        return []
    result = await db.execute(
        select(ContentSource)
        .where(ContentSource.source_type.in_(source_types))
        .where(ContentSource.status == "active")
        .order_by(ContentSource.updated_at.desc(), ContentSource.id.desc())
    )
    return list(result.scalars().all())


async def get_local_source_library(
    db: AsyncSession,
    *,
    user_id: str,
    source_id: str | None = None,
    item_id: str | None = None,
    collection_key: str | None = None,
    search_query: str | None = None,
    items_limit: int | None = None,
    items_offset: int = 0,
    include_collections: bool = True,
) -> LocalSourceLibraryResponse:
    # Reader bundles carry indexed EPUB identities, not necessarily shelf IDs.
    # Resolve only the requested book through the same admission policy as reads;
    # do not scan/materialize the library or hydrate full diagnostic payloads.
    if source_id == "builtin:reading:local" and item_id is not None:
        identity = await source_subscription_service.find_accessible_local_book_identity_snapshot(
            db, item_id, user_id=user_id
        )
        if identity is not None:
            item_id = (
                await db.scalar(
                    select(SourceItem.item_id).where(SourceItem.id == identity.id)
                )
            ) or item_id
    source_stmt = (
        select(ContentSource)
        .where(ContentSource.source_id.in_(LOCAL_SOURCE_IDS))
        .where(ContentSource.status == "active")
        .order_by(ContentSource.source_id)
    )
    if source_id is not None:
        source_stmt = source_stmt.where(ContentSource.source_id == source_id)
    result = await db.execute(source_stmt)
    sources = [
        source
        for source in result.scalars().all()
        if source_subscription_service._is_builtin_local_source(source)
    ]
    inventories = (
        await _source_item_inventories(db, sources, user_id=user_id)
        if include_collections
        else {}
    )

    order = {source_id: index for index, source_id in enumerate(LOCAL_SOURCE_IDS)}
    response_sources: list[LocalSourceLibrarySource] = []
    for source in sorted(sources, key=lambda item: order.get(item.source_id, 999)):
        offset = max(items_offset, 0)
        if items_limit is None:
            limit = None
        else:
            limit = max(items_limit, 0)
        response_variants = [
            (
                source.source_id,
                source.source_type,
                _safe_title(source.title, "Local Source"),
                source.summary,
                None,
            )
        ]

        for (
            response_source_id,
            response_source_type,
            title,
            summary,
            library_kind,
        ) in response_variants:
            if source_id is not None and response_source_id != source_id:
                continue
            inventory = inventories.get(source.id)
            classification_status = None
            library_collections: list[LocalSourceLibraryCollection] = []
            if include_collections and inventory is not None:
                if response_source_id == source.source_id:
                    classification_status = await library_collection_intent_service.sync_pending_classification_state(
                        db,
                        user_id=user_id,
                        source=source,
                        active_item_ids=set(inventory.item_ids),
                    )
                library_collections = (
                    await library_collection_service.ensure_source_library_collections(
                        db,
                        user_id=user_id,
                        source=(
                            source
                            if response_source_id == source.source_id
                            else SimpleNamespace(
                                id=source.id, source_id=response_source_id
                            )
                        ),
                        items=[],
                        folder_counts=inventory.folder_counts,
                        item_folder_keys=inventory.item_folder_keys,
                        schedule_generation=None,
                    )
                )
            active_collection = _find_local_source_collection(
                library_collections, collection_key
            )
            library_items: list[LocalSourceLibraryItem] = []
            if collection_key and active_collection is None:
                paged_source_items = []
                total_visible_items = 0
            elif (
                limit == 0
                and item_id is None
                and not _source_item_search_terms(search_query)
                and library_kind is None
                and inventory is not None
            ):
                paged_source_items = []
                total_visible_items = (
                    active_collection.item_count
                    if active_collection is not None
                    else len(inventory.item_ids)
                )
            else:
                paged_source_items, total_visible_items = await _source_item_page(
                    db,
                    user_id=user_id,
                    source=source,
                    item_id=item_id,
                    collection=active_collection,
                    items_limit=limit,
                    items_offset=offset,
                    library_kind=library_kind,
                    search_query=search_query,
                )
            for shelf_item in paged_source_items:
                item = shelf_item.source
                detail = shelf_item.metadata
                published_at = (
                    detail.get("published_at")
                    if isinstance(detail.get("published_at"), str)
                    else None
                )
                library_items.append(
                    LocalSourceLibraryItem(
                        item_db_id=item.id,
                        item_id=item.item_id,
                        title=_safe_title(item.title, "Untitled"),
                        item_type=item.item_type,
                        cover_url=item.payload_cover_url,
                        cover=item.cover,
                        summary=item.summary,
                        mode_capabilities=_local_library_mode_capabilities(
                            item.capabilities_json
                        ),
                        content_revision=item.content_revision,
                        open_targets=item.open_targets,
                        resources=shelf_item.resources,
                        library_folder=_library_folder_metadata(detail),
                        index_status=(
                            item.index_status
                            if isinstance(item.index_status, str)
                            else None
                        ),
                        index_error=(
                            detail.get("index_error")
                            if isinstance(detail.get("index_error"), str)
                            else None
                        ),
                        indexed_units=(
                            detail.get("indexed_units")
                            if isinstance(detail.get("indexed_units"), int)
                            else None
                        ),
                        source_format=(
                            item.source_format
                            if isinstance(item.source_format, str)
                            else None
                        ),
                        published_at=published_at,
                        updated_at=item.updated_at,
                    )
                )
            response_sources.append(
                LocalSourceLibrarySource(
                    source_db_id=source.id,
                    source_id=response_source_id,
                    source_type=response_source_type,
                    title=title,
                    summary=summary,
                    cover_url=source.cover_url,
                    library_collections=library_collections,
                    classification_status=classification_status,
                    items=library_items,
                    item_count=total_visible_items,
                    items_limit=limit,
                    items_offset=offset,
                    has_more_items=(offset + len(paged_source_items))
                    < total_visible_items,
                )
            )

    return LocalSourceLibraryResponse(sources=response_sources)


def _find_local_source_collection(
    collections: list[LocalSourceLibraryCollection],
    collection_key: str | None,
) -> LocalSourceLibraryCollection | None:
    if not collection_key:
        return None
    return next(
        (item for item in collections if item.collection_key == collection_key),
        None,
    )


def _safe_title(value: Any, fallback: str) -> str:
    if isinstance(value, str) and value.strip():
        return value.strip()
    return fallback


def _local_library_mode_capabilities(raw: Any) -> dict[str, str]:
    capabilities = source_subscription_service.parse_mode_capabilities(
        raw if isinstance(raw, dict) else None
    )
    return {mode.value: state.value for mode, state in capabilities.items()}


def _library_folder_metadata(detail: dict[str, Any]) -> LibraryFolderMetadata | None:
    root_kind = detail.get("library_root_kind")
    folder_key = detail.get("library_folder_key")
    rel_path = detail.get("library_rel_path")
    parent_dirs_raw = detail.get("original_parent_dirs")
    parent_dirs = (
        [value for value in parent_dirs_raw if isinstance(value, str)]
        if isinstance(parent_dirs_raw, list)
        else []
    )
    has_metadata = any(
        isinstance(value, str) and value.strip()
        for value in (root_kind, folder_key, rel_path)
    ) or bool(parent_dirs)
    if not has_metadata:
        return None
    return LibraryFolderMetadata(
        root_kind=root_kind if isinstance(root_kind, str) else None,
        folder_key=folder_key if isinstance(folder_key, str) else None,
        rel_path=rel_path if isinstance(rel_path, str) else None,
        parent_dirs=parent_dirs,
    )


def _visual_reading_item_problem(detail: dict[str, Any]) -> dict[str, Any] | None:
    page_count = detail.get("page_count")
    metadata = (
        detail.get("metadata") if isinstance(detail.get("metadata"), dict) else {}
    )
    is_unreadable = detail.get("index_status") == "unreadable" or (
        isinstance(page_count, int) and page_count <= 0
    )
    if not is_unreadable:
        return None

    label = _safe_title(metadata.get("problem_label"), "Unreadable archive")
    problem_detail = _safe_title(
        metadata.get("problem_detail"),
        _safe_title(
            metadata.get("error"), "This Visual Reading file cannot be opened."
        ),
    )
    return {
        "summary": problem_detail,
        "stat": label,
        "is_problem": True,
        "problem_label": label,
        "problem_detail": problem_detail,
    }


async def get_content_source_summary(
    db: AsyncSession,
    *,
    user_id: str,
    preview_limit: int = 3,
    collection: str | None = None,
) -> ContentSourceSummaryResponse:
    if collection is not None and collection not in COLLECTION_IDS:
        raise ValueError(f"Unsupported collection: {collection}")

    content_ver = await cache_service.get_version("content", user_id)
    index_generation_parts = await _content_index_generation_cache_parts(
        db,
        collection=collection,
    )
    subscription_parts = await _podcast_membership_cache_parts(
        db, user_id=user_id, collection=collection
    )
    membership_token = (
        await library_membership_cache_token(db, user_id=user_id)
        if collection != "podcast"
        else "none"
    )
    cache_key = cache_service.namespaced(
        "content",
        "source-summary",
        "private-library-v1",
        "membership",
        membership_token,
        "u",
        user_id,
        "ver",
        str(content_ver),
        *index_generation_parts,
        *subscription_parts,
        "preview",
        str(preview_limit),
        "collection",
        collection or "all",
    )
    cached, state = await swr_cache.get(cache_key)
    if state == "fresh":
        if isinstance(cached, ContentSourceSummaryResponse):
            return cached
        return ContentSourceSummaryResponse.model_validate(cached)
    if state == "stale":
        await swr_cache.refresh_in_background(
            cache_key,
            lambda: _build_content_source_summary_in_new_session(
                user_id=user_id,
                preview_limit=preview_limit,
                collection=collection,
            ),
            fresh_seconds=SOURCE_SUMMARY_CACHE_FRESH_SECONDS,
            stale_seconds=SOURCE_SUMMARY_CACHE_STALE_SECONDS,
        )
        if isinstance(cached, ContentSourceSummaryResponse):
            return cached
        return ContentSourceSummaryResponse.model_validate(cached)

    response = await _build_content_source_summary(
        db,
        user_id=user_id,
        preview_limit=preview_limit,
        collection=collection,
    )
    await swr_cache.set(
        cache_key,
        response,
        fresh_seconds=SOURCE_SUMMARY_CACHE_FRESH_SECONDS,
        stale_seconds=SOURCE_SUMMARY_CACHE_STALE_SECONDS,
    )
    return response


async def _podcast_membership_cache_parts(
    db: AsyncSession, *, user_id: str, collection: str | None
) -> tuple[str, ...]:
    if collection not in (None, "podcast"):
        return ()
    if not hasattr(db, "execute"):
        return ("podcast-membership", "unavailable")

    # Membership is durable across workers; a local version bump cannot retire
    # another worker's still-fresh or stale source summary after a mutation.
    feed_ids = (
        await db.execute(
            select(PodcastFeedSubscription.feed_id)
            .where(PodcastFeedSubscription.user_id == user_id)
            .order_by(PodcastFeedSubscription.feed_id)
        )
    ).scalars()
    digest = hashlib.sha256()
    for feed_id in feed_ids:
        digest.update(f"{feed_id},".encode("ascii"))
    return ("podcast-membership", digest.hexdigest())


async def _content_index_generation_cache_parts(
    db: AsyncSession,
    *,
    collection: str | None,
) -> tuple[str, str]:
    if not hasattr(db, "execute"):
        return ("idx", "unavailable")

    if collection is None:
        scopes = tuple(
            sorted(
                scope
                for values in SOURCE_SUMMARY_INDEX_SCOPES.values()
                for scope in values
            )
        )
    else:
        scopes = SOURCE_SUMMARY_INDEX_SCOPES.get(collection, ())
    if not scopes:
        return ("idx", "none")

    result = await db.execute(
        select(ContentIndexState.scope, ContentIndexState.generation).where(
            ContentIndexState.scope.in_(scopes)
        )
    )
    generations = {scope: int(generation or 0) for scope, generation in result.all()}
    token = ",".join(f"{scope}:{generations.get(scope, 0)}" for scope in scopes)
    return ("idx", token)


async def _build_content_source_summary_in_new_session(
    *,
    user_id: str,
    preview_limit: int,
    collection: str | None = None,
) -> ContentSourceSummaryResponse:
    async with AsyncSessionLocal() as db:
        return await _build_content_source_summary(
            db,
            user_id=user_id,
            preview_limit=preview_limit,
            collection=collection,
        )


async def _build_content_source_summary(
    db: AsyncSession,
    *,
    user_id: str,
    preview_limit: int = 3,
    collection: str | None = None,
) -> ContentSourceSummaryResponse:
    if collection is not None and collection not in COLLECTION_IDS:
        raise ValueError(f"Unsupported collection: {collection}")

    target_collections = {collection} if collection else set(COLLECTION_IDS)
    collections = _empty_collections()
    sources = await _active_sources_by_collection(db, target_collections)
    source_by_id = {source.id: source for source in sources}
    source_db_ids = [source.id for source in sources]

    seen_reading_item_ids: set[str] = set()
    preview_item_ids: dict[str, list[int]] = {key: [] for key in COLLECTION_IDS}
    cover_repaired = False

    for row in await _summary_source_item_rows(db, source_db_ids, user_id=user_id):
        (
            item_id_db,
            source_db_id,
            item_id,
            item_type,
            capabilities_json,
            index_status,
            local_book_id,
            source_format_raw,
        ) = row
        source = source_by_id.get(source_db_id)
        if source is None:
            continue
        source_type = source.source_type
        is_builtin_local = source_subscription_service._is_builtin_local_source(source)
        if not is_builtin_local:
            continue
        item_view = _SummarySourceItemView(
            id=item_id_db,
            source_db_id=source_db_id,
            item_id=item_id,
            item_type=item_type,
            capabilities_json=capabilities_json,
            detail_json={
                "index_status": index_status,
                "local_book_id": local_book_id,
                "source_format": source_format_raw,
            },
        )

        if source_type == "reading":
            if not is_instance_library_reading_book(source, item_view):
                continue
            if item_id in seen_reading_item_ids:
                continue
            if not _can_open_reading_item(item_view):
                continue

            detail = item_view.detail_json
            if _is_failed_source_item_detail(detail):
                continue
            if "reading" not in target_collections:
                continue
            seen_reading_item_ids.add(item_id)
            collection_summary = collections["reading"]
            collection_summary.count += 1
            _sample_preview_id(
                preview_item_ids["reading"],
                item_id_db,
                collection_summary.count,
                preview_limit,
            )

        if source_type == "audiobook":
            if "audiobook" not in target_collections:
                continue
            collection_summary = collections["audiobook"]
            collection_summary.count += 1
            _sample_preview_id(
                preview_item_ids["audiobook"],
                item_id_db,
                collection_summary.count,
                preview_limit,
            )

        if source_type == "visual-reading":
            if "visual-reading" not in target_collections:
                continue
            collection_summary = collections["visual-reading"]
            collection_summary.count += 1
            _sample_preview_id(
                preview_item_ids["visual-reading"],
                item_id_db,
                collection_summary.count,
                preview_limit,
            )

    selected_item_ids = [
        item_id
        for collection_id in COLLECTION_IDS
        for item_id in preview_item_ids[collection_id]
    ]
    preview_items = await _preview_source_items_by_id(
        db, selected_item_ids, user_id=user_id
    )
    for collection_id in COLLECTION_IDS:
        if collection_id not in target_collections:
            continue
        for item_id in preview_item_ids[collection_id]:
            preview = preview_items.get(item_id)
            if preview is None:
                continue
            item = preview.source
            source = source_by_id.get(item.source_db_id)
            if source is None:
                continue
            if source.source_type == "reading":
                detail = preview.metadata
                source_format = _safe_title(detail.get("source_format"), "").lower()
                is_pdf = source_format == "pdf"
                page_count = detail.get("page_count")
                problem = _reading_item_problem(detail) or {}
                item, cover, repaired = await _ensure_preview_cover_resource(db, item)
                cover_repaired = cover_repaired or repaired
                collections[collection_id].previews.append(
                    SourceCollectionPreviewItem(
                        id=(
                            f"pdf:{item.item_id}:0"
                            if is_pdf
                            else f"epub:{item.item_id}"
                        ),
                        source_type="pdf" if is_pdf else "epub",
                        item_id=item.item_id,
                        title=_safe_title(item.title, "Untitled"),
                        subtitle=_safe_title(detail.get("author"), "") or None,
                        cover_url=item.payload_cover_url,
                        thumbnail_url=cover.thumbnail_url if cover else None,
                        summary=problem.get("summary") or item.summary,
                        stat=problem.get("stat")
                        or (
                            f"{page_count} pages"
                            if is_pdf and isinstance(page_count, int)
                            else "Ready"
                        ),
                        is_problem=bool(problem.get("is_problem")),
                        problem_label=problem.get("problem_label"),
                        problem_detail=problem.get("problem_detail"),
                    )
                )
            elif source.source_type == "audiobook":
                detail = preview.metadata
                canonical_id = _safe_title(detail.get("canonical_id"), "") or None
                track_count = detail.get("track_count")
                if not isinstance(track_count, int) or isinstance(track_count, bool):
                    track_count = None
                collections[collection_id].previews.append(
                    SourceCollectionPreviewItem(
                        id=f"audiobook:{item.item_id}",
                        source_type="audiobook",
                        item_id=item.item_id,
                        title=_safe_title(item.title, "Untitled"),
                        subtitle=_safe_title(detail.get("author"), "") or None,
                        cover_url=item.cover_url or source.cover_url,
                        summary=item.summary,
                        stat=(
                            f"{track_count} {'track' if track_count == 1 else 'tracks'}"
                            if track_count is not None
                            else "Ready"
                        ),
                        canonical_id=canonical_id,
                        track_count=track_count,
                    )
                )
            elif source.source_type == "visual-reading":
                detail = preview.metadata
                problem = _visual_reading_item_problem(detail) or {}
                page_count = detail.get("page_count")
                cover = item.cover
                collections[collection_id].previews.append(
                    SourceCollectionPreviewItem(
                        id=f"comic:{item.item_id}",
                        source_type="comic",
                        item_id=item.item_id,
                        title=_safe_title(item.title, "Untitled comic"),
                        subtitle=_safe_title(detail.get("format"), "comic").upper(),
                        cover_url=cover.image_url if cover else None,
                        thumbnail_url=cover.thumbnail_url if cover else None,
                        summary=problem.get("summary")
                        or item.summary
                        or "Image-based story with saved page progress.",
                        stat=problem.get("stat")
                        or (
                            f"{page_count} pages"
                            if isinstance(page_count, int)
                            else None
                        ),
                        is_problem=bool(problem.get("is_problem")),
                        problem_label=problem.get("problem_label"),
                        problem_detail=problem.get("problem_detail"),
                    )
                )

    if "podcast" in target_collections:
        feeds = await podcast_service.get_subscriptions(db, user_id)
        collections["podcast"].count = len(feeds)
        for feed in feeds[: max(preview_limit, 0)]:
            feed_id = feed.get("id")
            collections["podcast"].previews.append(
                SourceCollectionPreviewItem(
                    id=f"podcast:feed:{feed_id}",
                    source_type="podcast",
                    item_id=str(feed_id),
                    title=_safe_title(feed.get("title"), "Podcast"),
                    subtitle=_safe_title(feed.get("author"), "Podcast channel"),
                    cover_url=feed.get("image_url"),
                    thumbnail_url=(feed.get("artwork") or {}).get("thumbnail_url")
                    if isinstance(feed.get("artwork"), dict)
                    else None,
                    summary=feed.get("description"),
                    stat=(
                        f"{feed.get('episode_count')} episodes"
                        if isinstance(feed.get("episode_count"), int)
                        else "Subscribed"
                    ),
                )
            )

    if cover_repaired:
        await db.commit()

    return ContentSourceSummaryResponse(collections=collections)
