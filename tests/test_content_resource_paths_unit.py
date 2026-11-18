from app.services.content.core.resource_paths import ContentResourcePaths


def test_content_resource_paths_derive_canonical_layout(tmp_path):
    paths = ContentResourcePaths.from_root(tmp_path / "content")

    assert paths.root == tmp_path / "content"
    assert paths.library == tmp_path / "content" / "library"
    assert paths.local_books == paths.library / "books"
    assert paths.managed_book_uploads == paths.local_books / "managed-uploads"
    assert paths.local_comics == paths.library / "comics"
    assert paths.local_audiobooks == paths.library / "audiobooks"
    assert paths.managed_audiobook_uploads == paths.local_audiobooks / "managed-uploads"
    assert paths.downloaded_podcasts == tmp_path / "content" / "downloads" / "podcasts"
    assert (
        paths.converted_epub_cache == tmp_path / "content" / "cache" / "converted-epub"
    )
    assert paths.cover_cache == tmp_path / "content" / "cache" / "covers"
    assert paths.manifest_cache == tmp_path / "content" / "cache" / "manifests"
    assert (
        paths.transcription_staging
        == tmp_path / "content" / "staging" / "transcription"
    )
    assert (
        paths.content_upload_staging
        == tmp_path / "content" / "staging" / "content-uploads"
    )
    assert not (tmp_path / "content" / "cache" / "podcast-proxy").exists()


def test_content_resource_paths_create_directories(tmp_path):
    paths = ContentResourcePaths.from_root(tmp_path / "content")

    for path in paths.all_dirs():
        assert path.exists()
        assert path.is_dir()
