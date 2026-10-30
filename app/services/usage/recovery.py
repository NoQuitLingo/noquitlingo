"""Conservative recovery of durable provider tasks; never resubmit paid work."""

import asyncio
import logging
from urllib.parse import quote

import httpx
import sqlalchemy as sa

from app.models.usage.orm import UsageAttempt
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
            binding = attempt.price_snapshot["profile"]["binding"]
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
            elif (
                provider == "aliyun_official"
                and endpoint
                == "https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription"
            ):
                url = f"https://dashscope.aliyuncs.com/api/v1/tasks/{task}"
                headers = {
                    "Authorization": f"Bearer {runtime.settings.TRANSCRIPTION_REMOTE_API_KEY}"
                }
                success, terminal = {"succeeded"}, {"failed", "canceled", "cancelled"}
            else:
                continue
            # A new provider account cannot reconcile an old account's task.
            if binding["account_ref"] != runtime.settings.USAGE_PROVIDER_ACCOUNT_REF:
                continue
            try:
                response = await client.get(url, headers=headers)
                response.raise_for_status()
                if len(response.content) > 1024 * 1024:
                    continue
                payload = response.json()
                data = payload.get("data") or payload.get("output") or payload
                state = str(
                    data.get("state")
                    or data.get("status")
                    or data.get("task_status")
                    or ""
                ).lower()
                if state in success:
                    await service.settle(
                        attempt.id,
                        quantities=attempt.bounded_quantities,
                        product_units=attempt.product_units,
                        evidence="authoritative_duration"
                        if "audio_seconds" in attempt.bounded_quantities
                        else "estimated",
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
    while True:
        try:
            await reconcile_once()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning(
                "usage.recovery.unavailable error_type=%s", type(exc).__name__
            )
        await asyncio.sleep(60)
