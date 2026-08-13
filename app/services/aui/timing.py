"""Timing seam for AUI demo streams."""

import asyncio


async def delay(seconds: float) -> None:
    """Pause between demo events while remaining replaceable in tests."""
    await asyncio.sleep(seconds)
