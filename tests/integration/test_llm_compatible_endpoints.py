"""Exercise the real OpenAI SDK and SSE parser against local HTTP transports.

This is external-free protocol integration, not real-provider end-to-end proof.
"""

import json

import httpx
import pytest

from app.config import Settings
from app.services.core import llm

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


def completion(content):
    return {
        "id": "chatcmpl-local",
        "object": "chat.completion",
        "created": 0,
        "model": "backup-model",
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "finish_reason": "stop",
            }
        ],
    }


def delta(content=None, finish=None):
    return {
        "id": "chatcmpl-local",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": "backup-model",
        "choices": [
            {
                "index": 0,
                "delta": {"role": "assistant", "content": content},
                "finish_reason": finish,
            }
        ],
    }


class SSE(httpx.AsyncByteStream):
    def __init__(self, request, *, fail=False, partial=False):
        self.request, self.fail, self.partial = request, fail, partial
        self.closed = False

    async def __aiter__(self):
        first = delta("partial" if self.partial else None)
        yield f"data: {json.dumps(first)}\n\n".encode()
        if self.fail:
            raise httpx.ReadError("controlled disconnect", request=self.request)
        for value in (delta("backup"), delta(finish="stop")):
            yield f"data: {json.dumps(value)}\n\n".encode()
        yield b"data: [DONE]\n\n"

    async def aclose(self):
        self.closed = True


@pytest.mark.parametrize(
    "mode", ["http_error", "pre_output_disconnect", "partial_disconnect"]
)
async def test_sdk_routes_distinct_urls_keys_models_and_stream_lifetimes(
    monkeypatch, mode
):
    first_host = "fixture.ap-northeast-1.maas.aliyuncs.com"
    settings = Settings(
        _env_file=None,
        LLM_PRIMARY_BASE_URL=f"https://{first_host}/compatible-mode/v1",
        LLM_PRIMARY_API_KEY="owned-first-key",
        LLM_PRIMARY_MODEL="qwen3.8-flash",
        LLM_PRIMARY_EXTRA_BODY={"first_only": True},
        LLM_FALLBACK_BASE_URL="https://second.invalid/v1",
        LLM_FALLBACK_API_KEY="owned-second-key",
        LLM_FALLBACK_MODEL="backup-model",
        LLM_FALLBACK_EXTRA_BODY={"second_only": True},
        GEMINI_API_KEY="",
        DASHSCOPE_API_KEY="",
    )
    seen, streams, clients = [], [], []

    async def handle(request):
        body = json.loads(request.content)
        seen.append(request.url.host)
        if request.url.host == first_host:
            assert request.url.path == "/compatible-mode/v1/chat/completions"
            assert request.headers["authorization"] == "Bearer owned-first-key"
            assert body["model"] == "qwen3.8-flash" and body["first_only"]
            assert body["enable_thinking"] is False
            if mode == "http_error":
                return httpx.Response(
                    503, json={"error": {"message": "controlled outage"}}
                )
            upstream = SSE(request, fail=True, partial=mode == "partial_disconnect")
        else:
            assert request.url.host == "second.invalid"
            assert request.url.path == "/v1/chat/completions"
            assert request.headers["authorization"] == "Bearer owned-second-key"
            assert body["model"] == "backup-model" and body["second_only"]
            assert "first_only" not in body and "enable_thinking" not in body
            if mode == "http_error":
                return httpx.Response(200, json=completion('{"ok":true}'))
            upstream = SSE(request)
        streams.append(upstream)
        return httpx.Response(
            200, headers={"Content-Type": "text/event-stream"}, stream=upstream
        )

    def create_http_client(**kwargs):
        client = httpx.AsyncClient(transport=httpx.MockTransport(handle), **kwargs)
        clients.append(client)
        return client

    monkeypatch.setattr(llm, "settings", settings)
    monkeypatch.setattr(llm, "DefaultAsyncHttpxClient", create_http_client)
    try:
        service = llm.LLMService()
        messages = [{"role": "user", "content": "Controlled test"}]
        if mode == "http_error":
            assert (
                await service.create_primary_json_completion(messages=messages)
                == '{"ok":true}'
            )
        else:
            stream = await service.create_primary_chat_completion(
                messages=messages, stream=True
            )
            if mode == "partial_disconnect":
                with pytest.raises(httpx.ReadError):
                    _ = [chunk async for chunk in stream]
            else:
                chunks = [chunk async for chunk in stream]
                assert (
                    "".join(chunk.choices[0].delta.content or "" for chunk in chunks)
                    == "backup"
                )
            assert all(upstream.closed for upstream in streams)
        assert seen == (
            [first_host]
            if mode == "partial_disconnect"
            else [first_host, "second.invalid"]
        )
    finally:
        for client in clients:
            await client.aclose()
