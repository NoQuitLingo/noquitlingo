"""Shared indexed-source admission for local learning and review queues.

Callers join Unit -> Item -> ContentSource. Readiness never grants membership;
queue exclusion leaves retained learning evidence and schedules untouched.
"""

import re

from sqlalchemy import case

from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.core.library_entries import accessible_indexed_item_clause


def accessible_learning_source_clauses(user_id: str):
    return (
        SourceItemUnit.status == "active",
        SourceItem.status == "active",
        ContentSource.status == "active",
        accessible_indexed_item_clause(user_id),
    )


def learning_book_id(source_id: str) -> int | None:
    match = re.fullmatch(r"book:([1-9][0-9]{0,9})", source_id)
    if match:
        item_id = int(match[1])
        if item_id <= 2_147_483_647:
            return item_id
    return None


def learning_source_revision():
    return case(
        (SourceItemUnit.source_type == "epub", SourceItem.active_epub_artifact_key),
        else_=SourceItem.checksum,
    )


def prepared_learning_source_clauses(user_id: str):
    return (
        *accessible_learning_source_clauses(user_id),
        SourceItemUnit.progress_unit == "sentence",
        # SQL NULL and the empty string both fail prepare's revision requirement.
        learning_source_revision() != "",
    )
