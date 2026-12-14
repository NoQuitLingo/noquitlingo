from __future__ import annotations

from app.models.content.content_schemas import ContentOcrResult


class InMemoryContentOcrCacheStore:
    def __init__(self) -> None:
        self._results: dict[str, ContentOcrResult] = {}

    def build_key(
        self,
        *,
        user_id: str,
        source_id: str,
        document_revision: str | None,
        target_kind: str,
        target_id: str,
        language_hint: str | None = None,
    ) -> str:
        return "|".join(
            [
                user_id,
                source_id,
                document_revision or "unversioned",
                target_kind,
                target_id,
                language_hint or "und",
            ]
        )

    async def get(self, cache_key: str) -> ContentOcrResult | None:
        return self._results.get(cache_key)

    async def set(self, cache_key: str, result: ContentOcrResult) -> None:
        self._results[cache_key] = result

    def clear(self) -> None:
        self._results.clear()
