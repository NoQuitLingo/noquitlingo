"""Read-only, per-process side of an operator-controlled usage policy switch.

The writer stages a complete immutable version on a shared local filesystem,
prepares it on every worker, then atomically replaces `active`. No watcher,
public endpoint, database version table or reload of executable code is needed.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable
from pathlib import Path

from app.services.usage.configuration import (
    ConfigurationError,
    UsageConfiguration,
    load_configuration,
)
from app.services.usage.service import UsageService, usage_error

_REVISION = re.compile(r"[0-9a-f]{64}")
_FILES = ("provider-prices.json", "usage-fx.json", "usage-free-v1.json")


def _revision(service: UsageService | None) -> str | None:
    return service.configuration.content_hash if service is not None else None


class UsagePolicyManager:
    def __init__(
        self,
        root: Path,
        build: Callable[[UsageConfiguration], UsageService],
        validate: Callable[[UsageConfiguration], None],
    ):
        self.root = root
        self.build = build
        self.validate = validate
        self._lock = asyncio.Lock()
        self._active: UsageService | None = None
        self._prepared: UsageService | None = None
        self._previous: UsageService | None = None

    def _marker(self) -> str | None:
        # This short local read is the fence at paid admission, not a background
        # poll. A lost mount must never silently revert to static/default limits.
        if not self.root.is_absolute():
            return None
        marker = self.root / "active"
        try:
            if self.root.is_symlink() or marker.is_symlink() or not marker.is_file():
                return None
            with marker.open("rb") as source:
                raw = source.read(67)
        except OSError:
            return None
        if not re.fullmatch(rb"[0-9a-f]{64}(?:\r?\n)?", raw):
            return None
        return raw.rstrip().decode("ascii")

    def require_revision(self, revision: str) -> None:
        # Called under the ledger lock, only for new work. Cleanup and receipts
        # for previously submitted work must remain possible during a switch.
        if self._marker() != revision:
            raise usage_error("temporarily_unavailable")

    def _load(self, revision: str) -> UsageConfiguration:
        if not self.root.is_absolute() or not _REVISION.fullmatch(revision):
            raise ConfigurationError("invalid usage revision")
        versions = self.root / "versions"
        directory = versions / revision
        if (
            self.root.is_symlink()
            or versions.is_symlink()
            or directory.is_symlink()
            or not directory.is_dir()
            or {item.name for item in directory.iterdir()} != set(_FILES)
            or any(
                (directory / name).is_symlink() or not (directory / name).is_file()
                for name in _FILES
            )
        ):
            raise ConfigurationError("invalid usage bundle")
        config = load_configuration(directory)
        if config.content_hash != revision:
            raise ConfigurationError("usage revision mismatch")
        self.validate(config)
        return config

    def load_initial(self) -> None:
        revision = self._marker()
        if revision is None:
            raise ConfigurationError("no active usage revision")
        self._active = self.build(self._load(revision))

    @property
    def service(self) -> UsageService:
        # A prepared worker can serve the new version as soon as the shared
        # pointer switches, even while the operator is collecting acknowledgments.
        prepared = self._prepared
        if prepared is not None and _revision(prepared) == self._marker():
            return prepared
        if self._active is None:
            raise usage_error("temporarily_unavailable")
        return self._active

    async def control(self, action: str, revision: str | None) -> dict[str, str | None]:
        async with self._lock:
            if action == "usage-status" and revision is None:
                pass
            elif not revision or not _REVISION.fullmatch(revision):
                raise ConfigurationError("invalid usage revision")
            elif action == "usage-prepare":
                candidate = await asyncio.to_thread(self._load, revision)
                self._prepared = self.build(candidate)
            elif action == "usage-activate":
                candidate = next(
                    (
                        item
                        for item in (self._prepared, self._active, self._previous)
                        if _revision(item) == revision
                    ),
                    None,
                )
                if candidate is None or self._marker() != revision:
                    raise ConfigurationError("usage revision not ready")
                self.validate(candidate.configuration)
                if _revision(self._active) != revision:
                    self._previous = self._active
                    self._active = candidate
                self._prepared = None
            else:
                raise ConfigurationError("unsupported usage action")
            return {
                "active_revision": _revision(self._active),
                "prepared_revision": _revision(self._prepared),
            }
