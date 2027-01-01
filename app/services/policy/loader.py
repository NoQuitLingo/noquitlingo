"""Load one trusted Python file at worker startup, never from request data."""

import asyncio
import importlib.util
import inspect
import logging
import sys
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path

from fastapi import FastAPI

from app.config import settings
from app.services.core.observability import log_event
from app.services.policy.contract import POLICY_API_VERSION, Policies

logger = logging.getLogger(__name__)


class _Unavailable:
    """An invalid override fails closed without disabling its siblings."""

    async def admit(self, *, event, context, db):
        raise RuntimeError

    def limits(self, *, context, defaults):
        raise RuntimeError

    def upload_limits(self, *, actor_id, content_kind):
        raise RuntimeError


def _valid(method, *, asynchronous: bool, **kwargs) -> bool:
    try:
        inspect.signature(method).bind(**kwargs)
    except (TypeError, ValueError):
        return False
    return inspect.iscoroutinefunction(method) == asynchronous


async def _load(path: Path, stack: AsyncExitStack) -> Policies:
    if not path.is_absolute() or path.suffix != ".py":
        raise ValueError("Expected an absolute Python file path")
    name = f"_noquitlingo_policy_{id(stack)}"
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError("Missing policy loader")
    module = importlib.util.module_from_spec(spec)
    # Keep module-level dataclasses and annotations resolvable without touching sys.path.
    sys.modules[name] = module
    stack.callback(sys.modules.pop, name, None)
    await asyncio.to_thread(spec.loader.exec_module, module)
    version = getattr(module, "API_VERSION", None)
    if type(version) is not int or version != POLICY_API_VERSION:
        raise ValueError("Unsupported policy API")
    policy = await stack.enter_async_context(module.open_policy())
    if not isinstance(policy, Policies):
        raise TypeError("Expected policy overrides")
    registration, wordbook = policy.registration, policy.wordbook
    if registration is not None and not _valid(
        getattr(registration, "admit", None),
        asynchronous=True,
        event="registration",
        context=None,
        db=None,
    ):
        registration = _Unavailable()
    if wordbook is not None and not _valid(
        getattr(wordbook, "limits", None),
        asynchronous=False,
        context=None,
        defaults=None,
    ):
        wordbook = _Unavailable()
    uploads = policy.uploads
    if uploads is not None and not _valid(
        getattr(uploads, "upload_limits", None),
        asynchronous=False,
        actor_id=None,
        content_kind=None,
    ):
        uploads = _Unavailable()
    return Policies(registration=registration, wordbook=wordbook, uploads=uploads)


async def _close(stack: AsyncExitStack) -> None:
    try:
        await stack.aclose()
    except Exception:
        log_event(logger, "policy.close_failed", level=logging.ERROR)


@asynccontextmanager
async def open_policies():
    """One policy owner for both application workers and offline imports."""
    policies = None
    required = {
        name.strip()
        for name in settings.POLICY_REQUIRED_OPERATIONS.split(",")
        if name.strip()
    }
    stack = AsyncExitStack()
    try:
        if settings.POLICY_PLUGIN_PATH:
            try:
                policies = await _load(Path(settings.POLICY_PLUGIN_PATH), stack)
            except Exception:
                # Fail only protected operations. Import errors can contain private data.
                await _close(stack)
                log_event(logger, "policy.load_failed", level=logging.ERROR)
        # Require named overrides before allowing a managed worker to serve.
        operations = {"registration", "wordbook", "uploads"}
        available = set()
        for name in operations:
            override = getattr(policies, name, None)
            if isinstance(override, _Unavailable):
                log_event(
                    logger,
                    "policy.invalid_override",
                    level=logging.ERROR,
                    fields={"operation": name},
                )
            elif override is not None:
                available.add(name)
        if not required <= available:
            raise RuntimeError("Required policy unavailable")
        yield policies
    finally:
        # Do not pass application exceptions through plugin cleanup.
        await _close(stack)


@asynccontextmanager
async def policy_lifespan(app: FastAPI):
    app.state.policies = None
    async with open_policies() as policies:
        app.state.policies = policies
        try:
            yield
        finally:
            app.state.policies = None
