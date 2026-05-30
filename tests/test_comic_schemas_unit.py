from app.models.content.content_schemas import SourceType
from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.content_providers.comic.library_repository import ComicLibraryRepository


def test_source_type_includes_comic():
    assert SourceType.COMIC.value == "comic"


def test_comic_repository_defaults_to_content_local_comics(monkeypatch, tmp_path):
    paths = ContentResourcePaths.from_root(tmp_path / "content")
    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.content_paths",
        paths,
    )

    repo = ComicLibraryRepository()

    assert repo.local_dir == paths.local_comics
    assert repo.main_dir == paths.local_comics
