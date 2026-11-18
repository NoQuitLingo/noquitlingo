"""Loopback host control client. Invoked in the exact container with Docker exec."""

import argparse
import json
import os
from pathlib import Path
import urllib.request


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "action",
        choices=["status", "prepare-overlap", "resume", "drain", "seal", "protocol"],
    )
    parser.add_argument("--instance-id")
    args = parser.parse_args()
    if args.action == "protocol":
        from app.services.core.deployment_runtime import PROTOCOL

        print(PROTOCOL)
        return
    root = Path(os.environ["LUMORA_DEPLOYMENT_ROOT"])
    headers = {
        "Authorization": "Bearer "
        + (root / "control.key").read_text(encoding="ascii").strip()
    }
    payload = None
    if args.action != "status":
        if not args.instance_id:
            parser.error("--instance-id is required for mutations")
        headers["Content-Type"] = "application/json"
        payload = json.dumps({"instance_id": args.instance_id}).encode()
    request = urllib.request.Request(
        "http://127.0.0.1:8000/_deployment/" + args.action,
        data=payload,
        headers=headers,
    )
    # Never use operator proxy variables for container-loopback management.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(
        request, timeout=300 if args.action == "prepare-overlap" else 30
    ) as response:
        print(json.dumps(json.load(response), separators=(",", ":")))


if __name__ == "__main__":
    main()
