"""
Authentication Pydantic schemas for user registration, login, and JWT tokens.
Designed for future public deployment with proper validation.
"""

from datetime import datetime
from typing import Literal, Optional
from app.config import settings
from app.models.core.client_capabilities_schemas import ClientCapabilitiesResponse
from pydantic import BaseModel, EmailStr, Field, field_validator
import re


# --- Request Schemas ---


class UserRegister(BaseModel):
    """User registration request."""

    email: EmailStr
    password: str = Field(..., min_length=8, max_length=128)
    terms_version: str = Field(min_length=1, max_length=32)
    username: Optional[str] = Field(None, min_length=3, max_length=50)
    turnstile_token: str | None = Field(default=None, max_length=2048, repr=False)
    invitation_code: str | None = Field(default=None, max_length=64, repr=False)

    @field_validator("password")
    @classmethod
    def password_strength(cls, v: str) -> str:
        """Validate password has sufficient complexity."""
        if not re.search(r"[A-Za-z]", v):
            raise ValueError("Password must contain at least one letter")
        if not re.search(r"\d", v):
            raise ValueError("Password must contain at least one digit")
        return v

    @field_validator("username")
    @classmethod
    def username_format(cls, v: Optional[str]) -> Optional[str]:
        """Validate username format if provided."""
        if v is None:
            return v
        if not re.match(r"^[a-zA-Z0-9_-]+$", v):
            raise ValueError(
                "Username can only contain letters, numbers, underscores, and hyphens"
            )
        return v


class UserLogin(BaseModel):
    """User login request. Supports login via email."""

    email: EmailStr
    password: str


class PasswordResetRequest(BaseModel):
    """Request password reset (sends email)."""

    email: EmailStr


class PasswordReset(BaseModel):
    """Perform password reset with token."""

    token: str
    new_password: str = Field(..., min_length=8, max_length=128)

    @field_validator("new_password")
    @classmethod
    def password_strength(cls, v: str) -> str:
        if not re.search(r"[A-Za-z]", v):
            raise ValueError("Password must contain at least one letter")
        if not re.search(r"\d", v):
            raise ValueError("Password must contain at least one digit")
        return v


class PasswordChange(BaseModel):
    """Change password while logged in."""

    current_password: str
    new_password: str = Field(..., min_length=8, max_length=128)

    @field_validator("new_password")
    @classmethod
    def password_strength(cls, v: str) -> str:
        if not re.search(r"[A-Za-z]", v):
            raise ValueError("Password must contain at least one letter")
        if not re.search(r"\d", v):
            raise ValueError("Password must contain at least one digit")
        return v


class AccountDeletionRequest(BaseModel):
    # A passwordless account can use a fresh provider sign-in instead.
    current_password: str | None = Field(
        default=None, min_length=1, max_length=128, repr=False
    )
    request_id: str = Field(
        pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
    )


class AccountDeletionResponse(BaseModel):
    user_id: str
    request_id: str
    status: str = Field(pattern="^(pending|complete)$")


class EmailVerificationConfirm(BaseModel):
    # Format rejection belongs to the serialized service so failed requests also
    # persist their retry deadline. Keep the transport payload bounded.
    code: str = Field(max_length=64, repr=False)


class EmailVerificationSend(BaseModel):
    turnstile_token: str | None = Field(default=None, max_length=2048, repr=False)


class SecurityRetryReport(BaseModel):
    reason: Literal["widget_failure"] = "widget_failure"

    model_config = {"extra": "forbid"}


class AuthRetryStatus(BaseModel):
    retry_after_seconds: int = Field(default=0, ge=0)


class EmailVerificationStatus(BaseModel):
    is_verified: bool
    available: bool
    retry_after_seconds: int = Field(default=0, ge=0)
    verification_retry_after_seconds: int = Field(default=0, ge=0)
    attempts_remaining: int = Field(default=3, ge=0, le=3)
    code_active: bool = False
    turnstile_required: bool = False
    turnstile_site_key: str | None = None
    challenge_page_url: str | None = None


class EmailVerificationSent(BaseModel):
    is_verified: bool = False
    expires_in: int = Field(ge=0)
    retry_after_seconds: int = Field(ge=0)


class EmailVerificationConfirmed(BaseModel):
    is_verified: bool = True


# --- Response Schemas ---


class RegistrationStatusResponse(BaseModel):
    registration_allowed: bool
    invite_signup_available: bool | None = None
    message: str
    turnstile_required: bool = False
    turnstile_site_key: str | None = None
    challenge_page_url: str | None = None
    retry_after_seconds: int = Field(default=0, ge=0)
    email_verification_required: bool = False


SocialProvider = Literal["google", "apple"]
SocialChannel = Literal["web", "ios", "android", "desktop"]


class SignupInvitationCheck(BaseModel):
    invitation_code: str = Field(max_length=64, repr=False)
    model_config = {"extra": "forbid"}


class SocialLoginProviders(BaseModel):
    providers: list[SocialProvider]
    email_registration_allowed: bool
    provider_registration_allowed: bool
    email_invite_signup_available: bool = False
    provider_invite_signup_available: bool = False
    invite_continuation_available: bool = False


class SocialLoginStart(BaseModel):
    provider: SocialProvider
    channel: SocialChannel
    # Browser redirects cannot retain a plaintext invitation in client memory.
    invitation_code: str | None = Field(default=None, max_length=64, repr=False)
    challenge: str = Field(pattern=r"^[a-f0-9]{64}$", repr=False)
    terms_version: str | None = Field(default=None, min_length=1, max_length=32)
    model_config = {"extra": "forbid"}


class SocialLoginStarted(BaseModel):
    attempt_id: str = Field(repr=False)
    authorization_url: str | None = Field(default=None, repr=False)
    nonce: str | None = Field(default=None, repr=False)


class DesktopSocialLoginFinish(BaseModel):
    attempt_id: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$", repr=False)
    verifier: str = Field(pattern=r"^[A-Za-z0-9_-]{32,128}$", repr=False)
    expected_user_id: int | None = Field(default=None, gt=0, le=2147483647)
    model_config = {"extra": "forbid"}


class SocialLoginFinish(DesktopSocialLoginFinish):
    # Omission stays valid for existing clients, including generated TypeScript.
    allow_invitation_continuation: bool = Field(default_factory=bool, strict=True)
    invitation_code: str | None = Field(default=None, max_length=64, repr=False)
    native_code: str | None = Field(
        default=None, min_length=1, max_length=2048, repr=False
    )
    callback_receipt: str | None = Field(
        default=None, pattern=r"^[A-Za-z0-9_-]{43}$", repr=False
    )


class SocialInviteChallenge(BaseModel):
    continuation_id: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$", repr=False)
    provider: SocialProvider


class SocialInviteSignup(BaseModel):
    continuation_id: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$", repr=False)
    verifier: str = Field(pattern=r"^[A-Za-z0-9_-]{32,128}$", repr=False)
    invitation_code: str = Field(max_length=64, repr=False)
    terms_version: str = Field(min_length=1, max_length=32)
    model_config = {"extra": "forbid"}


class UserResponse(BaseModel):
    """Public user information returned to client."""

    id: int
    email: str
    username: Optional[str] = None
    avatar_url: Optional[str] = None
    role: str = "user"
    is_active: bool = True
    is_verified: bool = False
    passwordless_provider: SocialProvider | None = None
    # Deployment policy, not proof of ownership; self-host explicitly opts out.
    email_verification_required: bool = Field(
        default_factory=lambda: settings.AUTH_EMAIL_VERIFICATION_ENABLED
    )
    created_at: datetime

    model_config = {"from_attributes": True}


class CurrentUserResponse(UserResponse):
    """Only a fresh authenticated profile can carry this optional snapshot."""

    client_capabilities: ClientCapabilitiesResponse | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


class TokenResponse(BaseModel):
    """JWT token pair response."""

    access_token: str = Field(repr=False)
    refresh_token: str = Field(repr=False)
    token_type: str = "bearer"
    expires_in: int  # Seconds until access_token expires


class SocialLoginSession(TokenResponse):
    user_id: int
    email: str
    account_created: bool = False


class PasswordChangeResponse(TokenResponse):
    """Successful password change with a rotated current session."""

    message: str


class RefreshTokenRequest(BaseModel):
    """Request new access token using refresh token."""

    refresh_token: str


class TokenData(BaseModel):
    """Decoded JWT token payload."""

    user_id: Optional[int] = None
    email: Optional[str] = None
    role: str = "user"
    token_type: str = "access"  # "access" or "refresh"
    token_version: int = 0
    expires_at: int | None = None
    session_id: str | None = None
    client_id: str | None = None
    provider_auth_at: int | None = None


# --- Profile Update ---


class UserProfileUpdate(BaseModel):
    """Update user profile."""

    username: Optional[str] = Field(None, min_length=3, max_length=50)

    @field_validator("username")
    @classmethod
    def username_format(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        if not re.match(r"^[a-zA-Z0-9_-]+$", v):
            raise ValueError(
                "Username can only contain letters, numbers, underscores, and hyphens"
            )
        return v
