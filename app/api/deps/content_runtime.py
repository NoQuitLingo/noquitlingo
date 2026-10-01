"""Request access to the App-owned storage runtime; never construct per request."""

from contextlib import AsyncExitStack

from fastapi import Request

from app.services.core.managed_files import ManagedFiles


def get_managed_files(request: Request) -> ManagedFiles | None:
    runtime = getattr(request.app.state, "content_runtime", None)
    return runtime.files if runtime is not None else None


def get_managed_audiobook_transcription(request: Request):
    if getattr(request.app.state, "content_upload_module", None) is None:
        return None
    runtime = getattr(request.app.state, "content_runtime", None)
    return getattr(runtime, "audiobook_transcription", None)


def get_rss_audiobook_transcription(request: Request):
    if getattr(request.app.state, "content_upload_module", None) is None:
        return None
    runtime = getattr(request.app.state, "content_runtime", None)
    return getattr(runtime, "rss_audiobook_transcription", None)


def get_managed_user_avatars(request: Request):
    runtime = getattr(request.app.state, "content_runtime", None)
    return getattr(runtime, "avatars", None)


def get_managed_podcast_review_assets(request: Request):
    runtime = getattr(request.app.state, "content_runtime", None)
    return getattr(runtime, "podcast_review_assets", None)


def get_content_index_service(request: Request):
    # Do not start fresh publishers when startup reconciliation failed.
    if getattr(request.app.state, "content_upload_module", None) is None:
        return None
    runtime = getattr(request.app.state, "content_runtime", None)
    return getattr(runtime, "content_index", None)


def get_content_delivery(request: Request):
    runtime = getattr(request.app.state, "content_runtime", None)
    return getattr(runtime, "delivery", None)


def get_managed_generated_images(request: Request):
    runtime = getattr(request.app.state, "content_runtime", None)
    return getattr(runtime, "generated_images", None)


async def get_content_read_stack():
    """Keep decoded-memory reservations until the response has actually completed."""
    async with AsyncExitStack() as stack:
        yield stack
