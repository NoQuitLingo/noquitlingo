"""Pure delivery settings validation, safe during the first Settings import.

Keep model/service/database imports out of this module: Settings is constructed
before app.config.settings exists. The runtime ticket owner reuses these checks.
"""

from __future__ import annotations

import re

_STOCK_BACKEND_KEY = "dev-secret-key-change-in-production-use-openssl-rand-hex-32"
_SLUG = re.compile(r"[A-Za-z0-9_-]{16,128}")


def validate_delivery_configuration(
    origin: str, deployment_id: str, secret_key: str
) -> tuple[str, str, bytes]:
    """Validate primitives without importing the ticket signer or its models."""
    match = (
        re.fullmatch(
            r"https://([A-Za-z0-9.-]+)(?::443)?/?",
            origin,
            flags=re.IGNORECASE | re.ASCII,
        )
        if len(origin) <= 266
        else None
    )
    if match is None:
        raise ValueError("CONTENT_DELIVERY_CLOUDFLARE_URL must be an HTTPS DNS origin")
    host = match.group(1).lower()
    labels = host.split(".")
    if (
        len(host) > 253
        or len(labels) < 2
        or any(
            not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
            for label in labels
        )
        # Alphabetic TLD excludes WHATWG numeric/hex/octal IP spellings too.
        or not re.fullmatch(r"[a-z][a-z0-9-]*", labels[-1])
        or host.endswith(".localhost")
        or host == "localhost.localdomain"
        or host.endswith(".localhost.localdomain")
    ):
        raise ValueError("CONTENT_DELIVERY_CLOUDFLARE_URL must be an HTTPS DNS origin")
    if _SLUG.fullmatch(deployment_id) is None:
        raise ValueError(
            "CONTENT_DELIVERY_DEPLOYMENT_ID must be a 16..128 character slug"
        )
    try:
        backend_key = secret_key.encode("utf-8")
    except UnicodeError:
        raise ValueError(
            "Edge delivery requires a non-default backend SECRET_KEY"
        ) from None
    if len(backend_key) < 32 or secret_key.strip() == _STOCK_BACKEND_KEY:
        raise ValueError(
            "Edge delivery requires a non-default backend SECRET_KEY of at least 32 bytes"
        )
    return f"https://{host}", deployment_id, backend_key
