"""Blocking, provider-neutral S3 primitives; no product policy or global client.

Call from worker threads, outside DB transactions. Persist object references,
not signed URLs. A caller must authorize references and own local file paths.
"""

from __future__ import annotations

import base64
from dataclasses import asdict, dataclass, field
import hashlib
import os
from pathlib import Path
import re
import tempfile
from threading import Lock
from typing import TYPE_CHECKING, Any, Callable, Literal
from urllib.parse import urlsplit
from uuid import uuid4

from botocore.exceptions import BotoCoreError, ClientError
from pydantic import SecretStr

if TYPE_CHECKING:
    from app.config import Settings

_CHUNK_BYTES = 1024 * 1024
_MAX_PUT_BYTES = 5 * 1024**3
_MAX_RANGE_BYTES = 8 * 1024**2


def is_backblaze_endpoint(endpoint_url: str) -> bool:
    """Recognize B2's S3 host; config/receipt binding still validates the URL."""
    try:
        hostname = urlsplit(endpoint_url).hostname or ""
    except (TypeError, ValueError):
        return False
    return re.fullmatch(r"s3\.[a-z0-9-]+\.backblazeb2\.com", hostname) is not None


class S3StorageError(RuntimeError):
    """Stable, log-safe failure. Provider details never cross this interface."""

    def __init__(self, code: str, *, retryable: bool = False):
        self.code = code
        self.retryable = retryable
        super().__init__(code)


def _provider_error(exc: BotoCoreError | ClientError) -> S3StorageError:
    if isinstance(exc, ClientError):
        status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0)
        if status == 404:
            return S3StorageError("storage.not_found")
        if status in {401, 403}:
            return S3StorageError("storage.access_denied")
        if status in {409, 412}:
            return S3StorageError("storage.object_changed")
        return S3StorageError(
            "storage.provider_failed", retryable=status in {408, 429} or status >= 500
        )
    return S3StorageError("storage.unavailable", retryable=True)


def _valid_key(value: str) -> bool:
    return (
        isinstance(value, str)
        and bool(value)
        and len(value.encode("utf-8")) <= 1024
        and not any(
            ord(char) < 32 or ord(char) == 127 or char == "\\" for char in value
        )
        and all(part not in {"", ".", ".."} for part in value.split("/"))
    )


@dataclass(frozen=True)
class S3StorageConfig:
    bucket: str = field(repr=False)
    access_key_id: SecretStr = field(repr=False)
    secret_access_key: SecretStr = field(repr=False)
    endpoint_url: str = field(default="", repr=False)
    region: str = ""

    def __post_init__(self) -> None:
        endpoint = self.endpoint_url.strip().rstrip("/")
        if endpoint and "://" not in endpoint:
            endpoint = "https://" + endpoint
        try:
            parsed = urlsplit(endpoint)
            # Accessing port also rejects malformed numeric ports.
            _ = parsed.port
            if endpoint and (
                parsed.scheme != "https"
                or not parsed.hostname
                or parsed.username
                or parsed.password
                or parsed.path
                or parsed.query
                or parsed.fragment
                or any(char.isspace() for char in endpoint)
            ):
                raise ValueError
            if not re.fullmatch(
                r"[A-Za-z0-9][A-Za-z0-9.-]{1,61}[A-Za-z0-9]", self.bucket
            ):
                raise ValueError
            if (
                not self.access_key_id.get_secret_value().strip()
                or not self.secret_access_key.get_secret_value().strip()
            ):
                raise ValueError
            region = self.region.strip()
            if (
                not region
                and parsed.hostname
                and parsed.hostname.startswith("s3.")
                and parsed.hostname.endswith(".backblazeb2.com")
            ):
                region = parsed.hostname.split(".")[1]
            region = region or "us-east-1"
            if not re.fullmatch(r"[a-z0-9-]+", region):
                raise ValueError
        except (ValueError, AttributeError):
            raise S3StorageError("storage.invalid_configuration") from None
        object.__setattr__(self, "endpoint_url", endpoint)
        object.__setattr__(self, "region", region)

    @classmethod
    def from_settings(cls, settings: Settings) -> S3StorageConfig:
        return cls(
            bucket=settings.AWS_BUCKET_NAME.strip(),
            access_key_id=settings.AWS_ACCESS_KEY_ID,
            secret_access_key=settings.AWS_SECRET_ACCESS_KEY,
            endpoint_url=settings.AWS_ENDPOINT_URL,
            region=settings.AWS_REGION,
        )


@dataclass(frozen=True, repr=False)
class S3ObjectReference:
    """Internal durable receipt, never an authorization grant or public DTO."""

    endpoint_url: str
    bucket: str
    key: str
    version_id: str | None
    etag: str
    size_bytes: int
    sha256: str
    content_type: str

    def __repr__(self) -> str:
        return "S3ObjectReference(<redacted>)"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, value: dict[str, Any]) -> S3ObjectReference:
        try:
            reference = cls(**value)
            reference._validate()
            return reference
        except (TypeError, ValueError, AttributeError):
            raise S3StorageError("storage.invalid_reference") from None

    def _validate(self) -> None:
        if (
            not isinstance(self.size_bytes, int)
            or isinstance(self.size_bytes, bool)
            or not 0 <= self.size_bytes <= _MAX_PUT_BYTES
            or not isinstance(self.key, str)
            or not _valid_key(self.key)
            or not self.key.startswith("lumoralingo/")
            or not isinstance(self.sha256, str)
            or not re.fullmatch(r"[0-9a-f]{64}", self.sha256)
            or not isinstance(self.etag, str)
            or not self.etag
            or not isinstance(self.bucket, str)
            or not self.bucket
            or not isinstance(self.endpoint_url, str)
            or not isinstance(self.content_type, str)
            or not self.content_type
            or (
                self.version_id is not None
                and (not isinstance(self.version_id, str) or not self.version_id)
            )
        ):
            raise S3StorageError("storage.invalid_reference")


@dataclass(frozen=True, repr=False)
class S3SignedRead:
    """Internal short-lived request, including headers bound by its signature.

    Never return this to product clients, persist it, or use it as authorization.
    The authority admits a domain resource before signing; its gateway must send
    these exact headers without forwarding application credentials to storage.
    """

    url: SecretStr
    method: Literal["GET", "HEAD"]
    headers: tuple[tuple[str, str], ...]

    def __repr__(self) -> str:
        return "S3SignedRead(<redacted>)"


def _cleanup_read(body: Any, temporary: Path | None = None) -> None:
    failed = False
    if body is not None:
        try:
            body.close()
        except (OSError, BotoCoreError):
            failed = True
    if temporary is not None:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            failed = True
    if failed:
        raise S3StorageError("storage.local_io_failed") from None


class S3ObjectStream:
    """One closeable, bounded-memory read of an exact receipt/range.

    This is blocking, single-consumer IO. Closing waits for an outstanding read;
    async owners must drain the worker before releasing the stream. Length is
    checked at EOF; a range is not a whole-object checksum verification.
    """

    def __init__(self, body: Any, length: int, on_close: Callable[[], None]):
        self.length = length
        self._remaining = length
        self._body = body
        self._on_close = on_close
        self._lock = Lock()
        self._closed = False

    def __enter__(self) -> S3ObjectStream:
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def read(self, size: int = _CHUNK_BYTES) -> bytes:
        if type(size) is not int or not 1 <= size <= _MAX_RANGE_BYTES:
            raise S3StorageError("storage.invalid_request")
        with self._lock:
            if self._closed:
                raise S3StorageError("storage.closed")
            try:
                chunk = self._body.read(min(size, self._remaining + 1))
                if (
                    not isinstance(chunk, bytes)
                    or len(chunk) > size
                    or len(chunk) > self._remaining
                    or (not chunk and self._remaining)
                ):
                    raise S3StorageError("storage.integrity_failed")
                self._remaining -= len(chunk)
                return chunk
            except (BotoCoreError, ClientError) as exc:
                raise _provider_error(exc) from None
            except (OSError, ValueError):
                raise S3StorageError("storage.unavailable", retryable=True) from None

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            try:
                _cleanup_read(self._body)
            finally:
                self._on_close()


class S3ObjectStore:
    """A small immutable-object interface over S3-compatible providers."""

    def __init__(self, config: S3StorageConfig, *, client: Any = None):
        self.config = config
        self._lifecycle_lock = Lock()
        self._active_streams = 0
        self._closed = False
        if client is None:
            import boto3
            from botocore.config import Config

        try:
            self._client = (
                client
                if client is not None
                else boto3.client(
                    "s3",
                    endpoint_url=config.endpoint_url or None,
                    region_name=config.region,
                    aws_access_key_id=config.access_key_id.get_secret_value(),
                    aws_secret_access_key=config.secret_access_key.get_secret_value(),
                    config=Config(
                        signature_version="s3v4",
                        ignore_configured_endpoint_urls=True,
                        # Tencent COS requires virtual-hosted bucket addressing.
                        # The SDK keeps path fallback for non-DNS bucket names.
                        s3={"addressing_style": "virtual"},
                        connect_timeout=15,
                        read_timeout=60,
                        # Do not silently repeat a possibly committed PUT.
                        retries={"total_max_attempts": 1, "mode": "standard"},
                        request_checksum_calculation="when_required",
                        response_checksum_validation="when_required",
                    ),
                )
            )
        except (BotoCoreError, ValueError):
            raise S3StorageError("storage.invalid_configuration") from None

    def __enter__(self) -> S3ObjectStore:
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def close(self) -> None:
        with self._lifecycle_lock:
            if self._closed:
                return
            if self._active_streams:
                raise S3StorageError("storage.busy", retryable=True)
            self._closed = True
            try:
                self._client.close()
            except (OSError, BotoCoreError):
                raise S3StorageError("storage.unavailable", retryable=True) from None

    def _release_stream(self) -> None:
        with self._lifecycle_lock:
            self._active_streams -= 1

    @staticmethod
    def new_key(namespace: str) -> str:
        """Allocate before PUT so a future publication journal can record intent."""
        if not _valid_key(namespace):
            raise S3StorageError("storage.invalid_request")
        key = f"lumoralingo/{namespace}/{uuid4().hex}"
        if not _valid_key(key):
            raise S3StorageError("storage.invalid_request")
        return key

    def _location(self, reference: S3ObjectReference) -> dict[str, str]:
        reference._validate()
        if (
            reference.bucket != self.config.bucket
            or reference.endpoint_url != self.config.endpoint_url
        ):
            raise S3StorageError("storage.location_mismatch")
        result = {"Bucket": reference.bucket, "Key": reference.key}
        if reference.version_id is not None:
            result["VersionId"] = reference.version_id
        return result

    def validate_location(self, reference: S3ObjectReference) -> None:
        """Validate a recorded destination without making a provider request."""
        self._location(reference)

    def inspect_upload(self, intent: S3ObjectReference) -> S3ObjectReference:
        """Recover an ambiguous PUT at its preallocated, never-reused key.

        This discovers only that exact key, not a prefix/bucket. The lifecycle
        owner compares and verifies bytes before accepting the recovered receipt.
        It must never retry PUT merely because the original response was lost.
        """
        location = self._location(intent)
        try:
            response = self._client.head_object(**location)
            receipt = S3ObjectReference(
                endpoint_url=intent.endpoint_url,
                bucket=intent.bucket,
                key=intent.key,
                version_id=response.get("VersionId"),
                etag=response["ETag"],
                size_bytes=response["ContentLength"],
                sha256=response.get("Metadata", {}).get("sha256", ""),
                content_type=response.get("ContentType", intent.content_type),
            )
            receipt._validate()
            return receipt
        except (BotoCoreError, ClientError) as exc:
            raise _provider_error(exc) from None
        except (KeyError, TypeError, AttributeError):
            raise S3StorageError("storage.invalid_response") from None

    def upload_file(
        self,
        path: Path,
        *,
        key: str,
        content_type: str = "application/octet-stream",
    ) -> S3ObjectReference:
        if (
            not _valid_key(key)
            or not key.startswith("lumoralingo/")
            or not content_type
            or any(ord(char) < 32 or ord(char) == 127 for char in content_type)
        ):
            raise S3StorageError("storage.invalid_request")
        try:
            with path.open("rb") as source:
                size = os.fstat(source.fileno()).st_size
                if not 0 <= size <= _MAX_PUT_BYTES:
                    raise S3StorageError("storage.object_too_large")
                sha = hashlib.sha256()
                md5 = hashlib.md5(usedforsecurity=False)
                total = 0
                while chunk := source.read(_CHUNK_BYTES):
                    total += len(chunk)
                    if total > _MAX_PUT_BYTES:
                        raise S3StorageError("storage.object_too_large")
                    sha.update(chunk)
                    md5.update(chunk)
                if total != size:
                    raise S3StorageError("storage.source_changed")
                source.seek(0)
                response = self._client.put_object(
                    Bucket=self.config.bucket,
                    Key=key,
                    Body=source,
                    ContentLength=size,
                    ContentType=content_type,
                    ContentMD5=base64.b64encode(md5.digest()).decode("ascii"),
                    Metadata={"sha256": sha.hexdigest()},
                )
            reference = S3ObjectReference(
                endpoint_url=self.config.endpoint_url,
                bucket=self.config.bucket,
                key=key,
                version_id=response.get("VersionId"),
                etag=response["ETag"],
                size_bytes=size,
                sha256=sha.hexdigest(),
                content_type=content_type,
            )
            reference._validate()
            return reference
        except (BotoCoreError, ClientError) as exc:
            raise _provider_error(exc) from None
        except OSError:
            raise S3StorageError("storage.local_io_failed") from None
        except (KeyError, TypeError):
            raise S3StorageError("storage.invalid_response") from None

    def verify(self, reference: S3ObjectReference) -> None:
        """Check receipt metadata; download_file additionally verifies actual bytes."""
        location = self._location(reference)
        try:
            response = self._client.head_object(**location, IfMatch=reference.etag)
            if (
                response.get("ContentLength") != reference.size_bytes
                or response.get("Metadata", {}).get("sha256") != reference.sha256
            ):
                raise S3StorageError("storage.integrity_failed")
        except (BotoCoreError, ClientError) as exc:
            raise _provider_error(exc) from None

    def download_file(self, reference: S3ObjectReference, destination: Path) -> None:
        location = self._location(reference)
        temporary: Path | None = None
        body = None
        try:
            response = self._client.get_object(**location, IfMatch=reference.etag)
            body = response["Body"]
            if response.get("ContentLength") != reference.size_bytes:
                raise S3StorageError("storage.integrity_failed")
            destination.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(
                dir=destination.parent, prefix=".s3-", delete=False
            ) as target:
                temporary = Path(target.name)
                sha = hashlib.sha256()
                total = 0
                while chunk := body.read(
                    min(_CHUNK_BYTES, reference.size_bytes - total + 1)
                ):
                    total += len(chunk)
                    if total > reference.size_bytes:
                        raise S3StorageError("storage.integrity_failed")
                    sha.update(chunk)
                    target.write(chunk)
                if total != reference.size_bytes or sha.hexdigest() != reference.sha256:
                    raise S3StorageError("storage.integrity_failed")
                target.flush()
                os.fsync(target.fileno())
            os.replace(temporary, destination)
        except (BotoCoreError, ClientError) as exc:
            raise _provider_error(exc) from None
        except OSError:
            raise S3StorageError("storage.local_io_failed") from None
        except (KeyError, TypeError):
            raise S3StorageError("storage.invalid_response") from None
        finally:
            _cleanup_read(body, temporary)

    def open_read(
        self,
        reference: S3ObjectReference,
        *,
        start: int | None = None,
        end: int | None = None,
    ) -> S3ObjectStream:
        """Open one GET, with bounded reads but no limit on the total stream size.

        The caller owns close, including disconnects. Whole reads use neither a
        temporary file nor a full in-memory body. Explicit bounds are inclusive.
        """
        location = self._location(reference)
        ranged = start is not None or end is not None
        if ranged and (
            type(start) is not int
            or type(end) is not int
            or not 0 <= start <= end < reference.size_bytes
        ):
            raise S3StorageError("storage.invalid_range")
        length = end - start + 1 if ranged else reference.size_bytes
        params = {**location, "IfMatch": reference.etag}
        if ranged:
            params["Range"] = f"bytes={start}-{end}"
        with self._lifecycle_lock:
            if self._closed:
                raise S3StorageError("storage.closed")
            self._active_streams += 1
        body = None
        transferred = False
        try:
            response = self._client.get_object(**params)
            body = response["Body"]
            if (
                response.get("ResponseMetadata", {}).get("HTTPStatusCode")
                != (206 if ranged else 200)
                or response.get("ContentLength") != length
                or (
                    ranged
                    and response.get("ContentRange")
                    != f"bytes {start}-{end}/{reference.size_bytes}"
                )
                or response.get("ContentEncoding") not in {None, "identity"}
                or response.get("ETag", reference.etag) != reference.etag
                or (
                    reference.version_id is not None
                    and response.get("VersionId", reference.version_id)
                    != reference.version_id
                )
            ):
                raise S3StorageError("storage.integrity_failed")
            stream = S3ObjectStream(body, length, self._release_stream)
            transferred = True
            return stream
        except (BotoCoreError, ClientError) as exc:
            raise _provider_error(exc) from None
        except OSError:
            raise S3StorageError("storage.unavailable", retryable=True) from None
        except (KeyError, TypeError, AttributeError):
            raise S3StorageError("storage.invalid_response") from None
        finally:
            if not transferred:
                try:
                    _cleanup_read(body)
                finally:
                    self._release_stream()

    def read_range(
        self, reference: S3ObjectReference, *, start: int, end: int
    ) -> bytes:
        if (
            type(start) is not int
            or type(end) is not int
            or not 0 <= start <= end < reference.size_bytes
            or end - start + 1 > _MAX_RANGE_BYTES
        ):
            raise S3StorageError("storage.invalid_range")
        with self.open_read(reference, start=start, end=end) as stream:
            payload = bytearray()
            while chunk := stream.read():
                payload.extend(chunk)
            return bytes(payload)

    def presign_read(
        self,
        reference: S3ObjectReference,
        *,
        expires_seconds: int = 300,
        method: Literal["GET", "HEAD"] = "GET",
    ) -> SecretStr:
        location = self._location(reference)
        if (
            type(expires_seconds) is not int
            or not 1 <= expires_seconds <= 900
            or method not in {"GET", "HEAD"}
        ):
            raise S3StorageError("storage.invalid_request")
        try:
            url = self._client.generate_presigned_url(
                "get_object",
                Params=location,
                ExpiresIn=expires_seconds,
                HttpMethod=method,
            )
            return SecretStr(url)
        except (BotoCoreError, ClientError) as exc:
            raise _provider_error(exc) from None

    def presign_exact_read(
        self,
        reference: S3ObjectReference,
        *,
        start: int | None = None,
        end: int | None = None,
        expires_seconds: int = 300,
        method: Literal["GET", "HEAD"] = "GET",
    ) -> S3SignedRead:
        """Sign an exact receipt/validator and optional inclusive GET range.

        Signing performs no object request and does not verify current access.
        This is the internal delivery seam, not a change to legacy URL-only
        presign_read consumers. Range length is not an in-memory read limit.
        """
        location = self._location(reference)
        if (
            type(expires_seconds) is not int
            or not 1 <= expires_seconds <= 900
            or method not in {"GET", "HEAD"}
        ):
            raise S3StorageError("storage.invalid_request")
        if any(ord(char) < 32 or ord(char) == 127 for char in reference.etag):
            raise S3StorageError("storage.invalid_reference")
        ranged = start is not None or end is not None
        if ranged and (
            method != "GET"
            or type(start) is not int
            or type(end) is not int
            or not 0 <= start <= end < reference.size_bytes
        ):
            raise S3StorageError("storage.invalid_range")
        params = {**location, "IfMatch": reference.etag}
        headers = [("If-Match", reference.etag)]
        if ranged:
            value = f"bytes={start}-{end}"
            params["Range"] = value
            headers.append(("Range", value))
        with self._lifecycle_lock:
            if self._closed:
                raise S3StorageError("storage.closed")
        try:
            url = self._client.generate_presigned_url(
                "get_object" if method == "GET" else "head_object",
                Params=params,
                ExpiresIn=expires_seconds,
                HttpMethod=method,
            )
            return S3SignedRead(SecretStr(url), method, tuple(headers))
        except (BotoCoreError, ClientError) as exc:
            raise _provider_error(exc) from None

    def hide(self, reference: S3ObjectReference) -> None:
        """Hide an immutable B2 name while retaining its exact version for recovery.

        Never apply name-only deletion to an unversioned/unknown provider, where
        the same request could permanently destroy bytes. B2 lifecycle retention
        and permanent-delete permissions remain external operator policy.
        """
        location = self._location(reference)
        if not is_backblaze_endpoint(self.config.endpoint_url):
            raise S3StorageError("storage.invalid_request")
        if reference.version_id in {None, "", "null"}:
            raise S3StorageError("storage.invalid_reference")
        location.pop("VersionId")
        try:
            self._client.delete_object(**location)
        except (BotoCoreError, ClientError) as exc:
            raise _provider_error(exc) from None

    def delete(self, reference: S3ObjectReference) -> None:
        """Delete this immutable key/version only; never recursively clean a prefix."""
        location = self._location(reference)
        try:
            self._client.delete_object(**location)
        except (BotoCoreError, ClientError) as exc:
            raise _provider_error(exc) from None
