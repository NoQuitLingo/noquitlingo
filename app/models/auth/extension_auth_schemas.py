"""Browser pairing, device management and extension-only refresh contracts."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

ClientId = Annotated[str, Field(pattern=r"^[a-zA-Z0-9._-]{1,80}$")]
PairingProof = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{43}$", repr=False)]


class _ExtensionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)


class ExtensionPairingStartRequest(_ExtensionRequest):
    client_id: ClientId
    extension_id: str = Field(pattern=r"^[a-p]{32}$")


class ExtensionPairingStartResponse(BaseModel):
    code: str = Field(pattern=r"^[A-Z]{8}$", repr=False)
    secret: PairingProof
    expires_in: int


class ExtensionPairingClaimRequest(_ExtensionRequest):
    secret: PairingProof
    confirm: bool = False


class ExtensionPairingPending(BaseModel):
    status: Literal["pending"]


class ExtensionPairingApproved(BaseModel):
    status: Literal["approved"]
    email: str = Field(repr=False)


class ExtensionPairingInspectRequest(_ExtensionRequest):
    code: str = Field(pattern=r"^[A-Z]{8}$", repr=False)


class ExtensionPairingInspectResponse(BaseModel):
    approval_token: PairingProof
    expires_in: int


class ExtensionPairingDecisionRequest(_ExtensionRequest):
    approval_token: PairingProof


class ExtensionDevice(BaseModel):
    id: str
    client_id: str
    created_at: datetime
    expires_at: datetime


class ExtensionTokenRequest(_ExtensionRequest):
    grant_type: Literal["refresh_token"]
    client_id: ClientId
    refresh_token: str = Field(min_length=1, max_length=4096, repr=False)


class ExtensionRevocationRequest(_ExtensionRequest):
    client_id: ClientId
    token: str = Field(min_length=1, max_length=4096, repr=False)
