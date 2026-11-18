"""First-party extension authorization contracts. No provider credentials here."""

from typing import Literal

from pydantic import BaseModel, Field


class ExtensionAuthorizationRequest(BaseModel):
    client_id: str = Field(pattern=r"^[a-zA-Z0-9._-]{1,80}$")
    redirect_uri: str = Field(min_length=1, max_length=512)
    response_type: Literal["code"]
    code_challenge: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    code_challenge_method: Literal["S256"]
    state: str = Field(pattern=r"^[A-Za-z0-9._~-]{16,256}$")

    model_config = {"extra": "forbid"}


class ExtensionAuthorizationContext(BaseModel):
    request_token: str
    expires_at: int
    cancel_url: str


class ExtensionAuthorizationApproval(BaseModel):
    request_token: str = Field(min_length=1, max_length=4096, repr=False)

    model_config = {"extra": "forbid"}


class ExtensionAuthorizationResult(BaseModel):
    redirect_url: str


class ExtensionTokenRequest(BaseModel):
    grant_type: Literal["authorization_code", "refresh_token"]
    client_id: str = Field(pattern=r"^[a-zA-Z0-9._-]{1,80}$")
    code: str | None = Field(default=None, max_length=128, repr=False)
    redirect_uri: str | None = Field(default=None, max_length=512)
    code_verifier: str | None = Field(default=None, max_length=128, repr=False)
    refresh_token: str | None = Field(default=None, max_length=4096, repr=False)

    model_config = {"extra": "forbid"}


class ExtensionRevocationRequest(BaseModel):
    client_id: str = Field(pattern=r"^[a-zA-Z0-9._-]{1,80}$")
    token: str = Field(min_length=1, max_length=4096, repr=False)

    model_config = {"extra": "forbid"}
