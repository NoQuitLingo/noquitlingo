from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from noquitlingo_dictionary.compilers.html_artifact import HtmlArtifactCompileProgress
from noquitlingo_dictionary.compilers.import_plan import run_import_plan
from noquitlingo_dictionary.compilers.local_discovery import build_import_plan_report
from noquitlingo_dictionary.schemas.artifact import validate_source_id

from ..config import settings
from .source_registry_service import dictionary_source_registry


LocalImportResourcePolicy = Literal["skip", "sidecar", "mdd-under-limit", "all"]
LocalImportJobStatus = Literal[
    "queued",
    "running",
    "cancelling",
    "succeeded",
    "completed_with_errors",
    "failed",
    "cancelled",
]


class LocalImportDisabledError(PermissionError):
    pass


class LocalImportBuildToolchainUnavailableError(RuntimeError):
    pass


class LocalImportValidationError(ValueError):
    pass


class LocalImportBusyError(RuntimeError):
    pass


class LocalImportJobNotFoundError(KeyError):
    pass


class LocalImportJobConflictError(RuntimeError):
    pass


class LocalImportJobCancelledError(RuntimeError):
    pass


class LocalImportPlanRequest(BaseModel):
    roots: list[str] | None = None

    @field_validator("roots")
    @classmethod
    def _validate_roots(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        cleaned = [item.strip() for item in value if item and item.strip()]
        if not cleaned:
            raise ValueError("roots must not be empty")
        return cleaned


class LocalImportJobRequest(LocalImportPlanRequest):
    source_ids: list[str] | None = None
    words: list[str] | None = None
    limit: int | None = Field(default=None, ge=1)
    max_sources: int | None = Field(default=None, ge=1)
    resource_policy: LocalImportResourcePolicy = "skip"
    max_mdd_bytes: int = Field(default=50 * 1024 * 1024, ge=0)
    write_registry: bool = True
    output_root: str | None = None
    progress_every: int | None = Field(default=1000, ge=1)

    @field_validator("source_ids")
    @classmethod
    def _validate_source_ids(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        cleaned = [validate_source_id(item.strip()) for item in value if item.strip()]
        return cleaned or None

    @field_validator("words")
    @classmethod
    def _validate_words(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        cleaned = [" ".join(item.strip().split()) for item in value if item.strip()]
        return cleaned or None


class LocalImportJobProgress(BaseModel):
    source_id: str | None = None
    entry_count: int = 0
    resource_count: int = 0
    import_error_count: int = 0
    elapsed_seconds: float = 0.0
    entries_per_second: float = 0.0


class LocalImportJobResponse(BaseModel):
    job_id: str
    status: LocalImportJobStatus
    created_at: str
    started_at: str | None = None
    completed_at: str | None = None
    request: dict[str, Any]
    progress: LocalImportJobProgress = Field(default_factory=LocalImportJobProgress)
    roots: list[str] = Field(default_factory=list)
    plan_report_path: str | None = None
    compile_report_path: str | None = None
    cancel_requested_at: str | None = None
    retry_of_job_id: str | None = None
    report: dict[str, Any] | None = None
    error: str | None = None


class LocalImportRootStatus(BaseModel):
    root: str
    exists: bool
    is_dir: bool


class LocalImportCapabilitiesResponse(BaseModel):
    enabled: bool
    available: bool
    mode: Literal["server-side"] = "server-side"
    profile: str
    reason_code: str
    message: str
    allowed_roots_configured: bool
    allowed_roots: list[str] = Field(default_factory=list)
    root_statuses: list[LocalImportRootStatus] = Field(default_factory=list)
    can_scan_server_paths: bool
    can_build_runtime_artifacts: bool
    artifact_dir: str
    output_root: str
    work_dir: str
    output_root_writable: bool
    work_dir_writable: bool
    max_concurrent_jobs: int


@dataclass
class _LocalImportJob:
    job_id: str
    request: LocalImportJobRequest
    roots: tuple[Path, ...]
    created_at: str = field(default_factory=lambda: _utc_now())
    status: LocalImportJobStatus = "queued"
    started_at: str | None = None
    completed_at: str | None = None
    progress: LocalImportJobProgress = field(default_factory=LocalImportJobProgress)
    plan_report_path: str | None = None
    compile_report_path: str | None = None
    cancel_requested_at: str | None = None
    retry_of_job_id: str | None = None
    report: dict[str, Any] | None = None
    error: str | None = None
    task: asyncio.Task[None] | None = None


class LocalDictionaryImportService:
    def __init__(self) -> None:
        self._jobs: dict[str, _LocalImportJob] = {}
        self._loaded_work_dirs: set[str] = set()

    def build_plan(self, request: LocalImportPlanRequest) -> dict[str, Any]:
        self._ensure_enabled()
        roots = self._resolve_roots(request.roots)
        report = build_import_plan_report(roots)
        report["generated_at"] = _utc_now()
        report["configured_roots"] = [str(root) for root in roots]
        return report

    def get_capabilities(self) -> LocalImportCapabilitiesResponse:
        profile = (settings.DICTIONARY_SERVICE_PROFILE or "default").strip().lower()
        profile = profile or "default"
        enabled = bool(settings.DICTIONARY_LOCAL_IMPORT_ENABLED)
        allowed_roots = self._allowed_roots()
        root_statuses = [
            LocalImportRootStatus(
                root=str(root),
                exists=root.exists(),
                is_dir=root.is_dir(),
            )
            for root in allowed_roots
        ]
        can_scan_server_paths = any(
            status.exists and status.is_dir for status in root_statuses
        )
        artifact_dir = _resolve_path(settings.DICTIONARY_ARTIFACTS_DIR)
        output_root = self._resolve_output_root(None)
        work_dir = _resolve_path(settings.DICTIONARY_LOCAL_IMPORT_WORK_DIR)
        output_root_writable = _can_write_directory(output_root)
        work_dir_writable = _can_write_directory(work_dir)
        build_toolchain_available = _mdict_build_toolchain_available()
        can_build_runtime_artifacts = (
            build_toolchain_available and output_root_writable and work_dir_writable
        )

        reason_code = "available"
        message = (
            "Server-side dictionary import is available. Paths are resolved on "
            "the dictionary service host."
        )
        if profile == "public-free":
            reason_code = "public_free_profile"
            message = "Local dictionary import is disabled for public free deployments."
        elif not enabled:
            reason_code = "local_import_disabled"
            message = "Local dictionary import is disabled on this dictionary service."
        elif not build_toolchain_available:
            reason_code = "build_toolchain_unavailable"
            message = (
                "The offline MDX/MDD build toolchain is not installed. "
                "Install the dictionary-build extra in a dedicated build environment."
            )
        elif not allowed_roots:
            reason_code = "allowed_roots_not_configured"
            message = "No server dictionary source roots are configured."
        elif not can_scan_server_paths:
            reason_code = "allowed_roots_unavailable"
            message = "Configured server dictionary source roots are missing or not directories."
        elif not output_root_writable:
            reason_code = "output_root_unwritable"
            message = "The dictionary import output root is not writable."
        elif not work_dir_writable:
            reason_code = "work_dir_unwritable"
            message = "The dictionary import work directory is not writable."

        available = reason_code == "available"
        return LocalImportCapabilitiesResponse(
            enabled=enabled,
            available=available,
            profile=profile,
            reason_code=reason_code,
            message=message,
            allowed_roots_configured=bool(allowed_roots),
            allowed_roots=[str(root) for root in allowed_roots],
            root_statuses=root_statuses,
            can_scan_server_paths=can_scan_server_paths,
            can_build_runtime_artifacts=can_build_runtime_artifacts,
            artifact_dir=str(artifact_dir),
            output_root=str(output_root),
            work_dir=str(work_dir),
            output_root_writable=output_root_writable,
            work_dir_writable=work_dir_writable,
            max_concurrent_jobs=settings.DICTIONARY_LOCAL_IMPORT_MAX_CONCURRENT_JOBS,
        )

    async def start_job(self, request: LocalImportJobRequest) -> LocalImportJobResponse:
        return await self._start_job(request, retry_of_job_id=None)

    async def cancel_job(self, job_id: str) -> LocalImportJobResponse:
        self._load_persisted_jobs()
        job = self._jobs.get(job_id)
        if job is None:
            raise LocalImportJobNotFoundError(job_id)
        if job.status not in {"queued", "running", "cancelling"}:
            raise LocalImportJobConflictError(
                f"Local dictionary import job is already {job.status}"
            )

        job.cancel_requested_at = job.cancel_requested_at or _utc_now()
        job.error = "Local dictionary import job cancellation requested"
        if job.status == "queued":
            job.status = "cancelled"
            job.completed_at = _utc_now()
            if job.task is not None and not job.task.done():
                job.task.cancel()
        else:
            job.status = "cancelling"
        self._persist_job(job)
        return self._to_response(job)

    async def retry_job(self, job_id: str) -> LocalImportJobResponse:
        self._load_persisted_jobs()
        job = self._jobs.get(job_id)
        if job is None:
            raise LocalImportJobNotFoundError(job_id)
        if job.status in {"queued", "running", "cancelling"}:
            raise LocalImportJobConflictError(
                "Active local dictionary import jobs cannot be retried"
            )
        return await self._start_job(job.request, retry_of_job_id=job.job_id)

    async def _start_job(
        self,
        request: LocalImportJobRequest,
        *,
        retry_of_job_id: str | None,
    ) -> LocalImportJobResponse:
        self._ensure_enabled()
        self._ensure_build_toolchain_available()
        self._ensure_job_capacity()
        roots = self._resolve_roots(request.roots)
        self._resolve_output_root(request.output_root)
        job = _LocalImportJob(
            job_id=uuid.uuid4().hex,
            request=request,
            roots=tuple(roots),
            retry_of_job_id=retry_of_job_id,
        )
        self._jobs[job.job_id] = job
        self._persist_job(job)
        job.task = asyncio.create_task(self._run_job(job))
        return self._to_response(job)

    def list_jobs(self) -> list[LocalImportJobResponse]:
        self._load_persisted_jobs()
        return [self._to_response(job) for job in self._jobs.values()]

    def get_job(self, job_id: str) -> LocalImportJobResponse:
        self._load_persisted_jobs()
        job = self._jobs.get(job_id)
        if job is None:
            raise LocalImportJobNotFoundError(job_id)
        return self._to_response(job)

    async def _run_job(self, job: _LocalImportJob) -> None:
        job.status = "running"
        job.started_at = _utc_now()
        self._persist_job(job)
        try:
            self._raise_if_cancelled(job)
            report = await asyncio.to_thread(self._run_job_sync, job)
            job.report = report
            if (
                int(report["summary"]["selected_source_count"]) == 0
                or int(report["summary"]["skipped_source_count"]) > 0
            ):
                job.status = "completed_with_errors"
            else:
                job.status = "succeeded"
            await dictionary_source_registry.reload()
        except (LocalImportJobCancelledError, asyncio.CancelledError):
            job.status = "cancelled"
            job.error = "Local dictionary import job was cancelled"
        except Exception as exc:
            job.status = "failed"
            job.error = str(exc)
        finally:
            job.completed_at = _utc_now()
            self._persist_job(job)

    def _run_job_sync(self, job: _LocalImportJob) -> dict[str, Any]:
        work_dir = self._job_work_dir(job.job_id)
        work_dir.mkdir(parents=True, exist_ok=True)
        plan_report_path = work_dir / "plan.json"
        compile_report_path = work_dir / "compile-report.json"
        self._raise_if_cancelled(job)
        plan_report = build_import_plan_report(job.roots)
        plan_report["generated_at"] = _utc_now()
        plan_report["configured_roots"] = [str(root) for root in job.roots]
        plan_report_path.write_text(
            json.dumps(plan_report, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        job.plan_report_path = str(plan_report_path)
        job.compile_report_path = str(compile_report_path)
        self._persist_job(job)
        self._raise_if_cancelled(job)

        args = SimpleNamespace(
            plan_json=plan_report_path,
            output_root=self._resolve_output_root(job.request.output_root),
            source_id=job.request.source_ids,
            word=job.request.words,
            limit=job.request.limit,
            max_sources=job.request.max_sources,
            progress_every=job.request.progress_every,
            progress_callback=lambda progress: self._update_progress(job, progress),
            resource_policy=job.request.resource_policy,
            max_mdd_bytes=job.request.max_mdd_bytes,
            write_registry=job.request.write_registry,
            merge_registry=True,
        )
        report = run_import_plan(args)
        self._raise_if_cancelled(job)
        compile_report_path.write_text(
            json.dumps(report, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        return report

    def _update_progress(
        self, job: _LocalImportJob, progress: HtmlArtifactCompileProgress
    ) -> None:
        self._raise_if_cancelled(job)
        job.progress = LocalImportJobProgress(
            source_id=progress.source_id,
            entry_count=progress.entry_count,
            resource_count=progress.resource_count,
            import_error_count=progress.import_error_count,
            elapsed_seconds=progress.elapsed_seconds,
            entries_per_second=progress.entries_per_second,
        )
        self._persist_job(job)
        self._raise_if_cancelled(job)

    def _raise_if_cancelled(self, job: _LocalImportJob) -> None:
        if job.cancel_requested_at is None:
            return
        if job.status not in {"cancelled", "cancelling"}:
            job.status = "cancelling"
            self._persist_job(job)
        raise LocalImportJobCancelledError("Local dictionary import job was cancelled")

    def _ensure_enabled(self) -> None:
        if not settings.DICTIONARY_LOCAL_IMPORT_ENABLED:
            raise LocalImportDisabledError("Local dictionary import is disabled")

    def _ensure_build_toolchain_available(self) -> None:
        if not _mdict_build_toolchain_available():
            raise LocalImportBuildToolchainUnavailableError(
                "The offline MDX/MDD build toolchain is not installed; install "
                "the dictionary-build extra in a dedicated build environment"
            )

    def _ensure_job_capacity(self) -> None:
        active_count = sum(
            1
            for job in self._jobs.values()
            if job.status in {"queued", "running", "cancelling"}
        )
        if active_count >= settings.DICTIONARY_LOCAL_IMPORT_MAX_CONCURRENT_JOBS:
            raise LocalImportBusyError(
                "Too many local dictionary import jobs are active"
            )

    def _resolve_roots(self, requested_roots: list[str] | None) -> list[Path]:
        allowed_roots = self._allowed_roots()
        if requested_roots is None:
            if not allowed_roots:
                raise LocalImportValidationError(
                    "DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS must be configured"
                )
            return allowed_roots

        if not allowed_roots:
            raise LocalImportValidationError(
                "Explicit local import roots require configured allowed roots"
            )

        resolved_roots = [_resolve_path(value) for value in requested_roots]
        for root in resolved_roots:
            if not any(_is_relative_to(root, allowed) for allowed in allowed_roots):
                raise LocalImportValidationError(
                    f"Local import root is outside configured allowed roots: {root}"
                )
        return resolved_roots

    def _allowed_roots(self) -> list[Path]:
        return [
            _resolve_path(item)
            for item in settings.DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS.split(",")
            if item.strip()
        ]

    def _resolve_output_root(self, requested_output_root: str | None) -> Path:
        if requested_output_root:
            output_root = _resolve_path(requested_output_root)
            default_root = _resolve_path(settings.DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT)
            artifacts_root = _resolve_path(settings.DICTIONARY_ARTIFACTS_DIR)
            if not (
                _is_relative_to(output_root, default_root)
                or _is_relative_to(output_root, artifacts_root)
            ):
                raise LocalImportValidationError(
                    "Local import output_root must stay under configured artifact roots"
                )
            return output_root
        return _resolve_path(settings.DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT)

    def _job_work_dir(self, job_id: str) -> Path:
        return _resolve_path(settings.DICTIONARY_LOCAL_IMPORT_WORK_DIR) / job_id

    def _persist_job(self, job: _LocalImportJob) -> None:
        work_dir = self._job_work_dir(job.job_id)
        work_dir.mkdir(parents=True, exist_ok=True)
        job_json = work_dir / "job.json"
        tmp_json = work_dir / "job.json.tmp"
        tmp_json.write_text(
            json.dumps(
                self._job_state(job),
                indent=2,
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        os.replace(tmp_json, job_json)

    def _load_persisted_jobs(self) -> None:
        work_dir = _resolve_path(settings.DICTIONARY_LOCAL_IMPORT_WORK_DIR)
        work_key = str(work_dir)
        if work_key in self._loaded_work_dirs:
            return
        self._loaded_work_dirs.add(work_key)
        if not work_dir.exists() or not work_dir.is_dir():
            return
        for job_json in sorted(work_dir.glob("*/job.json")):
            try:
                job = self._load_job(job_json)
            except Exception:
                continue
            existing = self._jobs.get(job.job_id)
            if existing is not None and existing.task is not None:
                continue
            if job.status in {"queued", "running", "cancelling"}:
                job.status = "failed"
                job.completed_at = job.completed_at or _utc_now()
                job.error = (
                    "Local dictionary import job was interrupted before completion"
                )
                self._persist_job(job)
            self._jobs[job.job_id] = job

    def _load_job(self, path: Path) -> _LocalImportJob:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("local import job state must be a JSON object")
        request = LocalImportJobRequest.model_validate(data.get("request") or {})
        roots = tuple(Path(item) for item in data.get("roots") or [])
        job = _LocalImportJob(
            job_id=str(data["job_id"]),
            request=request,
            roots=roots,
            created_at=str(data.get("created_at") or _utc_now()),
            status=data.get("status") or "failed",
            started_at=data.get("started_at"),
            completed_at=data.get("completed_at"),
            progress=LocalImportJobProgress.model_validate(data.get("progress") or {}),
            plan_report_path=data.get("plan_report_path"),
            compile_report_path=data.get("compile_report_path"),
            cancel_requested_at=data.get("cancel_requested_at"),
            retry_of_job_id=data.get("retry_of_job_id"),
            report=data.get("report"),
            error=data.get("error"),
        )
        return job

    @staticmethod
    def _to_response(job: _LocalImportJob) -> LocalImportJobResponse:
        return LocalImportJobResponse(
            job_id=job.job_id,
            status=job.status,
            created_at=job.created_at,
            started_at=job.started_at,
            completed_at=job.completed_at,
            request=job.request.model_dump(mode="json"),
            progress=job.progress,
            roots=[str(root) for root in job.roots],
            plan_report_path=job.plan_report_path,
            compile_report_path=job.compile_report_path,
            cancel_requested_at=job.cancel_requested_at,
            retry_of_job_id=job.retry_of_job_id,
            report=job.report,
            error=job.error,
        )

    @staticmethod
    def _job_state(job: _LocalImportJob) -> dict[str, Any]:
        return {
            "job_id": job.job_id,
            "status": job.status,
            "created_at": job.created_at,
            "started_at": job.started_at,
            "completed_at": job.completed_at,
            "request": job.request.model_dump(mode="json"),
            "progress": job.progress.model_dump(mode="json"),
            "roots": [str(root) for root in job.roots],
            "plan_report_path": job.plan_report_path,
            "compile_report_path": job.compile_report_path,
            "cancel_requested_at": job.cancel_requested_at,
            "retry_of_job_id": job.retry_of_job_id,
            "report": job.report,
            "error": job.error,
        }


def _mdict_build_toolchain_available() -> bool:
    return (
        importlib.util.find_spec("mdict") is not None
        and importlib.util.find_spec("lzokay") is not None
    )


def _resolve_path(path: str | Path) -> Path:
    return Path(path).expanduser().resolve()


def _is_relative_to(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _can_write_directory(path: Path) -> bool:
    probe = path / f".write-test-{uuid.uuid4().hex}.tmp"
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return True
    except Exception:
        try:
            probe.unlink(missing_ok=True)
        except Exception:
            pass
        return False


local_dictionary_import_service = LocalDictionaryImportService()
