import asyncio
import hashlib
from dataclasses import dataclass

import httpx
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.db import AsyncSessionFactory, open_async_session
from app.models.orm import GeneratedImage
from app.services.core.log_collector import LogCategory, LogLevel, log_collector


@dataclass(frozen=True, slots=True)
class CachedGeneratedImage:
    """Detached image cache value safe to use after the read session closes."""

    image_data: bytes
    mime_type: str


@dataclass(slots=True)
class _ImageFlight:
    task: asyncio.Task[CachedGeneratedImage]
    waiters: int = 0


class ImageGenerationService:
    """Generate and cache images without retaining a DB connection during I/O."""

    def __init__(self) -> None:
        self._flight_lock = asyncio.Lock()
        self._flights: dict[tuple[str, str], _ImageFlight] = {}

    def _compute_hash(self, text: str) -> str:
        """Compute SHA256 hash of the normalized text."""
        normalized = text.strip().lower()
        return hashlib.sha256(normalized.encode()).hexdigest()

    def get_context_hash(self, sentence: str) -> str:
        """Public method to get hash for API clients. Using first 16 chars."""
        return self._compute_hash(sentence)[:16]

    async def get_cached(
        self, word: str, context_hash: str, db: AsyncSession
    ) -> CachedGeneratedImage | None:
        """Retrieve detached cached bytes and metadata from one short session."""
        stmt = select(GeneratedImage).where(
            GeneratedImage.word == word,
            GeneratedImage.context_hash == context_hash,
        )
        result = await db.execute(stmt)
        cached = result.scalar_one_or_none()
        if cached is None:
            return None
        return CachedGeneratedImage(
            image_data=bytes(cached.image_data),
            mime_type=str(cached.mime_type or "image/png"),
        )

    async def persist_generated_image(
        self,
        *,
        word: str,
        context_hash: str,
        sentence: str,
        image_prompt: str,
        image_data: bytes,
        db: AsyncSession,
    ) -> CachedGeneratedImage:
        """Persist one generated result; a concurrent committed winner prevails."""
        generated = GeneratedImage(
            word=word,
            context_hash=context_hash,
            sentence=sentence,
            image_prompt=image_prompt,
            image_data=image_data,
            mime_type="image/png",
            model="glm-image",
        )
        db.add(generated)
        try:
            await db.commit()
        except IntegrityError as exc:
            await db.rollback()
            if not self._is_image_unique_conflict(exc):
                raise
            winner = await self.get_cached(word, context_hash, db)
            if winner is None:
                raise
            return winner

        return CachedGeneratedImage(image_data=image_data, mime_type="image/png")

    async def get_or_generate_image(
        self,
        word: str,
        sentence: str,
        image_prompt: str,
        session_factory: AsyncSessionFactory,
    ) -> bytes:
        """Return cached bytes or share one process-local generation per cache key."""
        context_hash = self.get_context_hash(sentence)

        async with open_async_session(session_factory) as db:
            cached = await self.get_cached(word, context_hash, db)
        if cached is not None:
            return cached.image_data

        key = (word, context_hash)
        async with self._flight_lock:
            flight = self._flights.get(key)
            if flight is None:
                task = asyncio.create_task(
                    self._generate_and_persist(
                        key=key,
                        word=word,
                        sentence=sentence,
                        image_prompt=image_prompt,
                        context_hash=context_hash,
                        session_factory=session_factory,
                    )
                )
                task.add_done_callback(self._consume_task_exception)
                flight = _ImageFlight(task=task)
                self._flights[key] = flight
            flight.waiters += 1

        try:
            result = await asyncio.shield(flight.task)
            return result.image_data
        finally:
            async with self._flight_lock:
                current = self._flights.get(key)
                if current is flight:
                    current.waiters = max(0, current.waiters - 1)
                    if current.waiters == 0 and current.task.done():
                        self._flights.pop(key, None)

    async def _generate_and_persist(
        self,
        *,
        key: tuple[str, str],
        word: str,
        sentence: str,
        image_prompt: str,
        context_hash: str,
        session_factory: AsyncSessionFactory,
    ) -> CachedGeneratedImage:
        try:
            # Another request/process may have committed after the initial read.
            async with open_async_session(session_factory) as db:
                cached = await self.get_cached(word, context_hash, db)
            if cached is not None:
                return cached

            try:
                image_bytes = await self._call_zhipu_api(image_prompt)
            except Exception as exc:
                log_collector.log(
                    f"Image generation failed: error_type={type(exc).__name__}",
                    level=LogLevel.ERROR,
                    category=LogCategory.GENERAL,
                    source="backend",
                )
                raise

            async with open_async_session(session_factory) as db:
                return await self.persist_generated_image(
                    word=word,
                    context_hash=context_hash,
                    sentence=sentence,
                    image_prompt=image_prompt,
                    image_data=image_bytes,
                    db=db,
                )
        finally:
            current_task = asyncio.current_task()
            async with self._flight_lock:
                flight = self._flights.get(key)
                if (
                    flight is not None
                    and flight.task is current_task
                    and flight.waiters == 0
                ):
                    self._flights.pop(key, None)

    @staticmethod
    def _consume_task_exception(task: asyncio.Task[CachedGeneratedImage]) -> None:
        if task.cancelled():
            return
        task.exception()

    @staticmethod
    def _is_image_unique_conflict(exc: IntegrityError) -> bool:
        target_constraint = "ux_generated_images_word_context"
        pending: list[BaseException] = [exc.orig]
        seen: set[int] = set()

        while pending:
            original = pending.pop()
            if id(original) in seen:
                continue
            seen.add(id(original))

            diagnostic = getattr(original, "diag", None)
            if (
                getattr(original, "constraint_name", None) == target_constraint
                or getattr(diagnostic, "constraint_name", None) == target_constraint
            ):
                return True

            message = str(original).lower()
            if (
                f'unique constraint "{target_constraint}"' in message
                or "unique constraint failed: generated_images.word, "
                "generated_images.context_hash"
                in message
            ):
                return True

            for nested in (original.__cause__, original.__context__):
                if isinstance(nested, BaseException):
                    pending.append(nested)

        return False

    async def reset_for_tests(self) -> None:
        async with self._flight_lock:
            tasks = [flight.task for flight in self._flights.values()]
            self._flights.clear()
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def _call_zhipu_api(self, prompt: str) -> bytes:
        """Call Zhipu GLM-Image API to generate image."""
        if not settings.ZHIPU_API_KEY:
            raise ValueError("ZHIPU_API_KEY is not set")

        url = "https://open.bigmodel.cn/api/paas/v4/images/generations"
        headers = {
            "Authorization": f"Bearer {settings.ZHIPU_API_KEY}",
            "Content-Type": "application/json",
        }
        payload = {"model": "glm-image", "prompt": prompt, "size": "1024x1024"}

        async with httpx.AsyncClient(timeout=60.0) as client:
            response = await client.post(url, headers=headers, json=payload)
            response.raise_for_status()
            data = response.json()

            if "error" in data:
                raise ValueError("Image provider returned an error")
            if "data" not in data or not data["data"]:
                raise ValueError("Image provider returned an invalid response")

            image_url = data["data"][0]["url"]
            img_response = await client.get(image_url, timeout=60.0)
            img_response.raise_for_status()
            return img_response.content


image_service = ImageGenerationService()
