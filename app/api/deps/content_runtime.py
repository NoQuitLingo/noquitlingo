"""Request access to the App-owned storage runtime; never construct per request."""

from fastapi import Request

from app.services.core.managed_files import ManagedFiles


def get_managed_files(request: Request) -> ManagedFiles | None:
    runtime = getattr(request.app.state, "content_runtime", None)
    return runtime.files if runtime is not None else None
