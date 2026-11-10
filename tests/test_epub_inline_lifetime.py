import weakref

from bs4 import BeautifulSoup
import pytest

from app.services.content_providers.epub.css_semantics import CssSemanticResult
from app.services.content_providers.epub.document_parser import _inline_content


@pytest.mark.parametrize("legacy", [False, True])
def test_inline_walk_releases_css_context_without_forced_collection(legacy):
    tag = BeautifulSoup("<p>Hello world.</p>", "lxml").p
    css = CssSemanticResult.empty()
    reference = weakref.ref(css)
    assert _inline_content(
        tag,
        document_path="chapter.xhtml",
        css_semantics=css,
        _legacy_v8=legacy,
        _text_only=legacy,
    ) == ("Hello world.", ())
    del css
    assert reference() is None
