"""Manual entry point that avoids the browser fixtures under tests/e2e/."""

import pytest

from tests.e2e.test_podcast_nginx_slice_cache import (  # noqa: F401
    test_authenticated_slice_cache_behaves_correctly_across_failures_and_restart,
)


pytestmark = pytest.mark.manual
