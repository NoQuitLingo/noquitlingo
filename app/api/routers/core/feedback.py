"""Hosted-only feedback. Authentication completes before multipart is consumed."""

from typing import Annotated

from fastapi import APIRouter, Depends, Header, Request, Response
from pydantic import UUID4

from app.api.security.auth_deps import AuthenticatedPrincipal, require_account
from app.models.core.feedback_schemas import FeedbackCapability, FeedbackReceipt
from app.services.core import feedback

router = APIRouter(prefix="/api/feedback", tags=["feedback"])


@router.get("/capability", response_model=FeedbackCapability)
async def capability(
    response: Response,
    principal: AuthenticatedPrincipal = Depends(require_account),
):
    response.headers["Cache-Control"] = "private, no-store"
    return FeedbackCapability(enabled=feedback.available())


@router.post(
    "",
    response_model=FeedbackReceipt,
    status_code=201,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "required": ["message"],
                        "additionalProperties": False,
                        "properties": {
                            "message": {
                                "type": "string",
                                "minLength": 1,
                                "maxLength": 5000,
                            },
                            "context": {
                                "type": "string",
                                "description": "Allowlisted app metadata JSON; no logs or credentials.",
                            },
                            "screenshots": {
                                "type": "array",
                                "maxItems": 3,
                                "items": {"type": "string", "format": "binary"},
                            },
                        },
                    }
                }
            },
        }
    },
)
async def submit(
    request: Request,
    response: Response,
    submission_id: Annotated[UUID4, Header(alias="Idempotency-Key")],
    principal: AuthenticatedPrincipal = Depends(require_account),
):
    response.headers["Cache-Control"] = "private, no-store"
    return await feedback.relay(request, principal.user_id, submission_id)
