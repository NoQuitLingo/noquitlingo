"""Opt-in synthetic test of the actual storage interface, not a product journey."""

import logging
import os
from urllib.parse import urlsplit, urlunsplit

import httpx
import pytest

from app.config import settings
from app.services.core.s3_storage import S3ObjectStore, S3StorageConfig, S3StorageError

pytestmark = pytest.mark.external


def test_s3_foundation_live_roundtrip(tmp_path, caplog):
    if os.environ.get("NOQUITLINGO_TEST_S3") != "1":
        pytest.skip("Set NOQUITLINGO_TEST_S3=1 to permit a synthetic live object")
    for logger in ("boto3", "botocore", "httpx", "httpcore", "urllib3"):
        caplog.set_level(logging.CRITICAL, logger=logger)
    payload = b"NoQuitLingo S3 foundation synthetic fixture\n"
    source = tmp_path / "source.txt"
    source.write_bytes(payload)
    receipt = None
    with S3ObjectStore(S3StorageConfig.from_settings(settings)) as store:
        key = store.new_key("foundation-probes")
        try:
            receipt = store.upload_file(source, key=key, content_type="text/plain")
            store.verify(receipt)
            destination = tmp_path / "restored.txt"
            store.download_file(receipt, destination)
            assert destination.read_bytes() == payload
            assert store.read_range(receipt, start=0, end=9) == payload[:10]
            with httpx.Client(timeout=30, follow_redirects=False) as client:
                get_url = store.presign_read(
                    receipt, expires_seconds=60
                ).get_secret_value()
                try:
                    response = client.get(get_url, headers={"Range": "bytes=0-9"})
                    assert response.status_code == 206
                    assert response.content == payload[:10]
                    head_url = store.presign_read(
                        receipt, method="HEAD", expires_seconds=60
                    ).get_secret_value()
                    response = client.head(head_url)
                    assert response.status_code == 200
                    assert int(response.headers["Content-Length"]) == len(payload)
                    # Internal delivery requests sign the exact validator and,
                    # for a member read, its Range. URL-only callers above stay
                    # compatible; neither form is a product authorization grant.
                    for method in ("GET", "HEAD"):
                        signed = store.presign_exact_read(
                            receipt, method=method, expires_seconds=60
                        )
                        response = client.request(
                            signed.method,
                            signed.url.get_secret_value(),
                            headers=dict(signed.headers),
                        )
                        assert response.status_code == 200
                        assert int(response.headers["Content-Length"]) == len(payload)
                        assert response.content == (payload if method == "GET" else b"")
                    signed = store.presign_exact_read(
                        receipt, start=0, end=9, expires_seconds=60
                    )
                    response = client.get(
                        signed.url.get_secret_value(), headers=dict(signed.headers)
                    )
                    assert response.status_code == 206
                    assert response.content == payload[:10]
                    assert (
                        response.headers["Content-Range"] == f"bytes 0-9/{len(payload)}"
                    )
                    for altered in (
                        {"If-Match": receipt.etag},  # Omitted signed Range.
                        {**dict(signed.headers), "Range": "bytes=10-19"},
                        {**dict(signed.headers), "If-Match": '"not-the-receipt"'},
                    ):
                        rejected = client.get(
                            signed.url.get_secret_value(), headers=altered
                        )
                        assert rejected.status_code in {400, 401, 403, 412}
                    split = urlsplit(get_url)
                    anonymous = urlunsplit(
                        (split.scheme, split.netloc, split.path, "", "")
                    )
                    response = client.get(anonymous)
                    assert response.status_code in {401, 403, 404}
                except httpx.HTTPError:
                    raise AssertionError("Signed request transport failed") from None
        finally:
            if receipt is not None:
                store.delete(receipt)
            else:
                # An ambiguous PUT may have committed before its response was lost.
                # Cleanup only the preallocated synthetic key, never product data.
                try:
                    versions = store._client.list_object_versions(
                        Bucket=store.config.bucket, Prefix=key, MaxKeys=100
                    )
                    assert not versions.get("IsTruncated")
                    for item in versions.get("Versions", []) + versions.get(
                        "DeleteMarkers", []
                    ):
                        if item["Key"] == key:
                            store._client.delete_object(
                                Bucket=store.config.bucket,
                                Key=key,
                                VersionId=item["VersionId"],
                            )
                except Exception:
                    raise AssertionError(
                        f"Probe cleanup failed; probe ID: {key.rsplit('/', 1)[-1]}"
                    ) from None
        with pytest.raises(S3StorageError) as missing:
            store.verify(receipt)
        assert missing.value.code == "storage.not_found"
