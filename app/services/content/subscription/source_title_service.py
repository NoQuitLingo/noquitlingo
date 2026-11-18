import re
from dataclasses import dataclass
from typing import Dict, Optional, Set, Tuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.core.library_entries import accessible_indexed_item_clause
from app.services.core.source_id import parse_source_id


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

    Resolve exact active unit identities under the normal reading access check.
    Unavailable identities remain unresolved: vocabulary title snapshots, not a
    guessed neighboring chapter, own their historical presentation. Never parse
    content files in a title lookup.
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
            SourceItem.title.label("source_title"),
        )
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(SourceItemUnit.source_id.in_(source_ids))
        .where(accessible_indexed_item_clause(user_id))
        .where(SourceItemUnit.source_type.in_(source_types))
        .where(SourceItemUnit.status == "active")
        .where(SourceItem.status == "active")
        .where(ContentSource.status == "active")
    )
    rows = (await db.execute(stmt)).all()

    title_map: Dict[Tuple[str, str], SourceTitleInfo] = {}
    for source_id_value, source_type_value, chapter_title, source_title in rows:
        source_id = str(source_id_value)
        source_type = str(source_type_value)
        key = (source_type, source_id)
        if key not in normalized_keys:
            continue

        info = SourceTitleInfo(
            source_title=(source_title or "").strip() or None,
            chapter_title=(chapter_title or "").strip() or None,
            canonical_source_id=source_id,
        )
        title_map[key] = info

    # RSS labels derive directly from their stable source id without file reads.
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
