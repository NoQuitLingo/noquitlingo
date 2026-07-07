# ruff: noqa: E402
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.core.db import AsyncSessionLocal
from app.services.content.reading.local_book_cache_migration import migrate_local_book_cache_names
from app.services.content.core.resource_paths import content_paths


async def main() -> None:
    async with AsyncSessionLocal() as db:
        result = await migrate_local_book_cache_names(
            db,
            local_books_root=content_paths.local_books,
            converted_epub_dir=content_paths.converted_epub_cache,
        )
    print(
        "local book cache migration complete: "
        f"renamed_files={result.renamed_files} updated_items={result.updated_items}"
    )


if __name__ == "__main__":
    asyncio.run(main())
