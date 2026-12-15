"""Load one trusted Python file at worker startup, never from request data."""

import asyncio
import importlib.util
import logging
import sys
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path

from fastapi import FastAPI

from app.config import settings
from app.services.core.observability import log_event
from app.services.policy.contract import Policy

logger = logging.getLogger(__name__)


async def _load(path: Path, stack: AsyncExitStack) -> Policy:
    if not path.is_absolute() or path.suffix != ".py":
        raise ValueError("Expected an absolute Python file path")
    name = f"_lumora_policy_{id(stack)}"
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError("Missing policy loader")
    module = importlib.util.module_from_spec(spec)
    # Keep module-level dataclasses and annotations resolvable without touching sys.path.
    sys.modules[name] = module
    stack.callback(sys.modules.pop, name, None)
    await asyncio.to_thread(spec.loader.exec_module, module)
    version = getattr(module, "API_VERSION", None)
    if type(version) is not int or version != 1:
        raise ValueError("Unsupported policy API")
    policy = await stack.enter_async_context(module.open_policy())
    if not callable(getattr(policy, "admit", None)):
        raise TypeError("Missing admission method")
    return policy


async def _close(stack: AsyncExitStack) -> None:
    try:
        await stack.aclose()
    except Exception:
        log_event(logger, "policy.close_failed", level=logging.ERROR)


@asynccontextmanager
async def policy_lifespan(app: FastAPI):
    app.state.policy = None
    stack = AsyncExitStack()
    try:
        if settings.POLICY_PLUGIN_PATH:
            try:
                app.state.policy = await _load(Path(settings.POLICY_PLUGIN_PATH), stack)
            except Exception:
                # Fail only protected operations. Import errors can contain private data.
                await _close(stack)
                log_event(logger, "policy.load_failed", level=logging.ERROR)
        yield
    finally:
        # Do not pass application exceptions through plugin cleanup.
        app.state.policy = None
        await _close(stack)
