from __future__ import annotations

from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI, HTTPException

from scripts.benchmark_dictionary_service_api import run_benchmark


def _create_benchmark_fixture_app() -> FastAPI:
    app = FastAPI()

    @app.get("/api/dictionary/sources")
    async def list_sources():
        return {
            "items": [
                {
                    "source_id": "free_ecdict",
                    "display_name": "ECDICT",
                    "kind": "free",
                    "format": "fixture",
                    "capabilities": ["entry"],
                    "status": "ready",
                    "entry_count": 2,
                },
                {
                    "source_id": "local_html",
                    "display_name": "Local HTML",
                    "kind": "local",
                    "format": "fixture",
                    "capabilities": ["html"],
                    "status": "ready",
                    "entry_count": 1,
                },
            ]
        }

    @app.get("/api/dictionary/sources/{source_id}/lookup/{word}")
    async def lookup(source_id: str, word: str):
        if source_id != "free_ecdict":
            raise HTTPException(status_code=404, detail="source not found")
        if word == "explode":
            raise HTTPException(status_code=503, detail="temporary failure")
        return {
            "source_id": source_id,
            "word": word,
            "found": word != "missing",
            "entry": (
                {
                    "source_id": source_id,
                    "word": word,
                    "headword": word,
                    "definitions": [{"text": "fixture definition"}],
                }
                if word != "missing"
                else None
            ),
            "artifact_version": 1,
        }

    return app


@pytest.mark.asyncio
async def test_dictionary_service_api_benchmark_report_shape():
    app = _create_benchmark_fixture_app()

    def client_factory():
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://benchmark.test",
        )

    report = await run_benchmark(
        SimpleNamespace(
            base_url="http://benchmark.test",
            api_key="",
            source="all",
            word=["run", "missing", "explode"],
            repeat=1,
            concurrency=2,
            timeout_seconds=5.0,
        ),
        client_factory=client_factory,
    )

    ecdict = report["sources"]["free_ecdict"]
    local_html = report["sources"]["local_html"]
    sequential = ecdict["sequential"]

    assert report["available_sources"] == ["free_ecdict", "local_html"]
    assert report["corpus_diversity"]["passed"] is False
    assert "short_simple_words" in report["corpus_diversity"]["missing_categories"]
    assert ecdict["source_id"] == "free_ecdict"
    assert sequential["found_count"] == 1
    assert sequential["miss_count"] == 1
    assert sequential["error_count"] == 1
    assert sequential["status_counts"]["200"] == 2
    assert sequential["status_counts"]["503"] == 1
    assert sequential["payload_size"]["max_bytes"] > 0
    assert ecdict["concurrent_same_word"]["concurrency"] == 2
    assert ecdict["concurrent_batch"]["batch_words"] == ["run", "missing"]
    assert local_html["skipped"] is True
    assert "entry lookup capability" in local_html["reason"]


@pytest.mark.asyncio
async def test_dictionary_service_api_benchmark_unknown_source_skips():
    app = _create_benchmark_fixture_app()

    def client_factory():
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://benchmark.test",
        )

    report = await run_benchmark(
        SimpleNamespace(
            base_url="http://benchmark.test",
            api_key="",
            source="missing_source",
            word=["run"],
            repeat=1,
            concurrency=1,
            timeout_seconds=5.0,
        ),
        client_factory=client_factory,
    )

    missing = report["sources"]["missing_source"]

    assert missing["skipped"] is True
    assert missing["reason"] == "source not found in /api/dictionary/sources"
