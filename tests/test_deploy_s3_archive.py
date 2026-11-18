from __future__ import annotations

import hashlib
from pathlib import Path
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
