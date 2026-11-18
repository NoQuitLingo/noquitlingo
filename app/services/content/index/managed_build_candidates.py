"""Bounded SQL-only stale-publication discovery, never a filesystem inventory.

These maintenance candidates are not account admission or permission to activate.
A rebuild owner must claim and recheck the exact active publication before work
and again at atomic activation. Unknown historical policy is intentionally absent
from automatic candidates: explicit migration must classify it first.
"""

from dataclasses import dataclass
import re

from sqlalchemy import and_, case, func, select

from app.models.content.content_orm import ContentSource, SourceItem
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.library_entry_orm import LibraryEntry
from app.services.content.core.library_entries import imported_content_clause
from app.services.content.index.managed_build_policy import current_managed_build_policy


@dataclass(frozen=True)
class ManagedBuildCandidate:
    item_id: int
    publication_id: str
    revision: str
    kind: str
    previous_policy: str
    target_policy: str


@dataclass(frozen=True)
class ManagedBuildPage:
    candidates: tuple[ManagedBuildCandidate, ...]
    after_item_id: int
    has_more: bool


async def stale_managed_builds(
    db,
    *,
    scope: str,
    after_item_id: int = 0,
    limit: int = 32,
    item_id: int | None = None,
):
    """Page only explicitly recorded stale policy; hydrate no item/unit JSON.

    Changing cache state or local paths cannot enter this predicate. One shared
    item is returned once even with many account entries. A removed last entry,
    retired publication, inactive source/item or unrecorded policy is not work.
    """
    scopes = {
        "reading": {"epub", "pdf"},
        "pdf": {"pdf"},
        "visual-reading": {"comic"},
        "audiobook": {"audiobook"},
        "all": {"epub", "pdf", "comic", "audiobook"},
    }
    if (
        scope not in scopes
        or type(limit) is not int
        or not 1 <= limit <= 128
        or type(after_item_id) is not int
        or after_item_id < 0
        or (item_id is not None and (type(item_id) is not int or item_id <= 0))
    ):
        raise ValueError("Invalid managed rebuild page")
    expected = []
    for kind in sorted(scopes[scope]):
        for format_name in (
            ("epub", "mobi", "azw", "azw3") if kind == "epub" else (None,)
        ):
            policy = current_managed_build_policy(kind, source_format=format_name)
            predicate = ContentPublication.kind == kind
            if format_name is not None:
                predicate = and_(
                    predicate,
                    SourceItem.detail_json["source_format"].as_string() == format_name,
                )
            expected.append((predicate, policy.fingerprint))
    target = case(*expected, else_=None)
    recorded = SourceItem.detail_json["managed_build_policy"].as_string()
    included = (
        select(LibraryEntry.source_item_id)
        .where(
            LibraryEntry.source_item_id == SourceItem.id,
            LibraryEntry.status == "active",
        )
        .correlate(SourceItem)
        .exists()
    )
    rows = (
        await db.execute(
            select(
                SourceItem.id,
                ContentPublication.id.label("publication_id"),
                ContentPublication.revision,
                ContentPublication.kind,
                recorded.label("previous_policy"),
                target.label("target_policy"),
            )
            .join(
                ContentPublication, ContentPublication.source_item_id == SourceItem.id
            )
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .where(
                SourceItem.id > after_item_id,
                SourceItem.id == item_id if item_id is not None else True,
                SourceItem.status == "active",
                ContentSource.status == "active",
                ContentPublication.state == "active",
                imported_content_clause(),
                included,
                func.length(recorded) == 64,
                recorded != target,
            )
            .order_by(SourceItem.id)
            .limit(limit)
        )
    ).all()
    return ManagedBuildPage(
        tuple(
            ManagedBuildCandidate(*row)
            for row in rows
            if isinstance(row.previous_policy, str)
            and re.fullmatch(r"[a-f0-9]{64}", row.previous_policy)
        ),
        rows[-1].id if rows else after_item_id,
        len(rows) == limit,
    )
