from dataclasses import dataclass


@dataclass(frozen=True)
class ComicPageEntry:
    index: int
    entry_name: str
    asset_path: str
    media_type: str
