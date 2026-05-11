from app.config import Settings
from app.models.content.content_schemas import SourceType


def test_source_type_includes_comic():
    assert SourceType.COMIC.value == "comic"


def test_comic_library_dirs_default_from_content_and_local_roots(tmp_path):
    settings = Settings(
        _env_file=None,
        USER_HOME=tmp_path / "home",
        CONTENT_DOWNLOAD_DIR=str(tmp_path / "downloads"),
        LOCAL_RESOURCES_DIR=str(tmp_path / "local-resources"),
        COMIC_LIBRARY_DIR="",
        LOCAL_COMIC_LIBRARY_DIR="",
    )

    assert settings.comic_library_dir == tmp_path / "downloads" / "comics"
    assert settings.local_comic_library_dir == tmp_path / "local-resources" / "comics"
    assert settings.comic_library_dir.exists()
    assert settings.local_comic_library_dir.exists()


def test_comic_library_dirs_support_explicit_overrides(tmp_path):
    settings = Settings(
        _env_file=None,
        USER_HOME=tmp_path / "home",
        COMIC_LIBRARY_DIR=str(tmp_path / "comic-main"),
        LOCAL_COMIC_LIBRARY_DIR=str(tmp_path / "comic-local"),
    )

    assert settings.comic_library_dir == tmp_path / "comic-main"
    assert settings.local_comic_library_dir == tmp_path / "comic-local"
