"""Actual App/auth/import/PDF.js journey; not native, live S3 or Cloudflare proof."""

from tests.e2e.test_managed_audiobook_browser import (
    _run_managed_content_browser,
    base_url,  # noqa: F401 -- don't start the unrelated legacy E2E server
)


def test_managed_pdf_negotiation_canvas_ranges_and_stream_retirement(tmp_path):
    _run_managed_content_browser(tmp_path, "pdf-delivery-managed-live-backend.spec.ts")
