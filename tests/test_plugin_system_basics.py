from app.services.plugins.connectors import (
    GithubEpubConnector,
    _normalize_github_index_url,
    _parse_github_tree_url,
)
from app.services.plugins.crypto import decrypt_config, encrypt_config


def test_plugin_config_encrypt_roundtrip():
    payload = {
        "tree_url": "https://github.com/hehonghui/awesome-english-ebooks/tree/master/01_economist"
    }
    encrypted = encrypt_config(payload)
    assert encrypted
    assert decrypt_config(encrypted) == payload


def test_parse_github_tree_url():
    owner, repo, ref, path = _parse_github_tree_url(
        "https://github.com/hehonghui/awesome-english-ebooks/tree/master/01_economist/te_2026.02.28"
    )
    assert owner == "hehonghui"
    assert repo == "awesome-english-ebooks"
    assert ref == "master"
    assert path == "01_economist/te_2026.02.28"


def test_github_index_normalization():
    connector = GithubEpubConnector()
    items = connector._normalize_index_items(
        {
            "version": 1,
            "books": [
                {
                    "book_id": "te_2026.02.28",
                    "collection_id": "2026",
                    "title": "The Economist 2026-02-28",
                    "url": "https://raw.githubusercontent.com/example/repo/main/TheEconomist.2026.02.28.epub",
                    "size_bytes": 123,
                    "checksum_sha256": "abc123",
                    "cover_url": "https://raw.githubusercontent.com/example/repo/main/cover.jpg",
                    "published_at": "2026-02-28",
                    "is_latest": True,
                }
            ],
        }
    )
    assert len(items) == 1
    first = items[0]
    assert first["item_id"] == "te_2026.02.28"
    assert first["collection_id"] == "2026"
    assert first["resource"]["media_type"] == "epub"
    assert first["resource"]["checksum"] == "sha256:abc123"
    assert first["metadata"]["cover_url"]


def test_normalize_github_blob_index_url():
    blob_url = (
        "https://github.com/AHGGG/e-economist-github-source/blob/"
        "master/github-epub-source-index.json"
    )
    assert _normalize_github_index_url(blob_url) == (
        "https://raw.githubusercontent.com/AHGGG/e-economist-github-source/"
        "refs/heads/master/github-epub-source-index.json"
    )
