"""Behavior-only adapter; real ownership/pool tests must use independent sessions."""

from contextlib import asynccontextmanager


def borrowed_session_factory(db):
    @asynccontextmanager
    async def session():
        yield db

    return session
