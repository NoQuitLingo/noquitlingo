"""Owned loopback backend for real Cloudflare feedback E2E; no provider mocks."""

import asyncio
from pathlib import Path
import sys


async def main():
    import uvicorn
    import app.models.orm  # noqa: F401 -- register every production model
    from app.app_factory import create_app
    from app.core.db import Base, engine

    root, port = Path(sys.argv[1]), int(sys.argv[2])
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    server = uvicorn.Server(
        uvicorn.Config(create_app(), host="127.0.0.1", port=port, access_log=False)
    )

    async def ready():
        while not server.started:
            if server.should_exit:
                raise RuntimeError("Owned backend startup failed")
            await asyncio.sleep(0.05)
        (root / "server-ready").write_text("ready", encoding="utf-8")

    await asyncio.gather(server.serve(), ready())


if __name__ == "__main__":
    asyncio.run(main())
