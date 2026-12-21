"""
Authentication service: password hashing, JWT token creation/verification.
Designed for production use with proper security practices.
"""

import asyncio
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Optional, Tuple
import jwt
import bcrypt

# Patch bcrypt for passlib compatibility (bcrypt >= 4.0.0 removed __about__)
if not hasattr(bcrypt, "__about__"):
    try:
        from bcrypt import __version__ as bcrypt_version
    except ImportError:
        bcrypt_version = "4.0.0"

    class _BcryptAbout:
        __version__ = bcrypt_version

    bcrypt.__about__ = _BcryptAbout()

from passlib.context import CryptContext
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.db import (
    AsyncSessionFactory,
    get_async_session_factory,
    open_async_session,
)
from app.core.datetime_utils import utc_now
from app.models.orm import User
from app.models.auth.auth_schemas import TokenData
from app.services.core.signup_invites import consume_signup_invite
from app.services.policy import Admission

# Password hashing context
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")


@dataclass(frozen=True, slots=True)
class AuthenticatedUser:
    """Detached account projection returned after password authentication."""

    id: int
    email: str
    role: str
    is_active: bool
    locked_until: datetime | None
    token_version: int
    is_verified: bool = False


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verify a password against its hash."""
    # Disabled/passwordless credentials and erased accounts have no password hash.
    return (
        bool(hashed_password)
        and not hashed_password.startswith("!")
        and pwd_context.verify(plain_password, hashed_password)
    )


def get_password_hash(password: str) -> str:
    """Hash a password for storage."""
    return pwd_context.hash(password)


def create_access_token(
    data: dict, expires_delta: Optional[timedelta] = None
) -> Tuple[str, datetime]:
    """
    Create a short-lived access token.
    Returns (token, expiration_datetime).
    """
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(
            minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES
        )

    to_encode.update({"exp": expire, "type": "access"})
    encoded_jwt = jwt.encode(
        to_encode, settings.SECRET_KEY, algorithm=settings.ALGORITHM
    )
    return encoded_jwt, expire


def create_refresh_token(
    data: dict, expires_delta: Optional[timedelta] = None
) -> Tuple[str, datetime]:
    """
    Create a longer-lived refresh token.
    Returns (token, expiration_datetime).
    """
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(
            days=settings.REFRESH_TOKEN_EXPIRE_DAYS
        )

    to_encode.update({"exp": expire, "type": "refresh"})
    encoded_jwt = jwt.encode(
        to_encode, settings.SECRET_KEY, algorithm=settings.ALGORITHM
    )
    return encoded_jwt, expire


def verify_token(token: str, expected_type: str = "access") -> Optional[TokenData]:
    """
    Verify and decode a JWT token.
    Returns TokenData if valid, None otherwise.
    """
    if not token:
        return None
    try:
        payload = jwt.decode(
            token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM]
        )
        user_id = payload.get("sub")
        email = payload.get("email")
        role = payload.get("role", "user")
        token_type = payload.get("type", "access")
        token_version = payload.get("token_version", 0)
        expires_at = payload.get("exp")

        if user_id is None or token_type != expected_type:
            return None
        if type(token_version) is not int or token_version < 0:
            return None
        # Preserve only the signed integer bound; an absent exp remains legacy-valid.
        if "exp" in payload and type(expires_at) is not int:
            return None

        session_id = payload.get("sid")
        client_id = payload.get("client_id")
        extension_claims = any(
            key in payload for key in ("sid", "client_id", "client_type", "scope")
        )
        if extension_claims or token_type == "extension_refresh":
            if (
                payload.get("client_type") != "extension"
                or payload.get("scope") != "extension:learning"
                or not isinstance(session_id, str)
                or not re.fullmatch(r"[a-f0-9]{32}", session_id)
                or not isinstance(client_id, str)
                or not re.fullmatch(r"[a-zA-Z0-9._-]{1,80}", client_id)
                or type(expires_at) is not int
                or token_type not in {"access", "extension_refresh"}
            ):
                return None
        return TokenData(
            user_id=int(user_id),
            email=email,
            role=role,
            token_type=token_type,
            token_version=token_version,
            expires_at=expires_at,
            session_id=session_id,
            client_id=client_id,
            provider_auth_at=payload.get("provider_auth_at")
            if token_type == "access" and type(payload.get("provider_auth_at")) is int
            else None,
        )
    except (jwt.InvalidTokenError, ValueError, TypeError, OverflowError, KeyError) as e:
        # Log for debugging in tests
        import logging

        logging.debug(f"Token verification failed: {e}")
        return None


async def get_user_by_email(db: AsyncSession, email: str) -> Optional[User]:
    """Get user by email address."""
    result = await db.execute(select(User).where(User.email == email))
    return result.scalar_one_or_none()


async def get_user_by_id(db: AsyncSession, user_id: int) -> Optional[User]:
    """Get user by ID."""
    result = await db.execute(select(User).where(User.id == user_id))
    return result.scalar_one_or_none()


async def get_active_user_for_token(
    db: AsyncSession,
    token_data: TokenData,
) -> Optional[AuthenticatedUser]:
    """Resolve a token only when its account and security generation are current."""
    if token_data.user_id is None:
        return None
    if token_data.session_id:
        from app.services.core.extension_auth import extension_session_is_active

        if not await extension_session_is_active(db, token_data):
            return None

    result = await db.execute(
        select(
            User.id,
            User.email,
            User.role,
            User.is_active,
            User.locked_until,
            User.token_version,
            User.is_verified,
        ).where(User.id == token_data.user_id, User.is_active.is_(True))
    )
    row = result.one_or_none()
    if row is None or int(row.token_version or 0) != token_data.token_version:
        return None

    return AuthenticatedUser(
        id=row.id,
        email=row.email,
        role=row.role,
        is_active=bool(row.is_active),
        locked_until=row.locked_until,
        token_version=int(row.token_version or 0),
        is_verified=bool(getattr(row, "is_verified", False)),
    )


async def authenticate_token(
    token: str,
    *,
    expected_type: str = "access",
    session_factory: AsyncSessionFactory | None = None,
) -> Optional[AuthenticatedUser]:
    """Verify a JWT and resolve it against the account's current token version."""
    token_data = verify_token(token, expected_type=expected_type)
    # Extension v1 exposes only its declared HTTP learning operations, no streams.
    if token_data is None or token_data.session_id:
        return None

    factory = session_factory or get_async_session_factory()
    async with open_async_session(factory) as db:
        user = await get_active_user_for_token(db, token_data)
    # WebSocket/stream authentication must enforce the same learning gate as HTTP.
    if user and settings.AUTH_EMAIL_VERIFICATION_ENABLED and not user.is_verified:
        return None
    return user


async def authenticate_user(
    session_factory: AsyncSessionFactory,
    email: str,
    password: str,
) -> Optional[AuthenticatedUser]:
    """
    Authenticate user with email and password.
    Returns User if successful, None otherwise.
    """
    async with open_async_session(session_factory) as db:
        result = await db.execute(
            select(
                User.id,
                User.email,
                User.hashed_password,
                User.role,
                User.is_active,
                User.locked_until,
                User.token_version,
                User.failed_login_attempts,
            ).where(User.email == email)
        )
        row = result.one_or_none()
    if row is None or not row.is_active:
        return None

    user = AuthenticatedUser(
        id=row.id,
        email=row.email,
        role=row.role,
        is_active=bool(row.is_active),
        locked_until=row.locked_until,
        token_version=int(row.token_version or 0),
    )
    stored_hash = row.hashed_password
    failed_login_attempts = int(row.failed_login_attempts or 0)

    password_matches = await asyncio.to_thread(
        verify_password,
        password,
        stored_hash,
    )

    if not password_matches:
        # Increment failed login attempts
        async with open_async_session(session_factory) as db:
            await db.execute(
                update(User)
                .where(User.id == user.id, User.hashed_password == stored_hash)
                .values(failed_login_attempts=User.failed_login_attempts + 1)
            )
            await db.commit()
        return None

    # Reset failed attempts on successful login
    async with open_async_session(session_factory) as db:
        if failed_login_attempts > 0:
            update_result = await db.execute(
                update(User)
                .where(User.id == user.id, User.hashed_password == stored_hash)
                .values(failed_login_attempts=0, last_login_at=utc_now())
            )
        else:
            update_result = await db.execute(
                update(User)
                .where(User.id == user.id, User.hashed_password == stored_hash)
                .values(last_login_at=utc_now())
            )
        await db.commit()

    if update_result.rowcount != 1:
        return None

    return user


async def create_user(
    db: AsyncSession,
    email: str,
    password: str,
    username: Optional[str] = None,
    role: str = "user",
    *,
    terms_version: str | None = None,
    invitation_code: str | None = None,
    admission: Admission | None = None,
) -> User:
    """
    Create a new user.
    Raises ValueError if email already exists.
    """
    # Bcrypt runs before the first query, so it cannot retain a connection.
    hashed_password = await asyncio.to_thread(get_password_hash, password)
    if invitation_code is not None:
        await consume_signup_invite(db, invitation_code)

    # Check if email exists
    existing = await get_user_by_email(db, email)
    if existing:
        raise ValueError("Email already registered")

    # Create user
    user = User(
        email=email,
        hashed_password=hashed_password,
        username=username,
        role=role,
        terms_version=terms_version,
        terms_accepted_at=utc_now() if terms_version is not None else None,
    )
    db.add(user)
    if admission is not None:
        await db.flush()
        await admission(
            db, email=user.email, invitation_applied=invitation_code is not None
        )
    await db.commit()
    await db.refresh(user)
    return user


async def migrate_default_user_data(db: AsyncSession, new_user_id: int) -> int:
    """
    Migrate all data from 'default_user' to the new user.
    Returns count of tables updated.
    """
    from app.models.orm import (
        ContextLearningRecord,
        UserMasteredLexicalItem,
        VocabLearningLog,
        UserComprehensionProfile,
        ReadingSession,
        SentenceLearningRecord,
        VoiceSession,
        SentenceReviewItem,
    )

    tables_updated = 0
    new_user_id_str = str(new_user_id)

    # List of models with user_id field to migrate
    models_to_migrate = [
        ContextLearningRecord,
        UserMasteredLexicalItem,
        VocabLearningLog,
        UserComprehensionProfile,
        ReadingSession,
        SentenceLearningRecord,
        VoiceSession,
        SentenceReviewItem,
    ]

    for model in models_to_migrate:
        result = await db.execute(
            update(model)
            .where(model.user_id == "default_user")
            .values(user_id=new_user_id_str)
        )
        if result.rowcount > 0:
            tables_updated += 1

    await db.commit()
    return tables_updated


def create_token_pair(
    user: User | AuthenticatedUser, *, provider_auth_at: int | None = None
) -> dict:
    """
    Create both access and refresh tokens for a user.
    Returns dict with tokens and metadata.
    """
    token_data = {
        "sub": str(user.id),  # JWT sub claim must be a string
        "email": user.email,
        "role": user.role,
        "token_version": int(getattr(user, "token_version", 0) or 0),
    }

    access_data = dict(token_data)
    if provider_auth_at is not None:
        access_data["provider_auth_at"] = provider_auth_at
    access_token, access_exp = create_access_token(access_data)
    refresh_token, _ = create_refresh_token(token_data)

    # Calculate seconds until expiration
    expires_in = int((access_exp - datetime.now(timezone.utc)).total_seconds())

    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "token_type": "bearer",
        "expires_in": expires_in,
    }
