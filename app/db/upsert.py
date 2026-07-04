from __future__ import annotations

from typing import Any, Sequence

from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.db.capabilities import capabilities_for_session


def insert_for_session(session: Any, entity: Any):
    capabilities = capabilities_for_session(session)
    if capabilities.dialect == "sqlite":
        return sqlite_insert(entity)
    return postgresql_insert(entity)


def on_conflict_do_update_for_session(
    statement,
    session: Any,
    *,
    constraint: str | None = None,
    index_elements: Sequence[Any],
    set_: dict[str, Any],
):
    capabilities = capabilities_for_session(session)
    if capabilities.dialect == "sqlite":
        return statement.on_conflict_do_update(
            index_elements=list(index_elements),
            set_=set_,
        )
    if constraint:
        return statement.on_conflict_do_update(constraint=constraint, set_=set_)
    return statement.on_conflict_do_update(
        index_elements=list(index_elements),
        set_=set_,
    )


def on_conflict_do_nothing_for_session(
    statement,
    session: Any,
    *,
    constraint: str | None = None,
    index_elements: Sequence[Any],
):
    capabilities = capabilities_for_session(session)
    if capabilities.dialect == "sqlite":
        return statement.on_conflict_do_nothing(index_elements=list(index_elements))
    if constraint:
        return statement.on_conflict_do_nothing(constraint=constraint)
    return statement.on_conflict_do_nothing(index_elements=list(index_elements))


def with_for_update_if_supported(statement, session: Any, **kwargs):
    capabilities = capabilities_for_session(session)
    if not capabilities.supports_for_update:
        return statement
    return statement.with_for_update(**kwargs)


def for_update_kwargs_if_supported(session: Any, **kwargs) -> dict[str, Any]:
    capabilities = capabilities_for_session(session)
    if not capabilities.supports_for_update:
        return {}
    return {"with_for_update": True, **kwargs}
