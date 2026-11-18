"""Bounded file store for internal, removable Preview diagnostics."""

from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
from threading import Lock
from typing import Any
from uuid import UUID, uuid4

from app.config import settings
from app.models.core.preview_diagnostics_schemas import (
    PreviewDiagnosticStored,
    PreviewDiagnosticSummary,
    PreviewDiagnosticUpload,
)


MAX_SNAPSHOT_BYTES = 128 * 1024
MAX_SESSIONS_PER_USER = 30
MAX_SESSIONS_GLOBAL = 200
RETENTION_DAYS = 14
RATE_LIMIT_PER_MINUTE = 30


class PreviewDiagnosticsRateLimitedError(RuntimeError):
    pass


class PreviewDiagnosticsTooLargeError(ValueError):
    pass


class PreviewDiagnosticsStore:
    def __init__(self, root: Path | None = None) -> None:
        self._root = root
        self._lock = Lock()
        self._uploads: dict[int, deque[datetime]] = defaultdict(deque)

    @property
    def root(self) -> Path:
        return self._root or (settings.home_dir / "diagnostics" / "preview-v1")

    def erase_user(self, user_id: int) -> None:
        import shutil

        with self._lock:
            root = self._user_dir(user_id)
            if any(
                part.is_symlink() or getattr(part, "is_junction", lambda: False)()
                for part in (root, *root.parents)
            ):
                raise RuntimeError("Invalid diagnostic directory")
            shutil.rmtree(root, ignore_errors=False) if root.exists() else None
            self._uploads.pop(user_id, None)

    def _user_dir(self, user_id: int) -> Path:
        return self.root / str(int(user_id))

    def _path(self, user_id: int, session_id: UUID) -> Path:
        return self._user_dir(user_id) / f"{session_id}.json"

    def _check_rate_limit(self, user_id: int, now: datetime) -> None:
        cutoff = now - timedelta(minutes=1)
        uploads = self._uploads[user_id]
        while uploads and uploads[0] < cutoff:
            uploads.popleft()
        if len(uploads) >= RATE_LIMIT_PER_MINUTE:
            raise PreviewDiagnosticsRateLimitedError
        uploads.append(now)

    @staticmethod
    def _load(path: Path) -> dict[str, Any] | None:
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            return raw if isinstance(raw, dict) else None
        except (OSError, ValueError, TypeError):
            return None

    @staticmethod
    def _summary_from_envelope(envelope: dict[str, Any]):
        return PreviewDiagnosticSummary.model_validate(envelope["summary"])

    def save(
        self,
        *,
        user_id: int,
        snapshot: PreviewDiagnosticUpload,
    ) -> PreviewDiagnosticSummary:
        now = datetime.now(timezone.utc)
        payload = snapshot.model_dump(mode="json")
        summary = PreviewDiagnosticSummary(
            session_id=snapshot.session_id,
            user_id=user_id,
            module=snapshot.module,
            subject_hash=snapshot.subject_hash,
            subject_type=snapshot.subject_type,
            started_at=snapshot.started_at,
            captured_at=snapshot.captured_at,
            received_at=now,
            upload_sequence=snapshot.upload_sequence,
            event_count=len(snapshot.events),
            app_version=snapshot.app.version,
            app_build=snapshot.app.build,
            server_release=(os.getenv("RELEASE_VERSION") or "").strip() or None,
        )
        envelope = {
            "summary": summary.model_dump(mode="json"),
            "snapshot": payload,
        }
        encoded = json.dumps(envelope, ensure_ascii=True, separators=(",", ":")).encode(
            "utf-8"
        )
        if len(encoded) > MAX_SNAPSHOT_BYTES:
            raise PreviewDiagnosticsTooLargeError

        with self._lock:
            from app.services.core.account_write_guard import (
                is_erased_subject,
                account_deleted_error,
            )

            if is_erased_subject(user_id):
                raise account_deleted_error()
            self._check_rate_limit(user_id, now)
            path = self._path(user_id, snapshot.session_id)
            existing = self._load(path) if path.exists() else None
            if existing:
                try:
                    existing_summary = self._summary_from_envelope(existing)
                except (KeyError, ValueError, TypeError):
                    existing_summary = None
                if existing_summary and (
                    existing_summary.upload_sequence > snapshot.upload_sequence
                    or (
                        existing_summary.upload_sequence == snapshot.upload_sequence
                        and existing_summary.captured_at >= snapshot.captured_at
                    )
                ):
                    return existing_summary

            path.parent.mkdir(parents=True, exist_ok=True)
            temporary = path.with_name(f".{path.name}.{uuid4().hex}.tmp")
            try:
                temporary.write_bytes(encoded)
                temporary.replace(path)
            finally:
                temporary.unlink(missing_ok=True)
            self._prune_locked(now)
        return summary

    def _all_files(self) -> list[Path]:
        if not self.root.exists():
            return []
        return [path for path in self.root.glob("*/*.json") if path.is_file()]

    def _prune_locked(self, now: datetime) -> None:
        cutoff = now.timestamp() - RETENTION_DAYS * 24 * 60 * 60
        files = self._all_files()
        for path in files:
            try:
                if path.stat().st_mtime < cutoff:
                    path.unlink(missing_ok=True)
            except OSError:
                continue

        for user_dir in self.root.glob("*") if self.root.exists() else []:
            if not user_dir.is_dir():
                continue
            user_files = sorted(
                user_dir.glob("*.json"),
                key=lambda candidate: candidate.stat().st_mtime,
                reverse=True,
            )
            for path in user_files[MAX_SESSIONS_PER_USER:]:
                path.unlink(missing_ok=True)

        global_files = sorted(
            self._all_files(),
            key=lambda candidate: candidate.stat().st_mtime,
            reverse=True,
        )
        for path in global_files[MAX_SESSIONS_GLOBAL:]:
            path.unlink(missing_ok=True)

    def list(
        self,
        *,
        user_id: int | None,
        limit: int,
        module: str | None = None,
    ) -> list[PreviewDiagnosticSummary]:
        with self._lock:
            self._prune_locked(datetime.now(timezone.utc))
            files = (
                list(self._user_dir(user_id).glob("*.json"))
                if user_id is not None and self._user_dir(user_id).exists()
                else self._all_files()
                if user_id is None
                else []
            )
            files.sort(key=lambda candidate: candidate.stat().st_mtime, reverse=True)
            summaries: list[PreviewDiagnosticSummary] = []
            for path in files:
                envelope = self._load(path)
                if not envelope:
                    continue
                try:
                    summary = self._summary_from_envelope(envelope)
                except (KeyError, ValueError, TypeError):
                    continue
                if module is not None and summary.module != module:
                    continue
                summaries.append(summary)
                if len(summaries) >= limit:
                    break
            return summaries

    def get(self, *, user_id: int, session_id: UUID) -> PreviewDiagnosticStored | None:
        with self._lock:
            self._prune_locked(datetime.now(timezone.utc))
            envelope = self._load(self._path(user_id, session_id))
        if not envelope:
            return None
        try:
            return PreviewDiagnosticStored.model_validate(envelope)
        except (ValueError, TypeError):
            return None

    def find_any(self, session_id: UUID) -> PreviewDiagnosticStored | None:
        with self._lock:
            self._prune_locked(datetime.now(timezone.utc))
            matches = list(self.root.glob(f"*/{session_id}.json"))
            envelope = self._load(matches[0]) if matches else None
        if not envelope:
            return None
        try:
            return PreviewDiagnosticStored.model_validate(envelope)
        except (ValueError, TypeError):
            return None


preview_diagnostics_store = PreviewDiagnosticsStore()
