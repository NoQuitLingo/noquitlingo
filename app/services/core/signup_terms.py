"""Terms version admitted by the current new-account flows."""

from app.services.core.observability import ApplicationError

SIGNUP_TERMS_VERSION = "1.0"


def require_signup_terms(version: str | None) -> str:
    if version != SIGNUP_TERMS_VERSION:
        raise ApplicationError(
            code="auth.terms.version.required",
            status_code=409,
            safe_message="Review the current Terms of Use before creating an account.",
            expected=True,
        )
    return version
