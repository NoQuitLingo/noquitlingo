from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import aiosqlite

from lumoralingo_dictionary.schemas.artifact import (
    DictionaryArtifactManifest,
    DictionaryHtmlLookupResponse,
    DictionaryLookupResponse,
    DictionaryResourceLookupResponse,
)
from lumoralingo_dictionary.schemas.entry import ENTRY_SCHEMA_VERSION, DictionaryEntry


class DictionaryArtifactReader:
    def __init__(self, manifest: DictionaryArtifactManifest, db_path: Path):
        self.manifest = manifest
        self.db_path = Path(db_path)

    def _connection(self) -> aiosqlite.Connection:
        # query_only cannot prevent the default read/write open from creating a
        # missing artifact. Escape the complete absolute path before adding the
        # SQLite URI option so filenames containing #, %, or ? remain literal.
        return aiosqlite.connect(
            f"{self.db_path.resolve().as_uri()}?mode=ro",
            uri=True,
            check_same_thread=False,
        )

    async def lookup(self, word: str) -> DictionaryLookupResponse:
        normalized = " ".join((word or "").strip().split())
        if not normalized:
            return self._miss(word)

        async with self._connection() as conn:
            await conn.execute("PRAGMA query_only = ON")
            await conn.execute("PRAGMA busy_timeout = 3000")
            entry_row = await self._resolve_entry_row(conn, normalized)
            if entry_row is None:
                return self._miss(normalized)

            entry_id, _redirect_to, entry_hash = entry_row

            payload_row = await self._lookup_payload_row(conn, entry_id)
            if payload_row is None:
                return self._miss(normalized)

            payload_json, payload_size, materialized_hash, coverage_json = payload_row

        entry, coverage = await asyncio.to_thread(
            self._decode_entry_and_coverage,
            payload_json,
            coverage_json,
        )
        return DictionaryLookupResponse(
            source_id=self.manifest.source_id,
            word=normalized,
            found=True,
            entry=entry,
            artifact_version=self.manifest.artifact_version,
            source_record_hash=materialized_hash or entry_hash,
            payload_size_bytes=payload_size,
            coverage=coverage,
        )

    async def lookup_response_json_bytes(self, word: str) -> bytes:
        normalized = " ".join((word or "").strip().split())
        if not normalized:
            return self._miss(word).model_dump_json().encode("utf-8")

        async with self._connection() as conn:
            await conn.execute("PRAGMA query_only = ON")
            await conn.execute("PRAGMA busy_timeout = 3000")
            entry_row = await self._resolve_entry_row(conn, normalized)
            if entry_row is None:
                return self._miss(normalized).model_dump_json().encode("utf-8")

            entry_id, _redirect_to, entry_hash = entry_row

            payload_row = await self._lookup_payload_row(conn, entry_id)
            if payload_row is None:
                return self._miss(normalized).model_dump_json().encode("utf-8")

            payload_json, payload_size, materialized_hash, coverage_json = payload_row

        return self._build_lookup_response_json_bytes(
            word=normalized,
            entry_payload_json=payload_json,
            payload_size_bytes=payload_size,
            source_record_hash=materialized_hash or entry_hash,
            coverage_json=coverage_json,
        )

    async def lookup_html(self, word: str) -> DictionaryHtmlLookupResponse:
        normalized = " ".join((word or "").strip().split())
        if not normalized:
            return self._html_miss(word)

        async with self._connection() as conn:
            await conn.execute("PRAGMA query_only = ON")
            await conn.execute("PRAGMA busy_timeout = 3000")
            entry_row = await self._resolve_entry_row(conn, normalized)
            if entry_row is None:
                return self._html_miss(normalized)

            entry_id, _redirect_to, entry_hash = entry_row

            html_row = await self._lookup_html_row(conn, entry_id)
            if html_row is None:
                return self._html_miss(normalized)

            html_payload, html_size, materialized_hash, coverage_json = html_row

        return DictionaryHtmlLookupResponse(
            source_id=self.manifest.source_id,
            word=normalized,
            found=True,
            html=self._decode_text_payload(html_payload),
            artifact_version=self.manifest.artifact_version,
            source_record_hash=materialized_hash or entry_hash,
            html_size_bytes=html_size,
            coverage=self._decode_optional_json(coverage_json),
        )

    async def lookup_resource(self, path: str) -> DictionaryResourceLookupResponse:
        normalized = normalize_resource_path(path)
        async with self._connection() as conn:
            await conn.execute("PRAGMA query_only = ON")
            await conn.execute("PRAGMA busy_timeout = 3000")
            resource_row = await self._lookup_resource_row(conn, normalized)

        if resource_row is None:
            return self._resource_miss(normalized)

        content, media_type, content_hash = resource_row
        content_bytes = (
            content if isinstance(content, bytes) else content.encode("utf-8")
        )
        return DictionaryResourceLookupResponse(
            source_id=self.manifest.source_id,
            path=normalized,
            found=True,
            content=content_bytes,
            media_type=media_type,
            content_hash=content_hash,
            content_size_bytes=len(content_bytes),
        )

    async def _resolve_entry_row(
        self, conn: aiosqlite.Connection, word: str
    ) -> tuple[int, str | None, str | None] | None:
        seen: set[int] = set()
        while True:
            row = await self._lookup_entry_row(conn, word)
            if row is None or row[0] in seen:
                return None
            if not row[1]:
                return row
            seen.add(row[0])
            word = row[1]

    async def _lookup_entry_row(
        self, conn: aiosqlite.Connection, word: str
    ) -> tuple[int, str | None, str | None] | None:
        key_lower = word.lower()
        async with conn.execute(
            """
            SELECT entries.id, entries.redirect_to, entries.source_record_hash
            FROM lookup_keys
            JOIN entries ON entries.id = lookup_keys.entry_id
            WHERE lookup_keys.key_lower = ?
            ORDER BY CASE WHEN lookup_keys.key = ? THEN 0 ELSE 1 END,
            CASE lookup_keys.relation
                WHEN 'exact' THEN 0
                WHEN 'headword' THEN 1
                WHEN 'alias' THEN 2
                ELSE 3
            END, CASE WHEN entries.redirect_to IS NULL THEN 0 ELSE 1 END, entries.id
            LIMIT 1
            """,
            (key_lower, word),
        ) as cursor:
            row = await cursor.fetchone()
            if row is not None:
                return row[0], row[1], row[2]

        async with conn.execute(
            """
            SELECT id, redirect_to, source_record_hash
            FROM entries
            WHERE word_lower = ?
            ORDER BY CASE WHEN word = ? THEN 0 ELSE 1 END,
                     CASE WHEN redirect_to IS NULL THEN 0 ELSE 1 END, id
            LIMIT 1
            """,
            (key_lower, word),
        ) as cursor:
            row = await cursor.fetchone()
            if row is None:
                return None
            return row[0], row[1], row[2]

    async def _lookup_payload_row(
        self, conn: aiosqlite.Connection, entry_id: int
    ) -> tuple[bytes | str, int, str | None, str | None] | None:
        async with conn.execute(
            """
            SELECT payload_json, payload_size_bytes, source_record_hash, coverage_json,
                   schema_version
            FROM materialized_entries
            WHERE entry_id = ?
            LIMIT 1
            """,
            (entry_id,),
        ) as cursor:
            row = await cursor.fetchone()
            if row is None:
                return None
            if row[4] != ENTRY_SCHEMA_VERSION:
                raise ValueError(f"unsupported dictionary entry schema: {row[4]}")
            return row[0], row[1], row[2], row[3]

    async def _lookup_html_row(
        self, conn: aiosqlite.Connection, entry_id: int
    ) -> tuple[bytes | str, int, str | None, str | None] | None:
        async with conn.execute(
            """
            SELECT html, html_size_bytes, source_record_hash, coverage_json
            FROM materialized_html_entries
            WHERE entry_id = ?
            LIMIT 1
            """,
            (entry_id,),
        ) as cursor:
            row = await cursor.fetchone()
            if row is None:
                return None
            return row[0], row[1], row[2], row[3]

    async def _lookup_resource_row(
        self, conn: aiosqlite.Connection, path: str
    ) -> tuple[bytes | str, str, str] | None:
        async with conn.execute(
            """
            SELECT content, media_type, content_hash
            FROM resources
            WHERE path = ?
            LIMIT 1
            """,
            (path,),
        ) as cursor:
            row = await cursor.fetchone()
            if row is None:
                return None
            return row[0], row[1], row[2]

    def _miss(self, word: str) -> DictionaryLookupResponse:
        return DictionaryLookupResponse(
            source_id=self.manifest.source_id,
            word=word,
            found=False,
            artifact_version=self.manifest.artifact_version,
        )

    def _html_miss(self, word: str) -> DictionaryHtmlLookupResponse:
        return DictionaryHtmlLookupResponse(
            source_id=self.manifest.source_id,
            word=word,
            found=False,
            artifact_version=self.manifest.artifact_version,
        )

    def _resource_miss(self, path: str) -> DictionaryResourceLookupResponse:
        return DictionaryResourceLookupResponse(
            source_id=self.manifest.source_id,
            path=path,
            found=False,
        )

    @staticmethod
    def _decode_payload(payload: bytes | str) -> dict[str, Any]:
        if isinstance(payload, bytes):
            payload = payload.decode("utf-8")
        data = json.loads(payload)
        if not isinstance(data, dict):
            raise ValueError("materialized entry payload must be a JSON object")
        return data

    @staticmethod
    def _decode_text_payload(payload: bytes | str) -> str:
        if isinstance(payload, bytes):
            return payload.decode("utf-8")
        return payload

    @staticmethod
    def _decode_optional_json(payload: str | None) -> dict[str, Any] | None:
        if not payload:
            return None
        data = json.loads(payload)
        return data if isinstance(data, dict) else {"value": data}

    @classmethod
    def _decode_entry_and_coverage(
        cls,
        payload_json: bytes | str,
        coverage_json: str | None,
    ) -> tuple[DictionaryEntry, dict[str, Any] | None]:
        entry_payload = cls._decode_payload(payload_json)
        return (
            DictionaryEntry.model_validate(entry_payload),
            cls._decode_optional_json(coverage_json),
        )

    def _build_lookup_response_json_bytes(
        self,
        *,
        word: str,
        entry_payload_json: bytes | str,
        payload_size_bytes: int,
        source_record_hash: str | None,
        coverage_json: str | None,
    ) -> bytes:
        payload_bytes = _json_payload_bytes(entry_payload_json)
        coverage_bytes = _optional_json_object_bytes(coverage_json)
        return b"".join(
            [
                b'{"source_id":',
                _json_scalar_bytes(self.manifest.source_id),
                b',"word":',
                _json_scalar_bytes(word),
                b',"found":true',
                b',"entry":',
                payload_bytes,
                b',"artifact_version":',
                str(self.manifest.artifact_version).encode("ascii"),
                b',"source_record_hash":',
                _json_scalar_bytes(source_record_hash),
                b',"payload_size_bytes":',
                str(payload_size_bytes).encode("ascii"),
                b',"coverage":',
                coverage_bytes,
                b"}",
            ]
        )


def normalize_resource_path(path: str) -> str:
    normalized = str(path or "").replace("\\", "/").strip().lstrip("/")
    if not normalized:
        raise ValueError("dictionary resource path must not be empty")
    parts: list[str] = []
    for part in normalized.split("/"):
        if part in {"", "."}:
            continue
        if part == ".." or "\x00" in part or ":" in part:
            raise ValueError("dictionary resource path is not allowed")
        parts.append(part)
    if not parts:
        raise ValueError("dictionary resource path must not be empty")
    return "/".join(parts)


def _json_scalar_bytes(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _json_payload_bytes(value: bytes | str) -> bytes:
    if isinstance(value, bytes):
        return value
    return value.encode("utf-8")


def _optional_json_object_bytes(value: str | None) -> bytes:
    if not value:
        return b"null"
    stripped = value.strip()
    return stripped.encode("utf-8") if stripped else b"null"
