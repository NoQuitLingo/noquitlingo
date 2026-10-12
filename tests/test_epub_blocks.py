"""Test structured block extraction from EPUB files."""

import pytest

from app.services.content_providers import epub_provider as module
from app.services.content_providers.epub_provider import EpubProvider
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


@pytest.mark.asyncio
async def test_epub_blocks_extraction(tmp_path):
    """Owned EPUB bytes require the heading/image/text ordering to survive fetch."""
    module._epub_cache.clear()
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_EPUB_DIR = tmp_path / "local"
    write_epub_fixture(
        tmp_path / "ordered.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    "chapter",
                    "Text/chapter.xhtml",
                    "Ordered chapter",
                    '<h1>Ordered chapter</h1><img src="../Images/panel.jpg" alt="Panel"/>'
                    "<p>The first paragraph contains a complete sentence.</p>"
                    "<p>The final paragraph also contains a complete sentence.</p>",
                )
            ],
            resources=[
                EpubResource("panel", "Images/panel.jpg", b"panel-bytes", "image/jpeg")
            ],
            spine_ids=["chapter"],
        ),
    )
    bundle = await provider.fetch("ordered.epub", chapter_index=0)
    assert [block.type.value for block in bundle.blocks] == [
        "heading",
        "image",
        "paragraph",
        "paragraph",
    ]
    assert bundle.blocks[1].image_path == "Images/panel.jpg"
    assert bundle.blocks[2].sentences == [
        "The first paragraph contains a complete sentence."
    ]
    assert bundle.blocks[3].sentences == [
        "The final paragraph also contains a complete sentence."
    ]


@pytest.mark.asyncio
async def test_lenient_sentence_splitting():
    """Test that sentences are not over-filtered."""
    provider = EpubProvider()

    # Test with sample text - includes drop-cap scenario
    text = (
        "T HE BIG noise in 2025 has been President Donald Trump. Launching a barrage."
    )
    sentences = provider._split_sentences_lenient(text)

    assert len(sentences) == 2, (
        f"Expected 2 sentences, got {len(sentences)}: {sentences}"
    )
    # Drop-cap should be fixed
    assert sentences[0] == "THE BIG noise in 2025 has been President Donald Trump.", (
        f"First sentence wrong: {sentences[0]}"
    )
    assert sentences[1] == "Launching a barrage.", (
        f"Second sentence wrong: {sentences[1]}"
    )


@pytest.mark.asyncio
async def test_blocks_preserve_dom_order():
    """Test that blocks are in DOM order (images not moved to middle)."""
    from bs4 import BeautifulSoup

    provider = EpubProvider()

    # Sample HTML with image at start
    html = """
    <body>
        <h1>Test Article</h1>
        <img src="images/test.jpg" alt="Test image"/>
        <p>This is the first paragraph with enough text to pass filtering.</p>
        <p>This is the second paragraph with more text for testing.</p>
    </body>
    """
    soup = BeautifulSoup(html, "html.parser")
    blocks = provider._extract_structured_blocks(soup)

    # Should have: heading, image, paragraph, paragraph
    assert len(blocks) >= 3, f"Expected at least 3 blocks, got {len(blocks)}"

    block_types = [b.type.value for b in blocks]

    # Heading should be first
    assert block_types[0] == "heading", (
        f"First block should be heading, got {block_types[0]}"
    )

    # Image should come before paragraphs (at index 1)
    assert "image" in block_types
    para_indices = [i for i, t in enumerate(block_types) if t == "paragraph"]
    assert para_indices
    assert block_types.index("image") < para_indices[0]


def test_blocks_extract_plain_list_items_without_duplicating_nested_paragraphs():
    from bs4 import BeautifulSoup

    provider = EpubProvider()
    soup = BeautifulSoup(
        """
        <body>
          <h2>MACROECONOMICS</h2>
          <p>Macroeconomists analyze the systems nations create for allocating goods and services. Their questions are varied and matter to individuals and policymakers alike:</p>
          <ul>
            <li>How do you measure the economy?</li>
            <li><p>Why does unemployment exist?</p></li>
          </ul>
        </body>
        """,
        "html.parser",
    )

    blocks = provider._extract_structured_blocks(soup)
    list_items = {
        block.text: block.type.value
        for block in blocks
        if block.text
        in {
            "How do you measure the economy?",
            "Why does unemployment exist?",
        }
    }

    assert list_items == {
        "How do you measure the economy?": "paragraph",
        "Why does unemployment exist?": "paragraph",
    }


def test_blocks_preserve_list_markers_levels_and_ordered_indexes():
    from bs4 import BeautifulSoup

    provider = EpubProvider()
    soup = BeautifulSoup(
        """
        <body>
          <ul>
            <li>An unordered top-level item.</li>
            <li>
              An outer item with nested details.
              <ol start="3">
                <li>A nested ordered item.</li>
                <li value="7"><p>An explicitly numbered nested item.</p></li>
              </ol>
            </li>
          </ul>
        </body>
        """,
        "html.parser",
    )

    blocks = provider._extract_structured_blocks(soup)
    list_blocks = {block.text: block for block in blocks}

    top_level = list_blocks["An unordered top-level item."]
    assert top_level.list_kind == "unordered"
    assert top_level.list_level == 0
    assert top_level.list_index is None
    assert list_blocks["A nested ordered item."].list_level == 1
    assert list_blocks["A nested ordered item."].list_index == 3
    assert list_blocks["An explicitly numbered nested item."].list_kind == "ordered"
    assert list_blocks["An explicitly numbered nested item."].list_index == 7


@pytest.mark.asyncio
async def test_fetch_resolves_relative_image_block_paths_against_xhtml_path(tmp_path):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_EPUB_DIR = tmp_path / "local"

    body = (
        '<h1>Chapter</h1><img src="../Images/panel.jpg" alt="Panel"/>'
        "<p>"
        + "Alpha chapter sentence with enough prose for block extraction. " * 4
        + "</p>"
    )
    write_epub_fixture(
        tmp_path / "relative-image-block.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("chapter", "Text/chapters/ch1.xhtml", "Chapter", body)
            ],
            resources=[
                EpubResource(
                    "panel",
                    "Text/Images/panel.jpg",
                    b"panel-bytes",
                    "image/jpeg",
                )
            ],
            spine_ids=["chapter"],
        ),
    )

    bundle = await provider.fetch(filename="relative-image-block.epub", chapter_index=0)
    image_block = next(block for block in bundle.blocks if block.type.value == "image")

    assert image_block.image_path == "Text/Images/panel.jpg"


@pytest.mark.asyncio
async def test_fetch_assigns_stable_block_ids_and_anchor_metadata(tmp_path):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_EPUB_DIR = tmp_path / "local"

    write_epub_fixture(
        tmp_path / "stable-anchors.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    "chapter",
                    "Text/chapter.xhtml",
                    "Anchor Chapter",
                    "<h1>Anchor Chapter</h1>"
                    "<p>First paragraph has one sentence. Second sentence follows.</p>"
                    "<p>Another paragraph keeps old text behavior.</p>",
                )
            ],
            spine_ids=["chapter"],
        ),
    )

    first = await provider.fetch(filename="stable-anchors.epub", chapter_index=0)
    second = await provider.fetch(filename="stable-anchors.epub", chapter_index=0)

    assert [block.block_id for block in first.blocks] == ["b0", "b1", "b2"]
    assert [block.block_id for block in second.blocks] == ["b0", "b1", "b2"]
    assert first.blocks[1].anchor_id == f"{first.id}#b1"
    assert first.metadata["has_stable_anchors"] is True
    assert first.metadata["anchor_version"] == 1
