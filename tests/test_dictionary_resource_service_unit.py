from __future__ import annotations

import pytest


class _AsyncCursorCM:
    def __init__(self, row):
        self._row = row

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def fetchone(self):
        return self._row


class _ExecObj:
    def __init__(self, row=None):
        self._cursor = _AsyncCursorCM(row)

    def __await__(self):
        async def _inner():
            return self._cursor

        return _inner().__await__()

    async def __aenter__(self):
        return await self._cursor.__aenter__()

    async def __aexit__(self, exc_type, exc, tb):
        return await self._cursor.__aexit__(exc_type, exc, tb)


class _SQLiteConn:
    def __init__(self, resource_row=None):
        self.resource_row = resource_row

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    def execute(self, query, params=None):
        if "FROM resources" in query:
            return _ExecObj(self.resource_row)
        return _ExecObj(None)


@pytest.mark.asyncio
async def test_dictionary_resource_service_loads_sqlite_sources_and_reads_resource(
    monkeypatch,
):
    from app.services.dictionary.resource_service import DictionaryResourceService

    service = DictionaryResourceService(base_dir=r"resources/dictionaries")
    monkeypatch.setattr(
        "app.services.dictionary.resource_service.os.path.exists", lambda _p: True
    )
    monkeypatch.setattr(
        "app.services.dictionary.resource_service.os.walk",
        lambda _p: [(r"resources/dictionaries/collins", [], ["main.db"])],
    )
    monkeypatch.setattr(
        "app.services.dictionary.resource_service.aiosqlite.connect",
        lambda _path, check_same_thread=False: _SQLiteConn(resource_row=(b"WAV",)),
    )

    await service.load()
    content, media_type = await service.get_resource("sound.wav")

    assert service.loaded is True
    assert len(service.databases) == 1
    assert content == b"WAV"
    assert media_type in {"audio/x-wav", "audio/wav"}


@pytest.mark.asyncio
async def test_dictionary_resource_service_ignores_raw_mdict_inputs_at_runtime(
    tmp_path, caplog
):
    from app.services.dictionary.resource_service import DictionaryResourceService

    (tmp_path / "source.mdx").write_bytes(b"offline build input")
    (tmp_path / "source.mdd").write_bytes(b"offline build resources")
    service = DictionaryResourceService(base_dir=str(tmp_path))

    await service.load()

    assert service.loaded is True
    assert service.databases == []
    assert "Ignoring 2 raw MDX/MDD files at runtime" in caplog.text


@pytest.mark.asyncio
async def test_dictionary_resource_service_shutdown_resets_state():
    from app.services.dictionary.resource_service import DictionaryResourceService

    service = DictionaryResourceService(base_dir=r"resources/dictionaries")
    service.databases.append({"name": "demo.db"})
    service.loaded = True

    await service.shutdown()

    assert service.databases == []
    assert service.loaded is False
