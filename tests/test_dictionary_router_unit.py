from pathlib import Path

import pytest
from fastapi import HTTPException
from lumoralingo_dictionary.schemas.collins import CollinsWord
from lumoralingo_dictionary.schemas.ldoce import LDOCEWord

from app.api.routers.learning import dictionary as router


@pytest.mark.asyncio
async def test_get_dict_asset_security_disk_and_fallback(monkeypatch):
    with pytest.raises(HTTPException) as exc:
        await router.get_dict_asset("../secret.txt")
    assert exc.value.status_code == 403

    base_dir = Path("resources/dictionaries")
    base_dir.mkdir(parents=True, exist_ok=True)
    disk_file = base_dir / "_unit_asset.css"
    disk_file.write_bytes(b"body{}")
    try:
        resp = await router.get_dict_asset("_unit_asset.css")
        assert resp.body == b"body{}"
    finally:
        disk_file.unlink(missing_ok=True)

    calls = []

    async def _resource_lookup(path):
        calls.append(path)
        if path == "name.css":
            return b"x", "text/css"
        return None, "application/octet-stream"

    monkeypatch.setattr(
        router.dictionary_resource_service, "get_resource", _resource_lookup
    )
    resp2 = await router.get_dict_asset("subdir/name.css")
    assert resp2.body == b"x"
    assert calls == ["subdir/name.css", "name.css"]

    async def _none_lookup(_path):
        return None, "application/octet-stream"

    monkeypatch.setattr(
        router.dictionary_resource_service, "get_resource", _none_lookup
    )
    with pytest.raises(HTTPException) as exc2:
        await router.get_dict_asset("missing.css")
    assert exc2.value.status_code == 404


@pytest.mark.asyncio
async def test_get_dict_asset_reads_disk_file_in_threadpool(monkeypatch):
    base_dir = Path("resources/dictionaries")
    base_dir.mkdir(parents=True, exist_ok=True)
    disk_file = base_dir / "_unit_threadpool_asset.css"
    disk_file.write_bytes(b"body{}")

    calls = []

    async def fake_run_in_threadpool(func, *args, **kwargs):
        calls.append(getattr(func, "__name__", repr(func)))
        return func(*args, **kwargs)

    monkeypatch.setattr(router, "run_in_threadpool", fake_run_in_threadpool)
    try:
        resp = await router.get_dict_asset("_unit_threadpool_asset.css")
    finally:
        disk_file.unlink(missing_ok=True)

    assert resp.body == b"body{}"
    assert "read_bytes" in calls


@pytest.mark.asyncio
async def test_context_paths(monkeypatch):
    monkeypatch.setattr(router.llm_service, "async_client", None)
    no_client = await router.api_dict_context(
        router.DictionaryContextRequest(word="a", sentence="b")
    )
    assert "not configured" in no_client["explanation"]

    async def fake_json_completion(**kwargs):
        assert kwargs["json_tool"]["name"] == "return_dictionary_context"
        return '{"explanation":"ok","needs_image":true,"image_prompt":"p"}'

    monkeypatch.setattr(router.llm_service, "async_client", object())
    monkeypatch.setattr(
        router.llm_service, "create_primary_json_completion", fake_json_completion
    )
    parsed = await router.api_dict_context(
        router.DictionaryContextRequest(word="a", sentence="b")
    )
    assert parsed == {"explanation": "ok", "needs_image": True, "image_prompt": "p"}

    async def fake_text_completion(**_kwargs):
        return "plain text"

    monkeypatch.setattr(
        router.llm_service, "create_primary_json_completion", fake_text_completion
    )
    fallback = await router.api_dict_context(
        router.DictionaryContextRequest(word="a", sentence="b")
    )
    assert fallback["explanation"] == "plain text"
    assert fallback["needs_image"] is False

    async def fail_completion(**_kwargs):
        raise RuntimeError("llm down")

    monkeypatch.setattr(
        router.llm_service, "create_primary_json_completion", fail_completion
    )
    err = await router.api_dict_context(
        router.DictionaryContextRequest(word="a", sentence="b")
    )
    assert "error occurred" in err["explanation"]


@pytest.mark.asyncio
async def test_context_image_decision_suppresses_abstract_psychological_states(
    monkeypatch,
):
    async def fake_json_completion(**_kwargs):
        return (
            '{"explanation":"感到被评判。",'
            '"needs_image":true,'
            '"image_prompt":"A worried person surrounded by judging shadows."}'
        )

    monkeypatch.setattr(router.llm_service, "async_client", object())
    monkeypatch.setattr(
        router.llm_service, "create_primary_json_completion", fake_json_completion
    )

    parsed = await router.api_dict_context(
        router.DictionaryContextRequest(
            word="feel judged",
            sentence="Many students refuse to speak because they feel judged.",
        )
    )

    assert parsed["needs_image"] is False
    assert parsed["image_prompt"] is None


def test_dictionary_router_no_longer_exposes_legacy_lookup_adapter():
    assert hasattr(router, "api_dict_lookup") is False


@pytest.mark.asyncio
async def test_dictionary_routes_delegate_to_query_service(monkeypatch):
    calls: list[tuple[str, str]] = []

    class _Service:
        async def lookup_collins(self, word):
            calls.append(("collins", word))
            return CollinsWord(word=word, found=True)

        async def lookup_ldoce(self, word):
            calls.append(("ldoce", word))
            return LDOCEWord(word=word, found=True)

    monkeypatch.setattr(router, "dictionary_query_service", _Service())

    collins = await router.get_collins_word("alpha")
    ldoce = await router.get_ldoce_word("beta")

    async def _collins(word):
        return CollinsWord(word=word, found=True)

    async def _ldoce(word):
        return LDOCEWord(word=word, found=True)

    monkeypatch.setattr(router, "get_collins_word", _collins)
    monkeypatch.setattr(router, "get_ldoce_word", _ldoce)
    c = await router.get_dictionary_word("collins", "run")
    ldoce_result = await router.get_dictionary_word("ldoce", "run")
    fallback = await router.get_dictionary_word("unknown", "run")  # type: ignore[arg-type]
    assert collins.found is True
    assert ldoce.found is True
    assert calls == [("collins", "alpha"), ("ldoce", "beta")]
    assert c.found is True
    assert ldoce_result.found is True
    assert fallback.found is False
