"""Native Fun-ASR file protocol. Only hosted publisher jobs need a billing receipt."""

import asyncio
from dataclasses import dataclass
import json
import re
from urllib.parse import quote, urlsplit

import httpx

from app.services.asr import ALIYUN_FILE_MODEL as MODEL, ALIYUN_FILE_TRANSCRIPTION_PATH
from .base import TranscriptionError

PROTOCOL = "publisher_url_transcription"
# Native file API: one input of <=12 hours; channel_id=[0] bills one track.
# The platform prices this full bound, even when the user hold uses a duration estimate.
MAX_BILLABLE_SECONDS = 12 * 60 * 60
WAIT_SECONDS = 60 * 60
_TASK_JSON_LIMIT = 1024 * 1024
_RESULT_JSON_LIMIT = 32 * 1024 * 1024
_OSS_HOST = re.compile(r"[a-z0-9][a-z0-9-]*\.oss-[a-z0-9-]+\.aliyuncs\.com")
_TASK_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")


def _protocol_error(message: str) -> TranscriptionError:
    return TranscriptionError(message, engine=MODEL)


def _client(*, proxy: str | None = None) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        timeout=10, follow_redirects=False, trust_env=False, proxy=proxy
    )


async def _read_json(client, method, url, *, limit, headers=None, **kwargs) -> dict:
    try:
        async with asyncio.timeout(30):
            async with client.stream(
                method,
                url,
                headers={"Accept-Encoding": "identity", **(headers or {})},
                follow_redirects=False,
                **kwargs,
            ) as response:
                if response.status_code != 200:
                    raise _protocol_error("Fun-ASR request was not successful")
                if (
                    response.headers.get("Content-Encoding", "identity").strip().lower()
                    != "identity"
                ):
                    raise _protocol_error("Unexpected Fun-ASR response encoding")
                size = response.headers.get("Content-Length")
                if size is not None and int(size) > limit:
                    raise _protocol_error("Fun-ASR response exceeds its size limit")
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    if len(body) + len(chunk) > limit:
                        raise _protocol_error("Fun-ASR response exceeds its size limit")
                    body.extend(chunk)
            data = await asyncio.to_thread(json.loads, body)
    except (httpx.HTTPError, TimeoutError, ValueError, RecursionError):
        # HTTP exceptions can contain the signed result URL. Never propagate it.
        raise _protocol_error("Could not read Fun-ASR response") from None
    if not isinstance(data, dict):
        raise _protocol_error("Invalid Fun-ASR response")
    return data


def _output(payload: dict) -> dict:
    output = payload.get("output")
    if not isinstance(output, dict):
        raise _protocol_error("Fun-ASR task output is missing")
    return output


def task_status(payload: dict, task_id: str) -> str:
    output = _output(payload)
    status = output.get("task_status")
    if output.get("task_id") != task_id or not isinstance(status, str):
        raise _protocol_error("Invalid Fun-ASR task status")
    return status


async def fetch_task(client, base_url: str, api_key: str, task_id: str) -> dict:
    if not _TASK_ID.fullmatch(task_id):
        raise _protocol_error("Invalid Fun-ASR task identifier")
    return await _read_json(
        client,
        "GET",
        f"{base_url}/tasks/{quote(task_id, safe='')}",
        limit=_TASK_JSON_LIMIT,
        headers={"Authorization": f"Bearer {api_key}"},
    )


@dataclass(frozen=True)
class FunAsrReceipt:
    billed_seconds: int
    original_milliseconds: int
    payload: dict

    @property
    def quantities(self) -> dict[str, str]:
        return {"audio_seconds": str(self.billed_seconds)}


async def read_receipt(task: dict, task_id: str) -> FunAsrReceipt:
    """Both independent provider meters must come from this task's receipt."""
    if task_status(task, task_id) != "SUCCEEDED":
        raise _protocol_error("Fun-ASR task has no successful receipt")
    usage = task.get("usage")
    billed = usage.get("duration") if isinstance(usage, dict) else None
    if type(billed) is not int or not 0 <= billed <= 2**53 - 1:
        raise _protocol_error("Fun-ASR billed duration is missing or invalid")
    payload = await read_result(task)
    props = payload.get("properties")
    duration = (
        props.get("original_duration_in_milliseconds")
        if isinstance(props, dict)
        else None
    )
    if type(duration) is not int or not 0 < duration <= 2**53 - 1:
        raise _protocol_error("Fun-ASR source duration is missing or invalid")
    return FunAsrReceipt(billed, duration, payload)


async def read_result(task: dict, *, proxy: str | None = None) -> dict:
    """Fetch only this task's single OSS result, without the provider credential."""
    results = _output(task).get("results")
    if (
        not isinstance(results, list)
        or len(results) != 1
        or not isinstance(results[0], dict)
        or results[0].get("subtask_status") != "SUCCEEDED"
    ):
        raise _protocol_error("Fun-ASR single-file result is missing")
    result_url = results[0].get("transcription_url")
    if not isinstance(result_url, str) or len(result_url) > 8192:
        raise _protocol_error("Invalid Fun-ASR result location")
    try:
        url = urlsplit(result_url)
        if (
            url.scheme != "https"
            or url.port not in (None, 443)
            or url.username is not None
            or url.password is not None
            or not _OSS_HOST.fullmatch(url.hostname or "")
        ):
            raise ValueError
    except ValueError:
        raise _protocol_error("Invalid Fun-ASR result location") from None
    # New client: no Alibaba API authorization or provider cookies on OSS.
    async with _client(proxy=proxy) as unsigned:
        return await _read_json(unsigned, "GET", result_url, limit=_RESULT_JSON_LIMIT)


async def submit_and_read(
    base_url: str, api_key: str, source_url: str, *, on_submitted
) -> FunAsrReceipt:
    task, task_id = await submit_and_wait(
        base_url, api_key, source_url, on_submitted=on_submitted, single_track=True
    )
    return await read_receipt(task, task_id)


async def submit_and_wait(
    base_url: str, api_key: str, source_url: str, *, on_submitted, single_track: bool
) -> tuple[dict, str]:
    """One POST, then GET-only. Persist the task ID before any polling."""
    try:
        async with _client() as client, asyncio.timeout(WAIT_SECONDS):
            task = await _read_json(
                client,
                "POST",
                f"{base_url}{ALIYUN_FILE_TRANSCRIPTION_PATH}",
                limit=_TASK_JSON_LIMIT,
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "X-DashScope-Async": "enable",
                },
                json={
                    "model": MODEL,
                    "input": {"file_urls": [source_url]},
                    "parameters": {"channel_id": [0]} if single_track else {},
                },
            )
            task_id = _output(task).get("task_id")
            if not isinstance(task_id, str) or not _TASK_ID.fullmatch(task_id):
                raise _protocol_error(
                    "Fun-ASR submission did not return a task identifier"
                )
            await on_submitted(task_id)
            interval = 3
            while True:
                task = await fetch_task(client, base_url, api_key, task_id)
                status = task_status(task, task_id)
                if status == "SUCCEEDED":
                    return task, task_id
                if status not in {"PENDING", "RUNNING"}:
                    raise _protocol_error(
                        "Fun-ASR task did not return a successful result"
                    )
                await asyncio.sleep(interval)
                interval = min(interval * 2, 15)
    except TimeoutError:
        raise _protocol_error("Fun-ASR wait exceeded its deadline") from None
