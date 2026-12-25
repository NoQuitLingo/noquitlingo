"""Synthetic provider edge for the real callback, OIDC verification and SQL tests."""

import base64
import hashlib
import json
import time
from urllib.parse import parse_qs

import httpx
import jwt
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from pydantic import SecretStr

GOOGLE_CLIENT = "test.apps.googleusercontent.com"
GOOGLE_SECRET = "synthetic-google-client-secret"
APPLE_IOS = "com.example.noquitlingo.test"
APPLE_WEB = "com.example.noquitlingo.test.web"
APPLE_TEAM = "TESTTEAM01"
APPLE_KEY = "TESTKEY001"


def encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


class SyntheticProviders:
    def __init__(self, public_origin: str):
        self.origin = public_origin
        self.oidc_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        self.apple_key = ec.generate_private_key(ec.SECP256R1())
        self.exchanged = []
        self.revoked = []

    def settings(self):
        pem = self.apple_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        return {
            "AUTH_SOCIAL_PUBLIC_ORIGIN": self.origin,
            "AUTH_SOCIAL_MOBILE_SCHEME": "noquitlingo",
            "AUTH_SOCIAL_ALLOW_REGISTRATION": True,
            "ALLOW_REGISTRATION": True,
            "AUTH_SOCIAL_TOKEN_KEY": SecretStr(Fernet.generate_key().decode()),
            "AUTH_SOCIAL_GOOGLE_CLIENT_ID": GOOGLE_CLIENT,
            "AUTH_SOCIAL_GOOGLE_CLIENT_SECRET": SecretStr(GOOGLE_SECRET),
            "AUTH_SOCIAL_APPLE_IOS_CLIENT_ID": APPLE_IOS,
            "AUTH_SOCIAL_APPLE_SERVICES_ID": APPLE_WEB,
            "AUTH_SOCIAL_APPLE_TEAM_ID": APPLE_TEAM,
            "AUTH_SOCIAL_APPLE_KEY_ID": APPLE_KEY,
            "AUTH_SOCIAL_APPLE_PRIVATE_KEY_B64": SecretStr(
                base64.b64encode(pem).decode()
            ),
        }

    def client(self):
        return httpx.AsyncClient(transport=httpx.MockTransport(self.respond))

    def respond(self, request: httpx.Request):
        url = str(request.url)
        if url in {
            "https://www.googleapis.com/oauth2/v3/certs",
            "https://appleid.apple.com/auth/keys",
        }:
            public_jwk = jwt.algorithms.RSAAlgorithm.to_jwk(
                self.oidc_key.public_key(), as_dict=True
            )
            return httpx.Response(
                200, json={"keys": [{**public_jwk, "kid": "fixture-key"}]}
            )
        form = {
            key: values[0] for key, values in parse_qs(request.content.decode()).items()
        }
        aud = form["client_id"]
        google = url == "https://oauth2.googleapis.com/token"
        if google:
            assert aud == GOOGLE_CLIENT and form["client_secret"] == GOOGLE_SECRET
        else:
            assert url in {
                "https://appleid.apple.com/auth/token",
                "https://appleid.apple.com/auth/revoke",
            }
            assert aud in {APPLE_IOS, APPLE_WEB}
            assert jwt.get_unverified_header(form["client_secret"])["kid"] == APPLE_KEY
            client_claims = jwt.decode(
                form["client_secret"],
                self.apple_key.public_key(),
                algorithms=["ES256"],
                audience="https://appleid.apple.com",
                issuer=APPLE_TEAM,
            )
            assert client_claims["sub"] == aud
            if url.endswith("/revoke"):
                self.revoked.append((aud, form["token"]))
                assert form["token_type_hint"] == "refresh_token"
                return httpx.Response(200)
        assert form["grant_type"] == "authorization_code"
        code = json.loads(base64.urlsafe_b64decode(form["code"] + "==="))
        provider = "google" if google else "apple"
        if aud == APPLE_IOS:
            assert "redirect_uri" not in form
        else:
            assert (
                form["redirect_uri"]
                == f"{self.origin}/api/auth/social/{provider}/callback"
            )
        if google:
            assert code["challenge"] == encode(
                hashlib.sha256(form["code_verifier"].encode()).digest()
            )
        now = int(time.time())
        claims = {
            "iss": "https://accounts.google.com"
            if google
            else "https://appleid.apple.com",
            "aud": aud,
            "sub": f"fixture-{provider}",
            "email": "fixture-provider@gmail.com"
            if google
            else "fixture-apple@privaterelay.appleid.com",
            "email_verified": True if google else "true",
            "iat": now,
            "exp": now + 120,
            "nonce": code["nonce"],
            **code.get("claims", {}),
        }
        # Use the advertised signing key unless explicitly exercising rejection.
        key = (
            rsa.generate_private_key(public_exponent=65537, key_size=2048)
            if code.get("bad_signature")
            else self.oidc_key
        )
        self.exchanged.append((provider, aud))
        return httpx.Response(
            200,
            json={
                "id_token": jwt.encode(
                    claims, key, algorithm="RS256", headers={"kid": "fixture-key"}
                ),
                **({} if google else {"refresh_token": f"fixture-refresh-{aud}"}),
            },
        )
