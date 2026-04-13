from __future__ import annotations

import os

from ..config import settings
from lumoralingo_dictionary.runtime.backends import (
    DictionarySource,
    SQLiteDictionaryBackend as SharedSQLiteDictionaryBackend,
)


class SQLiteDictionaryBackend(SharedSQLiteDictionaryBackend):
    def __init__(self, base_dir: str | None = None):
        super().__init__(base_dir=base_dir or settings.DICTIONARY_BASE_DIR)

    async def is_ready(self) -> bool:
        await self.load()
        return self.is_loaded
