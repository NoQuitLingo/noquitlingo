import ssl
from unittest.mock import Mock

import httpx
import pytest

from app.config import settings
from app.core.outbound_tls import verified_public_tls_context
from app.services.core import social_providers


@pytest.mark.asyncio
async def test_social_clients_share_verified_trust_but_not_cookies(monkeypatch):
    # The media override must never relax verification on an identity exchange.
    monkeypatch.setattr(settings, "OUTBOUND_SSL_VERIFY", False)
    context = verified_public_tls_context()
    assert context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED
    factory = Mock(wraps=httpx.AsyncClient)
    monkeypatch.setattr(httpx, "AsyncClient", factory)

    async with social_providers._http() as first, social_providers._http() as second:
        first.cookies.set("example", "first")
        assert "example" not in second.cookies
    first_call, second_call = factory.call_args_list
    for options in (first_call.kwargs, second_call.kwargs):
        assert options["verify"] is context
        assert options["trust_env"] is False
