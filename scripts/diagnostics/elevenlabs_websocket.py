"""Manual provider diagnostic, never a fast regression test.

The retired ElevenLabs backend WebSocket routes are not current product APIs.
Supply a secure provider URL and an expected successful message type. Requires
ELEVENLABS_API_KEY and spends API usage; failures/timeouts return nonzero.
"""

import argparse
import asyncio
import json
import os
from urllib.parse import urlsplit

from websockets.asyncio.client import connect


async def diagnose(url: str, expected_type: str, timeout: float) -> None:
    if urlsplit(url).hostname != "api.elevenlabs.io" or not url.startswith("wss://"):
        raise ValueError("Use an explicit ElevenLabs secure WebSocket URL")
    key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    if not key:
        raise ValueError("ELEVENLABS_API_KEY is required")
    if "error" in expected_type.lower() or timeout <= 0:
        raise ValueError("Require a successful message and positive timeout")
    async with asyncio.timeout(timeout):
        async with connect(
            url, additional_headers={"xi-api-key": key}, open_timeout=timeout
        ) as ws:
            message = json.loads(await ws.recv())
            if (
                not isinstance(message, dict)
                or message.get("message_type", message.get("type")) != expected_type
            ):
                raise ValueError("No expected successful protocol acknowledgement")
    print("Expected protocol acknowledgement received")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True)
    parser.add_argument("--expected-type", required=True)
    parser.add_argument("--timeout", type=float, default=15)
    args = parser.parse_args()
    try:
        asyncio.run(diagnose(args.url, args.expected_type, args.timeout))
    except Exception as error:
        print(f"Diagnostic failed: {type(error).__name__}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
