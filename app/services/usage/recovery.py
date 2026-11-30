"""Conservative recovery of durable provider tasks; never resubmit paid work."""

import asyncio
import json
import logging
from urllib.parse import quote

import httpx
import sqlalchemy as sa

from app.models.usage.orm import UsageAttempt
from app.models.usage.pricing import FUN_ASR_PUBLISHER_USAGE_CONTRACT
from app.services.transcription import fun_asr_file
from app.services.transcription.aliyun_bailian import ALIYUN_FILE_TRANSCRIPTION_PATH
from app.services.usage.runtime import get_usage_runtime

logger = logging.getLogger(__name__)


async def reconcile_once(runtime=None, *, client=None):
    runtime = runtime or get_usage_runtime()
    if not runtime.hosted:
        return 0
    service = runtime.service
    await service.recover()
    reconciled = 0
    owns_client = client is None
    client = client or httpx.AsyncClient(timeout=10, follow_redirects=False)
    try:
        async with service.sessions() as db:
            rows = list(
                await db.scalars(
                    sa.select(UsageAttempt)
                    .where(
                        UsageAttempt.state == "uncertain",
                        UsageAttempt.provider_request_id.is_not(None),
                    )
                    .limit(100)
                )
            )
        for attempt in rows:
            profile = attempt.price_snapshot["profile"]
            binding = profile["binding"]
            publisher_receipt = (
                profile.get("usage_contract") == FUN_ASR_PUBLISHER_USAGE_CONTRACT
            )
            if publisher_receipt and (
                binding["provider"] != "aliyun_official"
                or binding["protocol"] != fun_asr_file.PROTOCOL
                or binding["requested_model"] != fun_asr_file.MODEL
            ):
                continue
            # A new provider account cannot reconcile an old account's task.
            if binding["account_ref"] != runtime.settings.USAGE_PROVIDER_ACCOUNT_REF:
                continue
            endpoint = binding["endpoint"].rstrip("/")
            task = quote(attempt.provider_request_id, safe="")
            provider = binding["provider"]
            headers = {}
            if (
                provider == "worker"
                and endpoint == runtime.settings.TRANSCRIPTION_REMOTE_URL.rstrip("/")
            ):
                url = f"{endpoint}/jobs/{task}"
                headers = {
                    "Authorization": f"Bearer {runtime.settings.TRANSCRIPTION_REMOTE_API_KEY}"
                }
                success, terminal = (
                    {"completed"},
                    {"failed", "cancelled", "interrupted"},
                )
            elif (
                provider == "paddle_official"
                and endpoint == "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs"
            ):
                url = f"{endpoint}/{task}"
                headers = {
                    "Authorization": f"bearer {runtime.settings.BAIDU_AISTUDIO_ACCESS_TOKEN}"
                }
                success, terminal = (
                    {"done", "completed", "success"},
                    {"failed", "cancelled"},
                )
            elif provider == "aliyun_official":
                base_url = endpoint.removesuffix(ALIYUN_FILE_TRANSCRIPTION_PATH)
                api_key = runtime.settings.TRANSCRIPTION_REMOTE_API_KEY.strip()
                # Only poll the original workspace, with the matching active credential.
                if (
                    base_url == endpoint
                    or base_url != runtime.settings.TRANSCRIPTION_ALIYUN_BASE_URL
                    or not api_key
                ):
                    continue
                url = f"{base_url}/tasks/{task}"
                headers = {"Authorization": f"Bearer {api_key}"}
                success, terminal = {"succeeded"}, {"failed", "canceled", "cancelled"}
            else:
                continue
            try:
                if publisher_receipt:
                    task_id = attempt.provider_request_id
                    payload = await fun_asr_file.fetch_task(
                        client, base_url, api_key, task_id
                    )
                    state = fun_asr_file.task_status(payload, task_id).lower()
                else:
                    async with client.stream("GET", url, headers=headers) as response:
                        response.raise_for_status()
                        body = bytearray()
                        async for chunk in response.aiter_bytes(chunk_size=64 * 1024):
                            if len(body) + len(chunk) > 1024 * 1024:
                                raise ValueError(
                                    "Usage recovery response exceeds its bound"
                                )
                            body.extend(chunk)
                        payload = json.loads(body)
                    data = payload.get("data") or payload.get("output") or payload
                    state = str(
                        data.get("state")
                        or data.get("status")
                        or data.get("task_status")
                        or ""
                    ).lower()
                if state in success:
                    if publisher_receipt:
                        receipt = await fun_asr_file.read_receipt(
                            payload, attempt.provider_request_id
                        )
                        quantities = receipt.quantities
                        units = receipt.original_milliseconds
                        evidence = "provider_reported"
                    else:
                        quantities = attempt.bounded_quantities
                        units = attempt.product_units
                        evidence = (
                            "authoritative_duration"
                            if "audio_seconds" in quantities
                            else "estimated"
                        )
                    await service.settle(
                        attempt.id,
                        quantities=quantities,
                        product_units=units,
                        evidence=evidence,
                        provider_request_id=attempt.provider_request_id,
                    )
                elif state in terminal:
                    # Failure is proof of termination, not proof of a free task.
                    await service.uncertain(attempt.id, terminated=True)
                else:
                    continue
                await service.finish(attempt.operation_id)
                reconciled += 1
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning(
                    "usage.reconciliation.pending attempt_id=%s error_type=%s",
                    attempt.id,
                    type(exc).__name__,
                )
    finally:
        if owns_client:
            await client.aclose()
    return reconciled


async def run_recovery():
    from app.services.core.deployment_runtime import producer_sleep

    while True:
        try:
            await reconcile_once()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning(
                "usage.recovery.unavailable error_type=%s", type(exc).__name__
            )
        await producer_sleep(60)
