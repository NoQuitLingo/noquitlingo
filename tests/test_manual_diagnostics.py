from types import SimpleNamespace

import pytest

from scripts.diagnostics import (
    feeder_integration,
    provider_arch,
    dictionary_consistency,
)


@pytest.mark.asyncio
@pytest.mark.parametrize("empty", [False, True])
async def test_provider_diagnostic_requires_meaningful_results(monkeypatch, empty):
    async def reply(*_args, **_kwargs):
        return SimpleNamespace(
            id="" if empty else "owned",
            audio_url="https://example.test/audio",
            sentences=[SimpleNamespace(text="Sentence.")],
        )

    monkeypatch.setattr(provider_arch.content_service, "get_content", reply)
    assert await provider_arch.main() == (1 if empty else 0)


@pytest.mark.asyncio
async def test_feeder_diagnostic_does_not_pass_empty_or_failed_requests(monkeypatch):
    async def reply(**_kwargs):
        return None

    monkeypatch.setattr(feeder_integration.content_feeder, "get_next_content", reply)
    assert await feeder_integration.main() == 1


def test_dictionary_diagnostic_does_not_pass_without_inputs(monkeypatch, tmp_path):
    monkeypatch.setattr(dictionary_consistency, "DICT_BASE_DIR", tmp_path)
    with pytest.raises(SystemExit, match="No source MDX"):
        dictionary_consistency.main()


def test_dictionary_diagnostic_does_not_count_empty_comparisons(monkeypatch, tmp_path):
    (tmp_path / "owned.mdx").write_bytes(b"source")
    monkeypatch.setattr(dictionary_consistency, "DICT_BASE_DIR", tmp_path)
    monkeypatch.setattr(dictionary_consistency, "test_dictionary", lambda _: (0, 0, []))
    with pytest.raises(SystemExit, match="No non-empty"):
        dictionary_consistency.main()
