from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import re
import shutil


ARCHIVE_TOOL_NAMES = ("7zz", "7zz.exe", "7z", "7z.exe", "7za", "7za.exe")


@dataclass(frozen=True)
class ArchiveToolConfig:
    explicit_tool: str = ""
    bundled_tool: str = ""
    search_path: str | None = None


@dataclass(frozen=True)
class ResolvedArchiveTool:
    command: str
    source: str
    kind: str


def _existing_executable(path: str) -> str | None:
    value = str(path or "").strip().strip('"')
    if not value:
        return None
    candidate = Path(value).expanduser()
    return str(candidate) if candidate.is_file() else None


def resolve_archive_tool(config: ArchiveToolConfig) -> ResolvedArchiveTool | None:
    explicit = _existing_executable(config.explicit_tool)
    if explicit:
        return ResolvedArchiveTool(explicit, "explicit", _tool_kind(explicit))

    search_path = (
        config.search_path if config.search_path is not None else os.environ.get("PATH")
    )
    for name in ARCHIVE_TOOL_NAMES:
        found = shutil.which(name, path=search_path)
        if found:
            return ResolvedArchiveTool(found, "path", _tool_kind(name))

    common_tools = [
        found
        for candidate in _common_archive_tool_paths()
        if (found := _existing_executable(candidate))
    ]
    if common_tools:
        found = sorted(common_tools, key=_tool_priority)[0]
        return ResolvedArchiveTool(found, "common-path", _tool_kind(found))

    bundled = _existing_executable(config.bundled_tool)
    if bundled:
        return ResolvedArchiveTool(bundled, "bundled", _tool_kind(bundled))

    return None


def _tool_kind(command: str) -> str:
    name = Path(command).name.lower()
    if name.startswith("7z"):
        return "7z"
    return "unknown"


def _tool_priority(command: str) -> int:
    name = Path(command).name.lower()
    try:
        return ARCHIVE_TOOL_NAMES.index(name)
    except ValueError:
        return len(ARCHIVE_TOOL_NAMES)


def _common_archive_tool_paths() -> tuple[str, ...]:
    return (
        "/usr/local/bin/7zz",
        "/usr/local/bin/7z",
        "/usr/local/bin/7za",
        "/usr/bin/7zz",
        "/usr/bin/7z",
        "/usr/bin/7za",
        "/opt/homebrew/bin/7zz",
        "/opt/homebrew/bin/7z",
        "/opt/homebrew/bin/7za",
        r"C:\Program Files\7-Zip\7z.exe",
        r"C:\Program Files (x86)\7-Zip\7z.exe",
    )


def archive_tool_supports_rar(info_output: str) -> bool:
    tokens = set(re.findall(r"\b[a-z0-9]+\b", info_output.lower()))
    return "rar" in tokens and "rar5" in tokens
