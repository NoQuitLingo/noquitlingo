"""Finite failure facts for private byte operations, never exception messages."""

import re

from app.services.core.managed_storage import StorageError

_STORAGE_CODES = frozenset(
    "storage." + code
    for code in (
        "busy",
        "closed",
        "capacity_exhausted",
        "local_io_failed",
        "integrity_failed",
        "invalid_reference",
        "invalid_request",
        "invalid_range",
        "invalid_configuration",
        "location_mismatch",
        "object_changed",
        "object_too_large",
        "not_found",
        "not_ready",
        "source_changed",
        "access_denied",
        "provider_unavailable",
        "provider_error",
        "workspaces_unconfigured",
        "workspace_unconfigured",
    )
)


def storage_failure_fields(error: BaseException) -> dict:
    """Bounded chain metadata, including driver wrappers and suppressed context.

    Intentionally omit messages, tracebacks, SQL/parameters, filenames, URLs and
    arbitrary provider codes. The existing logger supplies request correlation.
    """
    pending, seen, chain = [error], set(), []
    while pending and len(chain) < 8:
        current = pending.pop(0)
        if id(current) in seen:
            continue
        seen.add(id(current))
        facts = {"type": type(current).__name__}
        if isinstance(current, StorageError) and current.code in _STORAGE_CODES:
            facts["storage_code"] = current.code
        for key in ("errno", "winerror", "status_code"):
            value = getattr(current, key, None)
            if type(value) is int:
                facts[key] = value
        state = getattr(current, "sqlstate", None)
        if isinstance(state, str) and re.fullmatch(r"[0-9A-Z]{5}", state):
            facts["sqlstate"] = state
        diagnostic = getattr(current, "diag", None)
        constraint = getattr(diagnostic, "constraint_name", None)
        if constraint == "ux_generated_images_word_context":
            facts["constraint"] = constraint
        chain.append(facts)
        for child in (
            getattr(current, "orig", None),
            current.__cause__,
            current.__context__,
        ):
            if isinstance(child, BaseException) and id(child) not in seen:
                pending.append(child)
    return {"failure_chain": chain}
