from __future__ import annotations

import base64
import hashlib
from pathlib import Path
from threading import Barrier
from unittest.mock import Mock

from botocore.exceptions import ClientError
import pytest

from scripts import deploy_s3_archive


@pytest.fixture
def transfer(tmp_path, monkeypatch):
    archive = tmp_path / "images.tar.gz"
    content = b"example image archive\n"
    archive.write_bytes(content)
    client = Mock()

    def put(**kwargs):
        assert kwargs["Body"].read() == content
        assert kwargs["ContentLength"] == len(content)
        assert kwargs["ACL"] == "private"
        return {"VersionId": "archive-version"}

    client.put_object.side_effect = put
    client.generate_presigned_url.return_value = (
        "https://storage.example/?signature=secret-canary"
    )
    monkeypatch.setattr(
        deploy_s3_archive, "_configured_client", lambda path: (client, "test-bucket")
    )
    return (
        client,
        content,
        deploy_s3_archive.temporary_s3_archive(archive, Path("unused")),
    )


class DeploymentFailed(Exception):
    pass


@pytest.mark.parametrize("interrupted", [False, True])
def test_s3_cleans_up_its_exact_version_when_deployment_exits(transfer, interrupted):
    client, content, relay = transfer

    def deploy():
        with relay as download:
            assert download.size == len(content)
            assert download.sha256 == hashlib.sha256(content).hexdigest()
            assert "secret-canary" not in repr(download)
            client.delete_object.assert_not_called()
            if interrupted:
                raise DeploymentFailed

    if interrupted:
        with pytest.raises(DeploymentFailed):
            deploy()
    else:
        deploy()

    uploaded = client.put_object.call_args.kwargs
    location = {
        "Bucket": "test-bucket",
        "Key": uploaded["Key"],
        "VersionId": "archive-version",
    }
    assert location["Key"].startswith("deploy-transfers/")
    client.generate_presigned_url.assert_called_once_with(
        "get_object", Params=location, ExpiresIn=1800
    )
    client.delete_object.assert_called_once_with(**location)
    client.close.assert_called_once()


def test_ambiguous_put_response_cleans_only_the_recovered_version(transfer):
    client, content, relay = transfer
    client.put_object.side_effect = OSError("secret network detail")
    client.head_object.return_value = {
        "Metadata": {"sha256": hashlib.sha256(content).hexdigest()},
        "VersionId": "recovered-version",
    }

    with pytest.raises(
        deploy_s3_archive.S3ArchiveError, match=r"^S3 image archive upload failed\.$"
    ):
        with relay:
            pytest.fail("A failed upload must prevent deployment")

    key = client.put_object.call_args.kwargs["Key"]
    client.head_object.assert_called_once_with(Bucket="test-bucket", Key=key)
    client.delete_object.assert_called_once_with(
        Bucket="test-bucket", Key=key, VersionId="recovered-version"
    )


def test_s3_delete_error_distinguishes_completed_deployment_from_cleanup(transfer):
    client, _, relay = transfer
    client.delete_object.side_effect = ClientError(
        {
            "Error": {"Message": "secret provider detail"},
            "ResponseMetadata": {"HTTPStatusCode": 403},
        },
        "DeleteObject",
    )
    with pytest.raises(
        deploy_s3_archive.S3ArchiveError,
        match=r"^Deployment completed\. S3 cleanup failed for deploy-transfers/[a-f0-9]+ \(HTTP 403\)\.",
    ) as exc:
        with relay:
            pass
    assert "secret provider detail" not in str(exc.value)


@pytest.fixture
def multipart_transfer(transfer, monkeypatch):
    client, content, relay = transfer
    # Tiny parts exercise several workers without allocating a real image archive.
    monkeypatch.setattr(deploy_s3_archive, "S3_PART_BYTES", 4)
    client.create_multipart_upload.return_value = {"UploadId": "multipart-id"}
    client.upload_part.side_effect = lambda **kw: {"ETag": f"etag-{kw['PartNumber']}"}
    client.complete_multipart_upload.return_value = {"VersionId": "multipart-version"}
    return client, content, relay


@pytest.mark.parametrize("interrupted", [False, True])
def test_multipart_uploads_in_parallel_and_cleans_the_completed_version(
    multipart_transfer, interrupted
):
    client, content, relay = multipart_transfer
    barrier = Barrier(4)
    bodies = {}

    def upload(**kwargs):
        number = kwargs["PartNumber"]
        body = kwargs["Body"]
        bodies[number] = body
        assert kwargs["ContentLength"] == len(body)
        assert kwargs["ContentMD5"] == base64.b64encode(
            hashlib.md5(body, usedforsecurity=False).digest()
        ).decode("ascii")
        if number <= 4:
            barrier.wait(timeout=5)
        return {"ETag": f"etag-{number}"}

    client.upload_part.side_effect = upload

    def deploy():
        with relay as download:
            assert download.sha256 == hashlib.sha256(content).hexdigest()
            client.delete_object.assert_not_called()
            if interrupted:
                raise DeploymentFailed

    if interrupted:
        with pytest.raises(DeploymentFailed):
            deploy()
    else:
        deploy()

    created = client.create_multipart_upload.call_args.kwargs
    assert created["ACL"] == "private"
    assert created["Metadata"] == {"sha256": hashlib.sha256(content).hexdigest()}
    assert b"".join(bodies[number] for number in sorted(bodies)) == content
    assert all(len(body) <= 4 for body in bodies.values())
    client.put_object.assert_not_called()
    client.complete_multipart_upload.assert_called_once_with(
        Bucket="test-bucket",
        Key=created["Key"],
        UploadId="multipart-id",
        MultipartUpload={
            "Parts": [
                {"PartNumber": number, "ETag": f"etag-{number}"}
                for number in range(1, 7)
            ]
        },
    )
    location = {
        "Bucket": "test-bucket",
        "Key": created["Key"],
        "VersionId": "multipart-version",
    }
    client.generate_presigned_url.assert_called_once_with(
        "get_object", Params=location, ExpiresIn=1800
    )
    client.delete_object.assert_called_once_with(**location)
    client.abort_multipart_upload.assert_not_called()
    client.close.assert_called_once()


@pytest.mark.parametrize("lost_completion", [False, True])
def test_failed_multipart_aborts_parts_and_recovers_ambiguous_completion(
    multipart_transfer, lost_completion, capsys
):
    client, content, relay = multipart_transfer
    if lost_completion:
        client.complete_multipart_upload.side_effect = OSError("secret network detail")
        client.abort_multipart_upload.side_effect = ClientError(
            {"ResponseMetadata": {"HTTPStatusCode": 404}}, "AbortMultipartUpload"
        )
        client.head_object.return_value = {
            "Metadata": {"sha256": hashlib.sha256(content).hexdigest()},
            "VersionId": "recovered-version",
        }
    else:
        client.upload_part.side_effect = OSError("secret network detail")
        client.head_object.side_effect = ClientError(
            {"ResponseMetadata": {"HTTPStatusCode": 404}}, "HeadObject"
        )

    with pytest.raises(
        deploy_s3_archive.S3ArchiveError, match=r"^S3 image archive upload failed\.$"
    ):
        with relay:
            pytest.fail("A failed multipart upload must prevent deployment")

    key = client.create_multipart_upload.call_args.kwargs["Key"]
    client.abort_multipart_upload.assert_called_once_with(
        Bucket="test-bucket", Key=key, UploadId="multipart-id"
    )
    if lost_completion:
        client.delete_object.assert_called_once_with(
            Bucket="test-bucket", Key=key, VersionId="recovered-version"
        )
    else:
        client.complete_multipart_upload.assert_not_called()
        client.delete_object.assert_not_called()
    client.close.assert_called_once()
    assert "secret network detail" not in capsys.readouterr().err


def test_failed_multipart_abort_warns_without_exposing_provider_details(
    multipart_transfer, capsys
):
    client, _, relay = multipart_transfer
    client.upload_part.side_effect = OSError("secret network detail")
    client.abort_multipart_upload.side_effect = ClientError(
        {
            "Error": {"Message": "secret provider detail"},
            "ResponseMetadata": {"HTTPStatusCode": 403},
        },
        "AbortMultipartUpload",
    )
    client.head_object.side_effect = ClientError(
        {"ResponseMetadata": {"HTTPStatusCode": 404}}, "HeadObject"
    )
    with pytest.raises(deploy_s3_archive.S3ArchiveError, match="upload failed"):
        with relay:
            pytest.fail("A failed multipart upload must prevent deployment")
    warning = capsys.readouterr().err
    assert "multipart cleanup failed for deploy-transfers/" in warning
    assert "HTTP 403" in warning
    assert "secret" not in warning
