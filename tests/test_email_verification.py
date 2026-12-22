"""Resend transport and safe configuration contracts."""

import json

import httpx
from pydantic import SecretStr
import pytest

from app.config import settings
from app.services.core.email_verification import (
    deliver_verification_code,
    email_verification_available,
)
from app.services.core.observability import ApplicationError


@pytest.fixture
def configured(monkeypatch):
    monkeypatch.setattr(settings, "AUTH_EMAIL_VERIFICATION_ENABLED", True)
    monkeypatch.setattr(
        settings, "AUTH_EMAIL_FROM", "NoQuitLingo <no-reply@auth.example.com>"
    )
    monkeypatch.setattr(settings, "RESEND_API_KEY", SecretStr("re_synthetic"))
    monkeypatch.setattr(
        settings, "SECRET_KEY", "synthetic-test-secret-not-for-production"
    )
    monkeypatch.setattr(settings, "DEBUG", False)


def test_missing_or_unsafe_mail_configuration_fails_closed(configured, monkeypatch):
    assert email_verification_available()
    for setting, value in (
        ("RESEND_API_KEY", SecretStr("")),
        ("AUTH_EMAIL_FROM", "not-an-address"),
        ("AUTH_EMAIL_FROM", "test@example.com\nBcc: other@example.com"),
        ("SECRET_KEY", "dev-secret-key-change-in-production-use-openssl-rand-hex-32"),
        ("AUTH_EMAIL_VERIFICATION_ENABLED", False),
    ):
        with monkeypatch.context() as patch:
            patch.setattr(settings, setting, value)
            assert not email_verification_available()


@pytest.mark.asyncio
@pytest.mark.parametrize("outcome", ["ok", "rejected", "invalid", "timeout"])
async def test_resend_payload_receipt_and_safe_failures(
    configured, monkeypatch, outcome
):
    requests = []

    async def handle(request):
        requests.append(request)
        if outcome == "timeout":
            raise httpx.ReadTimeout("sensitive-provider-detail", request=request)
        if outcome == "rejected":
            return httpx.Response(429, json={"message": "sensitive-provider-detail"})
        return httpx.Response(200, json={"id": "mail-123"} if outcome == "ok" else {})

    client = httpx.AsyncClient
    monkeypatch.setattr(
        "app.services.core.email_verification.httpx.AsyncClient",
        lambda **kwargs: client(transport=httpx.MockTransport(handle), **kwargs),
    )
    if outcome == "ok":
        await deliver_verification_code(
            "person@example.com", "012345", "synthetic-nonce"
        )
    else:
        with pytest.raises(ApplicationError) as error:
            await deliver_verification_code(
                "person@example.com", "012345", "synthetic-nonce"
            )
        assert error.value.status_code == 503
        assert "sensitive-provider-detail" not in str(error.value)
        assert "012345" not in str(error.value)
    request = requests[0]
    assert str(request.url) == "https://api.resend.com/emails"
    assert request.headers["Authorization"] == "Bearer re_synthetic"
    assert request.headers["Idempotency-Key"] == "email-verification/synthetic-nonce"
    payload = json.loads(request.content)
    assert payload["to"] == ["person@example.com"]
    assert payload["from"] == "NoQuitLingo <no-reply@auth.example.com>"
    assert payload["subject"] == "Your NoQuitLingo verification code"
    assert "012345" in payload["text"]
