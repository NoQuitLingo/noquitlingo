"""Relay a single deployment archive through the operator's private S3 bucket."""

from __future__ import annotations

import base64
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, as_completed, wait
from contextlib import closing, contextmanager
from dataclasses import dataclass, field
import hashlib
import os
from pathlib import Path
import re
import sys
from typing import BinaryIO, Iterator
from urllib.parse import urlsplit
from uuid import uuid4


S3_PART_BYTES = 64 * 1024**2
S3_TRANSFER_WORKERS = 4
_MAX_ARCHIVE_BYTES = 5 * 1024**3


class S3ArchiveError(RuntimeError):
    """A log-safe configuration or transfer failure."""


@dataclass(frozen=True)
class S3ArchiveDownload:
    url: str = field(repr=False)
    sha256: str
    size: int


def _configured_client(env_file: Path):
    try:
        import boto3
        from botocore.config import Config
        from dotenv import dotenv_values
    except ImportError:
        raise S3ArchiveError(
            "Run the --s3 deployment with the project uv environment."
        ) from None

    try:
        with env_file.open(encoding="utf-8-sig") as source:
            values = dotenv_values(stream=source, interpolate=False)
    except (OSError, UnicodeError):
        raise S3ArchiveError(
            "Unable to load the local S3 configuration .env.apk.s3."
        ) from None

    access_key = values.get("AWS_ACCESS_KEY_ID") or ""
    secret_key = values.get("AWS_SECRET_ACCESS_KEY") or ""
    bucket = (values.get("AWS_BUCKET_NAME") or "").strip()
    endpoint = (values.get("AWS_ENDPOINT_URL") or "").strip()
    region = (values.get("AWS_REGION") or "").strip()
    if not all((access_key.strip(), secret_key.strip(), bucket, endpoint)):
        raise S3ArchiveError(
            "The local S3 configuration is missing credentials, bucket or endpoint."
        )

    if "://" not in endpoint:
        endpoint = "https://" + endpoint
    try:
        parsed = urlsplit(endpoint)
        host, port = parsed.hostname, parsed.port
        if (
            parsed.scheme != "https"
            or not host
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path not in {"", "/"}
            or parsed.query
            or parsed.fragment
            or any(ord(char) <= 32 for char in endpoint)
        ):
            raise ValueError
    except ValueError:
        raise S3ArchiveError("The S3 endpoint must be an HTTPS origin.") from None

    # The APK configuration accepts a bucket access domain as well as a service
    # endpoint. The SDK adds the bucket when using virtual-hosted addressing.
    service_host = host.removeprefix(f"{bucket.lower()}.")
    if service_host != host:
        endpoint = f"https://{service_host}" + (f":{port}" if port else "")
    if not region:
        match = re.fullmatch(
            r"(?:cos\.([a-z0-9-]+)\.myqcloud\.com|s3\.([a-z0-9-]+)\.backblazeb2\.com)",
            service_host,
        )
        region = (match.group(1) or match.group(2)) if match else "us-east-1"

    try:
        client = boto3.client(
            "s3",
            endpoint_url=endpoint.rstrip("/"),
            region_name=region,
            aws_access_key_id=access_key,
            aws_secret_access_key=secret_key,
            aws_session_token=values.get("AWS_SESSION_TOKEN") or None,
            config=Config(
                signature_version="s3v4",
                s3={"addressing_style": "virtual"},
                ignore_configured_endpoint_urls=True,
                connect_timeout=15,
                read_timeout=120,
                # A retry after a lost PUT response could create another version.
                retries={"mode": "standard", "total_max_attempts": 1},
                request_checksum_calculation="when_required",
                response_checksum_validation="when_required",
            ),
        )
    except Exception:
        raise S3ArchiveError("Unable to initialize the local S3 client.") from None
    return client, bucket


def _archive_checksums(source: BinaryIO) -> tuple[int, str, str]:
    size = os.fstat(source.fileno()).st_size
    if not 0 < size <= _MAX_ARCHIVE_BYTES:
        raise S3ArchiveError("The S3 image archive must be nonempty and at most 5 GiB.")
    sha256 = hashlib.sha256()
    md5 = hashlib.md5(usedforsecurity=False)
    while chunk := source.read(1024 * 1024):
        if source.tell() > size:
            raise S3ArchiveError("The image archive changed during hashing.")
        sha256.update(chunk)
        md5.update(chunk)
    if source.tell() != size:
        raise S3ArchiveError("The image archive changed during hashing.")
    source.seek(0)
    return size, sha256.hexdigest(), base64.b64encode(md5.digest()).decode("ascii")


def _http_status(exc: Exception) -> str:
    status = (
        getattr(exc, "response", {}).get("ResponseMetadata", {}).get("HTTPStatusCode")
    )
    return f" (HTTP {status})" if type(status) is int else ""


def _delete_archive(
    client, location: dict[str, str], sha256: str, uploaded: bool
) -> None:
    from botocore.exceptions import ClientError

    if not uploaded:
        # A lost PUT response may still have created the object. Inspect only
        # this invocation's key and recover the exact version before deleting.
        try:
            response = client.head_object(**location)
        except ClientError as exc:
            if exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode") == 404:
                return
            raise
        if response.get("Metadata", {}).get("sha256") != sha256:
            raise S3ArchiveError(
                "The temporary S3 archive's identity could not be verified."
            )
        if version := response.get("VersionId"):
            location = {**location, "VersionId": version}
    client.delete_object(**location)


def _upload_part(client, location, upload_id: str, number: int, body: bytes):
    response = client.upload_part(
        **location,
        UploadId=upload_id,
        PartNumber=number,
        Body=body,
        ContentLength=len(body),
        ContentMD5=base64.b64encode(
            hashlib.md5(body, usedforsecurity=False).digest()
        ).decode("ascii"),
    )
    return {"PartNumber": number, "ETag": response["ETag"]}


def _upload_multipart_archive(client, location, source: BinaryIO, size: int, options):
    response = client.create_multipart_upload(**location, **options)
    upload_id = response["UploadId"]
    completed = False
    try:
        parts = []
        with ThreadPoolExecutor(max_workers=S3_TRANSFER_WORKERS) as executor:
            pending = set()
            number = 1
            try:
                while source.tell() < size:
                    if len(pending) == S3_TRANSFER_WORKERS:
                        done, pending = wait(pending, return_when=FIRST_COMPLETED)
                        parts.extend(future.result() for future in done)
                    length = min(S3_PART_BYTES, size - source.tell())
                    body = source.read(length)
                    if len(body) != length:
                        raise S3ArchiveError("The image archive changed during upload.")
                    pending.add(
                        executor.submit(
                            _upload_part, client, location, upload_id, number, body
                        )
                    )
                    number += 1
                if source.read(1):
                    raise S3ArchiveError("The image archive changed during upload.")
                parts.extend(future.result() for future in as_completed(pending))
            finally:
                for future in pending:
                    future.cancel()
        response = client.complete_multipart_upload(
            **location,
            UploadId=upload_id,
            MultipartUpload={
                "Parts": sorted(parts, key=lambda part: part["PartNumber"])
            },
        )
        completed = True
        return response
    finally:
        if not completed:
            try:
                # Wait for upload workers to stop before aborting their parts.
                client.abort_multipart_upload(**location, UploadId=upload_id)
            except Exception as exc:
                if _http_status(exc) != " (HTTP 404)":
                    print(
                        f"WARNING: S3 multipart cleanup failed for {location['Key']}{_http_status(exc)}. Abort its incomplete multipart upload in the configured bucket.",
                        file=sys.stderr,
                    )


@contextmanager
def temporary_s3_archive(archive: Path, env_file: Path) -> Iterator[S3ArchiveDownload]:
    """Upload one private object and remove it when the deployment leaves the context."""
    client, bucket = _configured_client(env_file)
    with closing(client), archive.open("rb") as source:
        size, sha256, md5 = _archive_checksums(source)
        key = f"deploy-transfers/{uuid4().hex}"
        location = {"Bucket": bucket, "Key": key}
        uploaded = False
        completed = False
        print(f"  Uploading image archive to S3 as {key}.", flush=True)
        try:
            try:
                options = {
                    "ContentType": "application/octet-stream",
                    "CacheControl": "private, no-store",
                    "ACL": "private",
                    "Metadata": {"sha256": sha256},
                }
                if size > S3_PART_BYTES:
                    print(
                        "  Using 64 MiB upload parts with up to 4 workers.", flush=True
                    )
                    response = _upload_multipart_archive(
                        client, location, source, size, options
                    )
                else:
                    response = client.put_object(
                        **location,
                        **options,
                        Body=source,
                        ContentLength=size,
                        ContentMD5=md5,
                    )
                uploaded = True
                if version := response.get("VersionId"):
                    location["VersionId"] = version
            except Exception as exc:
                raise S3ArchiveError(
                    f"S3 image archive upload failed{_http_status(exc)}."
                ) from None
            try:
                url = client.generate_presigned_url(
                    "get_object", Params=location, ExpiresIn=1800
                )
            except Exception as exc:
                raise S3ArchiveError(
                    f"Unable to sign the S3 image archive{_http_status(exc)}."
                ) from None
            yield S3ArchiveDownload(url, sha256, size)
            completed = True
        finally:
            try:
                _delete_archive(client, location, sha256, uploaded)
            except Exception as exc:
                message = f"S3 cleanup failed for {key}{_http_status(exc)}. Remove this temporary object from the configured bucket."
                if completed:
                    raise S3ArchiveError(f"Deployment completed. {message}") from None
                print(f"WARNING: {message}", file=sys.stderr)
            else:
                if uploaded:
                    print("  Removed the temporary S3 image archive.")
