from __future__ import annotations

import mimetypes
import os
from typing import Dict, List, Optional, Tuple

import aiosqlite

logger = __import__("logging").getLogger(__name__)

DICT_BASE_DIR = r"resources/dictionaries"


class DictionaryResourceService:
    def __init__(self, base_dir: str = DICT_BASE_DIR):
        self.base_dir = base_dir
        self.databases: List[Dict] = []
        self.loaded = False

    async def load(self):
        if self.loaded:
            return

        if not os.path.exists(self.base_dir):
            logger.warning("Warning: Dictionary directory not found: %s", self.base_dir)
            self.loaded = True
            return

        db_files = []
        raw_mdict_files = []
        for root, _dirs, files in os.walk(self.base_dir):
            for file in files:
                if file.lower().endswith(".db"):
                    db_files.append(os.path.join(root, file))
                elif file.lower().endswith((".mdx", ".mdd")):
                    raw_mdict_files.append(os.path.join(root, file))

        if db_files:
            await self._load_sqlite_databases(db_files)
        elif raw_mdict_files:
            logger.warning(
                "Ignoring %d raw MDX/MDD files at runtime; compile them into "
                "SQLite artifacts with the offline dictionary-build toolchain.",
                len(raw_mdict_files),
            )

        self.loaded = True

    async def _load_sqlite_databases(self, db_files: List[str]):
        for db_path in db_files:
            rel_path = os.path.relpath(os.path.dirname(db_path), self.base_dir)
            rel_path = rel_path.replace("\\", "/")
            self.databases.append(
                {
                    "name": os.path.basename(db_path),
                    "path": db_path,
                    "subdir": rel_path if rel_path != "." else "",
                }
            )

    async def shutdown(self):
        self.databases.clear()
        self.loaded = False

    async def get_resource(self, path: str) -> Tuple[Optional[bytes], str]:
        key = path.replace("/", "\\")
        if not key.startswith("\\"):
            key = "\\" + key

        key_bytes_utf8 = key.encode("utf-8")
        key_bytes_gbk = None
        try:
            key_bytes_gbk = key.encode("gbk")
        except UnicodeEncodeError:
            pass

        for d in self.databases:
            async with aiosqlite.connect(d["path"], check_same_thread=False) as conn:
                await conn.execute("PRAGMA query_only = ON")
                async with conn.execute(
                    "SELECT content FROM resources WHERE path = ? OR path = ?",
                    (key_bytes_utf8, key_bytes_gbk or key_bytes_utf8),
                ) as cursor:
                    row = await cursor.fetchone()
                    content = row[0] if row else None

            if content:
                media_type, _ = mimetypes.guess_type(path)
                return content, media_type or "application/octet-stream"

        return None, "application/octet-stream"


dictionary_resource_service = DictionaryResourceService()
