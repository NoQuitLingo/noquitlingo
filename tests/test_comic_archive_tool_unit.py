from pathlib import Path

from app.services.content_providers.comic.archive_tool import (
    ArchiveToolConfig,
    archive_tool_supports_rar,
    resolve_archive_tool,
)


def test_resolve_archive_tool_prefers_explicit_existing_path(tmp_path):
    tool = tmp_path / "7z.exe"
    tool.write_text("fake", encoding="utf-8")

    resolved = resolve_archive_tool(
        ArchiveToolConfig(explicit_tool=str(tool), search_path=""),
    )

    assert resolved is not None
    assert resolved.command == str(tool)
    assert resolved.source == "explicit"


def test_resolve_archive_tool_returns_none_for_missing_tools(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "app.services.content_providers.comic.archive_tool._common_archive_tool_paths",
        lambda: (),
    )

    resolved = resolve_archive_tool(
        ArchiveToolConfig(explicit_tool="", search_path=str(tmp_path)),
    )

    assert resolved is None


def test_resolve_archive_tool_uses_bundled_only_after_path(tmp_path):
    path_dir = tmp_path / "path"
    path_dir.mkdir()
    path_tool = path_dir / "7z.exe"
    path_tool.write_text("fake", encoding="utf-8")
    path_tool.chmod(0o755)
    bundled_tool = tmp_path / "bundled-7z.exe"
    bundled_tool.write_text("fake", encoding="utf-8")

    resolved = resolve_archive_tool(
        ArchiveToolConfig(
            explicit_tool="",
            bundled_tool=str(bundled_tool),
            search_path=str(path_dir),
        ),
    )

    assert resolved is not None
    assert Path(resolved.command) == path_tool
    assert resolved.source == "path"


def test_resolve_archive_tool_prefers_7zz_over_7z_on_path(tmp_path):
    path_dir = tmp_path / "path"
    path_dir.mkdir()
    old_tool = path_dir / "7z.exe"
    old_tool.write_text("fake", encoding="utf-8")
    old_tool.chmod(0o755)
    official_tool = path_dir / "7zz.exe"
    official_tool.write_text("fake", encoding="utf-8")
    official_tool.chmod(0o755)

    resolved = resolve_archive_tool(
        ArchiveToolConfig(explicit_tool="", search_path=str(path_dir)),
    )

    assert resolved is not None
    assert Path(resolved.command) == official_tool
    assert resolved.source == "path"


def test_resolve_archive_tool_checks_common_locations_before_bundled(
    tmp_path, monkeypatch
):
    common_tool = tmp_path / "common-7z.exe"
    common_tool.write_text("fake", encoding="utf-8")
    bundled_tool = tmp_path / "bundled-7z.exe"
    bundled_tool.write_text("fake", encoding="utf-8")
    monkeypatch.setattr(
        "app.services.content_providers.comic.archive_tool._common_archive_tool_paths",
        lambda: (str(common_tool),),
    )

    resolved = resolve_archive_tool(
        ArchiveToolConfig(
            explicit_tool="",
            bundled_tool=str(bundled_tool),
            search_path="",
        ),
    )

    assert resolved is not None
    assert resolved.command == str(common_tool)
    assert resolved.source == "common-path"


def test_resolve_archive_tool_prefers_official_common_7zz_over_usr_bin_7z(
    tmp_path, monkeypatch
):
    old_dir = tmp_path / "usr" / "bin"
    old_dir.mkdir(parents=True)
    old_tool = old_dir / "7z"
    old_tool.write_text("fake", encoding="utf-8")
    official_dir = tmp_path / "usr" / "local" / "bin"
    official_dir.mkdir(parents=True)
    official_tool = official_dir / "7zz"
    official_tool.write_text("fake", encoding="utf-8")
    monkeypatch.setattr(
        "app.services.content_providers.comic.archive_tool._common_archive_tool_paths",
        lambda: (str(old_tool), str(official_tool)),
    )

    resolved = resolve_archive_tool(
        ArchiveToolConfig(explicit_tool="", search_path=""),
    )

    assert resolved is not None
    assert resolved.command == str(official_tool)
    assert resolved.source == "common-path"


def test_archive_tool_supports_rar_detects_rar_and_rar5():
    output = """
Formats:
 0  ...F..................  Rar      rar r00       R a r ! 1A 07 00
 0  ...F..................  Rar5     rar r00       R a r ! 1A 07 01 00
"""

    assert archive_tool_supports_rar(output) is True


def test_archive_tool_supports_rar_rejects_rar_without_rar5():
    output = """
Formats:
 0  ...F..................  Rar      rar r00       R a r ! 1A 07 00
"""

    assert archive_tool_supports_rar(output) is False
