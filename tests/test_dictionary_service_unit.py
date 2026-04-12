from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.services.dictionary import dictionary as dict_mod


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
    def __init__(self, resource_row=None, entry_row=None):
        self.resource_row = resource_row
        self.entry_row = entry_row
        self.closed = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    def execute(self, query, params=None):
        if "FROM resources" in query:
            return _ExecObj(self.resource_row)
        if "FROM entries" in query:
            return _ExecObj(self.entry_row)
        return _ExecObj(None)

    async def close(self):
        self.closed = True


@pytest.mark.asyncio
async def test_load_dictionaries_missing_dir(monkeypatch):
    manager = dict_mod.DictionaryManager()
    monkeypatch.setattr(dict_mod.os.path, "exists", lambda _p: False)

    await manager.load_dictionaries()

    assert manager.loaded is True
    assert manager.databases == []


@pytest.mark.asyncio
async def test_load_dictionaries_sqlite_and_legacy_fallback(monkeypatch):
    manager = dict_mod.DictionaryManager()
    monkeypatch.setattr(dict_mod.os.path, "exists", lambda _p: True)

    monkeypatch.setattr(
        dict_mod.os,
        "walk",
        lambda _p: [("root", [], ["a.db", "b.txt"]), ("root/sub", [], ["c.db"])],
    )

    calls = []

    async def _load_sqlite(db_files):
        calls.append(tuple(sorted(db_files)))

    monkeypatch.setattr(manager, "_load_sqlite_databases", _load_sqlite)
    await manager.load_dictionaries()
    assert manager.loaded is True
    assert calls and any(path.endswith("a.db") for path in calls[0])

    manager2 = dict_mod.DictionaryManager()
    monkeypatch.setattr(dict_mod.os, "walk", lambda _p: [("root", [], ["x.mdx"])])

    ran_legacy = {"ok": False}

    def _legacy():
        ran_legacy["ok"] = True

    async def _run_in_threadpool(fn):
        fn()

    monkeypatch.setattr(manager2, "_load_legacy_mdx", _legacy)
    monkeypatch.setattr(dict_mod, "run_in_threadpool", _run_in_threadpool)

    await manager2.load_dictionaries()
    assert manager2._use_legacy is True
    assert ran_legacy["ok"] is True


@pytest.mark.asyncio
async def test_load_sqlite_databases_and_shutdown(monkeypatch):
    manager = dict_mod.DictionaryManager()
    await manager._load_sqlite_databases([r"resources/dictionaries/collins/main.db"])

    assert len(manager.databases) == 1
    assert manager.databases[0]["name"] == "main.db"
    assert manager.databases[0]["subdir"] == "collins"
    assert manager.databases[0]["path"].endswith("main.db")
    assert "conn" not in manager.databases[0]

    manager._lookup_cache["x"] = [1]
    manager.loaded = True
    manager._use_legacy = True

    await manager.shutdown()
    assert manager.databases == []
    assert manager._lookup_cache == {}
    assert manager.loaded is False
    assert manager._use_legacy is False


@pytest.mark.asyncio
async def test_get_resource_legacy_and_sqlite(monkeypatch):
    manager = dict_mod.DictionaryManager()

    key = "\\sound.wav".encode("utf-8")
    manager.databases = [{"_legacy": True, "mdd_cache": {key: b"WAV"}}]
    content, media_type = await manager.get_resource("sound.wav")
    assert content == b"WAV"
    assert media_type in {"audio/x-wav", "audio/wav"}

    manager2 = dict_mod.DictionaryManager()
    manager2.databases = [{"_legacy": False, "path": "db.sqlite"}]
    monkeypatch.setattr(
        dict_mod.aiosqlite,
        "connect",
        lambda _path, check_same_thread=False: _SQLiteConn(resource_row=(b"IMG",)),
    )
    content2, media_type2 = await manager2.get_resource("image.unknownext")
    assert content2 == b"IMG"
    assert media_type2 == "application/octet-stream"


@pytest.mark.asyncio
async def test_lookup_cache_decode_links_and_html_processing(monkeypatch):
    manager = dict_mod.DictionaryManager()
    manager._cache_max_size = 2

    manager.databases = [
        {
            "name": "Collins.db",
            "_legacy": True,
            "subdir": "collins",
            "mdx_cache": {
                "run": b"@@@LINK=sprint",
                "sprint": b"<html><head></head><body><img src='pic.png'/><link href='style.css'/></body></html>",
            },
            "mdd_cache": {},
        }
    ]

    async def _threadpool(fn, *args):
        return fn(*args)

    monkeypatch.setattr(dict_mod, "run_in_threadpool", _threadpool)

    results = await manager.lookup("run")
    assert len(results) == 1
    assert "/dict/resource?path=pic.png" in results[0]["definition"]
    assert "/dict-assets/collins/style.css" in results[0]["definition"]
    assert "colcobuildstyle.css" in results[0]["definition"]

    # cache hit
    hit = await manager.lookup("RUN")
    assert hit == results

    # eviction path
    manager._lookup_cache["a"] = []
    manager._lookup_cache["b"] = []
    manager.databases[0]["mdx_cache"]["walk"] = b"ok"
    await manager.lookup("walk")
    assert "walk" in manager._lookup_cache


def test_decode_lookup_legacy_and_process_html_helpers():
    manager = dict_mod.DictionaryManager()

    assert manager._decode_definition("hello".encode("utf-8")) == "hello"
    assert manager._decode_definition("\xc4\xe3\xba\xc3".encode("latin1")) == "你好"
    assert manager._decode_definition(b"\xff\xfe\xfa") is None

    legacy = {"mdx_cache": {"Hello": b"v"}}
    assert manager._lookup_legacy("hello", legacy) == b"v"

    html = manager._process_html(
        "<html><head></head><body><script src='x.js'></script><link href='sound://a.mp3'/><link href='entry://go'/></body></html>",
        "Other",
        "sub",
    )
    assert "/dict-assets/sub/x.js" in html
    assert "/dict/resource?path=a.mp3" in html
    assert "entry://go" in html
