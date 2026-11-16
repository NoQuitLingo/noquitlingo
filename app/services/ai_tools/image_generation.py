"""App-owned generated-image cache over immutable managed bytes.

Word/context cache semantics stay shared across authenticated users. Cache rows,
not request accounts, retain the objects. Inline historical bytes never become a
runtime fallback; their explicit conversion is separate from provider generation.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import hashlib
import json
import logging
from pathlib import Path
import re
from urllib.parse import urlsplit
from uuid import uuid4

import anyio
import httpx
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.config import Settings
from app.core.db import AsyncSessionFactory
from app.db.pragmas import begin_sqlite_write
from app.models.ai_tools.cache_orm import GeneratedImage
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.ai_tools.generated_image_preparation import (
    IMAGE_WORKSPACE_BYTES,
    MAX_IMAGE_BYTES,
    PreparedGeneratedImage,
    validate_generated_image,
)
from app.services.core.managed_byte_response import ManagedByteRead
from app.services.core.managed_files import ManagedFiles, PublishedFile
from app.services.core.managed_storage import ObjectReceipt, StorageError
from app.services.core.observability import ApplicationError, log_event
from app.services.core.storage_diagnostics import storage_failure_fields
from app.services.core.process_isolation import run_in_fresh_process
from app.services.core.storage_work import drain_task

logger = logging.getLogger(__name__)

_OPERATION = re.compile(r"generated-image-request:[0-9a-f]{32}")
_MEDIA_TYPES = {"image/png", "image/jpeg", "image/webp"}
_CHUNK = 64 * 1024
_MESSAGES = {
    "not_found": "This image is not available.",
    "not_ready": "This image is not ready. Try again later.",
    "disabled": "New image generation is not available.",
    "busy": "Image generation is busy. Try again shortly.",
    "unavailable": "Image generation is unavailable. Try again shortly.",
}


def image_error(code: str, status: int = 503, *, retryable: bool = False):
    return ApplicationError(
        code=f"image.{code}",
        status_code=status,
        safe_message=_MESSAGES[code],
        retryable=retryable,
        headers={"Cache-Control": "private, no-store"},
    )


async def _finish(operation):
    """Own complete short SQL phases, including provisional driver checkout."""
    with anyio.CancelScope(shield=True):
        task = asyncio.create_task(operation)
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            try:
                await drain_task(task)
            except Exception:
                pass
            raise


async def _write(db):
    if db.get_bind().dialect.name == "sqlite":
        await begin_sqlite_write(db)


@dataclass(slots=True)
class _ImageFlight:
    task: asyncio.Task[ManagedByteRead]
    waiters: int = 0


class ImageGenerationService:
    def __init__(
        self,
        files: ManagedFiles,
        session_factory: AsyncSessionFactory,
        config: Settings,
    ):
        self.files, self._sessions, self.config = files, session_factory, config
        self._flights: dict[tuple[str, str], _ImageFlight] = {}
        self._lock = asyncio.Lock()
        self._closed = False
        self._shutdown: asyncio.Task | None = None
        self._recovery: asyncio.Task | None = None

    @staticmethod
    def _compute_hash(text: str) -> str:
        return hashlib.sha256(text.strip().lower().encode()).hexdigest()

    @classmethod
    def get_context_hash(cls, sentence: str) -> str:
        return cls._compute_hash(sentence)[:16]

    async def _cached(self, word: str, context_hash: str) -> ManagedByteRead | None:
        async with self._sessions() as db:
            # No inline bytes, prompt or sentence hydration on a cache read.
            image = (
                await db.execute(
                    select(
                        GeneratedImage.id,
                        GeneratedImage.managed_object_id,
                        GeneratedImage.mime_type,
                    ).where(
                        GeneratedImage.word == word,
                        GeneratedImage.context_hash == context_hash,
                    )
                )
            ).one_or_none()
            if image is None:
                return None
            if image.managed_object_id is None or image.mime_type not in _MEDIA_TYPES:
                raise image_error("not_ready", 409)
            row = await db.scalar(
                select(ManagedObject)
                .join(
                    ManagedObjectReference,
                    ManagedObjectReference.object_id == ManagedObject.id,
                )
                .where(
                    ManagedObject.id == image.managed_object_id,
                    ManagedObjectReference.owner_kind == "generated_image",
                    ManagedObjectReference.owner_id == str(image.id),
                    ManagedObjectReference.role == "image",
                    ManagedObject.state == "ready",
                )
            )
            if row is None or not row.receipt_json:
                raise image_error("not_ready", 409)
            try:
                receipt = ObjectReceipt.from_dict(row.receipt_json)
            except (StorageError, TypeError, ValueError, KeyError):
                raise image_error("not_ready", 409) from None
            if (receipt.sha256, receipt.size_bytes) != (row.sha256, row.size_bytes):
                raise image_error("not_ready", 409)
            return ManagedByteRead(
                row.id,
                row.size_bytes,
                row.sha256,
                image.mime_type,
                (
                    "generated-image-v1",
                    str(image.id),
                    row.id,
                    row.sha256,
                    row.size_bytes,
                    image.mime_type,
                ),
            )

    async def resolve(self, word: str, context_hash: str) -> ManagedByteRead:
        if self._closed:
            raise image_error("unavailable", retryable=True)
        try:
            image = await _finish(self._cached(word, context_hash))
            if image is None:
                raise image_error("not_found", 404)
            return image
        except ApplicationError:
            raise
        except Exception:
            raise image_error("unavailable", retryable=True) from None

    async def get_or_generate_image(
        self, word: str, sentence: str, image_prompt: str, *, user_id: str | None = None
    ) -> ManagedByteRead:
        """At most two provider flights and 32 waiters; no pending flight queue."""
        key = word, self.get_context_hash(sentence)
        if self._closed or self._recovery is not None:
            raise image_error("busy", retryable=True)
        try:
            cached = await _finish(self._cached(*key))
            if cached is not None:
                return cached
            # Turning generation off never hides existing stored content.
            if not self.config.ENABLE_IMAGE_GENERATION:
                raise image_error("disabled")
            async with self._lock:
                if (
                    self._closed
                    or self._recovery is not None
                    or sum(f.waiters for f in self._flights.values()) >= 32
                ):
                    raise image_error("busy", retryable=True)
                flight = self._flights.get(key)
                if flight is None:
                    if len(self._flights) >= 2:
                        raise image_error("busy", retryable=True)
                    from app.services.usage.runtime import (
                        current_scope,
                        get_usage_runtime,
                    )

                    runtime = get_usage_runtime()
                    scope = current_scope.get()
                    if runtime.hosted and (not scope or scope.account_key != user_id):
                        from app.services.usage.service import usage_error

                        raise usage_error(
                            "temporarily_unavailable", feature="image_generation"
                        )
                    task = asyncio.create_task(
                        self._generate_owned(
                            key,
                            sentence,
                            image_prompt,
                            user_id,
                            scope.idempotency_key if scope else uuid4().hex,
                        )
                    )
                    task.add_done_callback(self._consume_exception)
                    flight = _ImageFlight(task)
                    self._flights[key] = flight
                elif flight.task.cancelling():
                    raise image_error("busy", retryable=True)
                flight.waiters += 1
            try:
                return await asyncio.shield(flight.task)
            finally:
                await _finish(self._leave_flight(key, flight))
        except ApplicationError:
            raise
        except Exception:
            raise image_error("unavailable", retryable=True) from None

    async def _leave_flight(self, key, flight):
        async with self._lock:
            flight.waiters -= 1
            last = flight.waiters == 0
            if last and not flight.task.done():
                flight.task.cancel()
        if last:
            try:
                await drain_task(flight.task)
            except (asyncio.CancelledError, Exception):
                pass
            async with self._lock:
                if flight.waiters == 0 and self._flights.get(key) is flight:
                    self._flights.pop(key)

    async def _generate_owned(self, key, sentence, prompt, user_id, idempotency_key):
        from app.services.core.deployment_runtime import resource_lock

        async with resource_lock("generated-image", repr(key)):
            return await self._generate_with_usage(
                key, sentence, prompt, user_id, idempotency_key
            )

    async def _generate_with_usage(
        self, key, sentence, prompt, user_id, idempotency_key
    ):
        from app.services.usage.runtime import get_usage_runtime, owned_usage_scope

        runtime = get_usage_runtime()
        if not runtime.hosted:
            return await self._generate(key, sentence, prompt)
        async with owned_usage_scope(
            user_id,
            idempotency_key,
            {"image": key, "prompt_hash": self._compute_hash(prompt)},
            runtime=runtime,
        ):
            return await self._generate(key, sentence, prompt)

    async def _generate(
        self, key: tuple[str, str], sentence: str, prompt: str
    ) -> ManagedByteRead:
        operation = f"generated-image-request:{uuid4().hex}"
        phase, primary_failed = "cache_lookup", False
        try:
            cached = await _finish(self._cached(*key))
            if cached is not None:
                return cached
            phase = "workspace"
            if self.files.workspaces is None:
                raise StorageError("storage.workspaces_unconfigured")
            async with self.files.workspaces.acquire(
                IMAGE_WORKSPACE_BYTES
            ) as workspace:
                path = workspace.root / "generated.image"
                # The provider controls its temporary result URL, not the caller.
                # No provider credentials are sent on the separate byte request.
                phase = "provider"
                with self.files.read_cache.reserve(4 * _CHUNK):
                    async with asyncio.timeout(150):
                        await self._call_zhipu_api(prompt, path)
                phase = "validation"
                prepared = await run_in_fresh_process(
                    validate_generated_image,
                    path,
                    timeout_seconds=30,
                    max_rss_bytes=768 * 1024 * 1024,
                    workspace=workspace,
                )
                phase = "publication"
                published = await self.files.publish(
                    path,
                    operation_key=operation,
                    content_type=prepared.mime_type,
                )
                if (published.receipt.sha256, published.receipt.size_bytes) != (
                    prepared.identity.sha256,
                    prepared.identity.size_bytes,
                ):
                    raise StorageError("storage.source_changed")
                phase = "activation"
                try:
                    return await _finish(
                        self._activate(
                            key, sentence, prompt, prepared, published, operation
                        )
                    )
                except IntegrityError as exc:
                    if not self._is_image_unique_conflict(exc):
                        raise
                    # The failed short transaction has fully rolled back before
                    # reading a separate process's committed immutable winner.
                    phase = "winner_lookup"
                    winner = await _finish(self._cached(*key))
                    if winner is None:
                        raise
                    return winner
        except BaseException as exc:
            primary_failed = True
            log_event(
                logger,
                "image.generation.failed",
                level=logging.INFO
                if isinstance(exc, asyncio.CancelledError)
                else logging.ERROR,
                fields={"phase": phase, **storage_failure_fields(exc)},
            )
            raise
        finally:
            try:
                await _finish(self._abandon(operation))
            except BaseException as exc:
                log_event(
                    logger,
                    "image.generation.cleanup_failed",
                    level=logging.ERROR,
                    fields={"phase": "abandonment", **storage_failure_fields(exc)},
                )
                # Recovery retains unfinished intent. Cleanup must not replace
                # the primary provider/storage failure or cancellation.
                if not primary_failed:
                    raise
            finally:
                async with self._lock:
                    flight = self._flights.get(key)
                    if (
                        flight is not None
                        and flight.task is asyncio.current_task()
                        and flight.waiters == 0
                    ):
                        self._flights.pop(key)

    async def _activate(
        self,
        key,
        sentence,
        prompt,
        prepared: PreparedGeneratedImage,
        published: PublishedFile,
        operation,
    ):
        async with self._sessions() as db:
            await _write(db)
            image = GeneratedImage(
                id=uuid4(),
                word=key[0],
                context_hash=key[1],
                sentence=sentence,
                image_prompt=prompt,
                image_data=None,
                managed_object_id=published.object_id,
                mime_type=prepared.mime_type,
                model="glm-image",
            )
            db.add(image)
            await db.flush()
            await self.files.attach(
                db,
                published.object_id,
                owner_kind="generated_image",
                owner_id=str(image.id),
                role="image",
            )
            await self.files.release_publication(db, operation)
            await db.commit()
            receipt = published.receipt
            return ManagedByteRead(
                published.object_id,
                receipt.size_bytes,
                receipt.sha256,
                prepared.mime_type,
                (
                    "generated-image-v1",
                    str(image.id),
                    published.object_id,
                    receipt.sha256,
                    receipt.size_bytes,
                    prepared.mime_type,
                ),
            )

    async def _abandon(self, operation: str):
        async with self._sessions() as db:
            await _write(db)
            await self.files.abandon_publication(db, operation)
            await db.commit()

    @staticmethod
    def _consume_exception(task):
        if not task.cancelled():
            task.exception()

    @staticmethod
    def _is_image_unique_conflict(exc: IntegrityError) -> bool:
        for original in (exc.orig, getattr(exc.orig, "__cause__", None)):
            if original is None:
                continue
            if (
                getattr(original, "constraint_name", None)
                or getattr(getattr(original, "diag", None), "constraint_name", None)
            ) == "ux_generated_images_word_context":
                return True
        return (
            str(exc.orig)
            == "UNIQUE constraint failed: generated_images.word, generated_images.context_hash"
        )

    async def _call_zhipu_api(self, prompt: str, destination: Path) -> None:
        """Bound both metadata and image bodies; never hold the raster in API RAM."""
        if not self.config.ZHIPU_API_KEY:
            raise image_error("unavailable", retryable=True)
        from app.services.usage.runtime import get_usage_runtime
        from app.services.usage.submission import admitted_attempt
        from app.services.usage.service import usage_error

        runtime = get_usage_runtime()
        endpoint = "https://open.bigmodel.cn/api/paas/v4/images/generations"
        if runtime.hosted:
            profile, limits = runtime.profile(
                "image_generation",
                provider="zhipu",
                endpoint=endpoint,
                protocol="images_generations",
                model="glm-image",
            )
            if (
                len(prompt.encode()) > limits.max_input_units
                or limits.max_output_units < 1
                or profile.usage_contract != "glm_image_request_v1"
                or profile.binding.allowed_options.get("size") != ("1024x1024",)
            ):
                raise usage_error("temporarily_unavailable", feature="image_generation")
            quantities = {meter.name: 1 for meter in profile.meters}
            if set(quantities) - {"generation_requests", "images"}:
                raise usage_error("temporarily_unavailable", feature="image_generation")
        else:
            quantities = {}
        async with (
            admitted_attempt(
                "image_generation",
                provider="zhipu",
                endpoint=endpoint,
                protocol="images_generations",
                model="glm-image",
                quantities=quantities,
                product_units=1,
            ) as submission,
            httpx.AsyncClient(timeout=60, follow_redirects=False) as client,
        ):
            async with client.stream(
                "POST",
                "https://open.bigmodel.cn/api/paas/v4/images/generations",
                headers={
                    "Authorization": f"Bearer {self.config.ZHIPU_API_KEY}",
                    "Accept-Encoding": "identity",
                },
                json={"model": "glm-image", "prompt": prompt, "size": "1024x1024"},
            ) as response:
                response.raise_for_status()
                self._check_encoding(response)
                metadata = bytearray()
                async for chunk in response.aiter_raw(_CHUNK):
                    if len(metadata) + len(chunk) > _CHUNK:
                        raise image_error("unavailable", retryable=True)
                    metadata.extend(chunk)
                data = json.loads(metadata)
                if submission:
                    await submission.settle(
                        quantities,
                        product_units=1,
                        evidence="estimated",
                        provider_request_id=data.get("id"),
                    )
                image_url = data["data"][0]["url"]
                if not isinstance(image_url, str) or len(image_url) > 4096:
                    raise image_error("unavailable", retryable=True)
                parsed = urlsplit(image_url)
                if (
                    parsed.scheme != "https"
                    or not parsed.hostname
                    or parsed.username is not None
                    or parsed.password is not None
                    or parsed.fragment
                ):
                    raise image_error("unavailable", retryable=True)
            async with client.stream(
                "GET", image_url, headers={"Accept-Encoding": "identity"}
            ) as response:
                response.raise_for_status()
                self._check_encoding(response)
                length = response.headers.get("content-length")
                if length is not None and (
                    not length.isascii()
                    or not length.isdigit()
                    or not 0 < int(length) <= MAX_IMAGE_BYTES
                ):
                    raise image_error("unavailable", retryable=True)
                async with self.files.work.resource(
                    lambda: destination.open("xb"), close=lambda stream: stream.close()
                ) as output:
                    size = 0
                    async for chunk in response.aiter_raw(_CHUNK):
                        size += len(chunk)
                        if size > MAX_IMAGE_BYTES:
                            raise image_error("unavailable", retryable=True)
                        await self.files.work.run(output.write, chunk)
                if size == 0 or (length is not None and size != int(length)):
                    raise image_error("unavailable", retryable=True)

    @staticmethod
    def _check_encoding(response):
        if response.headers.get("content-encoding", "identity").lower() != "identity":
            raise image_error("unavailable", retryable=True)

    async def recover(self) -> int:
        if self._closed or self._flights or self._recovery is not None:
            raise image_error("busy", retryable=True)
        self._recovery = asyncio.create_task(self._recover())
        try:
            return await asyncio.shield(self._recovery)
        except asyncio.CancelledError:
            await drain_task(self._recovery)
            raise
        finally:
            self._recovery = None

    async def _recovery_page(self, after):
        async with self._sessions() as db:
            return list(
                await db.scalars(
                    select(ManagedObjectPublication.operation_key)
                    .where(
                        ManagedObjectPublication.operation_key.like(
                            "generated-image-request:%"
                        ),
                        ManagedObjectPublication.operation_key > after,
                        ManagedObjectPublication.state.in_(("pending", "ready")),
                    )
                    .order_by(ManagedObjectPublication.operation_key)
                    .limit(128)
                )
            )

    async def _recover(self):
        after, count = "", 0
        while not self._closed:
            keys = await _finish(self._recovery_page(after))
            if not keys:
                break
            for key in keys:
                if _OPERATION.fullmatch(key):
                    await _finish(self._abandon(key))
                    count += 1
            after = keys[-1]
        return count

    async def _stop(self):
        self._closed = True
        async with self._lock:
            tasks = [flight.task for flight in self._flights.values()]
        for task in tasks:
            task.cancel()
        if self._recovery is not None:
            tasks.append(self._recovery)
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def aclose(self):
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise
