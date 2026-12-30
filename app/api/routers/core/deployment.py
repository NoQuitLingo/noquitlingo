"""Instance-specific host control. Docker exec calls the loopback HTTP endpoint."""

import hmac
import ipaddress
import json

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from app.models.core.deployment_schemas import (
    DeploymentCommand,
    DeploymentStatus,
    UsageReloadCommand,
    UsageReloadStatus,
)
from app.services.core.deployment_runtime import current
from app.services.usage.configuration import ConfigurationError
from app.services.usage.runtime import get_usage_runtime

router = APIRouter(prefix="/_deployment", include_in_schema=False)


def require_controller(request: Request):
    runtime = current()
    if runtime is None or request.client is None:
        raise HTTPException(404)
    try:
        loopback = ipaddress.ip_address(request.client.host).is_loopback
    except ValueError:
        loopback = False
    auth = request.headers.getlist("authorization")
    if not loopback or len(auth) != 1 or not auth[0].isascii():
        raise HTTPException(404)
    try:
        key = (runtime.root / "control.key").read_text(encoding="ascii").strip()
    except (OSError, UnicodeError):
        raise HTTPException(404) from None
    if not key or not hmac.compare_digest(auth[0], "Bearer " + key):
        raise HTTPException(404)
    return runtime


@router.get("/status", response_model=DeploymentStatus)
async def status(runtime=Depends(require_controller)):
    return runtime.snapshot()


def _unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate command field")
    return fields


@router.post("/usage-status", response_model=UsageReloadStatus)
@router.post("/usage-prepare", response_model=UsageReloadStatus)
@router.post("/usage-activate", response_model=UsageReloadStatus)
async def usage_control(
    request: Request, response: Response, runtime=Depends(require_controller)
):
    action = request.scope["path"].rsplit("/", 1)[-1]
    # Authenticate before parsing. Automatic body validation can echo rejected
    # fields and values; neither belongs in a control response or diagnostic.
    media_type = request.headers.get("content-type", "").partition(";")[0]
    if request.query_params or media_type.strip().lower() != "application/json":
        raise HTTPException(422, "Invalid usage command")
    try:
        body = json.loads(await request.body(), object_pairs_hook=_unique_fields)
        if action == "usage-status":
            command = DeploymentCommand.model_validate(body)
            revision = None
        else:
            command = UsageReloadCommand.model_validate(body)
            revision = command.revision
    except (ValueError, RecursionError):
        raise HTTPException(422, "Invalid usage command") from None
    if command.instance_id != runtime.id:
        raise HTTPException(409, "Instance identity changed")

    response.headers["Cache-Control"] = "private, no-store"
    try:
        result = await get_usage_runtime().reload_usage(action, revision)
        return UsageReloadStatus(
            instance_id=runtime.id,
            active_revision=result["active_revision"],
            prepared_revision=result["prepared_revision"],
        )
    except ConfigurationError:
        raise HTTPException(409, "Usage revision unavailable") from None
    except Exception:
        # Configuration, storage and validation failures may include private data.
        raise HTTPException(503, "Usage control unavailable") from None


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
