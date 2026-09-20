from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from app.config import settings


@dataclass(frozen=True)
class ContentResourcePaths:
    root: Path
    library: Path
    local_books: Path
    managed_book_uploads: Path
    local_comics: Path
    local_audiobooks: Path
    managed_audiobook_uploads: Path
    downloaded_podcasts: Path
    converted_epub_cache: Path
    parsed_epub_artifacts: Path
    cover_cache: Path
    comic_page_cache: Path
    rss_audiobook_audio: Path
    rss_audiobook_transcripts: Path
    manifest_cache: Path
    transcription_staging: Path
    content_upload_staging: Path
    podcast_review_assets: Path

    @classmethod
    def from_root(cls, root: Path | str) -> "ContentResourcePaths":
        root_path = Path(root).expanduser()
        paths = cls(
            root=root_path,
            library=root_path / "library",
            local_books=root_path / "library" / "books",
            managed_book_uploads=(root_path / "library" / "books" / "managed-uploads"),
            local_comics=root_path / "library" / "comics",
            local_audiobooks=root_path / "library" / "audiobooks",
            managed_audiobook_uploads=(
                root_path / "library" / "audiobooks" / "managed-uploads"
            ),
            downloaded_podcasts=root_path / "downloads" / "podcasts",
            converted_epub_cache=root_path / "cache" / "converted-epub",
            parsed_epub_artifacts=root_path / "cache" / "epub-artifacts",
            cover_cache=root_path / "cache" / "covers",
            comic_page_cache=root_path / "cache" / "comic-pages",
            rss_audiobook_audio=(root_path / "cache" / "rss-audiobook-audio"),
            rss_audiobook_transcripts=(
                root_path / "cache" / "rss-audiobook-transcripts"
            ),
            manifest_cache=root_path / "cache" / "manifests",
            transcription_staging=root_path / "staging" / "transcription",
            content_upload_staging=root_path / "staging" / "content-uploads",
            podcast_review_assets=root_path / "review" / "podcast-clips",
        )
        for path in paths.all_dirs():
            path.mkdir(parents=True, exist_ok=True)
        return paths

    def all_dirs(self) -> tuple[Path, ...]:
        return (
            self.root,
            self.library,
            self.local_books,
            self.managed_book_uploads,
            self.local_comics,
            self.local_audiobooks,
            self.managed_audiobook_uploads,
            self.downloaded_podcasts,
            self.converted_epub_cache,
            self.parsed_epub_artifacts,
            self.cover_cache,
            self.comic_page_cache,
            self.rss_audiobook_audio,
            self.rss_audiobook_transcripts,
            self.manifest_cache,
            self.transcription_staging,
            self.content_upload_staging,
            self.podcast_review_assets,
        )


content_paths = ContentResourcePaths.from_root(settings.content_root)
