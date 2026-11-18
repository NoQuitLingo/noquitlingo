"""Deterministic provider for lifecycle tests; no SDK environment/credentials."""

from hashlib import md5
from io import BytesIO

from botocore.exceptions import ClientError, EndpointConnectionError
from pydantic import SecretStr

from app.services.core.s3_storage import S3ObjectStore, S3StorageConfig


class MemoryS3:
    def __init__(self):
        self.objects = {}
        self.latest = {}
        self.calls = []
        self.counter = 0
        self.ambiguous_put = False
        self.closed = False
        self.before_put = None
        self.before_get = None
        self.before_delete = None

    def put_object(self, **kwargs):
        self.calls.append(("put", kwargs["Key"]))
        if self.before_put:
            self.before_put()
        self.counter += 1
        payload = kwargs["Body"].read()
        version = str(self.counter)
        value = {
            "payload": payload,
            "ContentLength": len(payload),
            "ETag": f'"{md5(payload, usedforsecurity=False).hexdigest()}"',
            "VersionId": version,
            "Metadata": dict(kwargs["Metadata"]),
            "ContentType": kwargs["ContentType"],
        }
        self.objects[(kwargs["Key"], version)] = value
        self.latest[kwargs["Key"]] = version
        if self.ambiguous_put:
            raise EndpointConnectionError(endpoint_url="https://private.invalid")
        return {"ETag": value["ETag"], "VersionId": version}

    def _object(self, kwargs):
        version = kwargs.get("VersionId", self.latest.get(kwargs["Key"]))
        result = self.objects.get((kwargs["Key"], version))
        if result is None:
            raise ClientError({"ResponseMetadata": {"HTTPStatusCode": 404}}, "test")
        if kwargs.get("IfMatch", result["ETag"]) != result["ETag"]:
            raise ClientError({"ResponseMetadata": {"HTTPStatusCode": 412}}, "test")
        return result

    def head_object(self, **kwargs):
        self.calls.append(("head", kwargs["Key"]))
        return {k: v for k, v in self._object(kwargs).items() if k != "payload"}

    def get_object(self, **kwargs):
        self.calls.append(("get", kwargs["Key"]))
        if self.before_get:
            self.before_get()
        obj = self._object(kwargs)
        result = {k: v for k, v in obj.items() if k != "payload"}
        payload = obj["payload"]
        status = 200
        if "Range" in kwargs:
            start, end = map(int, kwargs["Range"].removeprefix("bytes=").split("-"))
            result["ContentRange"] = f"bytes {start}-{end}/{len(payload)}"
            payload = payload[start : end + 1]
            result["ContentLength"] = len(payload)
            status = 206
        return {
            **result,
            "Body": BytesIO(payload),
            "ResponseMetadata": {"HTTPStatusCode": status},
        }

    def delete_object(self, **kwargs):
        self.calls.append(("delete", kwargs["Key"]))
        if self.before_delete:
            self.before_delete()
        version = kwargs.get("VersionId", self.latest.get(kwargs["Key"]))
        self.objects.pop((kwargs["Key"], version), None)
        if self.latest.get(kwargs["Key"]) == version:
            self.latest.pop(kwargs["Key"], None)
        return {}

    def close(self):
        self.closed = True


class RestrictedB2(MemoryS3):
    """A no-permanent-delete key: hidden names retain exact readable versions."""

    def delete_object(self, **kwargs):
        if "VersionId" in kwargs:
            self.calls.append(("delete", kwargs["Key"]))
            raise ClientError(
                {"ResponseMetadata": {"HTTPStatusCode": 403}}, "DeleteObject"
            )
        self.calls.append(("hide", kwargs["Key"]))
        if self.before_delete:
            self.before_delete()
        self.latest.pop(kwargs["Key"], None)
        return {"DeleteMarker": True}


def fake_s3(provider=None, *, endpoint_url="https://s3.example.invalid"):
    provider = provider or MemoryS3()
    return S3ObjectStore(
        S3StorageConfig(
            bucket="synthetic-bucket",
            endpoint_url=endpoint_url,
            access_key_id=SecretStr("synthetic"),
            secret_access_key=SecretStr("synthetic"),
        ),
        client=provider,
    ), provider
