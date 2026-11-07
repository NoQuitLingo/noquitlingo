import pytest

from app.services.content_providers.epub.rich_content import (
    has_authored_spacing,
    sentence_anchor_text,
)


@pytest.mark.parametrize(
    ("text", "authored_spacing", "anchor"),
    [
        ("", False, ""),
        ("  one\t two  ", False, "one\t two"),
        ("one\u00a0 two", True, "one two"),
        (" caf\u00e9  \U0001f30d ", False, "caf\u00e9  \U0001f30d"),
    ],
)
def test_anchor_spacing_preserves_ascii_and_nonspacing_unicode(
    text, authored_spacing, anchor
):
    assert has_authored_spacing(text) is authored_spacing
    assert sentence_anchor_text(text) == anchor


def test_authored_spacing_keeps_string_subclass_iteration():
    class CustomText(str):
        def isascii(self):
            raise AssertionError("the fast path must use an exact built-in string")

        def __iter__(self):
            return iter("\u00a0")

    assert has_authored_spacing(CustomText("ascii")) is True
