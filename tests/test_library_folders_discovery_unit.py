from app.services.content.library_folders import discover_user_library_folders


def test_discovers_user_library_folders(tmp_path):
    library = tmp_path / "library"
    for name in ("books", "comics", "audiobooks", "自建", "UI UX"):
        (library / name).mkdir(parents=True)

    folders = discover_user_library_folders(library)

    assert [folder.key for folder in folders] == ["UI UX", "自建"]
    assert [folder.root_kind for folder in folders] == ["folder", "folder"]
    assert [folder.path for folder in folders] == [library / "UI UX", library / "自建"]


def test_discovery_ignores_reserved_and_hidden_folders(tmp_path):
    library = tmp_path / "library"
    for name in (
        ".hidden",
        "books",
        "cache",
        "downloads",
        "incoming",
        "staging",
        "Work",
    ):
        (library / name).mkdir(parents=True)

    folders = discover_user_library_folders(library)

    assert [folder.key for folder in folders] == ["Work"]


def test_discovery_returns_empty_for_missing_library(tmp_path):
    assert discover_user_library_folders(tmp_path / "missing") == []
