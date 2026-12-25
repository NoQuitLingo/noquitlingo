from __future__ import annotations


from ..config import settings
from noquitlingo_dictionary.runtime.backends import (
    SQLiteDictionaryBackend as SharedSQLiteDictionaryBackend,
)


class SQLiteDictionaryBackend(SharedSQLiteDictionaryBackend):
    def __init__(self, base_dir: str | None = None):
        super().__init__(base_dir=base_dir or settings.DICTIONARY_BASE_DIR)

    async def is_ready(self) -> bool:
        await self.load()
        return self.is_loaded
