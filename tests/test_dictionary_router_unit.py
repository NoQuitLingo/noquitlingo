from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from lumoralingo_dictionary.schemas.collins import (
    CollinsEntry,
    CollinsSense,
    CollinsWord,
)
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
async def test_context_paths(monkeypatch):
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
async def test_lookup_adapter_maps_structured_queries_to_legacy_results(monkeypatch):
    class _Service:
        async def lookup_collins(self, word, include_raw_html=False):
            return SimpleNamespace(
                word=word,
                found=True,
                raw_html="<div>collins</div>",
            )

        async def lookup_ldoce(self, word, include_raw_html=False):
            return SimpleNamespace(
                word=word,
                found=True,
                raw_html="<div>ldoce</div>",
            )

    monkeypatch.setattr(router, "dictionary_query_service", _Service())

    out = await router.api_dict_lookup(router.DictionaryLookupRequest(word="hello"))

    assert out["results"] == [
        {
            "dictionary": "Collins COBUILD",
            "entry": "hello",
            "definition": "<div>collins</div>",
            "source_dir": "collins",
        },
        {
            "dictionary": "Longman LDOCE",
            "entry": "hello",
            "definition": "<div>ldoce</div>",
            "source_dir": "ldoce",
        },
    ]


@pytest.mark.asyncio
async def test_lookup_adapter_returns_empty_results_when_all_sources_fail(monkeypatch):
    class _Service:
        async def lookup_collins(self, word, include_raw_html=False):
            raise RuntimeError("collins down")

        async def lookup_ldoce(self, word, include_raw_html=False):
            raise RuntimeError("ldoce down")

    monkeypatch.setattr(router, "dictionary_query_service", _Service())

    out = await router.api_dict_lookup(router.DictionaryLookupRequest(word="hello"))

    assert out["results"] == []
    assert "error" in out


@pytest.mark.asyncio
async def test_dictionary_routes_delegate_to_query_service(monkeypatch):
    calls: list[tuple[str, str, bool]] = []

    class _Service:
        async def lookup_collins(self, word, include_raw_html=False):
            calls.append(("collins", word, include_raw_html))
            return CollinsWord(word=word, found=True)

        async def lookup_ldoce(self, word, include_raw_html=False):
            calls.append(("ldoce", word, include_raw_html))
            return LDOCEWord(word=word, found=True)

    monkeypatch.setattr(router, "dictionary_query_service", _Service())

    collins = await router.get_collins_word("alpha", include_raw_html=True)
    ldoce = await router.get_ldoce_word("beta", include_raw_html=False)

    async def _collins(word, include_raw_html=False):
        return CollinsWord(word=word, found=True)

    async def _ldoce(word, include_raw_html=False):
        return LDOCEWord(word=word, found=True)

    monkeypatch.setattr(router, "get_collins_word", _collins)
    monkeypatch.setattr(router, "get_ldoce_word", _ldoce)
    c = await router.get_dictionary_word("collins", "run")
    l = await router.get_dictionary_word("ldoce", "run")
    fallback = await router.get_dictionary_word("unknown", "run")  # type: ignore[arg-type]
    assert collins.found is True
    assert ldoce.found is True
    assert calls == [("collins", "alpha", True), ("ldoce", "beta", False)]
    assert c.found is True
    assert l.found is True
    assert fallback.found is False
