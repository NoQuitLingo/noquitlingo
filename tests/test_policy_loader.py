"""Public plugin contract. No deployment-specific policy or rule files."""

from textwrap import dedent

import pytest
from fastapi import FastAPI, Request

from app.config import settings
from app.services.core.observability import ApplicationError
from app.services.policy import registration_admission
from app.services.policy.loader import policy_lifespan


def request_for(app):
    return Request(
        {
            "type": "http",
            "app": app,
            "client": ("::ffff:192.0.2.7", 1234),
            "headers": [(b"x-forwarded-for", b"192.0.2.99")],
        }
    )


async def test_worker_owns_plugin_and_passes_only_resolved_peer(tmp_path, monkeypatch):
    plugin = tmp_path / "example.py"
    plugin.write_text(
        dedent("""\
            from contextlib import asynccontextmanager
            from app.services.policy.contract import Decision

            class Provider:
                closed = False
                async def admit(self, *, event, context, db):
                    self.call = (event, context.client_ip, db)
                    return Decision()

            @asynccontextmanager
            async def open_policy():
                provider = Provider()
                try:
                    yield provider
                finally:
                    provider.closed = True

            API_VERSION = 1
        """),
        encoding="utf-8",
    )
    monkeypatch.setattr(settings, "POLICY_PLUGIN_PATH", str(plugin))
    app = FastAPI()
    db = object()
    async with policy_lifespan(app):
        provider = app.state.policy
        admit = registration_admission(request_for(app))
        assert admit is not None
        await admit(db)
        assert provider.call == ("registration", "192.0.2.7", db)
        assert not provider.closed
    assert provider.closed


@pytest.mark.parametrize(
    "source",
    [
        "API_VERSION = 2",
        "raise ValueError('private')",
        dedent("""\
            from contextlib import asynccontextmanager
            API_VERSION = 1
            @asynccontextmanager
            async def open_policy():
                yield None
                raise RuntimeError('private cleanup failure')
        """),
    ],
    ids=["incompatible", "import-error", "invalid-provider-and-cleanup-error"],
)
async def test_broken_plugin_does_not_disable_admission(
    tmp_path, monkeypatch, caplog, source
):
    path = tmp_path / "broken.py"
    path.write_text(source, encoding="utf-8")
    monkeypatch.setattr(settings, "POLICY_PLUGIN_PATH", str(path))
    app = FastAPI()
    async with policy_lifespan(app):
        admit = registration_admission(request_for(app))
        assert admit is not None
        with pytest.raises(ApplicationError) as error:
            await admit(object())
        assert error.value.status_code == 503
    assert "private" not in caplog.text
