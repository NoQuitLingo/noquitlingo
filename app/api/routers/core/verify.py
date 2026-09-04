"""
Verification API Router

Provides health check endpoint for autonomous verification.
"""

from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from app.api.security.auth_deps import (
    AuthenticatedPrincipal,
    get_optional_authenticated_principal,
)
from app.config import settings
from app.services.core.log_collector import log_collector
from app.services.core.observability import get_recent_backend_errors
from app.core.db import get_db_health


router = APIRouter(prefix="/api/verify", tags=["verification"])


class LogEntryResponse(BaseModel):
    """A log entry in the health check response"""

    timestamp: str
    source: str
    level: str
    category: str
    message: str
    data: str | None = None


class HealthCheckResponse(BaseModel):
    """Health check response"""

    status: Literal["healthy", "unhealthy"]
    timestamp: str

    # Error summary
    error_count: int
    warning_count: int

    # Development frontend bridge diagnostics plus a bounded, memory-only
    # backend failure signal. Full backend diagnostics live on stdout.
    frontend_errors: list[LogEntryResponse]
    backend_errors: list[LogEntryResponse]

    # System status
    db_connected: bool

    # Summary message for AI to quickly understand
    summary: str


@router.get("/health", response_model=HealthCheckResponse)
async def get_health(
    principal: AuthenticatedPrincipal | None = Depends(
        get_optional_authenticated_principal
    ),
):
    """
    Get system health status for autonomous verification.

    Returns the development frontend bridge, a bounded in-memory backend failure
    signal, and system connectivity status. Production backend diagnostics are
    intentionally not read from a local file.
    """
    if not (settings.DEBUG_PUBLIC_HEALTH and settings.DEBUG):
        if principal is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Not authenticated",
                headers={"WWW-Authenticate": "Bearer"},
            )

    # unified.log is strictly a development frontend bridge. The bounded
    # backend signal is memory-only; structured stdout remains authoritative.
    frontend_error_records = (
        log_collector.get_recent_errors(seconds=60) if settings.DEBUG else []
    )
    backend_error_records = get_recent_backend_errors(seconds=60)
    recent_errors = [*frontend_error_records, *backend_error_records]

    # Separate by source
    frontend_errors = [
        LogEntryResponse(**e)
        for e in frontend_error_records
        if e.get("source") == "frontend"
    ]
    backend_errors = [LogEntryResponse(**e) for e in backend_error_records]

    # Count by level
    error_count = sum(1 for e in recent_errors if e.get("level") == "error")
    warning_count = sum(1 for e in recent_errors if e.get("level") == "warn")

    # Check database connectivity
    db_connected = await get_db_health()

    # Determine overall status
    is_healthy = error_count == 0 and db_connected

    # Build summary message for AI
    if is_healthy:
        summary = "✅ System healthy. Database reachable."
    else:
        issues = []
        if error_count > 0:
            issues.append(f"{error_count} error(s)")
        if warning_count > 0:
            issues.append(f"{warning_count} warning(s)")
        if not db_connected:
            issues.append("database disconnected")
        summary = f"❌ Issues detected: {', '.join(issues)}"

    return HealthCheckResponse(
        status="healthy" if is_healthy else "unhealthy",
        timestamp=datetime.now().isoformat(),
        error_count=error_count,
        warning_count=warning_count,
        frontend_errors=frontend_errors,
        backend_errors=backend_errors,
        db_connected=db_connected,
        summary=summary,
    )
