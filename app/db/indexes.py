from __future__ import annotations

from sqlalchemy import Index


def partial_index(name: str, *columns, where=None, **kwargs) -> Index:
    if where is not None:
        kwargs.setdefault("postgresql_where", where)
        kwargs.setdefault("sqlite_where", where)
    return Index(name, *columns, **kwargs)
