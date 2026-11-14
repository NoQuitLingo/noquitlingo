"""A row-lock wait must not preserve a pre-withdrawal permission snapshot."""

import asyncio

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.orm import LibraryEntry
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.library_entries import remove_library_entry
from app.services.content.subscription import source_subscription_service as service
from app.services.core.observability import ApplicationError
from tests.integration.test_reading_progress_replay_postgres import rehearsal

pytestmark = [
    pytest.mark.integration,
    pytest.mark.external,
    pytest.mark.postgres,
    pytest.mark.asyncio,
]


async def test_materialization_rechecks_membership_after_waiting_for_removal(
    monkeypatch,
):
    pid_ready = asyncio.get_running_loop().create_future()
    bumps = []

    class ObservedSession(AsyncSession):
        async def execute(self, statement, *args, **kwargs):
            if (
                not pid_ready.done()
                and getattr(statement, "_for_update_arg", None) is not None
            ):
                result = await super().execute(text("SELECT pg_backend_pid()"))
                pid_ready.set_result(result.scalar_one())
            return await super().execute(statement, *args, **kwargs)

    def prepare(plan):
        return service.PreparedLocalBookEpub(filename="local-cache/book.epub")

    async def bump(*args):
        bumps.append(args)
        return 1

    monkeypatch.setattr(service, "prepare_local_book_epub", prepare)
    monkeypatch.setattr(service.cache_service, "bump_version", bump)
    async with rehearsal() as (sessions, item_id):
        async with sessions() as db:
            plan = service.local_book_epub_materialization(
                await get_source_item_content(db, item_id)
            )
            engine = db.bind
        publication_sessions = async_sessionmaker(
            engine, class_=ObservedSession, expire_on_commit=False
        )
        task = None
        try:
            async with sessions() as removal:
                await remove_library_entry(removal, user_id="owner", item_id=item_id)
                # The entry update is not committed yet. The publisher's SELECT
                # sees the old entry, then waits on the stable SourceItem lock.
                task = asyncio.create_task(
                    service.materialize_local_book_epub_in_sessions(
                        publication_sessions, plan, user_id="owner"
                    )
                )
                pid = await asyncio.wait_for(pid_ready, 3)
                async with asyncio.timeout(3):
                    while True:
                        async with sessions() as observer:
                            waiting = await observer.scalar(
                                text(
                                    "SELECT wait_event_type FROM pg_stat_activity WHERE pid=:pid"
                                ),
                                {"pid": pid},
                            )
                        if waiting == "Lock":
                            break
                        if task.done():
                            await task
                            pytest.fail(
                                "Publication did not wait for the entry's item lock"
                            )
                        await asyncio.sleep(0.01)
                await removal.commit()
            with pytest.raises(ApplicationError) as denied:
                await asyncio.wait_for(task, 3)
            assert denied.value.status_code == 404
            assert bumps == []
            async with sessions() as db:
                assert await db.scalar(select(LibraryEntry.status)) == "removed"
                item = await get_source_item_content(db, item_id)
                assert "metadata_status" not in item.detail_json
        finally:
            if task is not None and not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
