from __future__ import annotations

import mimetypes
import os
import pickle
from typing import Dict, List, Optional, Tuple

import aiosqlite
from fastapi.concurrency import run_in_threadpool

logger = __import__("logging").getLogger(__name__)

DICT_BASE_DIR = r"resources/dictionaries"


class DictionaryResourceService:
    def __init__(self, base_dir: str = DICT_BASE_DIR):
        self.base_dir = base_dir
        self.databases: List[Dict] = []
        self.loaded = False
        self._use_legacy = False

    async def load(self):
        if self.loaded:
            return

        if not os.path.exists(self.base_dir):
            logger.warning("Warning: Dictionary directory not found: %s", self.base_dir)
            self.loaded = True
            return

        db_files = []
        for root, _dirs, files in os.walk(self.base_dir):
            for file in files:
                if file.lower().endswith(".db"):
                    db_files.append(os.path.join(root, file))

        if db_files:
            await self._load_sqlite_databases(db_files)
        else:
            self._use_legacy = True
            await run_in_threadpool(self._load_legacy_mdx)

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
                    "_legacy": False,
                }
            )

    def _load_legacy_mdx(self):
        try:
            from readmdict import MDD, MDX
        except ImportError:
            logger.error(
                "Warning: readmdict not installed. Dictionary support disabled."
            )
            return

        mdx_files = []
        for root, _dirs, files in os.walk(self.base_dir):
            for file in files:
                if file.lower().endswith(".mdx"):
                    mdx_files.append(os.path.join(root, file))

        for mdx_path in mdx_files:
            cache_path = mdx_path + ".cache.pkl"
            if os.path.exists(cache_path):
                try:
                    with open(cache_path, "rb") as f:
                        data = pickle.load(f)
                        data["_legacy"] = True
                        self.databases.append(data)
                        continue
                except Exception:
                    pass

            mdx = MDX(mdx_path)
            base = os.path.splitext(mdx_path)[0]
            mdd_path = base + ".mdd"
            mdd = MDD(mdd_path) if os.path.exists(mdd_path) else None
            mdd_cache = {}
            if mdd:
                for key, value in mdd.items():
                    mdd_cache[key] = value

            rel_path = os.path.relpath(os.path.dirname(mdx_path), self.base_dir)
            rel_path = rel_path.replace("\\", "/")
            self.databases.append(
                {
                    "name": os.path.basename(mdx_path),
                    "mdx_cache": {},
                    "mdd_cache": mdd_cache,
                    "subdir": rel_path if rel_path != "." else "",
                    "_legacy": True,
                }
            )

    async def shutdown(self):
        self.databases.clear()
        self.loaded = False
        self._use_legacy = False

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
            if d.get("_legacy"):
                cache = d.get("mdd_cache", {})
                content = cache.get(key_bytes_utf8)
                if not content and key_bytes_gbk:
                    content = cache.get(key_bytes_gbk)
            else:
                async with aiosqlite.connect(
                    d["path"], check_same_thread=False
                ) as conn:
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
