"""
Authentication API endpoints: register, login, refresh, logout, profile.
"""

import asyncio

from fastapi import (
    APIRouter,
    Cookie,
    Depends,
    File,
    HTTPException,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Optional

from app.core.db import (
    AsyncSessionFactory,
    get_async_session_factory,
    get_db,
    open_async_session,
)
from app.models.auth.auth_schemas import (
    AccountDeletionRequest,
    AccountDeletionResponse,
    CurrentUserResponse,
    AuthRetryStatus,
    SecurityRetryReport,
    SignupInvitationCheck,
    EmailVerificationSend,
    EmailVerificationConfirm,
    EmailVerificationConfirmed,
    EmailVerificationSent,
    EmailVerificationStatus,
    UserRegister,
    RegistrationStatusResponse,
    UserLogin,
    UserResponse,
    TokenResponse,
    RefreshTokenRequest,
    PasswordChange,
    PasswordChangeResponse,
    UserProfileUpdate,
)
from app.models.orm import User
from app.services.core.auth import (
    AuthenticatedUser,
    authenticate_user,
    create_user,
    get_active_user_for_token,
    verify_token,
    create_token_pair,
    get_password_hash,
    verify_password,
)
from app.api.deps.content_runtime import get_managed_user_avatars
from app.services.core.managed_byte_response import managed_object_response
from app.services.core.managed_user_avatar import ManagedUserAvatars, avatar_error
from app.config import settings
from app.services.core.client_capabilities import profile_capabilities
from app.services.core.email_verification import EmailVerification
from app.services.core.auth_retry import AuthRetry, retry_error
from app.services.core.observability import ApplicationError
from app.services.core.signup_invites import (
    check_signup_invite,
    require_invitation_code,
)
from app.services.core.signup_terms import require_signup_terms
from app.services.core.operations_health import bind_login_identity
from app.services.policy import registration_admission
from app.services.core.registration_challenge import (
    registration_status,
    verify_protected_challenge,
)
from app.api.security.auth_deps import (
    AuthenticatedPrincipal,
    get_current_user,
    require_current_user,
    require_account,
    get_current_user_id,
    oauth2_scheme,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _not_authenticated() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Not authenticated",
        headers={"WWW-Authenticate": "Bearer"},
    )


async def _load_active_user(db: AsyncSession, user_id: int) -> User:
    result = await db.execute(
        select(User).where(User.id == user_id, User.is_active.is_(True))
    )
    user = result.scalar_one_or_none()
    if user is None:
        raise _not_authenticated()
    return user


def _verify_and_hash_password(
    current_password: str,
    new_password: str,
    stored_hash: str,
) -> str | None:
    if not verify_password(current_password, stored_hash):
        return None
    return get_password_hash(new_password)


# --- Registration ---


def _auth_retry(
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> AuthRetry:
    return AuthRetry(session_factory)


def _email_verification(
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> EmailVerification:
    return EmailVerification(session_factory)


def _peer(request: Request) -> str | None:
    return request.client.host if request.client else None


@router.get("/registration-status", response_model=RegistrationStatusResponse)
async def get_registration_status(
    request: Request,
    response: Response,
    retries: AuthRetry = Depends(_auth_retry),
) -> RegistrationStatusResponse:
    """Public requirements and authoritative waits, never secrets or identity."""
    response.headers["Cache-Control"] = "private, no-store"
    result = registration_status()
    result.retry_after_seconds = max(
        await retries.wait("signup", _peer(request)),
        await retries.wait("security", _peer(request))
        if settings.AUTH_TURNSTILE_REQUIRED
        else 0,
    )
    return result


@router.post("/invitations/check", status_code=status.HTTP_204_NO_CONTENT)
async def check_invitation(
    payload: SignupInvitationCheck,
    request: Request,
    retries: AuthRetry = Depends(_auth_retry),
    db: AsyncSession = Depends(get_db),
) -> Response:
    await retries.reserve_request("invite-check", _peer(request), maximum=15)
    await check_signup_invite(db, payload.invitation_code)
    return Response(status_code=204, headers={"Cache-Control": "private, no-store"})


@router.get("/security-retry", response_model=AuthRetryStatus)
async def security_retry_status(
    request: Request, response: Response, retries: AuthRetry = Depends(_auth_retry)
) -> AuthRetryStatus:
    response.headers["Cache-Control"] = "private, no-store"
    return AuthRetryStatus(
        retry_after_seconds=await retries.wait("security", _peer(request))
        if settings.AUTH_TURNSTILE_REQUIRED
        else 0
    )


@router.post("/security-retry", response_model=AuthRetryStatus)
async def security_retry_failure(
    payload: SecurityRetryReport,
    request: Request,
    response: Response,
    retries: AuthRetry = Depends(_auth_retry),
) -> AuthRetryStatus:
    # Reporting a widget error can only add a wait, never grant proof or access.
    response.headers["Cache-Control"] = "private, no-store"
    seconds = (
        await retries.fail("security", _peer(request))
        if settings.AUTH_TURNSTILE_REQUIRED
        else 0
    )
    return AuthRetryStatus(retry_after_seconds=seconds)


@router.post(
    "/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED
)
async def register(
    user_data: UserRegister,
    request: Request,
    db: AsyncSession = Depends(get_db),
    retries: AuthRetry = Depends(_auth_retry),
    verification: EmailVerification = Depends(_email_verification),
) -> User | UserResponse:
    """
    Register a new user account.
    The deployment can allow public signup, require an invitation, or close signup.
    Data migration is handled separately via admin CLI.
    """
    signup = registration_status()
    if not (signup.registration_allowed or signup.invite_signup_available):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Registration is currently closed. Please contact the administrator.",
        )

    invitation = (
        require_invitation_code(user_data.invitation_code)
        if signup.invite_signup_available
        else None
    )
    terms_version = require_signup_terms(user_data.terms_version)
    await retries.check("signup", _peer(request))
    await verify_protected_challenge(user_data.turnstile_token, _peer(request), retries)

    try:
        user = await create_user(
            db=db,
            email=user_data.email,
            password=user_data.password,
            username=user_data.username,
            terms_version=terms_version,
            invitation_code=invitation,
            admission=registration_admission(request),
        )
    except ApplicationError:
        await db.rollback()
        raise
    except ValueError:
        await db.rollback()
        seconds = await retries.fail("signup", _peer(request))
        # Do not reveal whether an email already belongs to an account.
        raise retry_error("signup", seconds) from None
    if not settings.AUTH_EMAIL_VERIFICATION_ENABLED:
        return user
    result = UserResponse.model_validate(user)
    user_id, version = user.id, user.token_version
    # Finish create_user's refreshed read before independent SQL/mail phases.
    await db.commit()
    try:
        await verification.send_initial(user_id, version, client_ip=_peer(request))
    except ApplicationError:
        # Creation committed: do not report failure or automatically replay it.
        # The verification screen reads retained challenge/deadline state.
        pass
    return result


# --- Email verification: verification-only sessions remain usable here ---


@router.get("/email-verification/status", response_model=EmailVerificationStatus)
async def email_verification_status(
    request: Request,
    response: Response,
    principal: AuthenticatedPrincipal = Depends(require_account),
    verification: EmailVerification = Depends(_email_verification),
) -> EmailVerificationStatus:
    response.headers["Cache-Control"] = "private, no-store"
    return await verification.status(
        principal.user_id, principal.token_version, client_ip=_peer(request)
    )


@router.post("/email-verification/send", response_model=EmailVerificationSent)
async def send_email_verification(
    request: Request,
    response: Response,
    payload: EmailVerificationSend = EmailVerificationSend(),
    principal: AuthenticatedPrincipal = Depends(require_account),
    verification: EmailVerification = Depends(_email_verification),
) -> EmailVerificationSent:
    response.headers["Cache-Control"] = "private, no-store"
    return await verification.send(
        principal.user_id,
        principal.token_version,
        turnstile_token=payload.turnstile_token,
        client_ip=_peer(request),
    )


@router.post("/email-verification/confirm", response_model=EmailVerificationConfirmed)
async def confirm_email_verification(
    payload: EmailVerificationConfirm,
    response: Response,
    principal: AuthenticatedPrincipal = Depends(require_account),
    verification: EmailVerification = Depends(_email_verification),
) -> EmailVerificationConfirmed:
    response.headers["Cache-Control"] = "private, no-store"
    return await verification.confirm(
        principal.user_id, principal.token_version, payload.code
    )


# --- Login ---


@router.post("/login", response_model=TokenResponse)
async def login(
    user_data: UserLogin,
    response: Response,
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> dict:
    """
    Login with email and password.
    Returns access token and refresh token.
    """
    bind_login_identity(user_data.email)
    user = await authenticate_user(
        session_factory,
        user_data.email,
        user_data.password,
    )
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is deactivated",
        )

    # Check if account is locked
    if user.locked_until and user.locked_until > __import__("datetime").datetime.now(
        __import__("datetime").timezone.utc
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is temporarily locked due to too many failed login attempts",
        )

    tokens = create_token_pair(user)

    # Set refresh token as HttpOnly cookie for security
    response.set_cookie(
        key="refresh_token",
        value=tokens["refresh_token"],
        httponly=True,
        secure=settings.USE_HTTPS,  # Only send over HTTPS if enabled
        samesite="lax",
        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60,
    )

    return tokens


@router.post("/token", response_model=TokenResponse)
async def login_for_access_token(
    response: Response,
    form_data: OAuth2PasswordRequestForm = Depends(),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> dict:
    """
    OAuth2 compatible token endpoint (uses username field for email).
    """
    bind_login_identity(form_data.username)
    user = await authenticate_user(
        session_factory,
        form_data.username,
        form_data.password,
    )
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is deactivated",
        )

    tokens = create_token_pair(user)

    response.set_cookie(
        key="refresh_token",
        value=tokens["refresh_token"],
        httponly=True,
        secure=settings.USE_HTTPS,
        samesite="lax",
        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60,
    )

    if user.locked_until and user.locked_until > __import__("datetime").datetime.now(
        __import__("datetime").timezone.utc
    ):
        raise HTTPException(status_code=403, detail="Account is temporarily locked")
    return tokens


# --- Token Refresh ---


@router.post("/refresh", response_model=TokenResponse)
async def refresh_token(
    response: Response,
    refresh_request: Optional[RefreshTokenRequest] = None,
    refresh_token_cookie: Optional[str] = Cookie(None, alias="refresh_token"),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """
    Get a new access token using refresh token.
    Accepts token from either request body or HttpOnly cookie.
    """
    # Try to get refresh token from body first, then cookie
    token = None
    if refresh_request and refresh_request.refresh_token:
        token = refresh_request.refresh_token
    elif refresh_token_cookie:
        token = refresh_token_cookie

    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token required",
        )

    token_data = verify_token(token, expected_type="refresh")
    if not token_data:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token",
        )

    if (
        await db.scalar(select(User.deleted_at).where(User.id == token_data.user_id))
        is not None
    ):
        from app.services.core.account_write_guard import account_deleted_error

        raise account_deleted_error()
    user = await get_active_user_for_token(db, token_data)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found or inactive",
        )

    tokens = create_token_pair(user)

    response.set_cookie(
        key="refresh_token",
        value=tokens["refresh_token"],
        httponly=True,
        secure=settings.USE_HTTPS,
        samesite="lax",
        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60,
    )

    return tokens


# --- Permanent deletion ---


def _deletions(request: Request):
    runtime = getattr(request.app.state, "content_runtime", None)
    owner = getattr(runtime, "account_deletions", None)
    if owner is None:
        raise HTTPException(status_code=503, detail="Account deletion is unavailable")
    return owner


@router.post("/account-deletion", response_model=AccountDeletionResponse)
async def delete_own_account(
    payload: AccountDeletionRequest,
    request: Request,
    response: Response,
    token: Optional[str] = Depends(oauth2_scheme),
):
    # Unlike normal auth this allows an exact accepted-command retry after its
    # account was fenced. The service requires current authority for a new command.
    proof = verify_token(token or "", expected_type="access")
    if proof is None or proof.user_id is None or proof.session_id is not None:
        raise _not_authenticated()
    result = await _deletions(request).request(
        subject=proof.user_id,
        token_version=proof.token_version,
        password=payload.current_password,
        request_id=payload.request_id,
        provider_auth_at=proof.provider_auth_at,
    )
    response.delete_cookie("refresh_token")
    response.headers["Cache-Control"] = "private, no-store"
    response.status_code = 200 if result["status"] == "complete" else 202
    return result


@router.post("/account-deletion/status", response_model=AccountDeletionResponse)
async def account_deletion_status(
    request: Request,
    response: Response,
    token: Optional[str] = Depends(oauth2_scheme),
):
    # An expired signed credential proves ONLY which deletion marker may be read.
    # It cannot authorize login, data access, or another deletion command.
    import jwt
    from app.models.auth.account_deletion_orm import AccountDeletion
    from app.services.core.account_deletion import deletion_error

    try:
        claims = jwt.decode(
            token or "",
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
            options={"verify_exp": False},
        )
        if claims.get("type") not in {"access", "refresh"} or any(
            key in claims for key in ("sid", "client_id", "client_type", "scope")
        ):
            raise ValueError()
        subject = int(claims["sub"])
        if subject <= 0 or str(subject) != claims["sub"]:
            raise ValueError()
    except (jwt.InvalidTokenError, ValueError, TypeError, KeyError):
        raise _not_authenticated() from None
    owner = _deletions(request)
    async with owner.sessions() as db:
        receipt = await db.scalar(
            select(AccountDeletion).where(AccountDeletion.subject == subject)
        )
        request_id = receipt.request_id if receipt is not None else None
    if request_id is None:
        raise deletion_error("not_found", 404, "This deletion request was not found.")
    response.headers["Cache-Control"] = "private, no-store"
    return await owner.status(request_id, subject)


# --- Logout ---


@router.post("/logout")
async def logout(response: Response) -> dict:
    """
    Logout: clear refresh token cookie.
    Client should also discard the access token.
    """
    response.delete_cookie("refresh_token")
    return {"message": "Logged out successfully"}


# --- User Profile ---


@router.get("/me", response_model=CurrentUserResponse)
async def get_current_user_profile(
    request: Request,
    response: Response,
    principal: AuthenticatedPrincipal = Depends(require_account),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> CurrentUserResponse:
    """Get the current user's profile."""
    response.headers["Cache-Control"] = "private, no-store"
    async with open_async_session(session_factory) as db:
        user = await _load_active_user(db, principal.user_id)
        profile = CurrentUserResponse.model_validate(user)

    # Extension tokens may read /me, but not /client-capabilities.
    # If verification changed between the two reads, let discovery recheck it.
    if not principal.is_extension and (
        not profile.email_verification_required
        or principal.is_verified == profile.is_verified
    ):
        profile.client_capabilities = await profile_capabilities(
            str(principal.user_id),
            verification_only=profile.email_verification_required
            and not profile.is_verified,
            fixture=bool(getattr(request.app.state, "assistant_fixture", False)),
        )
    return profile


@router.patch("/me", response_model=UserResponse)
async def update_profile(
    profile_data: UserProfileUpdate,
    principal: AuthenticatedPrincipal = Depends(require_current_user),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> UserResponse:
    """Update the current user's profile."""
    async with open_async_session(session_factory) as db:
        user = await _load_active_user(db, principal.user_id)
        if profile_data.username is not None:
            user.username = profile_data.username

        await db.commit()
        await db.refresh(user)
        return UserResponse.model_validate(user)


@router.post("/me/avatar", response_model=UserResponse)
async def update_avatar(
    file: UploadFile = File(...),
    principal: AuthenticatedPrincipal = Depends(require_current_user),
    avatars: ManagedUserAvatars | None = Depends(get_managed_user_avatars),
) -> UserResponse:
    """Replace the current user's avatar with managed normalized WebP bytes."""
    if avatars is None:
        raise avatar_error("auth.avatar.unavailable", retryable=True)
    return await avatars.replace(user_id=principal.user_id, source=file.file)


@router.head("/avatars/{avatar_key}", include_in_schema=False)
@router.get("/avatars/{avatar_key}")
async def get_avatar(
    avatar_key: str,
    request: Request,
    principal: AuthenticatedPrincipal = Depends(require_current_user),
    avatars: ManagedUserAvatars | None = Depends(get_managed_user_avatars),
) -> Response:
    """Read only the current account's current avatar; a key grants no access."""
    if avatars is None:
        raise avatar_error("auth.avatar.unavailable", retryable=True)
    admitted = await avatars.resolve(user_id=principal.user_id, avatar_key=avatar_key)
    return await managed_object_response(
        admitted,
        avatars.files,
        method=request.method,
        range_header=request.headers.get("range"),
        if_none_match=request.headers.get("if-none-match"),
        if_range=request.headers.get("if-range"),
    )


@router.post("/change-password", response_model=PasswordChangeResponse)
async def change_password(
    password_data: PasswordChange,
    response: Response,
    principal: AuthenticatedPrincipal = Depends(require_account),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> dict:
    """Change the current user's password."""
    async with open_async_session(session_factory) as db:
        result = await db.execute(
            select(User.hashed_password).where(
                User.id == principal.user_id,
                User.is_active.is_(True),
            )
        )
        stored_hash = result.scalar_one_or_none()

    if stored_hash is None:
        raise _not_authenticated()

    new_hash = await asyncio.to_thread(
        _verify_and_hash_password,
        password_data.current_password,
        password_data.new_password,
        stored_hash,
    )
    if new_hash is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect",
        )

    async with open_async_session(session_factory) as db:
        result = await db.execute(
            update(User)
            .where(
                User.id == principal.user_id,
                User.is_active.is_(True),
                User.hashed_password == stored_hash,
            )
            .values(
                hashed_password=new_hash,
                token_version=User.token_version + 1,
            )
            .returning(
                User.id,
                User.email,
                User.role,
                User.is_active,
                User.locked_until,
                User.token_version,
            )
        )
        row = result.one_or_none()
        if row is None:
            await db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Password changed concurrently; retry the request",
            )
        await db.commit()

    current_user = AuthenticatedUser(
        id=row.id,
        email=row.email,
        role=row.role,
        is_active=bool(row.is_active),
        locked_until=row.locked_until,
        token_version=int(row.token_version),
    )
    tokens = create_token_pair(current_user)
    response.set_cookie(
        key="refresh_token",
        value=tokens["refresh_token"],
        httponly=True,
        secure=settings.USE_HTTPS,
        samesite="lax",
        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60,
    )

    return {"message": "Password changed successfully", **tokens}


# Export dependencies for use in other routers
__all__ = [
    "router",
    "get_current_user",
    "require_current_user",
    "get_current_user_id",
]
