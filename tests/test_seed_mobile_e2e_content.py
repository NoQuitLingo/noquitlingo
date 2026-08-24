from __future__ import annotations

import json
import os
import subprocess
import sys
import wave
from pathlib import Path
from zipfile import ZipFile

from scripts.seed_mobile_e2e_content import seed_mobile_e2e_content
from app.services.content_providers.epub_provider import EpubProvider


def test_seed_mobile_e2e_content_writes_deterministic_fixtures(tmp_path: Path):
    result = seed_mobile_e2e_content(tmp_path, force=True)

    epub_path = tmp_path / "library" / "books" / "mobile-e2e-reading.epub"
    comic_path = tmp_path / "library" / "comics" / "mobile-e2e-comic.cbz"
    audiobook_dir = tmp_path / "library" / "audiobooks" / "mobile-e2e-audiobook"

    assert result.content_root == tmp_path
    assert result.epub_path == epub_path
    assert result.comic_path == comic_path
    assert result.audiobook_dir == audiobook_dir

    assert epub_path.exists()
    with ZipFile(epub_path) as epub:
        chapter = epub.read("OEBPS/chapter-1.xhtml").decode("utf-8")
    assert "Mobile E2E Reading Fixture" in chapter
    assert "The seeded reader opens a real EPUB chapter." in chapter

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path / "library" / "books"
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache" / "converted-epub"
    articles = provider.get_articles("mobile-e2e-reading.epub")
    assert len(articles) == 1
    assert provider.get_block_sentence_count(articles[0]) >= 3
    article_text = " ".join(block.text or "" for block in articles[0]["blocks"])
    semantic_kinds = {
        span.kind
        for block in articles[0]["blocks"]
        for span in block.inline_spans or []
    }
    assert semantic_kinds >= {
        "emphasis",
        "strong",
        "underline",
        "strikethrough",
        "superscript",
        "subscript",
    }
    assert "CSS HIDDEN LEAK MARKER" not in article_text
    assert "CSS INVISIBLE LEAK MARKER" not in article_text

    assert comic_path.exists()
    with ZipFile(comic_path) as comic:
        names = comic.namelist()
    assert names == ["001-mobile-e2e-page.png", "002-mobile-e2e-page.png"]

    metadata = json.loads((audiobook_dir / "metadata.json").read_text(encoding="utf-8"))
    assert metadata["title"] == "Mobile E2E Audiobook"
    assert (audiobook_dir / "audio.wav").exists()
    assert (audiobook_dir / "audio.srt").read_text(encoding="utf-8").startswith("1\n")

    with wave.open(str(audiobook_dir / "audio.wav"), "rb") as audio:
        assert audio.getnchannels() == 1
        assert audio.getframerate() == 8000
        assert audio.getnframes() > 0


def test_seed_mobile_e2e_content_cli_uses_content_root_env(tmp_path: Path):
    env = {**os.environ, "CONTENT_ROOT": str(tmp_path)}

    completed = subprocess.run(
        [sys.executable, "scripts/seed_mobile_e2e_content.py", "--force"],
        check=False,
        cwd=Path(__file__).resolve().parents[1],
        env=env,
        text=True,
        capture_output=True,
    )

    assert completed.returncode == 0, completed.stderr
    assert "Mobile E2E Reading Fixture" in completed.stdout
    assert (tmp_path / "library" / "books" / "mobile-e2e-reading.epub").exists()
