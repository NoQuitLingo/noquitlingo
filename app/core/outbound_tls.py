"""Process-shared CA trust for outbound clients; never share client state."""

import os
import ssl
from functools import cache, lru_cache

import certifi
import httpx


@cache
def verified_public_tls_context() -> ssl.SSLContext:
    """Share public CA roots per worker, not clients, cookies or credentials."""
    return httpx.create_ssl_context(verify=True, trust_env=False)


@lru_cache(maxsize=1)
def _configured_ca_context(
    *, cafile: str | None = None, capath: str | None = None
) -> ssl.SSLContext:
    # Restart the worker after replacing a CA bundle in place.
    return ssl.create_default_context(cafile=cafile, capath=capath)


def verified_env_tls_context() -> ssl.SSLContext:
    """Match HTTPX's SSL_CERT_FILE → SSL_CERT_DIR → public bundle precedence."""
    if cafile := os.environ.get("SSL_CERT_FILE"):
        if cafile != certifi.where():
            return _configured_ca_context(cafile=cafile)
    elif capath := os.environ.get("SSL_CERT_DIR"):
        return _configured_ca_context(capath=capath)
    return verified_public_tls_context()
