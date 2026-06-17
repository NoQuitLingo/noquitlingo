from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path


RESERVED_LIBRARY_DIR_NAMES = {
    "audiobooks",
    "books",
    "cache",
    "comics",
    "downloads",
    "incoming",
    "staging",
}


@dataclass(frozen=True)
class LibraryFolderRoot:
    path: Path
    key: str
    root_kind: str = "folder"


def discover_user_library_folders(library_root: Path) -> list[LibraryFolderRoot]:
    root = Path(library_root).expanduser()
    if not root.exists() or not root.is_dir():
        return []

    folders: list[LibraryFolderRoot] = []
    for child in sorted(root.iterdir(), key=lambda path: path.name.lower()):
        if not child.is_dir() or child.name.startswith("."):
            continue
        if child.name.lower() in RESERVED_LIBRARY_DIR_NAMES:
            continue
        folders.append(LibraryFolderRoot(path=child, key=child.name))
    return folders
