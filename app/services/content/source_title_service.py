from typing import Dict, Optional, Set, Tuple

from sqlalchemy.ext.asyncio import AsyncSession

from app.services.content import source_subscription_service
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.source_id import parse_epub_source_id


def derive_source_title(source_type: str, source_id: Optional[str]) -> Optional[str]:
    if not source_id:
        return None

    parts = source_id.split(":")
    if source_type == "epub" and len(parts) >= 3:
        return parts[1].replace("_", " ").replace("-", " ")
    if source_type == "audiobook" and len(parts) >= 3:
        return f"{parts[1].replace('_', ' ')} (Track {parts[2]})"
    if source_type == "podcast" and len(parts) >= 2:
        return f"Episode {parts[-1]}"

    return source_id


async def _resolve_epub_source_title_info(
    *,
    db: AsyncSession,
    user_id: str,
    source_id: str,
) -> tuple[Optional[str], Optional[str]]:
    parsed = parse_epub_source_id(source_id)
    if not parsed:
        return None, None

    item_reference, unit_index = parsed
    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db,
        user_id=user_id,
        item_reference=item_reference,
    )
    if not resolved:
        return None, None

    provider = EpubProvider()
    canonical_item_id = provider.get_book_id(resolved) or resolved
    canonical_source_id = f"epub:{canonical_item_id}:{unit_index}"
    articles = provider.get_articles(resolved)
    if unit_index < 0 or unit_index >= len(articles):
        return None, canonical_source_id

    title = (articles[unit_index].get("title") or "").strip()
    return title or None, canonical_source_id


async def resolve_source_title(
    *,
    db: AsyncSession,
    user_id: str,
    source_type: str,
    source_id: Optional[str],
) -> Optional[str]:
    if not source_id:
        return None

    if source_type == "epub":
        title, _ = await _resolve_epub_source_title_info(
            db=db,
            user_id=user_id,
            source_id=source_id,
        )
        return title or derive_source_title(source_type, source_id)

    return derive_source_title(source_type, source_id)


async def build_source_title_map(
    db: AsyncSession,
    *,
    user_id: str,
    source_keys: Set[Tuple[str, str]],
) -> Dict[Tuple[str, str], str]:
    source_title_map: Dict[Tuple[str, str], str] = {}

    for source_type, source_id in source_keys:
        if not source_id:
            continue

        if source_type == "epub":
            title, canonical_source_id = await _resolve_epub_source_title_info(
                db=db,
                user_id=user_id,
                source_id=source_id,
            )
            title = title or derive_source_title(source_type, source_id)
            if title:
                source_title_map[(source_type, source_id)] = title
                if canonical_source_id:
                    source_title_map[(source_type, canonical_source_id)] = title
            continue

        if source_type == "rss":
            title = derive_source_title(source_type, source_id)
            if title:
                source_title_map[(source_type, source_id)] = title

    return source_title_map
