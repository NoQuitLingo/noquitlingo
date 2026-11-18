from dataclasses import replace
from datetime import datetime, timezone
import hashlib
from io import BytesIO
from pathlib import Path
import traceback
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit

import pytest
from botocore.exceptions import EndpointConnectionError
from botocore.response import StreamingBody
from botocore.stub import ANY, Stubber
from pydantic import SecretStr

from app.services.core.s3_storage import (
    S3ObjectReference,
    S3ObjectStore,
    S3StorageConfig,
    S3StorageError,
)

PAYLOAD = b"private fixture bytes"


def config(**overrides):
    return S3StorageConfig(
        **{
            "bucket": "test-bucket",
            "access_key_id": SecretStr("test-key"),
            "secret_access_key": SecretStr("test-secret"),
            "endpoint_url": "https://s3.us-west-004.backblazeb2.com",
            **overrides,
        }
    )


def reference(**overrides):
    return S3ObjectReference(
        **{
            "endpoint_url": config().endpoint_url,
            "bucket": "test-bucket",
            "key": "lumoralingo/test/immutable-id",
            "version_id": "version-1",
            "etag": '"etag"',
            "size_bytes": len(PAYLOAD),
            "sha256": hashlib.sha256(PAYLOAD).hexdigest(),
            "content_type": "text/plain",
            **overrides,
        }
    )


@pytest.fixture
def sdk():
    with S3ObjectStore(config()) as store, Stubber(store._client) as stub:
        yield store, stub
        stub.assert_no_pending_responses()


def get_response(payload=PAYLOAD, **fields):
    body = StreamingBody(BytesIO(payload), len(payload))
    return {"Body": body, "ContentLength": len(payload), **fields}, body


def location(**overrides):
    return {
        "Bucket": "test-bucket",
        "Key": reference().key,
        "VersionId": "version-1",
        **overrides,
    }


def test_configuration_is_explicit_sigv4_and_redacted():
    cfg = config(endpoint_url="s3.us-west-004.backblazeb2.com/")
    assert cfg.region == "us-west-004"
    assert cfg.endpoint_url == "https://s3.us-west-004.backblazeb2.com"
    assert "test-secret" not in repr(cfg)
    assert "test-key" not in repr(cfg)
    with S3ObjectStore(cfg) as store:
        sdk = store._client.meta.config
        assert sdk.signature_version == "s3v4"
        assert sdk.s3 == {"addressing_style": "virtual"}
        assert sdk.retries["total_max_attempts"] == 1
        assert sdk.request_checksum_calculation == "when_required"
    aws = config(endpoint_url="", region="eu-central-1")
    assert aws.region == "eu-central-1"
    # Backblaze allows mixed-case bucket names; preserve the configured spelling.
    assert config(bucket="Mixed-Case-Bucket").bucket == "Mixed-Case-Bucket"


def test_explicit_configuration_does_not_inherit_sdk_endpoints(monkeypatch):
    monkeypatch.setenv("AWS_ENDPOINT_URL", "https://must-not-use.example.invalid")
    monkeypatch.setenv("AWS_ENDPOINT_URL_S3", "https://also-not-used.example.invalid")
    cfg = config(endpoint_url="", region="eu-central-1")
    with S3ObjectStore(cfg) as store:
        signed = store.presign_read(reference(endpoint_url="")).get_secret_value()
    assert urlsplit(signed).hostname == "test-bucket.s3.eu-central-1.amazonaws.com"


@pytest.mark.parametrize(
    "endpoint,region,expected",
    [
        ("", "", "us-east-1"),
        ("https://cos.ap-chengdu.myqcloud.com", "", "us-east-1"),
        ("https://cos.ap-chengdu.myqcloud.com", "ap-chengdu", "ap-chengdu"),
        ("https://s3.us-west-004.backblazeb2.com", "", "us-west-004"),
    ],
)
def test_region_defaults_and_explicit_override(endpoint, region, expected):
    assert config(endpoint_url=endpoint, region=region).region == expected


@pytest.mark.parametrize(
    "endpoint,region,bucket,host,path_prefix",
    [
        (
            "https://cos.ap-chengdu.myqcloud.com",
            "ap-chengdu",
            "test-bucket",
            "test-bucket.cos.ap-chengdu.myqcloud.com",
            "/lumoralingo/",
        ),
        (
            "",
            "eu-central-1",
            "test-bucket",
            "test-bucket.s3.eu-central-1.amazonaws.com",
            "/lumoralingo/",
        ),
        (
            "https://s3.us-west-004.backblazeb2.com",
            "us-west-004",
            "test-bucket",
            "test-bucket.s3.us-west-004.backblazeb2.com",
            "/lumoralingo/",
        ),
        (
            "https://s3.us-west-004.backblazeb2.com",
            "us-west-004",
            "Mixed-Case-Bucket",
            "s3.us-west-004.backblazeb2.com",
            "/Mixed-Case-Bucket/lumoralingo/",
        ),
    ],
)
def test_provider_addressing_preserves_backblaze_bucket_compatibility(
    endpoint, region, bucket, host, path_prefix
):
    cfg = config(endpoint_url=endpoint, region=region, bucket=bucket)
    receipt = reference(endpoint_url=endpoint, bucket=bucket)
    with S3ObjectStore(cfg) as store:
        signed = store.presign_read(receipt).get_secret_value()
    parsed = urlsplit(signed)
    assert parsed.hostname == host
    assert parsed.path.startswith(path_prefix)
    assert parse_qs(parsed.query)["X-Amz-Credential"][0].split("/")[2] == region


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://localhost:9000",
        "https://user:secret@example.com",
        "https://example.com/path",
        "https://example.com?secret=1",
        "https://example.com#fragment",
        "https://example.com:bad",
    ],
)
def test_invalid_endpoints_fail_without_echoing_values(endpoint):
    with pytest.raises(S3StorageError, match="storage.invalid_configuration") as error:
        config(endpoint_url=endpoint)
    assert endpoint not in str(error.value)


def test_unconfigured_credentials_fail_only_when_store_is_requested():
    with pytest.raises(S3StorageError, match="storage.invalid_configuration"):
        config(secret_access_key=SecretStr(""))


@pytest.mark.parametrize("version", [None, "exact-version"])
def test_streamed_upload_returns_serializable_immutable_receipt(sdk, tmp_path, version):
    store, stub = sdk
    path = tmp_path / "private-user-filename.txt"
    path.write_bytes(PAYLOAD)
    stub.add_response(
        "put_object",
        {"ETag": '"etag"', **({"VersionId": version} if version else {})},
        {
            "Bucket": "test-bucket",
            "Key": ANY,
            "Body": ANY,
            "ContentLength": len(PAYLOAD),
            "ContentType": "text/plain",
            "ContentMD5": ANY,
            "Metadata": {"sha256": hashlib.sha256(PAYLOAD).hexdigest()},
        },
    )
    receipt = store.upload_file(
        path, key=store.new_key("unit-tests"), content_type="text/plain"
    )
    assert receipt.key.startswith("lumoralingo/unit-tests/")
    assert path.name not in receipt.key
    assert receipt.version_id == version
    assert receipt.size_bytes == len(PAYLOAD)
    assert S3ObjectReference.from_dict(receipt.to_dict()) == receipt
    assert receipt.key not in repr(receipt)


@pytest.mark.parametrize(
    "namespace", ["", "../escape", "/absolute", "a//b", "a\\b", "a/./b", "a\nb"]
)
def test_upload_rejects_invalid_namespaces_without_reading_disk(sdk, namespace):
    store, _ = sdk
    with pytest.raises(S3StorageError, match="storage.invalid_request"):
        store.new_key(namespace)
    with pytest.raises(S3StorageError, match="storage.invalid_request"):
        store.upload_file(Path("must-not-read"), key=namespace)


def test_head_checks_size_and_checksum_metadata(sdk):
    store, stub = sdk
    stub.add_response(
        "head_object",
        {"ContentLength": len(PAYLOAD), "Metadata": {"sha256": reference().sha256}},
        {**location(), "IfMatch": '"etag"'},
    )
    store.verify(reference())
    stub.add_response(
        "head_object",
        {"ContentLength": len(PAYLOAD), "Metadata": {}},
        {**location(), "IfMatch": '"etag"'},
    )
    with pytest.raises(S3StorageError, match="storage.integrity_failed"):
        store.verify(reference())


def test_download_is_verified_then_atomically_published(sdk, tmp_path):
    store, stub = sdk
    response, body = get_response()
    stub.add_response("get_object", response, {**location(), "IfMatch": '"etag"'})
    target = tmp_path / "nested" / "content.bin"
    store.download_file(reference(), target)
    assert target.read_bytes() == PAYLOAD
    assert body._raw_stream.closed
    assert list(target.parent.iterdir()) == [target]


@pytest.mark.parametrize(
    "payload", [b"wrong bytes", b"x" * len(PAYLOAD), PAYLOAD + b"too long", b""]
)
def test_failed_download_preserves_existing_file_and_cleans_temp(
    sdk, tmp_path, payload
):
    store, stub = sdk
    response, body = get_response(payload, ContentLength=len(PAYLOAD))
    stub.add_response("get_object", response, {**location(), "IfMatch": '"etag"'})
    target = tmp_path / "retained.bin"
    target.write_bytes(b"retained")
    with pytest.raises(S3StorageError):
        store.download_file(reference(), target)
    assert target.read_bytes() == b"retained"
    assert body._raw_stream.closed
    assert list(tmp_path.iterdir()) == [target]


def test_range_reads_are_exact_and_close_the_body(sdk):
    store, stub = sdk
    response, body = get_response(
        PAYLOAD[2:7],
        ContentRange=f"bytes 2-6/{len(PAYLOAD)}",
        ResponseMetadata={"HTTPStatusCode": 206},
    )
    stub.add_response(
        "get_object",
        response,
        {**location(), "IfMatch": '"etag"', "Range": "bytes=2-6"},
    )
    assert store.read_range(reference(), start=2, end=6) == PAYLOAD[2:7]
    assert body._raw_stream.closed


@pytest.mark.parametrize(
    "start,end", [(-1, 2), (2, 1), (0, len(PAYLOAD)), (0, 8 * 1024**2)]
)
def test_invalid_or_unbounded_ranges_do_not_request_network(sdk, start, end):
    store, _ = sdk
    with pytest.raises(S3StorageError, match="storage.invalid_range"):
        store.read_range(reference(), start=start, end=end)


def test_provider_ignoring_range_is_rejected_and_body_is_closed(sdk):
    store, stub = sdk
    response, body = get_response(ResponseMetadata={"HTTPStatusCode": 200})
    stub.add_response(
        "get_object",
        response,
        {**location(), "IfMatch": '"etag"', "Range": "bytes=0-3"},
    )
    with pytest.raises(S3StorageError, match="storage.integrity_failed"):
        store.read_range(reference(), start=0, end=3)
    assert body._raw_stream.closed


@pytest.mark.parametrize("version", [None, "version-1"])
def test_delete_uses_only_the_exact_receipt_location(sdk, version):
    store, stub = sdk
    params = location()
    if version is None:
        params.pop("VersionId")
    stub.add_response("delete_object", {}, params)
    store.delete(reference(version_id=version))


def test_b2_hide_omits_version_without_changing_exact_delete(sdk):
    store, stub = sdk
    stub.add_response(
        "delete_object",
        {"DeleteMarker": True, "VersionId": "hide-marker"},
        {"Bucket": "test-bucket", "Key": reference().key},
    )
    store.hide(reference())
    stub.add_response("delete_object", {}, location())
    store.delete(reference())


@pytest.mark.parametrize("version", [None, "", "null"])
def test_b2_hide_requires_a_recoverable_version_before_provider_io(sdk, version):
    store, _ = sdk
    with pytest.raises(S3StorageError, match="storage.invalid_reference"):
        store.hide(reference(version_id=version))


@pytest.mark.parametrize(
    "endpoint",
    [
        "",
        "https://cos.ap-chengdu.myqcloud.com",
        "https://account.r2.cloudflarestorage.com",
        "https://s3.us-west-004.backblazeb2.com.example.invalid",
    ],
)
def test_hide_never_sends_name_only_delete_to_another_provider(endpoint):
    client = Mock()
    with S3ObjectStore(config(endpoint_url=endpoint), client=client) as store:
        with pytest.raises(S3StorageError, match="storage.invalid_request"):
            store.hide(reference(endpoint_url=endpoint))
    client.delete_object.assert_not_called()


def test_b2_hide_sanitizes_provider_failure(sdk):
    store, stub = sdk
    stub.add_client_error(
        "delete_object",
        "SECRET-CODE",
        "SECRET-message",
        http_status_code=503,
        expected_params={"Bucket": "test-bucket", "Key": reference().key},
    )
    with pytest.raises(S3StorageError) as error:
        store.hide(reference())
    assert error.value.code == "storage.provider_failed"
    assert error.value.retryable
    assert "SECRET" not in "".join(traceback.format_exception(error.value))


def test_references_cannot_cross_configured_storage_locations(sdk):
    store, _ = sdk
    for receipt in [
        reference(bucket="another-bucket"),
        reference(endpoint_url="https://example.org"),
    ]:
        for operation in (store.delete, store.hide):
            with pytest.raises(S3StorageError, match="storage.location_mismatch"):
                operation(receipt)


@pytest.mark.parametrize("method", ["GET", "HEAD"])
def test_signed_urls_are_short_lived_version_scoped_and_redacted(sdk, method):
    store, _ = sdk
    signed = store.presign_read(reference(), expires_seconds=60, method=method)
    assert "X-Amz-Signature" not in str(signed)
    query = parse_qs(urlsplit(signed.get_secret_value()).query)
    assert query["X-Amz-Expires"] == ["60"]
    assert query["versionId"] == ["version-1"]
    assert query["X-Amz-Algorithm"] == ["AWS4-HMAC-SHA256"]
    assert method in {"GET", "HEAD"}
    with pytest.raises(S3StorageError, match="storage.invalid_request"):
        store.presign_read(reference(), expires_seconds=901)


@pytest.mark.parametrize("version", [None, "version-1"])
@pytest.mark.parametrize("method", ["GET", "HEAD"])
def test_exact_signed_reads_bind_validator_and_method_without_fetch(
    sdk, version, method
):
    store, _ = sdk
    request = store.presign_exact_read(
        reference(version_id=version), method=method, expires_seconds=90
    )
    query = parse_qs(urlsplit(request.url.get_secret_value()).query)
    assert request.method == method
    assert request.headers == (("If-Match", '"etag"'),)
    assert query["X-Amz-SignedHeaders"] == ["host;if-match"]
    assert query["X-Amz-Expires"] == ["90"]
    assert query.get("versionId") == ([version] if version else None)
    assert "etag" not in query and "IfMatch" not in query
    assert repr(request) == "S3SignedRead(<redacted>)"
    assert "test-key" not in repr(request)
    assert "X-Amz-Signature" not in str(request.url)


def test_exact_signature_binds_range_etag_version_and_http_method(sdk, monkeypatch):
    store, _ = sdk
    monkeypatch.setattr(
        "botocore.auth.get_current_datetime",
        lambda: datetime(2026, 9, 30, tzinfo=timezone.utc),
    )
    receipt = reference()
    signed = store.presign_exact_read(receipt, start=2, end=7)
    assert signed.headers == (("If-Match", '"etag"'), ("Range", "bytes=2-7"))
    url = signed.url.get_secret_value()
    query = parse_qs(urlsplit(url).query)
    assert query["X-Amz-SignedHeaders"] == ["host;if-match;range"]
    assert "Range" not in query
    # Fixed clock: changes below alter the signature, not just its timestamp.
    assert store.presign_exact_read(receipt, start=2, end=7).url == signed.url
    for changed, start, end in (
        (receipt, 3, 7),
        (receipt, 2, 8),
        (replace(receipt, etag='"other-etag"'), 2, 7),
        (replace(receipt, version_id="other-version"), 2, 7),
    ):
        other = store.presign_exact_read(changed, start=start, end=end)
        assert (
            parse_qs(urlsplit(other.url.get_secret_value()).query)["X-Amz-Signature"]
            != query["X-Amz-Signature"]
        )
    full_get = store.presign_exact_read(receipt, method="GET")
    full_head = store.presign_exact_read(receipt, method="HEAD")
    assert full_get.headers == full_head.headers
    assert full_get.url != full_head.url


def test_exact_signing_does_not_apply_buffered_read_size_limit(sdk):
    store, _ = sdk
    size = 32 * 1024**2
    request = store.presign_exact_read(
        reference(size_bytes=size), start=0, end=size - 1
    )
    assert dict(request.headers)["Range"] == f"bytes=0-{size - 1}"
    # Whole empty objects can have metadata, but no nonempty range is invented.
    assert (
        store.presign_exact_read(reference(size_bytes=0), method="HEAD").method
        == "HEAD"
    )
    with pytest.raises(S3StorageError, match="storage.invalid_range"):
        store.presign_exact_read(reference(size_bytes=0), start=0, end=0)


@pytest.mark.parametrize(
    "start,end",
    [
        (None, 1),
        (0, None),
        (-1, 1),
        (3, 2),
        (0, len(PAYLOAD)),
        (True, 1),
        (0, False),
        (0.0, 1),
        (0, 1.0),
        ("0", 1),
        (0, "1"),
    ],
)
def test_exact_signing_rejects_invalid_ranges(sdk, start, end):
    store, _ = sdk
    with pytest.raises(S3StorageError, match="storage.invalid_range"):
        store.presign_exact_read(reference(), start=start, end=end)


@pytest.mark.parametrize("expiry", [0, 901, True, 1.5, "60", None])
def test_exact_signing_rejects_invalid_expiry(sdk, expiry):
    store, _ = sdk
    with pytest.raises(S3StorageError, match="storage.invalid_request"):
        store.presign_exact_read(reference(), expires_seconds=expiry)


@pytest.mark.parametrize("method", ["POST", "get", "OPTIONS", None])
def test_exact_signing_rejects_invalid_method(sdk, method):
    store, _ = sdk
    with pytest.raises(S3StorageError, match="storage.invalid_request"):
        store.presign_exact_read(reference(), method=method)


def test_exact_signing_rejects_head_ranges_foreign_receipts_and_closed_owner(sdk):
    store, _ = sdk
    with pytest.raises(S3StorageError, match="storage.invalid_range"):
        store.presign_exact_read(reference(), method="HEAD", start=0, end=1)
    for changed in (
        reference(bucket="foreign-bucket"),
        reference(endpoint_url="https://foreign.example"),
    ):
        with pytest.raises(S3StorageError, match="storage.location_mismatch"):
            store.presign_exact_read(changed)
    with pytest.raises(S3StorageError, match="storage.invalid_reference"):
        store.presign_exact_read(reference(etag='"etag"\r\nInjected: secret'))
    store.close()
    with pytest.raises(S3StorageError, match="storage.closed"):
        store.presign_exact_read(reference())


def test_exact_signing_hides_sdk_failure_and_retains_url_only_contract():
    client = Mock()
    client.generate_presigned_url.side_effect = EndpointConnectionError(
        endpoint_url="https://private.example?signature=private"
    )
    with S3ObjectStore(config(), client=client) as store:
        with pytest.raises(S3StorageError) as raised:
            store.presign_exact_read(reference(), start=2, end=7)
        assert raised.value.code == "storage.unavailable"
        assert "private.example" not in "".join(
            traceback.format_exception(raised.value)
        )
        client.generate_presigned_url.assert_called_once_with(
            "get_object",
            Params={**location(), "IfMatch": '"etag"', "Range": "bytes=2-7"},
            ExpiresIn=300,
            HttpMethod="GET",
        )
        client.generate_presigned_url.reset_mock()
        client.generate_presigned_url.side_effect = None
        client.generate_presigned_url.return_value = "https://signed.example/"
        assert isinstance(store.presign_read(reference()), SecretStr)
        client.generate_presigned_url.assert_called_once_with(
            "get_object", Params=location(), ExpiresIn=300, HttpMethod="GET"
        )


@pytest.mark.parametrize(
    "status,code,retryable",
    [
        (403, "storage.access_denied", False),
        (404, "storage.not_found", False),
        (412, "storage.object_changed", False),
        (503, "storage.provider_failed", True),
    ],
)
def test_provider_exceptions_are_sanitized(sdk, status, code, retryable):
    store, stub = sdk
    stub.add_client_error(
        "head_object", "SECRET-CODE", "SECRET-message", http_status_code=status
    )
    with pytest.raises(S3StorageError) as error:
        store.verify(reference())
    assert error.value.code == code
    assert error.value.retryable is retryable
    assert "SECRET" not in "".join(traceback.format_exception(error.value))


def test_transport_exception_hides_endpoint_and_credentials():
    client = Mock()
    client.head_object.side_effect = EndpointConnectionError(
        endpoint_url="https://secret.example?secret=key"
    )
    store = S3ObjectStore(config(), client=client)
    with pytest.raises(S3StorageError, match="storage.unavailable") as error:
        store.verify(reference())
    assert error.value.retryable
    assert "secret.example" not in "".join(traceback.format_exception(error.value))


def test_corrupt_persisted_reference_is_rejected():
    data = reference().to_dict()
    data["size_bytes"] = -1
    with pytest.raises(S3StorageError, match="storage.invalid_reference"):
        S3ObjectReference.from_dict(data)
    with pytest.raises(S3StorageError, match="storage.invalid_reference"):
        S3ObjectReference.from_dict({"signed_url": "secret"})
    assert replace(reference(), version_id=None).to_dict()["version_id"] is None
