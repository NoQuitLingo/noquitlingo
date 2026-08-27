import re
from dataclasses import dataclass
from typing import Dict, Optional, Set, Tuple

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.subscription import source_subscription_service
from app.services.core.source_id import derive_epub_artifact_key, parse_source_id


_INTERNAL_EPUB_SOURCE_TITLE_PATTERN = re.compile(
    r"^local-cache(?:[/\\]|%2f)",
    re.IGNORECASE,
)


def normalize_source_title_hint(
    source_type: str,
    value: Optional[str],
) -> Optional[str]:
    """Drop storage-only EPUB references from user-facing title hints."""

    cleaned = (value or "").strip()
    if not cleaned:
        return None
    normalized_source_type = (source_type or "").strip().lower()
    if normalized_source_type == "epub" and _INTERNAL_EPUB_SOURCE_TITLE_PATTERN.match(
        cleaned
    ):
        return None
    return cleaned


@dataclass(frozen=True)
class SourceTitleInfo:
    source_title: Optional[str] = None
    chapter_title: Optional[str] = None
    canonical_source_id: Optional[str] = None

    @property
    def display_title(self) -> Optional[str]:
        return self.chapter_title or self.source_title


def derive_source_title(source_type: str, source_id: Optional[str]) -> Optional[str]:
    if not source_id:
        return None

    parsed = parse_source_id(source_id)
    if parsed and parsed.source_type == source_type:
        if source_type == "epub":
            return parsed.item_id.replace("_", " ").replace("-", " ")
        if source_type == "audiobook":
            return f"{parsed.item_id.replace('_', ' ')} (Track {parsed.unit_index})"

    if source_type == "podcast":
        if parsed and parsed.source_type == "podcast":
            return f"Episode {parsed.unit_index}"
        prefix, separator, episode_reference = source_id.rpartition(":")
        if separator and prefix:
            return f"Episode {episode_reference}"

    return source_id


async def build_source_title_info_map(
    db: AsyncSession,
    *,
    user_id: str,
    source_keys: Set[Tuple[str, str]],
) -> Dict[Tuple[str, str], SourceTitleInfo]:
    """Resolve persisted source labels without touching content files.

    Title lookup uses indexed metadata only and must never fall back to EPUB/PDF
    content parsing in an API request. Historical EPUB unit-model ids may resolve
    through another active indexed unit for the same artifact. Candidate source
    items still pass through the normal reading access check.
    """

    normalized_keys = {
        (source_type, source_id)
        for source_type, source_id in source_keys
        if source_type and source_id
    }
    if not normalized_keys:
        return {}

    source_ids = {source_id for _, source_id in normalized_keys}
    source_types = {source_type for source_type, _ in normalized_keys}

    stmt = (
        select(
            SourceItemUnit.source_id,
            SourceItemUnit.source_type,
            SourceItemUnit.title.label("chapter_title"),
            SourceItem,
            ContentSource,
        )
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(SourceItemUnit.source_id.in_(source_ids))
        .where(SourceItemUnit.source_type.in_(source_types))
        .where(SourceItemUnit.status == "active")
        .where(SourceItem.status == "active")
        .where(ContentSource.status == "active")
    )
    rows = (await db.execute(stmt)).all()

    title_map: Dict[Tuple[str, str], SourceTitleInfo] = {}
    access_by_item_id: Dict[int, bool] = {}

    async def can_access_item(item: SourceItem, source: ContentSource) -> bool:
        can_access = access_by_item_id.get(item.id)
        if can_access is None:
            can_access = await source_subscription_service._user_can_access_source_item(
                db,
                user_id=user_id,
                item=item,
                source=source,
            )
            access_by_item_id[item.id] = can_access
        return can_access

    for source_id_value, source_type_value, chapter_title, item, source in rows:
        source_id = str(source_id_value)
        source_type = str(source_type_value)
        key = (source_type, source_id)
        if key not in normalized_keys or not await can_access_item(item, source):
            continue

        info = SourceTitleInfo(
            source_title=(item.title or "").strip() or None,
            chapter_title=(chapter_title or "").strip() or None,
            canonical_source_id=source_id,
        )
        title_map[key] = info

    unresolved_epub_keys_by_artifact: Dict[str, Set[Tuple[str, str]]] = {}
    for key in normalized_keys:
        source_type, source_id = key
        if source_type != "epub" or key in title_map:
            continue
        artifact_key = derive_epub_artifact_key(source_id)
        if artifact_key:
            unresolved_epub_keys_by_artifact.setdefault(artifact_key, set()).add(key)

    if unresolved_epub_keys_by_artifact:
        artifact_item_ids = {
            artifact_key.split(":", 1)[1]
            for artifact_key in unresolved_epub_keys_by_artifact
        }
        source_id_predicates = []
        for item_id in artifact_item_ids:
            source_id_predicates.extend(
                (
                    SourceItemUnit.source_id.like(f"epub:{item_id}:%"),
                    SourceItemUnit.source_id.like(f"epub:{item_id}@u%:%"),
                )
            )
        fallback_stmt = (
            select(
                SourceItemUnit.source_id,
                SourceItemUnit.source_type,
                SourceItemUnit.title.label("chapter_title"),
                SourceItem,
                ContentSource,
            )
            .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .where(or_(*source_id_predicates))
            .where(SourceItemUnit.source_type == "epub")
            .where(SourceItemUnit.status == "active")
            .where(SourceItem.status == "active")
            .where(ContentSource.status == "active")
            .order_by(SourceItemUnit.source_id)
        )
        fallback_rows = (await db.execute(fallback_stmt)).all()
        for (
            source_id_value,
            _source_type,
            _chapter_title,
            item,
            source,
        ) in fallback_rows:
            source_id = str(source_id_value)
            artifact_key = derive_epub_artifact_key(source_id)
            target_keys = unresolved_epub_keys_by_artifact.get(
                artifact_key or "", set()
            )
            source_title = (item.title or "").strip() or None
            if not target_keys or not source_title:
                continue
            if not await can_access_item(item, source):
                continue
            for target_key in target_keys:
                title_map.setdefault(
                    target_key,
                    SourceTitleInfo(
                        source_title=source_title,
                        canonical_source_id=source_id,
                    ),
                )

    # RSS labels were historically derived from their stable source id and do not
    # require file-backed metadata. Preserve that cheap compatibility fallback.
    for source_type, source_id in normalized_keys:
        if (source_type, source_id) in title_map or source_type != "rss":
            continue
        title = derive_source_title(source_type, source_id)
        if title:
            title_map[(source_type, source_id)] = SourceTitleInfo(source_title=title)

    return title_map


async def build_source_title_map(
    db: AsyncSession,
    *,
    user_id: str,
    source_keys: Set[Tuple[str, str]],
) -> Dict[Tuple[str, str], str]:
    info_map = await build_source_title_info_map(
        db,
        user_id=user_id,
        source_keys=source_keys,
    )
    return {
        key: info.display_title for key, info in info_map.items() if info.display_title
    }


async def resolve_source_title(
    *,
    db: AsyncSession,
    user_id: str,
    source_type: str,
    source_id: Optional[str],
) -> Optional[str]:
    if not source_id:
        return None
    info_map = await build_source_title_info_map(
        db,
        user_id=user_id,
        source_keys={(source_type, source_id)},
    )
    info = info_map.get((source_type, source_id))
    return (info.display_title if info else None) or derive_source_title(
        source_type,
        source_id,
    )
