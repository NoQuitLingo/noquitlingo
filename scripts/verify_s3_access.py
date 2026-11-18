# /// script
# requires-python = ">=3.13"
# dependencies = ["boto3>=1.42,<2", "python-dotenv>=1.2,<2"]
# ///
"""Verify configured S3 access without displaying credentials or provider messages.

Run with ``uv run scripts/verify_s3_access.py --write-probe`` for the complete
check. Without --write-probe, only bucket access and a unique empty prefix are
checked. Use --env-file to select configuration (default .env); its contents
are never printed or changed. Existing process variables take precedence.
Only synthetic objects in this script's unique namespace may be removed.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
from typing import Any
from urllib.parse import urlsplit
from uuid import uuid4

_NAMESPACE = "_lumoralingo_access_probe"
_PAYLOAD = b"LumoraLingo private S3 capability check\n"
_REQUIRED = (
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_BUCKET_NAME",
    "AWS_ENDPOINT_URL",
)
_SAFE_CODES = {
    "AccessDenied",
    "InvalidAccessKeyId",
    "SignatureDoesNotMatch",
    "NoSuchBucket",
    "NoSuchKey",
    "InvalidRequest",
    "AuthorizationHeaderMalformed",
    "RequestTimeTooSkewed",
    "InvalidToken",
    "ExpiredToken",
    "InvalidArgument",
    "403",
    "404",
}


def _safe_error(exc: Exception) -> dict[str, Any]:
    response = getattr(exc, "response", {})
    code = response.get("Error", {}).get("Code")
    status = response.get("ResponseMetadata", {}).get("HTTPStatusCode")
    return {
        "code": code if code in _SAFE_CODES else "request_failed",
        "http_status": status if isinstance(status, int) else None,
    }


def _read_body(response: dict, limit: int) -> bytes:
    body = response["Body"]
    try:
        return body.read(limit)
    finally:
        body.close()


def _require(condition: bool) -> None:
    if not condition:
        raise ValueError("probe verification failed")


def run_probe(client, anonymous_client, *, bucket: str, write_probe: bool) -> dict:
    """Transport seam for deterministic tests and explicit live verification."""
    probe_id = uuid4().hex
    key = f"{_NAMESPACE}/{probe_id}.txt"
    checks: dict[str, Any] = {}
    result = {"signature_version": "s3v4", "write_probe": write_probe, "checks": checks}
    for name, operation in (
        ("head_bucket", lambda: client.head_bucket(Bucket=bucket)),
        (
            "list_probe_prefix",
            lambda: client.list_objects_v2(Bucket=bucket, Prefix=key, MaxKeys=1),
        ),
    ):
        try:
            operation()
            checks[name] = "passed"
        except Exception as exc:
            checks[name] = _safe_error(exc)
    if not write_probe:
        result["success"] = all(value == "passed" for value in checks.values())
        return result

    version_id = None
    put_succeeded = False
    phase = "put_object"
    try:
        response = client.put_object(
            Bucket=bucket, Key=key, Body=_PAYLOAD, ContentType="text/plain"
        )
        put_succeeded = True
        version_id = response.get("VersionId")
        checks[phase] = "passed"
        phase = "head_object"
        _require(
            client.head_object(Bucket=bucket, Key=key)["ContentLength"] == len(_PAYLOAD)
        )
        checks[phase] = "passed"
        phase = "get_object"
        _require(
            _read_body(client.get_object(Bucket=bucket, Key=key), len(_PAYLOAD) + 1)
            == _PAYLOAD
        )
        checks[phase] = "passed"
        phase = "range_get"
        response = client.get_object(Bucket=bucket, Key=key, Range="bytes=0-9")
        body = _read_body(response, 11)
        _require(
            response["ResponseMetadata"]["HTTPStatusCode"] == 206
            and body == _PAYLOAD[:10]
        )
        checks[phase] = "passed"
        phase = "anonymous_read_denied"
        try:
            response = anonymous_client.get_object(Bucket=bucket, Key=key)
        except Exception as exc:
            if _safe_error(exc)["http_status"] not in {401, 403, 404}:
                raise
        else:
            response["Body"].close()
            raise ValueError("anonymous access was allowed")
        checks[phase] = "passed"
        phase = "bucket_acl_private"
        acl = client.get_bucket_acl(Bucket=bucket)
        public = any(
            grant.get("Grantee", {})
            .get("URI", "")
            .endswith(("/AllUsers", "/AuthenticatedUsers"))
            for grant in acl.get("Grants", [])
        )
        _require(not public)
        checks[phase] = "passed"
    except Exception as exc:
        checks[phase] = _safe_error(exc)
    finally:
        try:
            if version_id:
                client.delete_object(Bucket=bucket, Key=key, VersionId=version_id)
                # An SDK retry after a lost response may have created an earlier
                # version at this same unique key. Remove those versions too.
                versions = client.list_object_versions(
                    Bucket=bucket, Prefix=key, MaxKeys=100
                )
                _require(not versions.get("IsTruncated"))
                for item in versions.get("Versions", []) + versions.get(
                    "DeleteMarkers", []
                ):
                    if item["Key"] == key and item["VersionId"] != version_id:
                        client.delete_object(
                            Bucket=bucket, Key=key, VersionId=item["VersionId"]
                        )
            elif put_succeeded:
                # Successful unversioned AWS writes have no VersionId.
                client.delete_object(Bucket=bucket, Key=key)
            else:
                # A lost PUT response is ambiguous: inspect only this probe key.
                versions = client.list_object_versions(
                    Bucket=bucket, Prefix=key, MaxKeys=100
                )
                _require(not versions.get("IsTruncated"))
                for item in versions.get("Versions", []) + versions.get(
                    "DeleteMarkers", []
                ):
                    if item["Key"] == key:
                        client.delete_object(
                            Bucket=bucket, Key=key, VersionId=item["VersionId"]
                        )
            checks["delete_probe_version"] = "passed"
            try:
                client.head_object(Bucket=bucket, Key=key)
            except Exception as exc:
                if _safe_error(exc)["http_status"] != 404:
                    raise
            else:
                raise ValueError("probe still present")
            checks["deletion_verified"] = "passed"
        except Exception as exc:
            checks["cleanup"] = _safe_error(exc)
            # This is a script-generated ID, not a key, credential or user filename.
            result["cleanup_probe_id"] = probe_id
    result["success"] = all(value == "passed" for value in checks.values())
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write-probe", action="store_true")
    parser.add_argument("--env-file", default=".env", help="Configuration file to load")
    args = parser.parse_args(argv)
    # Never let SDK debug logs reveal signed requests or dotenv values.
    logging.disable(logging.CRITICAL)
    from dotenv import load_dotenv

    load_dotenv(args.env_file, override=False)
    missing = [name for name in _REQUIRED if not os.environ.get(name, "").strip()]
    if missing:
        print(json.dumps({"success": False, "missing_variable_names": missing}))
        return 2
    endpoint = os.environ["AWS_ENDPOINT_URL"].strip()
    if "://" not in endpoint:
        endpoint = "https://" + endpoint
    try:
        parsed = urlsplit(endpoint)
        if (
            parsed.scheme != "https"
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
            or parsed.path not in {"", "/"}
        ):
            raise ValueError
        region = os.environ.get("AWS_REGION", "").strip()
        if (
            not region
            and parsed.hostname.endswith(".backblazeb2.com")
            and parsed.hostname.startswith("s3.")
        ):
            region = parsed.hostname.split(".")[1]
        region = region or "us-east-1"
    except ValueError:
        print(json.dumps({"success": False, "code": "invalid_endpoint"}))
        return 2

    import boto3
    from botocore import UNSIGNED
    from botocore.config import Config

    clients = []
    try:
        for anonymous in (False, True):
            clients.append(
                boto3.client(
                    "s3",
                    endpoint_url=endpoint.rstrip("/"),
                    region_name=region,
                    aws_access_key_id=""
                    if anonymous
                    else os.environ["AWS_ACCESS_KEY_ID"],
                    aws_secret_access_key=""
                    if anonymous
                    else os.environ["AWS_SECRET_ACCESS_KEY"],
                    config=Config(
                        signature_version=UNSIGNED if anonymous else "s3v4",
                        ignore_configured_endpoint_urls=True,
                        s3={"addressing_style": "virtual"},
                        connect_timeout=15,
                        read_timeout=30,
                        retries={"max_attempts": 1, "mode": "standard"},
                        request_checksum_calculation="when_required",
                        response_checksum_validation="when_required",
                    ),
                )
            )
        result = run_probe(
            *clients,
            bucket=os.environ["AWS_BUCKET_NAME"].strip(),
            write_probe=args.write_probe,
        )
    except Exception as exc:
        result = {"success": False, "error": _safe_error(exc)}
    finally:
        for client in clients:
            client.close()
    print(json.dumps(result, indent=2))
    return 0 if result["success"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
