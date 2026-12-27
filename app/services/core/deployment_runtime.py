"""Single-host App cohorts, resource locks and application-controlled drainage.

Enabled only by the installed Docker runtime. Local/embedded backends retain
normal startup. Locks live on the host's shared local filesystem, never in a
request database transaction. A live predecessor excludes destructive recovery;
its work is never stolen because a heartbeat or deployment deadline expired.
"""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar, copy_context
from functools import wraps
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import time
from uuid import uuid4

PROTOCOL = 1
_current = None
_work_owner: ContextVar[object | None] = ContextVar(
    "deployment_work_owner", default=None
)


class HostLock:
    """Cancellation-safe nonblocking OS lock; closing the handle releases it."""

    def __init__(self, path: Path, *, shared: bool = False):
        self.path, self.shared, self.handle = path, shared, None

    def acquire(self) -> bool:
        if self.handle is not None:
            return True
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd = os.open(
            self.path, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600
        )
        handle = os.fdopen(fd, "r+b", buffering=0)
        try:
            if os.name == "nt":
                import msvcrt

                if os.fstat(fd).st_size == 0:
                    handle.write(b"\0")
                handle.seek(0)
                mode = msvcrt.LK_NBRLCK if self.shared else msvcrt.LK_NBLCK
                msvcrt.locking(fd, mode, 1)
            else:
                import fcntl

                mode = fcntl.LOCK_SH if self.shared else fcntl.LOCK_EX
                fcntl.flock(fd, mode | fcntl.LOCK_NB)
        except (BlockingIOError, PermissionError):
            handle.close()
            return False
        except BaseException:
            handle.close()
            raise
        self.handle = handle
        return True

    def close(self):
        if self.handle is not None:
            self.handle.close()
            self.handle = None

    async def __aenter__(self):
        try:
            while not self.acquire():
                await asyncio.sleep(0.025)
            return self
        except BaseException:
            self.close()
            raise

    async def __aexit__(self, *_):
        self.close()


def current():
    return _current


def resource_lock(namespace: str, identity: str, *, shared: bool = False):
    runtime = current()
    if runtime is None:
        return asyncio.Lock()
    digest = hashlib.sha256(f"{namespace}:{identity}".encode()).hexdigest()
    return HostLock(runtime.root / "locks" / digest, shared=shared)


class ProducerPaused(asyncio.CancelledError):
    """End a scheduler at an iteration boundary without cancelling its work."""


async def producer_sleep(seconds):
    runtime = current()
    if runtime is None:
        await asyncio.sleep(seconds)
        return
    if runtime.background_paused:
        raise ProducerPaused
    try:
        await asyncio.wait_for(runtime._pause.wait(), timeout=max(seconds, 0.001))
    except TimeoutError:
        return
    raise ProducerPaused


async def producer_wait(signal: asyncio.Event, *, timeout: float | None) -> None:
    """Wait for a signal or deadline, or exit at a deployment pause."""
    runtime = current()
    if runtime is not None and runtime.background_paused:
        raise ProducerPaused
    if signal.is_set() or timeout == 0:
        return
    if runtime is None:
        try:
            await asyncio.wait_for(signal.wait(), timeout=timeout)
        except TimeoutError:
            pass
        return

    waiters = (
        asyncio.create_task(signal.wait()),
        asyncio.create_task(runtime._pause.wait()),
    )
    try:
        await asyncio.wait(
            waiters, timeout=timeout, return_when=asyncio.FIRST_COMPLETED
        )
    finally:
        for waiter in waiters:
            waiter.cancel()
        await asyncio.gather(*waiters, return_exceptions=True)
    if runtime.background_paused:
        raise ProducerPaused


def try_capacity(namespace: str, limit: int):
    """Reserve one host-wide slot; caller must close the returned handle."""
    for index in range(limit):
        lock = resource_lock("capacity", f"{namespace}:{index}")
        if lock.acquire():
            return lock
        lock.close()
    return None


def serialized(namespace, identity):
    """Keep the existing domain invariant across App processes, outside SQL."""

    def decorate(function):
        @wraps(function)
        async def run(*args, **kwargs):
            async with resource_lock(namespace, str(identity(*args, **kwargs))):
                return await function(*args, **kwargs)

        return run

    return decorate


@asynccontextmanager
async def try_resource_lock(namespace, identity):
    runtime = current()
    if runtime is None:
        yield True
        return
    lock = resource_lock(namespace, identity)
    acquired = lock.acquire()
    try:
        yield acquired
    finally:
        lock.close()


class DeploymentRuntime:
    def __init__(self, root: Path, slot: str, release: str, *, predecessor: str = ""):
        if not re.fullmatch(r"(?:app|blue|green)", slot):
            raise ValueError("Invalid deployment slot")
        self.root, self.slot, self.release = Path(root), slot, release
        self.predecessor = predecessor
        self.id = uuid4().hex
        self.phase = "starting"
        self.http = self.websockets = 0
        self.tasks: set[asyncio.Task] = set()
        self.background: set[asyncio.Task] = set()
        self.background_paused = False
        self._pause = asyncio.Event()
        self.ingress_retired = False
        self.recovered = False
        self.overlap = False
        self.changed = time.monotonic()
        self._live = HostLock(self.root / "instances" / f"{self.id}.lock")
        self._previous_factory = None
        self._factory = None
        self._native = set()
        self._owned_executor = ThreadPoolExecutor(thread_name_prefix="deployment-work")
        self._previous_executor_runner = None
        self._executor_runner = None
        self._anyio_runner = None
        self._previous_anyio_runner = None
        self._record = self.root / "instances" / f"{self.id}.json"
        self._background_factories = {}
        self.work_providers = []

    def _write(self):
        record = {
            "protocol": PROTOCOL,
            "instance_id": self.id,
            "slot": self.slot,
            "release": self.release,
            "phase": self.phase,
            "recovered": self.recovered,
            "clean_exit": self.phase == "stopped",
        }
        temporary = self._record.with_suffix(".tmp")
        with temporary.open("w", encoding="utf-8") as stream:
            json.dump(record, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, self._record)

    def peers(self):
        peers = []
        for record in self.root.joinpath("instances").glob("*.json"):
            if record == self._record:
                continue
            data = json.loads(record.read_text(encoding="utf-8"))
            if data.get("clean_exit"):
                continue
            lock = HostLock(record.with_suffix(".lock"))
            if lock.acquire():
                lock.close()
                peers.append({**data, "alive": False})
            else:
                peers.append({**data, "alive": True})
        return peers

    async def start(self):
        global _current
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        async with HostLock(self.root / "registry.lock"):
            peers = self.peers()
            predecessor_record = self.root / "instances" / f"{self.predecessor}.json"
            predecessor_clean = (
                self.predecessor
                and re.fullmatch(r"[0-9a-f]{32}", self.predecessor)
                and predecessor_record.is_file()
                and json.loads(predecessor_record.read_text()).get("clean_exit")
            )
            if self.predecessor and not (predecessor_clean and not peers):
                if (
                    len(peers) != 1
                    or peers[0].get("instance_id") != self.predecessor
                    or not peers[0]["alive"]
                    or not peers[0].get("recovered")
                    or peers[0].get("phase") != "serving"
                    or peers[0].get("protocol") != PROTOCOL
                    or peers[0].get("slot") == self.slot
                ):
                    raise RuntimeError(
                        "Predecessor is not a verified live serving instance"
                    )
                self.overlap = True
            elif any(peer["alive"] for peer in peers):
                raise RuntimeError("A live App requires an explicit predecessor")
            # A normal solo restart retains the existing crash-recovery contract.
            # An overlapping candidate never runs that recovery against live work.
            if not self._live.acquire():
                raise RuntimeError("Cannot acquire deployment identity")
            self._write()
            key = self.root / "control.key"
            try:
                fd = os.open(key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            except FileExistsError:
                pass
            else:
                with os.fdopen(fd, "w", encoding="ascii") as stream:
                    stream.write(secrets.token_hex(32))
        _current = self
        loop = asyncio.get_running_loop()
        self._previous_factory = loop.get_task_factory()

        def factory(loop, coro, context=None, **kwargs):
            context = context if context is not None else copy_context()
            if self._previous_factory is None:
                task = asyncio.Task(coro, loop=loop, context=context, **kwargs)
            else:
                task = self._previous_factory(loop, coro, context=context, **kwargs)
            if context.get(_work_owner) is self:
                self.tasks.add(task)
                self.changed = time.monotonic()
                task.add_done_callback(self._task_finished, context=context)
            return task

        self._factory = factory
        loop.set_task_factory(factory)
        self._previous_executor_runner = loop.run_in_executor

        def run_in_executor(executor, function, *args):
            if _work_owner.get() is not self:
                return self._previous_executor_runner(executor, function, *args)
            # The concurrent Future represents physical completion. Cancelling
            # its asyncio wrapper cannot make a running thread/process idle.
            future = (executor or self._owned_executor).submit(function, *args)
            self._native.add(future)
            self.changed = time.monotonic()
            future.add_done_callback(
                lambda done: loop.call_soon_threadsafe(self._native_finished, done)
            )
            return asyncio.wrap_future(future, loop=loop)

        self._executor_runner = run_in_executor
        loop.run_in_executor = run_in_executor
        import anyio.to_thread

        self._previous_anyio_runner = anyio.to_thread.run_sync

        async def run_sync(function, *args, **kwargs):
            if _work_owner.get() is not self:
                return await self._previous_anyio_runner(function, *args, **kwargs)
            worker = asyncio.create_task(
                self._previous_anyio_runner(function, *args, **kwargs)
            )
            try:
                return await asyncio.shield(worker)
            except asyncio.CancelledError:
                while not worker.done():
                    try:
                        await asyncio.shield(worker)
                    except asyncio.CancelledError:
                        continue
                    except Exception:
                        break
                if not worker.cancelled():
                    worker.exception()
                raise

        self._anyio_runner = run_sync
        anyio.to_thread.run_sync = run_sync

    def _task_finished(self, task):
        self.tasks.discard(task)
        self.changed = time.monotonic()

    def _native_finished(self, future):
        self._native.discard(future)
        self.changed = time.monotonic()

    def serving(self):
        self.recovered = True
        self.phase = "serving"
        if not self.overlap:
            for peer in self.peers():
                if not peer["alive"]:
                    record = self.root / "instances" / f"{peer['instance_id']}.json"
                    peer.pop("alive", None)
                    peer.update(clean_exit=True, phase="stopped")
                    record.write_text(json.dumps(peer), encoding="utf-8")
        self._write()

    async def pause_background(self):
        self.background_paused = True
        self._pause.set()
        tasks = tuple(self.background)
        if tasks:
            # Periodic producers finish their current cycle, then their managed
            # sleep exits. Never cancel an already admitted refresh/collection.
            await asyncio.gather(*tasks, return_exceptions=True)

    def resume_background(self):
        if not self.background_paused:
            return
        self.background_paused = False
        self._pause.clear()
        for name, factory in tuple(self._background_factories.items()):
            self.start_background(name, factory)

    def start_background(self, name, factory):
        self._background_factories[name] = factory

        async def run():
            # Independent producers stay off while a predecessor exists. They
            # resume after its acknowledged clean exit, never after mere timeout.
            while self.phase not in {"draining", "stopped"}:
                if self.background_paused:
                    return
                if self.peers():
                    try:
                        await producer_sleep(0.25)
                    except ProducerPaused:
                        return
                    continue
                async with resource_lock("producer", name):
                    if self.background_paused or self.peers():
                        continue
                    token = _work_owner.set(self)
                    try:
                        await factory()
                    except ProducerPaused:
                        return
                    finally:
                        _work_owner.reset(token)
                    return

        task = asyncio.create_task(run(), name=f"deployment:{name}")
        self.background.add(task)
        task.add_done_callback(self.background.discard)
        return task

    async def drain(self):
        if self.phase not in {"serving", "draining"}:
            raise ValueError("Instance is not serving")
        self.phase = "draining"
        self._write()
        await self.pause_background()
        self.changed = time.monotonic()

    def seal(self):
        if self.phase != "draining":
            raise ValueError("Only a draining instance can seal admission")
        self.ingress_retired = True
        self.changed = time.monotonic()

    @contextmanager
    def own_work(self):
        token = _work_owner.set(self)
        try:
            yield
        finally:
            _work_owner.reset(token)

    def snapshot(self):
        tasks = set(self.tasks)
        resources = sum(not future.done() for future in self._native)
        for provider in self.work_providers:
            state = provider()
            tasks.update(state["tasks"])
            resources += state["resources"]
        pending = sum(not task.done() for task in tasks)
        idle = self.http == self.websockets == pending == resources == 0
        return {
            "protocol": PROTOCOL,
            "instance_id": self.id,
            "slot": self.slot,
            "release": self.release,
            "phase": self.phase,
            "overlap": self.overlap,
            "http_active": self.http,
            "websocket_active": self.websockets,
            "background_jobs": pending,
            "resource_work": resources,
            "producers_active": sum(not task.done() for task in self.background),
            "ingress_retired": self.ingress_retired,
            "can_stop": bool(
                self.phase == "draining"
                and self.ingress_retired
                and idle
                and not self.background
                and time.monotonic() - self.changed >= 0.25
            ),
        }

    async def close(self):
        global _current
        await self.pause_background()
        loop = asyncio.get_running_loop()
        if self._native:
            await asyncio.gather(
                *(
                    asyncio.wrap_future(future, loop=loop)
                    for future in tuple(self._native)
                ),
                return_exceptions=True,
            )
        if loop.get_task_factory() is self._factory:
            loop.set_task_factory(self._previous_factory)
        if loop.run_in_executor is self._executor_runner:
            loop.run_in_executor = self._previous_executor_runner
        import anyio.to_thread

        if anyio.to_thread.run_sync is self._anyio_runner:
            anyio.to_thread.run_sync = self._previous_anyio_runner
        await loop.run_in_executor(None, self._owned_executor.shutdown, True)
        self.phase = "stopped"
        self._write()
        self._live.close()
        if _current is self:
            _current = None


@asynccontextmanager
async def deployment_lifespan(config):
    global _current
    root = os.environ.get("LUMORA_DEPLOYMENT_ROOT", "").strip()
    if not root:
        yield None
        return
    if (
        config.NOQUITLINGO_EMBEDDED_BACKEND
        or config.NOQUITLINGO_LOCAL_DATABASE_PATH.strip()
        or not str(config.DATABASE_URL).startswith("postgresql")
    ):
        raise RuntimeError("Managed App cohorts require hosted PostgreSQL")
    runtime = DeploymentRuntime(
        Path(root),
        os.environ.get("LUMORA_DEPLOYMENT_SLOT", "app"),
        config.RELEASE_VERSION,
        predecessor=os.environ.get("LUMORA_DEPLOYMENT_PREDECESSOR", ""),
    )
    await runtime.start()
    try:
        yield runtime
    except BaseException:
        # Leave an unclean record if the enclosing teardown failed. Releasing a
        # process lock alone does not certify completion of physical work.
        await runtime.pause_background()
        loop = asyncio.get_running_loop()
        if loop.get_task_factory() is runtime._factory:
            loop.set_task_factory(runtime._previous_factory)
        if loop.run_in_executor is runtime._executor_runner:
            loop.run_in_executor = runtime._previous_executor_runner
        import anyio.to_thread

        if anyio.to_thread.run_sync is runtime._anyio_runner:
            anyio.to_thread.run_sync = runtime._previous_anyio_runner
        runtime._owned_executor.shutdown(wait=False)
        runtime._live.close()
        if _current is runtime:
            _current = None
        raise
    else:
        await runtime.close()


class DeploymentMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        runtime = current()
        kind = scope["type"]
        path = scope.get("path", "")
        if runtime is None or kind not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return
        if path.startswith("/_deployment/") or path in {"/readyz", "/health"}:
            await self.app(scope, receive, send)
            return
        if runtime.ingress_retired:
            if kind == "websocket":
                await send({"type": "websocket.close", "code": 1012})
            else:
                from starlette.responses import JSONResponse

                await JSONResponse(
                    {"error": "deployment.instance_retired"},
                    status_code=503,
                    headers={"Retry-After": "1", "Cache-Control": "no-store"},
                )(scope, receive, send)
            return
        if kind == "http":
            runtime.http += 1
        else:
            runtime.websockets += 1
        runtime.changed = time.monotonic()
        token = _work_owner.set(runtime)
        try:
            await self.app(scope, receive, send)
        finally:
            _work_owner.reset(token)
            if kind == "http":
                runtime.http -= 1
            else:
                runtime.websockets -= 1
            runtime.changed = time.monotonic()
