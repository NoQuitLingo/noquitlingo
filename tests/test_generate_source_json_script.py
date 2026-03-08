from pathlib import Path

from scripts.generate_source_json import (
    build_source_items_payload,
    extract_epub_paths_from_github_tree,
    paths_to_raw_urls,
    load_epub_urls,
    upsert_discover_source,
)


def test_build_source_items_payload_with_new_yorker_url():
    payload = build_source_items_payload(
        source_id="awesome-english-ebooks-02_new_yorker",
        source_title="Awesome English Ebooks - New Yorker",
        source_description="New Yorker EPUB index",
        epub_urls=[
            "https://raw.githubusercontent.com/hehonghui/awesome-english-ebooks/refs/heads/master/02_new_yorker/2025.01.06/new_yorker.2025.01.06.epub"
        ],
        author="The New Yorker",
        tags=["new_yorker", "magazine", "weekly"],
        item_title_prefix="The New Yorker",
        updated_at="2026-03-08T00:00:00Z",
    )

    assert payload["source_id"] == "awesome-english-ebooks-02_new_yorker"
    assert payload["updated_at"] == "2026-03-08T00:00:00Z"
    assert len(payload["items"]) == 1

    item = payload["items"][0]
    assert item["item_id"] == "02_new_yorker/2025.01.06/new_yorker.2025.01.06.epub"
    assert item["title"] == "The New Yorker 2025-01-06"
    assert item["published_at"] == "2025-01-06"
    assert item["collection_id"] == "2025"
    assert item["is_latest"] is True
    assert item["resources"]["native"][0]["download_url"].endswith(
        "new_yorker.2025.01.06.epub"
    )
    assert item["mode_capabilities"]["reading"] == "native"
    assert item["mode_capabilities"]["sentence_study"] == "derivable"


def test_upsert_discover_source_replaces_existing_items_url():
    discover_payload = {
        "version": 1,
        "updated_at": "2026-03-01T00:00:00Z",
        "sources": [
            {
                "source_id": "awesome-english-ebooks-01_economist",
                "source_type": "reading",
                "title": "Awesome English Ebooks - Economist",
                "description": "Weekly Economist EPUB index",
                "cover_url": None,
                "supports": ["reading", "sentence_study"],
                "items_url": "https://raw.githubusercontent.com/AHGGG/e-economist-github-source/refs/heads/master/github-epub-source-index.json",
            }
        ],
    }

    updated = upsert_discover_source(
        discover_payload=discover_payload,
        source_id="awesome-english-ebooks-01_economist",
        source_title="Awesome English Ebooks - Economist",
        source_description="Weekly Economist EPUB index",
        items_url="https://raw.githubusercontent.com/AHGGG/e-economist-github-source/refs/heads/master/source-awesome-english-ebooks-01_economist.json",
        updated_at="2026-03-08T00:00:00Z",
    )

    assert updated["updated_at"] == "2026-03-08T00:00:00Z"
    assert len(updated["sources"]) == 1
    assert updated["sources"][0]["items_url"].endswith(
        "source-awesome-english-ebooks-01_economist.json"
    )


def test_load_epub_urls_filters_blank_lines(tmp_path: Path):
    urls_file = tmp_path / "epub-urls.txt"
    urls_file.write_text(
        "\n# comment\nhttps://a.example/a.epub\n\nhttps://b.example/b.epub\n",
        encoding="utf-8",
    )

    urls = load_epub_urls(urls_file)
    assert urls == ["https://a.example/a.epub", "https://b.example/b.epub"]


def test_extract_epub_paths_from_github_tree_filters_and_sorts():
    payload = {
        "tree": [
            {"type": "blob", "path": "README.md"},
            {
                "type": "blob",
                "path": "02_new_yorker/2025.01.13/new_yorker.2025.01.13.epub",
            },
            {
                "type": "blob",
                "path": "02_new_yorker/2025.01.06/new_yorker.2025.01.06.epub",
            },
            {
                "type": "blob",
                "path": "02_new_yorker/2025.01.06/new_yorker.2025.01.06.EPUB",
            },
            {
                "type": "tree",
                "path": "02_new_yorker/2025.01.20",
            },
            {
                "type": "blob",
                "path": "01_economist/te_2025.01.04/TheEconomist.2025.01.04.epub",
            },
        ]
    }

    paths = extract_epub_paths_from_github_tree(payload, "02_new_yorker")

    assert paths == [
        "02_new_yorker/2025.01.06/new_yorker.2025.01.06.epub",
        "02_new_yorker/2025.01.13/new_yorker.2025.01.13.epub",
    ]


def test_paths_to_raw_urls_builds_expected_urls():
    urls = paths_to_raw_urls(
        owner="hehonghui",
        repo="awesome-english-ebooks",
        ref="master",
        paths=["02_new_yorker/2025.01.06/new_yorker.2025.01.06.epub"],
    )
    assert urls == [
        "https://raw.githubusercontent.com/hehonghui/awesome-english-ebooks/refs/heads/master/02_new_yorker/2025.01.06/new_yorker.2025.01.06.epub"
    ]
