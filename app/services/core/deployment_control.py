"""Loopback host control client. Invoked in the exact container with Docker exec."""

import argparse
import json
import os
from pathlib import Path
import re
import urllib.request


_USAGE_MUTATIONS = ("usage-prepare", "usage-activate")
_USAGE_ACTIONS = (*_USAGE_MUTATIONS, "usage-status")
_REVISION = re.compile(r"[0-9a-f]{64}")


class _ControlParser(argparse.ArgumentParser):
    def error(self, message):
        # argparse normally echoes unrecognized arguments and invalid values.
        super().error("Invalid deployment control arguments")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _request(action, instance_id, revision):
    root = Path(os.environ["LUMORA_DEPLOYMENT_ROOT"])
    headers = {
        "Authorization": "Bearer "
        + (root / "control.key").read_text(encoding="ascii").strip()
    }
    payload = None
    if action != "status":
        command = {"instance_id": instance_id}
        if revision is not None:
            command["revision"] = revision
        headers["Content-Type"] = "application/json"
        payload = json.dumps(command).encode()
    request = urllib.request.Request(
        "http://127.0.0.1:8000/_deployment/" + action,
        data=payload,
        headers=headers,
    )
    # Never use operator proxy variables for container-loopback management.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
    with opener.open(
        request, timeout=300 if action == "prepare-overlap" else 30
    ) as response:
        if response.status != 200:
            raise ValueError("Unexpected control response")
        result = json.load(response)
    if action not in _USAGE_ACTIONS:
        return result

    # Keep this exec client independent of application settings and ORM imports.
    if result["instance_id"] != instance_id:
        raise ValueError("Instance identity changed")
    status = {"instance_id": instance_id}
    for field in ("active_revision", "prepared_revision"):
        value = result[field]
        if value is not None and not _REVISION.fullmatch(value):
            raise ValueError("Invalid usage revision")
        status[field] = value
    return status


def main():
    parser = _ControlParser(allow_abbrev=False)
    parser.add_argument(
        "action",
        choices=[
            "status",
            "prepare-overlap",
            "resume",
            "drain",
            "seal",
            "protocol",
            *_USAGE_ACTIONS,
        ],
    )
    parser.add_argument("--instance-id", action="append", default=[])
    parser.add_argument("--revision", action="append", default=[])
    args = parser.parse_args()
    if len(args.instance_id) > 1 or len(args.revision) > 1:
        parser.exit(2, "Duplicate deployment control option\n")
    instance_id = args.instance_id[0] if args.instance_id else None
    revision = args.revision[0] if args.revision else None
    if args.action in _USAGE_MUTATIONS:
        if not _REVISION.fullmatch(revision or ""):
            parser.exit(2, "--revision must be 64 lowercase hexadecimal characters\n")
    elif revision is not None:
        parser.exit(
            2, "--revision is only valid for usage-prepare and usage-activate\n"
        )
    if args.action == "protocol":
        from app.services.core.deployment_runtime import PROTOCOL

        print(PROTOCOL)
        return
    if args.action != "status" and not re.fullmatch(r"[0-9a-f]{32}", instance_id or ""):
        parser.exit(2, "--instance-id must be 32 lowercase hexadecimal characters\n")
    try:
        result = _request(args.action, instance_id, revision)
    except Exception:
        # Never relay HTTP bodies, key paths or exception details to the caller.
        raise SystemExit("Deployment control failed") from None
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
