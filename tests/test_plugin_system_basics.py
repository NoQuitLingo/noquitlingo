from app.services.plugins.connectors import _parse_github_tree_url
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
