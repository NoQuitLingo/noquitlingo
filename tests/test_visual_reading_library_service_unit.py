import pytest

from app.services.content.reading import visual_reading_library_service


@pytest.mark.asyncio
async def test_visual_reading_catalog_offloads_provider_list_books(monkeypatch):
    threaded_calls = []

    async def fake_run_in_threadpool(func, *args, **kwargs):
        threaded_calls.append(getattr(func, "__name__", repr(func)))
        return func(*args, **kwargs)

    class FakeProvider:
        def list_books(self):
            return [
                {
                    "id": "comic-1",
                    "filename": "comic.cbz",
                    "title": "Comic One",
                    "format": "cbz",
                    "page_count": 12,
                    "metadata": {},
                }
            ]

    async def fake_progress_by_source_id(db, *, user_id):
        return {}

    monkeypatch.setattr(
        visual_reading_library_service,
        "run_in_threadpool",
        fake_run_in_threadpool,
    )
    monkeypatch.setattr(
        visual_reading_library_service,
        "_comic_progress_by_source_id",
        fake_progress_by_source_id,
    )

    items = await visual_reading_library_service.build_visual_reading_catalog(
        db=object(),
        user_id="u1",
        provider=FakeProvider(),
    )

    assert items[0]["title"] == "Comic One"
    assert threaded_calls == ["list_books"]
