"""Opaque IDs and credential-safe fingerprints for voice telemetry."""

import hashlib
import secrets
import uuid


def _opaque_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex}"


def new_session_id() -> str:
    return _opaque_id("tts_s")


def new_utterance_id() -> str:
    return _opaque_id("tts_u")


def new_conversation_session_id() -> str:
    return _opaque_id("conv_s")


def new_conversation_turn_id() -> str:
    return _opaque_id("conv_t")


def new_conversation_response_id() -> str:
    return _opaque_id("conv_r")


def new_conversation_transcript_id() -> str:
    return _opaque_id("conv_x")


def new_caption_session_id() -> str:
    return _opaque_id("cap_s")


def new_trace_id() -> str:
    return secrets.token_hex(16)


def credential_fingerprint(secret: str) -> str:
    """Return a short one-way label; never log or expose the credential itself."""

    return hashlib.sha256(secret.encode("utf-8")).hexdigest()[:16]
