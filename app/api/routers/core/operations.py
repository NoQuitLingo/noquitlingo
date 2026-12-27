"""Purpose-scoped operational counters; not an account or diagnostics API."""

import hmac

from fastapi import APIRouter, Header, HTTPException, Response

from app.config import settings
from app.models.core.operations_schemas import OperationsHealth
from app.services.core.operations_health import current, enabled
from app.services.core.observability import ApplicationError

router = APIRouter(tags=["operations"])
_HEADERS = {"Cache-Control": "private, no-store"}


def _unavailable() -> ApplicationError:
    # A missing monitoring source is an explicit gap, not a recursive stream of
    # backend Sentry errors about the telemetry subsystem itself.
    return ApplicationError(
        code="operations.coverage.unavailable",
        status_code=503,
        safe_message="Operational coverage unavailable",
        expected=True,
        retryable=True,
        headers=_HEADERS,
    )


@router.get("/api/operations/health", response_model=OperationsHealth)
async def operations_health(
    response: Response,
    key: str | None = Header(default=None, alias="X-NoQuitLingo-Operations-Key"),
) -> OperationsHealth:
    if not enabled(settings):
        raise HTTPException(404, "Not found", headers=_HEADERS)
    expected = settings.OPERATIONS_READ_KEY.get_secret_value().strip().encode()
    if not key or len(key) > 512 or not hmac.compare_digest(expected, key.encode()):
        raise HTTPException(401, "Invalid operational credential", headers=_HEADERS)
    response.headers.update(_HEADERS)
    collector = current()
    if collector is None:
        raise _unavailable()
    try:
        return await collector.snapshot()
    except Exception:
        raise _unavailable() from None
