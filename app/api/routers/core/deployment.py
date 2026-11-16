"""Instance-specific host control. Docker exec calls the loopback HTTP endpoint."""

import hmac
import ipaddress

from fastapi import APIRouter, Depends, HTTPException, Request

from app.models.core.deployment_schemas import DeploymentCommand, DeploymentStatus
from app.services.core.deployment_runtime import current

router = APIRouter(prefix="/_deployment", include_in_schema=False)


def require_controller(request: Request):
    runtime = current()
    if runtime is None or request.client is None:
        raise HTTPException(404)
    try:
        loopback = ipaddress.ip_address(request.client.host).is_loopback
    except ValueError:
        loopback = False
    expected = (
        "Bearer " + (runtime.root / "control.key").read_text(encoding="ascii").strip()
    )
    if not loopback or not hmac.compare_digest(
        request.headers.get("authorization", ""), expected
    ):
        raise HTTPException(404)
    return runtime


@router.get("/status", response_model=DeploymentStatus)
async def status(runtime=Depends(require_controller)):
    return runtime.snapshot()


@router.post("/{action}", response_model=DeploymentStatus)
async def control(
    action: str, command: DeploymentCommand, runtime=Depends(require_controller)
):
    if command.instance_id != runtime.id:
        raise HTTPException(409, "Instance identity changed")
    if action == "prepare-overlap":
        if runtime.phase != "serving":
            raise HTTPException(409, "Instance is not serving")
        await runtime.pause_background()
    elif action == "resume":
        # A rollback needs explicit controller ownership. Retired instances
        # cannot silently resume from a retried drain or stale command.
        if runtime.ingress_retired or runtime.phase != "serving":
            raise HTTPException(409, "Instance cannot resume automatically")
        runtime.resume_background()
    elif action == "drain":
        if runtime.phase not in {"serving", "draining"}:
            raise HTTPException(409, "Instance is not serving")
        await runtime.drain()
    elif action == "seal":
        if runtime.phase != "draining":
            raise HTTPException(409, "Instance is not draining")
        if not runtime.ingress_retired:
            runtime.seal()
    else:
        raise HTTPException(404)
    return runtime.snapshot()
