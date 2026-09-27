from __future__ import annotations

from io import BytesIO
import json
from unittest.mock import Mock

import pytest

from scripts.verify_s3_access import _PAYLOAD, _safe_error, main, run_probe


class ProviderError(Exception):
    def __init__(self, status=403, code="AccessDenied"):
        super().__init__("SECRET provider message must not be displayed")
        self.response = {
            "Error": {"Code": code, "Message": str(self)},
            "ResponseMetadata": {"HTTPStatusCode": status},
        }


class FakeS3:
    def __init__(self, *, versioned=True, public=False, fail=None):
        self.versioned = versioned
        self.public = public
        self.fail = fail
        self.key = None
        self.payload = None
        self.deleted = []
        self.bodies = []
        self.put_count = 0

    def head_bucket(self, **_):
        if self.fail == "head":
            raise ProviderError(code="InvalidAccessKeyId")
        return {}

    def list_objects_v2(self, **_):
        return {"Contents": []}

    def put_object(self, *, Key, Body, **_):
        self.put_count += 1
        self.key, self.payload = Key, Body
        if self.fail == "put_response":
            raise ConnectionError("SECRET connection detail")
        return {"VersionId": "owned-version"} if self.versioned else {}

    def head_object(self, **_):
        if self.payload is None:
            raise ProviderError(404, "NoSuchKey")
        return {"ContentLength": len(self.payload)}

    def get_object(self, *, Range=None, **_):
        if self.fail == "get":
            raise ProviderError()
        if self.payload is None:
            raise ProviderError(404, "NoSuchKey")
        body = BytesIO(self.payload[:10] if Range else self.payload)
        self.bodies.append(body)
        return {
            "Body": body,
            "ResponseMetadata": {
                "HTTPStatusCode": 200 if self.fail == "range" else 206 if Range else 200
            },
        }

    def get_bucket_acl(self, **_):
        return (
            {
                "Grants": [
                    {
                        "Grantee": {
                            "URI": "http://acs.amazonaws.com/groups/global/AllUsers"
                        }
                    }
                ]
            }
            if self.fail == "public_acl"
            else {"Grants": []}
        )

    def delete_object(self, **kwargs):
        if self.fail == "delete":
            raise ProviderError()
        self.deleted.append(kwargs)
        self.payload = None
        return {}

    def list_object_versions(self, **_):
        return {
            "Versions": [
                {"Key": self.key, "VersionId": "owned-version"},
                {"Key": "unrelated-object", "VersionId": "never-delete"},
            ]
        }


class AnonymousS3:
    def __init__(self, bucket):
        self.bucket = bucket

    def get_object(self, **kwargs):
        if not self.bucket.public:
            raise ProviderError()
        return self.bucket.get_object(**kwargs)


def probe(bucket, *, write=True):
    return run_probe(
        bucket, AnonymousS3(bucket), bucket="test-bucket", write_probe=write
    )


@pytest.mark.parametrize("versioned", [True, False])
def test_private_roundtrip_and_exact_cleanup(versioned):
    bucket = FakeS3(versioned=versioned)
    result = probe(bucket)
    assert result["success"] is True
    assert len(result["checks"]) == 10
    assert bucket.payload is None
    assert bucket.key.startswith("_lumoralingo_access_probe/")
    assert all(body.closed for body in bucket.bodies)
    assert bucket.deleted == [
        {
            "Bucket": "test-bucket",
            "Key": bucket.key,
            **({"VersionId": "owned-version"} if versioned else {}),
        }
    ]
    assert _PAYLOAD not in (None, b"")


def test_read_only_mode_never_writes_or_deletes():
    bucket = FakeS3()
    result = probe(bucket, write=False)
    assert result["success"] is True
    assert result["write_probe"] is False
    assert set(result["checks"]) == {"head_bucket", "list_probe_prefix"}
    assert bucket.put_count == 0
    assert not bucket.deleted


@pytest.mark.parametrize("failure", ["head", "get", "range", "public_acl"])
def test_failure_is_reported_without_secret_messages_and_still_cleans_up(failure):
    bucket = FakeS3(fail=failure)
    result = probe(bucket)
    assert result["success"] is False
    assert "SECRET" not in json.dumps(result)
    assert bucket.payload is None
    assert all(body.closed for body in bucket.bodies)


def test_public_object_fails_privacy_check_and_is_removed():
    bucket = FakeS3(public=True)
    result = probe(bucket)
    assert result["success"] is False
    assert result["checks"]["anonymous_read_denied"] != "passed"
    assert bucket.payload is None
    assert all(body.closed for body in bucket.bodies)


def test_ambiguous_put_response_only_removes_the_exact_probe_key():
    bucket = FakeS3(fail="put_response")
    result = probe(bucket)
    assert result["success"] is False
    assert result["checks"]["deletion_verified"] == "passed"
    assert bucket.deleted == [
        {"Bucket": "test-bucket", "Key": bucket.key, "VersionId": "owned-version"}
    ]


def test_successful_retry_also_removes_earlier_owned_versions():
    class RetriedS3(FakeS3):
        def list_object_versions(self, **kwargs):
            result = super().list_object_versions(**kwargs)
            result["Versions"].append({"Key": self.key, "VersionId": "earlier-retry"})
            return result

    bucket = RetriedS3()
    result = probe(bucket)
    assert result["success"] is True
    assert {entry["VersionId"] for entry in bucket.deleted} == {
        "owned-version",
        "earlier-retry",
    }
    assert all(entry["Key"] == bucket.key for entry in bucket.deleted)


def test_cleanup_failure_is_not_reported_as_success():
    bucket = FakeS3(fail="delete")
    result = probe(bucket)
    assert result["success"] is False
    assert result["checks"]["cleanup"]["code"] == "AccessDenied"
    assert "cleanup_probe_id" in result
    assert "SECRET" not in json.dumps(result)


def test_unknown_provider_error_codes_are_not_echoed():
    error = _safe_error(ProviderError(code="SECRET unexpected code"))
    assert error == {"code": "request_failed", "http_status": 403}


@pytest.mark.parametrize(
    "argv,env_file,endpoint,region,expected_region",
    [
        (
            ["--env-file", ".env.s3", "--write-probe"],
            ".env.s3",
            "https://cos.ap-chengdu.myqcloud.com",
            "ap-chengdu",
            "ap-chengdu",
        ),
        ([], ".env", "https://cos.ap-chengdu.myqcloud.com", "", "us-east-1"),
        ([], ".env", "https://s3.us-west-004.backblazeb2.com", "", "us-west-004"),
    ],
)
def test_cli_uses_selected_env_file_region_and_virtual_addressing(
    monkeypatch, capsys, argv, env_file, endpoint, region, expected_region
):
    load_env = Mock()
    client_factory = Mock(side_effect=[Mock(), Mock()])
    probe = Mock(return_value={"success": True})
    monkeypatch.setattr("dotenv.load_dotenv", load_env)
    monkeypatch.setattr("boto3.client", client_factory)
    monkeypatch.setattr("scripts.verify_s3_access.run_probe", probe)
    monkeypatch.setattr("logging.disable", Mock())
    for name, value in {
        "AWS_ACCESS_KEY_ID": "SECRET-test-key",
        "AWS_SECRET_ACCESS_KEY": "SECRET-test-secret",
        "AWS_BUCKET_NAME": "test-bucket",
        "AWS_ENDPOINT_URL": endpoint,
        "AWS_REGION": region,
        # Application region selection is explicit, not the SDK's ambient default.
        "AWS_DEFAULT_REGION": "unused-region",
    }.items():
        monkeypatch.setenv(name, value)

    assert main(argv) == 0
    load_env.assert_called_once_with(env_file, override=False)
    assert client_factory.call_count == 2
    for call in client_factory.call_args_list:
        assert call.kwargs["region_name"] == expected_region
        assert call.kwargs["config"].s3 == {"addressing_style": "virtual"}
        assert call.kwargs["config"].ignore_configured_endpoint_urls is True
    assert probe.call_args.kwargs == {
        "bucket": "test-bucket",
        "write_probe": "--write-probe" in argv,
    }
    for client in probe.call_args.args:
        client.close.assert_called_once_with()
    output = capsys.readouterr().out
    assert json.loads(output) == {"success": True}
    assert "SECRET" not in output
