from __future__ import annotations

import logging
import os
from typing import Literal, Optional

import aiosqlite

from lumoralingo_dictionary.html import (
    decode_dictionary_definition,
    process_dictionary_html,
)

from ..config import settings

logger = logging.getLogger(__name__)


DictionarySource = Literal["collins", "ldoce"]


class SQLiteDictionaryBackend:
    def __init__(self, base_dir: str | os.PathLike[str] | None = None):
        self.base_dir = str(base_dir or settings.DICTIONARY_BASE_DIR)
        self.sources: dict[DictionarySource, list[dict]] = {"collins": [], "ldoce": []}
        self.is_loaded = False

    async def load(self):
        if self.is_loaded:
            return

        self.sources = {"collins": [], "ldoce": []}
        if not os.path.exists(self.base_dir):
            self.is_loaded = True
            return

        for root, _dirs, files in os.walk(self.base_dir):
            for file in files:
                if not file.lower().endswith(".db"):
                    continue

                source = self._classify_source(file)
                if not source:
                    continue

                db_path = os.path.join(root, file)
                rel_path = os.path.relpath(os.path.dirname(db_path), self.base_dir)
                rel_path = rel_path.replace("\\", "/")
                self.sources[source].append(
                    {
                        "name": file,
                        "path": db_path,
                        "subdir": rel_path if rel_path != "." else "",
                    }
                )

        self.is_loaded = True
        logger.info(
            "dictionary_backend_loaded base_dir=%s collins_dbs=%s ldoce_dbs=%s",
            self.base_dir,
            len(self.sources["collins"]),
            len(self.sources["ldoce"]),
        )

    async def is_ready(self) -> bool:
        await self.load()
        return self.is_loaded

    async def lookup_html(self, source: DictionarySource, word: str) -> Optional[str]:
        await self.load()

        word = word.strip()
        word_lower = word.lower()
        for source_db in self.sources.get(source, []):
            definition_bytes = await self._lookup_source_entry(
                source, word, word_lower, source_db
            )
            if not definition_bytes:
                continue

            html_content = decode_dictionary_definition(definition_bytes)
            if not html_content:
                continue

            html_content = await self._follow_links(html_content, source, source_db)
            return process_dictionary_html(
                html_content, source_db["name"], source_db["subdir"]
            )

        return None

    def _classify_source(self, filename: str) -> Optional[DictionarySource]:
        name = filename.lower()
        if "collins" in name:
            return "collins"
        if "ldoce" in name or "longman" in name:
            return "ldoce"
        return None

    async def _lookup_source_entry(
        self, source: DictionarySource, word: str, word_lower: str, source_db: dict
    ) -> Optional[bytes]:
        _ = source
        async with aiosqlite.connect(
            source_db["path"], check_same_thread=False
        ) as conn:
            await conn.execute("PRAGMA query_only = ON")
            async with conn.execute(
                "SELECT definition FROM entries WHERE word = ? OR word_lower = ? LIMIT 1",
                (word, word_lower),
            ) as cursor:
                row = await cursor.fetchone()
                return row[0] if row else None

    async def _follow_links(
        self,
        html_content: str,
        source: DictionarySource,
        source_db: dict,
        depth: int = 0,
    ) -> str:
        if depth >= 5 or not html_content.startswith("@@@LINK="):
            return html_content

        target_word = html_content.replace("@@@LINK=", "").strip()
        target_bytes = await self._lookup_source_entry(
            source, target_word, target_word.lower(), source_db
        )
        if not target_bytes:
            return html_content

        next_html = decode_dictionary_definition(target_bytes)
        if not next_html:
            return html_content

        return await self._follow_links(next_html, source, source_db, depth + 1)
