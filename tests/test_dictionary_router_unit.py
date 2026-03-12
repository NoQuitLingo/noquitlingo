from pathlib import Path

import pytest
from fastapi import HTTPException

from app.api.routers.learning import dictionary as router
from app.models.dictionary.collins_schemas import (
    CollinsEntry,
    CollinsSense,
    CollinsWord,
)
from app.models.dictionary.ldoce_schemas import LDOCEWord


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

    monkeypatch.setattr(router.dict_manager, "get_resource", _resource_lookup)
    resp2 = await router.get_dict_asset("subdir/name.css")
    assert resp2.body == b"x"
    assert calls == ["subdir/name.css", "name.css"]

    async def _none_lookup(_path):
        return None, "application/octet-stream"

    monkeypatch.setattr(router.dict_manager, "get_resource", _none_lookup)
    with pytest.raises(HTTPException) as exc2:
        await router.get_dict_asset("missing.css")
    assert exc2.value.status_code == 404


@pytest.mark.asyncio
async def test_lookup_and_context_paths(monkeypatch):
    async def _lookup(_word):
        return [{"dictionary": "X", "definition": "D"}]

    monkeypatch.setattr(router.dict_manager, "lookup", _lookup)
    out = await router.api_dict_lookup(router.DictionaryLookupRequest(word="hello"))
    assert out["results"][0]["definition"] == "D"

    async def _lookup_fail(_word):
        raise RuntimeError("boom")

    monkeypatch.setattr(router.dict_manager, "lookup", _lookup_fail)
    out2 = await router.api_dict_lookup(router.DictionaryLookupRequest(word="hello"))
    assert out2["results"] == []
    assert "error" in out2

    monkeypatch.setattr(router.llm_service, "async_client", None)
    no_client = await router.api_dict_context(
        router.DictionaryContextRequest(word="a", sentence="b")
    )
    assert "not configured" in no_client["explanation"]

    class _Resp:
        choices = [
            type(
                "C",
                (),
                {
                    "message": type(
                        "M",
                        (),
                        {
                            "content": '{"explanation":"ok","needs_image":true,"image_prompt":"p"}'
                        },
                    )()
                },
            )()
        ]

    class _Client:
        class chat:
            class completions:
                @staticmethod
                async def create(**_kwargs):
                    return _Resp()

    monkeypatch.setattr(router.llm_service, "async_client", _Client())
    parsed = await router.api_dict_context(
        router.DictionaryContextRequest(word="a", sentence="b")
    )
    assert parsed == {"explanation": "ok", "needs_image": True, "image_prompt": "p"}

    class _RespText:
        choices = [
            type("C", (), {"message": type("M", (), {"content": "plain text"})()})()
        ]

    class _ClientText:
        class chat:
            class completions:
                @staticmethod
                async def create(**_kwargs):
                    return _RespText()

    monkeypatch.setattr(router.llm_service, "async_client", _ClientText())
    fallback = await router.api_dict_context(
        router.DictionaryContextRequest(word="a", sentence="b")
    )
    assert fallback["explanation"] == "plain text"
    assert fallback["needs_image"] is False

    class _ClientErr:
        class chat:
            class completions:
                @staticmethod
                async def create(**_kwargs):
                    raise RuntimeError("llm down")

    monkeypatch.setattr(router.llm_service, "async_client", _ClientErr())
    err = await router.api_dict_context(
        router.DictionaryContextRequest(word="a", sentence="b")
    )
    assert "error occurred" in err["explanation"]


@pytest.mark.asyncio
async def test_collins_internal_no_result_cross_ref_and_error(monkeypatch):
    async def _lookup_none(_word):
        return [{"dictionary": "OTHER", "definition": "x"}]

    monkeypatch.setattr(router.dict_manager, "lookup", _lookup_none)
    not_found = await router._get_collins_word_internal("abc")
    assert not_found.found is False

    async def _lookup_collins(_word):
        return [{"dictionary": "Collins COBUILD", "definition": "<html></html>"}]

    monkeypatch.setattr(router.dict_manager, "lookup", _lookup_collins)

    def _parse(html, word, include_raw_html=False):
        if word == "base":
            return CollinsWord(
                word=word,
                found=True,
                entry=CollinsEntry(
                    headword=word,
                    senses=[CollinsSense(index=1, definition="d")],
                ),
            )
        return CollinsWord(
            word=word,
            found=True,
            entry=CollinsEntry(headword=word, senses=[]),
        )

    monkeypatch.setattr(router.collins_parser, "parse", _parse)
    monkeypatch.setattr(
        router.collins_parser, "_extract_cross_reference", lambda _s: "base"
    )
    resolved = await router._get_collins_word_internal("alias")
    assert resolved.found is True
    assert resolved.word == "alias"
    assert resolved.entry is not None
    assert resolved.entry.headword == "base"

    async def _lookup_err(_word):
        raise RuntimeError("boom")

    monkeypatch.setattr(router.dict_manager, "lookup", _lookup_err)
    failed = await router._get_collins_word_internal("abc")
    assert failed.found is False


@pytest.mark.asyncio
async def test_ldoce_cache_and_unified_dispatch(monkeypatch):
    router._ldoce_cache.clear()
    router._ldoce_cache_max_size = 2

    async def _lookup_ldoce(word):
        return [{"dictionary": "LDOCE6", "definition": f"<html>{word}</html>"}]

    monkeypatch.setattr(router.dict_manager, "lookup", _lookup_ldoce)
    monkeypatch.setattr(
        router.ldoce_parser,
        "parse",
        lambda html, word, include_raw_html=False: LDOCEWord(word=word, found=True),
    )

    a1 = await router.get_ldoce_word("alpha")
    a2 = await router.get_ldoce_word("alpha")
    assert a1 == a2
    assert len(router._ldoce_cache) == 1

    await router.get_ldoce_word("beta")
    await router.get_ldoce_word("gamma")
    assert len(router._ldoce_cache) <= 2

    async def _lookup_no_ldoce(_word):
        return [{"dictionary": "OTHER", "definition": "x"}]

    monkeypatch.setattr(router.dict_manager, "lookup", _lookup_no_ldoce)
    nf = await router.get_ldoce_word("none")
    assert nf.found is False

    async def _lookup_err(_word):
        raise RuntimeError("fail")

    monkeypatch.setattr(router.dict_manager, "lookup", _lookup_err)
    err = await router.get_ldoce_word("err")
    assert err.found is False

    async def _collins(word, include_raw_html=False):
        return CollinsWord(word=word, found=True)

    async def _ldoce(word, include_raw_html=False):
        return LDOCEWord(word=word, found=True)

    monkeypatch.setattr(router, "get_collins_word", _collins)
    monkeypatch.setattr(router, "get_ldoce_word", _ldoce)
    c = await router.get_dictionary_word("collins", "run")
    l = await router.get_dictionary_word("ldoce", "run")
    fallback = await router.get_dictionary_word("unknown", "run")  # type: ignore[arg-type]
    assert c.found is True
    assert l.found is True
    assert fallback.found is False
