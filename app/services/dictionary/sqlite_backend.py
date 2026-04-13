from __future__ import annotations

import os

from app.services.dictionary.resource_service import DICT_BASE_DIR
from lumoralingo_dictionary.runtime.backends import (
    DictionarySource,
    SQLiteDictionaryBackend as SharedSQLiteDictionaryBackend,
)


class SQLiteDictionaryBackend(SharedSQLiteDictionaryBackend):
    def __init__(self, base_dir: str = DICT_BASE_DIR):
        super().__init__(base_dir=base_dir)
