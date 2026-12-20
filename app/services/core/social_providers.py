"""Google and Apple OIDC: fixed upstreams, confidential code exchange and signed claims."""

import asyncio
import base64
import hashlib
import hmac
import json
import re
import time
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Literal
from urllib.parse import urlencode, urlsplit

import httpx
import jwt
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives.serialization import load_pem_private_key
from cryptography.hazmat.primitives.asymmetric.ec import (
    EllipticCurvePrivateKey,
    SECP256R1,
)

from app.config import settings
from app.core.outbound_tls import verified_public_tls_context
from app.models.auth.auth_schemas import SocialChannel, SocialProvider
from app.services.core.observability import ApplicationError

GOOGLE_AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth"
APPLE_ISSUER = "https://appleid.apple.com"
GOOGLE_TOKEN = "https://oauth2.googleapis.com/token"
GOOGLE_KEYS = "https://www.googleapis.com/oauth2/v3/certs"
APPLE_TOKEN = f"{APPLE_ISSUER}/auth/token"
APPLE_KEYS = f"{APPLE_ISSUER}/auth/keys"
APPLE_REVOKE = f"{APPLE_ISSUER}/auth/revoke"

Surface = Literal["web", "native"]
Flow = Literal["browser", "apple_native"]


def social_error(code: str, status: int, message: str) -> ApplicationError:
    return ApplicationError(
        code=f"auth.social.{code}",
        status_code=status,
        safe_message=message,
        retryable=status >= 500,
        headers={"Cache-Control": "private, no-store"},
    )


def unavailable() -> ApplicationError:
    return social_error("unavailable", 503, "Provider sign-in is unavailable.")


def invalid() -> ApplicationError:
    return social_error(
        "invalid", 400, "This sign-in could not be verified. Try again."
    )


def public_origin(surface: Surface = "web") -> str | None:
    configured = (
        settings.AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN
        if surface == "native"
        else settings.AUTH_SOCIAL_PUBLIC_ORIGIN
    )
    value = configured.strip().rstrip("/").lower()
    try:
        url = urlsplit(value)
        if (
            not url.hostname
            or url.username is not None
            or value != f"{url.scheme}://{url.netloc}"
            or not re.fullmatch(r"[a-z0-9.\-]+(?::[0-9]{1,5})?", url.netloc)
            or (url.port is not None and url.port < 1)
        ):
            return None
        if url.scheme == "https" or (
            surface == "web"
            and settings.DEBUG
            and url.scheme == "http"
            and url.hostname in {"localhost", "127.0.0.1"}
        ):
            return value
    except ValueError:
        pass
    return None


def mobile_redirect() -> str | None:
    scheme = settings.AUTH_SOCIAL_MOBILE_SCHEME
    if not re.fullmatch(r"lumoralingo(?:-[a-z0-9]{1,32})?", scheme):
        return None
    return f"{scheme}://auth/provider-return"


@lru_cache(maxsize=1)
def _fernet(key: str) -> Fernet:
    return Fernet(key.encode("ascii"))


def _cipher() -> Fernet:
    return _fernet(settings.AUTH_SOCIAL_TOKEN_KEY.get_secret_value())


def seal(value: str) -> str:
    return _cipher().encrypt(value.encode()).decode("ascii")


def unseal(value: str) -> str:
    try:
        return _cipher().decrypt(value.encode("ascii")).decode()
    except (InvalidToken, TypeError, ValueError):
        raise unavailable() from None


@lru_cache(maxsize=1)
def _apple_signing_key(material: str) -> EllipticCurvePrivateKey:
    key = load_pem_private_key(base64.b64decode(material, validate=True), password=None)
    if not isinstance(key, EllipticCurvePrivateKey) or not isinstance(
        key.curve, SECP256R1
    ):
        raise ValueError("The Apple key must be P-256")
    return key


def _apple_key() -> EllipticCurvePrivateKey:
    return _apple_signing_key(
        settings.AUTH_SOCIAL_APPLE_PRIVATE_KEY_B64.get_secret_value()
    )


def _apple_ready() -> bool:
    if not all(
        re.fullmatch(r"[A-Z0-9]{10}", key)
        for key in (
            settings.AUTH_SOCIAL_APPLE_TEAM_ID,
            settings.AUTH_SOCIAL_APPLE_KEY_ID,
        )
    ):
        return False
    try:
        _apple_key()
    except (TypeError, ValueError):
        return False
    return True


def _apple_secret(client_id: str) -> str:
    now = int(time.time())
    return jwt.encode(
        {
            "iss": settings.AUTH_SOCIAL_APPLE_TEAM_ID,
            "iat": now,
            "exp": now + 300,
            "aud": APPLE_ISSUER,
            "sub": client_id,
        },
        _apple_key(),
        algorithm="ES256",
        headers={"kid": settings.AUTH_SOCIAL_APPLE_KEY_ID},
    )


@dataclass(frozen=True, slots=True)
class Provider:
    name: SocialProvider
    client_id: str
    redirect_uri: str | None
    surface: Surface

    @property
    def flow(self) -> Flow:
        return "apple_native" if self.redirect_uri is None else "browser"

    @property
    def token_url(self) -> str:
        return GOOGLE_TOKEN if self.name == "google" else APPLE_TOKEN

    def authorization_url(self, state: str, nonce: str) -> str | None:
        if self.redirect_uri is None:
            return None
        params = {
            "client_id": self.client_id,
            "redirect_uri": self.redirect_uri,
            "response_type": "code",
            "state": state,
            "nonce": nonce,
        }
        if self.name == "google":
            url = GOOGLE_AUTHORIZE
            params.update(
                scope="openid email",
                prompt="select_account",
                code_challenge_method="S256",
                code_challenge=_base64url(
                    hashlib.sha256(_google_verifier(state).encode()).digest()
                ),
            )
        else:
            url = f"{APPLE_ISSUER}/auth/authorize"
            params.update(scope="email", response_mode="form_post")
        return f"{url}?{urlencode(params)}"


def _base64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _google_verifier(state: str) -> str:
    return _base64url(
        hmac.digest(
            settings.SECRET_KEY.encode(), f"google-pkce-v1:{state}".encode(), "sha256"
        )
    )


def configured_client_id(name: SocialProvider, flow: Flow) -> str | None:
    """Check that the bound client is still enabled without rebuilding its redirect."""
    try:
        _cipher()
    except (TypeError, ValueError):
        return None
    if name == "google" and flow == "browser":
        if settings.AUTH_SOCIAL_GOOGLE_CLIENT_SECRET.get_secret_value():
            return settings.AUTH_SOCIAL_GOOGLE_CLIENT_ID or None
    elif name == "apple" and _apple_ready():
        if flow == "apple_native":
            return settings.AUTH_SOCIAL_APPLE_IOS_CLIENT_ID or None
        if flow == "browser":
            return settings.AUTH_SOCIAL_APPLE_SERVICES_ID or None
    return None


def browser_provider(name: SocialProvider, surface: Surface) -> Provider | None:
    origin = public_origin(surface)
    if origin is None or (name == "apple" and not origin.startswith("https://")):
        return None
    client_id = configured_client_id(name, "browser")
    if not client_id:
        return None
    callback = f"{origin}/api/auth/social/{name}/callback"
    return Provider(name, client_id, callback, surface)


def provider_config(
    name: SocialProvider, channel: SocialChannel, *, surface: Surface
) -> Provider | None:
    if surface == "native" and channel == "web":
        return None
    if channel in {"ios", "android"} and mobile_redirect() is None:
        return None
    if name == "apple" and channel == "ios":
        client_id = configured_client_id(name, "apple_native")
        if not client_id or public_origin(surface) is None:
            return None
        return Provider(name, client_id, None, surface)
    return browser_provider(name, surface)


@dataclass(frozen=True, slots=True)
class ProviderIdentity:
    subject: str
    email: str | None
    email_authoritative: bool
    apple_refresh_token: str | None = field(default=None, repr=False)


# Fixed endpoints only. Refresh once on unfamiliar signing keys, and retry on a
# subsequent login if an upstream/key service is temporarily unreachable.
_key_sets: dict[str, tuple[float, list[dict]]] = {}


def _http() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        timeout=5.0, trust_env=False, verify=verified_public_tls_context()
    )


async def _signing_key(client: httpx.AsyncClient, url: str, encoded: str):
    try:
        header = jwt.get_unverified_header(encoded)
        kid = header.get("kid")
        if (
            header.get("alg") != "RS256"
            or not isinstance(kid, str)
            or not 1 <= len(kid) <= 128
        ):
            raise invalid()
    except jwt.InvalidTokenError:
        raise invalid() from None

    def match(keys):
        return next(
            (
                k
                for k in keys
                if isinstance(k, dict)
                and k.get("kid") == kid
                and k.get("kty") == "RSA"
                and k.get("use", "sig") == "sig"
                and k.get("alg", "RS256") == "RS256"
            ),
            None,
        )

    entry = _key_sets.get(url)
    key = match(entry[1]) if entry and time.monotonic() < entry[0] else None
    if key is None:
        response = await client.get(url)
        response.raise_for_status()
        keys = response.json().get("keys")
        if not isinstance(keys, list) or not 1 <= len(keys) <= 64:
            raise unavailable()
        _key_sets[url] = (time.monotonic() + 600, keys)
        key = match(keys)
    if key is None:
        raise invalid()
    return jwt.PyJWK.from_dict(key, algorithm="RS256").key


async def exchange(
    config: Provider, state: str, nonce: str, code: str
) -> ProviderIdentity:
    google = config.name == "google"
    form = {
        "grant_type": "authorization_code",
        "client_id": config.client_id,
        "code": code,
    }
    form["client_secret"] = (
        settings.AUTH_SOCIAL_GOOGLE_CLIENT_SECRET.get_secret_value()
        if google
        else _apple_secret(config.client_id)
    )
    if config.redirect_uri is not None:
        form["redirect_uri"] = config.redirect_uri
    if google:
        form["code_verifier"] = _google_verifier(state)
    try:
        async with asyncio.timeout(12), _http() as client:
            response = await client.post(config.token_url, data=form)
            if response.is_error:
                if (
                    response.status_code == 400
                    and response.json().get("error") == "invalid_grant"
                ):
                    raise invalid()
                raise unavailable()
            tokens = response.json()
            encoded = tokens.get("id_token")
            if not isinstance(encoded, str) or len(encoded) > 16_384:
                raise invalid()
            key = await _signing_key(
                client, GOOGLE_KEYS if google else APPLE_KEYS, encoded
            )
        claims = jwt.decode(
            encoded,
            key,
            algorithms=["RS256"],
            audience=config.client_id,
            issuer=("https://accounts.google.com", "accounts.google.com")
            if google
            else APPLE_ISSUER,
            leeway=30,
            options={
                "require": ["exp", "iat", "iss", "sub", "aud", "nonce"],
                "strict_aud": True,
            },
        )
        if (
            claims.get("azp", config.client_id) != config.client_id
            or claims["nonce"] != nonce
        ):
            raise invalid()
        subject = claims["sub"]
        if not isinstance(subject, str) or not re.fullmatch(
            r"[A-Za-z0-9._-]{1,255}", subject
        ):
            raise invalid()
        verified = claims.get("email_verified") is True or (
            not google and claims.get("email_verified") == "true"
        )
        email = claims.get("email") if verified else None
        if not isinstance(email, str) or len(email) > 255:
            email = None
        authoritative = bool(
            email
            and (
                not google
                or email.lower().endswith("@gmail.com")
                or (isinstance(claims.get("hd"), str) and claims["hd"])
            )
        )
        refresh = tokens.get("refresh_token") if not google else None
        return ProviderIdentity(
            subject,
            email,
            authoritative,
            refresh if isinstance(refresh, str) and 0 < len(refresh) <= 4096 else None,
        )
    except jwt.InvalidTokenError:
        raise invalid() from None
    except (
        jwt.PyJWKError,
        httpx.HTTPError,
        TimeoutError,
        AttributeError,
        TypeError,
        ValueError,
    ):
        raise unavailable() from None


async def revoke_apple(envelope: str) -> bool:
    """Best effort if configuration was removed or Apple cannot revoke an old token."""
    try:
        saved = json.loads(unseal(envelope))
        if not _apple_ready():
            return False
        async with asyncio.timeout(20), _http() as client:
            revoked = True
            for client_id, token in saved.items():
                data = {
                    "client_id": client_id,
                    "client_secret": _apple_secret(client_id),
                    "token": token,
                    "token_type_hint": "refresh_token",
                }
                for _ in range(2):
                    try:
                        response = await client.post(APPLE_REVOKE, data=data)
                        if response.is_success:
                            break
                        if response.status_code < 500 and response.status_code != 429:
                            revoked = False
                            break
                    except httpx.RequestError:
                        pass
                else:
                    revoked = False
            return revoked
    except (ApplicationError, TimeoutError, AttributeError, TypeError, ValueError):
        return False
