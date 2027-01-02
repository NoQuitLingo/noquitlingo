"""Public plugin contract. No deployment-specific policy or rule files."""

from textwrap import dedent

import pytest
from fastapi import FastAPI, Request

from app.config import settings
from app.services.core.observability import ApplicationError
from app.services.policy import registration_admission, wordbook_limits
from app.services.policy.contract import Policies, UploadLimits, WordbookLimits
from app.services.content.upload.errors import ContentUploadModuleError
from app.services.content.upload.quota import intake_limits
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


async def test_worker_owns_plugin_and_passes_resolved_peer(tmp_path, monkeypatch):
    plugin = tmp_path / "example.py"
    plugin.write_text(
        dedent("""\
            from contextlib import asynccontextmanager
            from app.services.policy.contract import Decision, Policies

            API_VERSION = 2

            class Provider:
                closed = False
                async def admit(self, *, event, context, db):
                    assert context.client_ip == "192.0.2.7"
                    db.append((event, self))
                    return Decision()

            @asynccontextmanager
            async def open_policy():
                provider = Provider()
                try:
                    yield Policies(registration=provider)
                finally:
                    provider.closed = True
        """),
        encoding="utf-8",
    )
    monkeypatch.setattr(settings, "POLICY_PLUGIN_PATH", str(plugin))
    app = FastAPI()
    calls = []
    async with policy_lifespan(app):
        admit = registration_admission(request_for(app))
        assert admit is not None
        await admit(calls, email="user@example.org", invitation_applied=False)
        [(event, provider)] = calls
        assert event == "registration"
        assert not provider.closed
    assert provider.closed


@pytest.mark.parametrize(
    "source",
    [
        dedent("""\
            import pytest
            API_VERSION = 1
            def open_policy():
                pytest.fail("An unsupported plugin must not be opened")
        """),
        "raise ValueError('private')",
        dedent("""\
            from contextlib import asynccontextmanager
            API_VERSION = 2
            @asynccontextmanager
            async def open_policy():
                yield None
                raise RuntimeError('private cleanup failure')
        """),
        dedent("""\
            from contextlib import asynccontextmanager
            from app.services.policy.contract import Policies
            API_VERSION = 2
            class Provider:
                async def admit(self, *, context):
                    pass
            @asynccontextmanager
            async def open_policy():
                yield Policies(registration=Provider())
        """),
    ],
    ids=[
        "incompatible",
        "import-error",
        "invalid-provider-and-cleanup-error",
        "wrong-admission-signature",
    ],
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
            await admit(object(), email="user@example.org", invitation_applied=False)
        assert error.value.status_code == 503
    monkeypatch.setattr(settings, "POLICY_REQUIRED_OPERATIONS", "registration")
    with pytest.raises(RuntimeError, match="Required policy unavailable"):
        async with policy_lifespan(app):
            pytest.fail("A broken required provider must prevent startup")
    assert "private" not in caplog.text


@pytest.mark.parametrize("override", ["None", "object()"])
async def test_mandatory_upload_provider_must_be_present_and_usable(
    tmp_path, monkeypatch, override
):
    path = tmp_path / "uploads.py"
    path.write_text(
        dedent(f"""\
        from contextlib import asynccontextmanager
        from app.services.policy.contract import Policies
        API_VERSION = 2

        @asynccontextmanager
        async def open_policy():
            yield Policies(uploads={override})
    """),
        encoding="utf-8",
    )
    monkeypatch.setattr(settings, "POLICY_PLUGIN_PATH", str(path))
    monkeypatch.setattr(settings, "POLICY_REQUIRED_OPERATIONS", "uploads")
    with pytest.raises(RuntimeError, match="Required policy unavailable"):
        async with policy_lifespan(FastAPI()):
            pytest.fail("Missing or malformed mandatory upload policy")


def test_upload_override_defaults_safety_bounds_and_failure(monkeypatch):
    monkeypatch.setattr(settings, "POLICY_PLUGIN_PATH", "")
    monkeypatch.setattr(settings, "CONTENT_UPLOAD_MAX_BYTES", 17)
    for policies in (None, Policies()):
        limits = intake_limits(settings, policies, "actor", "reading")
        assert limits.max_bytes == 17 and limits.max_per_month is None

    class Provider:
        def upload_limits(self, *, actor_id, content_kind):
            assert content_kind == "reading"
            return (
                UploadLimits(max_bytes=22, max_per_month=2)
                if actor_id == "actor"
                else UploadLimits(max_bytes=False)
            )

    policies = Policies(uploads=Provider())
    limits = intake_limits(settings, policies, "actor", "reading")
    assert (limits.max_bytes, limits.max_per_month) == (17, 2)
    monkeypatch.setattr(settings, "POLICY_PLUGIN_PATH", "configured")
    for provider in (None, policies):
        with pytest.raises(ContentUploadModuleError) as exc:
            intake_limits(settings, provider, "another", "reading")
        assert exc.value.status_code == 503
        assert (
            intake_limits(settings, provider, "local:profile", "reading").max_per_month
            is None
        )


async def test_wordbook_only_plugin_is_scoped_to_the_actor(tmp_path, monkeypatch):
    path = tmp_path / "limits.py"
    path.write_text(
        dedent("""\
        from contextlib import asynccontextmanager
        from dataclasses import replace
        from app.services.policy.contract import Policies
        API_VERSION = 2

        class Books:
            def limits(self, *, context, defaults):
                return replace(defaults, max_books_per_user=int(context.actor_id))

        @asynccontextmanager
        async def open_policy():
            yield Policies(wordbook=Books())
    """),
        encoding="utf-8",
    )
    monkeypatch.setattr(settings, "POLICY_PLUGIN_PATH", str(path))
    monkeypatch.setattr(settings, "POLICY_REQUIRED_OPERATIONS", "wordbook")
    app = FastAPI()
    request = request_for(app)
    defaults = WordbookLimits(10, 50, 100)
    async with policy_lifespan(app):
        assert registration_admission(request) is None
        assert wordbook_limits(request, "2", "en", defaults) == WordbookLimits(
            2, 50, 100
        )
        with pytest.raises(ApplicationError) as error:
            wordbook_limits(request, "-1", "en", defaults)
        assert error.value.status_code == 503
    monkeypatch.setattr(settings, "POLICY_REQUIRED_OPERATIONS", "registration")
    with pytest.raises(RuntimeError, match="Required policy unavailable"):
        async with policy_lifespan(app):
            pytest.fail("A missing required override must prevent startup")


async def test_invalid_wordbook_override_only_blocks_its_own_operation(
    tmp_path, monkeypatch
):
    path = tmp_path / "async_limits.py"
    path.write_text(
        dedent("""\
        from contextlib import asynccontextmanager
        from app.services.policy.contract import Policies
        API_VERSION = 2

        class Books:
            async def limits(self, *, context, defaults):
                return defaults

        @asynccontextmanager
        async def open_policy():
            yield Policies(wordbook=Books())
    """),
        encoding="utf-8",
    )
    monkeypatch.setattr(settings, "POLICY_PLUGIN_PATH", str(path))
    app = FastAPI()
    async with policy_lifespan(app):
        request = request_for(app)
        assert registration_admission(request) is None
        with pytest.raises(ApplicationError) as error:
            wordbook_limits(request, "actor", "en", WordbookLimits(10, 50, 100))
        assert error.value.status_code == 503
    monkeypatch.setattr(settings, "POLICY_REQUIRED_OPERATIONS", "wordbook")
    with pytest.raises(RuntimeError, match="Required policy unavailable"):
        async with policy_lifespan(app):
            pytest.fail("An unusable required override must prevent startup")
