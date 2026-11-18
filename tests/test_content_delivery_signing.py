"""Absolute capability deadlines survive bounded signing-queue delays."""

from datetime import datetime, timezone
from types import SimpleNamespace
from urllib.parse import urlencode

from pydantic import SecretStr
import pytest

from app.services.content.core import content_delivery
from app.services.core.managed_storage import ObjectReceipt
from app.services.core.observability import ApplicationError
from app.services.core.s3_storage import S3SignedRead


@pytest.fixture
def signing(monkeypatch):
    clock = [1_900_000_000]
    monkeypatch.setattr(
        content_delivery, "time", SimpleNamespace(time=lambda: clock[0])
    )
    receipt = ObjectReceipt(
        "s3",
        "https://s3.us-west-004.backblazeb2.com",
        "synthetic-bucket",
        "lumoralingo/objects/" + "a" * 32,
        20,
        "b" * 64,
        "image/webp",
        "exact-etag",
    )
    calls = []

    def presign(reference, **kwargs):
        calls.append((reference, kwargs))
        query = urlencode(
            {
                "X-Amz-Date": datetime.fromtimestamp(clock[0], timezone.utc).strftime(
                    "%Y%m%dT%H%M%SZ"
                ),
                "X-Amz-Expires": kwargs["expires_seconds"],
                "X-Amz-Signature": "private-test-signature",
            }
        )
        return S3SignedRead(
            SecretStr("https://synthetic.invalid/object?" + query),
            "GET",
            (("If-Match", receipt.etag),),
        )

    return clock, receipt, calls, SimpleNamespace(presign_exact_read=presign)


def test_signing_recomputes_remaining_lifetime_after_admission(signing):
    clock, receipt, calls, store = signing
    capability_end = clock[0] + 30
    clock[0] += 20  # Time spent waiting for an existing bounded worker slot.
    signed, source_end = content_delivery._sign_source(
        store, receipt, start=2, end=5, capability_expires_at=capability_end
    )
    assert calls == [(receipt.as_s3(), {"start": 2, "end": 5, "expires_seconds": 9})]
    assert source_end == capability_end - 1
    assert "private-test-signature" not in repr(signed)


def test_expired_before_signing_never_calls_sdk(signing):
    clock, receipt, calls, store = signing
    with pytest.raises(ApplicationError) as error:
        content_delivery._sign_source(
            store, receipt, start=None, end=None, capability_expires_at=clock[0]
        )
    assert error.value.code == "content.delivery.capability.expired"
    assert not calls


def test_actual_late_sdk_signature_cannot_outlive_capability(signing):
    clock, receipt, calls, store = signing
    capability_end = clock[0] + 30
    original = store.presign_exact_read

    def delayed(*args, **kwargs):
        clock[0] += 10
        return original(*args, **kwargs)

    store.presign_exact_read = delayed
    with pytest.raises(ApplicationError) as error:
        content_delivery._sign_source(
            store, receipt, start=None, end=None, capability_expires_at=capability_end
        )
    assert error.value.code == "content.delivery.capability.expired"
    assert len(calls) == 1  # No hidden signing retry or extended grant.
    assert "private-test-signature" not in str(error.value)


def test_valid_61_second_signed_expiry_is_accepted(signing):
    clock, receipt, _, store = signing
    query = urlencode(
        {
            "X-Amz-Date": datetime.fromtimestamp(clock[0], timezone.utc).strftime(
                "%Y%m%dT%H%M%SZ"
            ),
            "X-Amz-Expires": 61,
        }
    )
    store.presign_exact_read = lambda *_args, **_kwargs: S3SignedRead(
        SecretStr("https://synthetic.invalid/object?" + query), "GET", ()
    )
    _, source_end = content_delivery._sign_source(
        store, receipt, start=None, end=None, capability_expires_at=clock[0] + 300
    )
    assert source_end == clock[0] + 61


@pytest.mark.parametrize(
    "query",
    [
        "",
        "X-Amz-Date=invalid&X-Amz-Expires=30",
        "X-Amz-Date=20300317T174640Z&X-Amz-Expires=301",
        "X-Amz-Date=20300317T174640Z&X-Amz-Expires=30&X-Amz-Expires=30",
    ],
)
def test_unverifiable_signed_expiry_fails_closed(signing, query):
    clock, receipt, _, store = signing
    store.presign_exact_read = lambda *_args, **_kwargs: S3SignedRead(
        SecretStr("https://synthetic.invalid/object?" + query), "GET", ()
    )
    with pytest.raises(ApplicationError) as error:
        content_delivery._sign_source(
            store, receipt, start=None, end=None, capability_expires_at=clock[0] + 300
        )
    assert error.value.code == "content.resource.integrity.failed"
