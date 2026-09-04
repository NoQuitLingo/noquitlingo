from __future__ import annotations

import argparse
import base64
import json
import math
import struct
import sys
import wave
from dataclasses import dataclass
from html import escape
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile


REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


EPUB_TITLE = "Mobile E2E Reading Fixture"
COMIC_TITLE = "Mobile E2E Comic"
AUDIOBOOK_TITLE = "Mobile E2E Audiobook"
EPUB_CSS_HIDDEN_MARKER = "CSS HIDDEN LEAK MARKER"
EPUB_STUDY_SENTENCES = (
    "The seeded reader opens a real EPUB chapter.",
    "This deterministic chapter lets Maestro verify native reading content.",
    "A third sentence keeps the chapter eligible for the Reading catalog.",
    "CSS semantics show italic proof, bold proof, underline proof, and strike proof.",
    "CSS vertical alignment shows x2 and H2O.",
)

_PNG_1X1_RED = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"
)
_PNG_1X1_BLUE = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQD8p6rvAAAAAElFTkSuQmCC"
)


@dataclass(frozen=True)
class MobileE2ESeedResult:
    content_root: Path
    epub_path: Path
    comic_path: Path
    audiobook_dir: Path


def seed_mobile_e2e_content(
    content_root: Path | str, *, force: bool = False
) -> MobileE2ESeedResult:
    root = Path(content_root).expanduser().resolve()
    epub_path = root / "library" / "books" / "mobile-e2e-reading.epub"
    comic_path = root / "library" / "comics" / "mobile-e2e-comic.cbz"
    audiobook_dir = root / "library" / "audiobooks" / "mobile-e2e-audiobook"

    _write_epub(epub_path, force=force)
    _write_comic(comic_path, force=force)
    _write_audiobook(audiobook_dir, force=force)

    return MobileE2ESeedResult(
        content_root=root,
        epub_path=epub_path,
        comic_path=comic_path,
        audiobook_dir=audiobook_dir,
    )


def _write_epub(path: Path, *, force: bool) -> None:
    if path.exists() and not force:
        return
    path.parent.mkdir(parents=True, exist_ok=True)

    chapter_body = f"""
<h1>Mobile E2E Reading Fixture</h1>
<p>{_xml(EPUB_STUDY_SENTENCES[0])}</p>
<p>{_xml(EPUB_STUDY_SENTENCES[1])}</p>
<p>{_xml(EPUB_STUDY_SENTENCES[2])}</p>
<p>CSS semantics show <span class="css-emphasis">italic proof</span>,
<span class="css-strong">bold proof</span>,
<span class="css-underline">underline proof</span>, and
<span class="css-strike">strike proof</span>.</p>
<p>CSS vertical alignment shows x<span class="css-super">2</span> and
H<span class="css-sub">2</span>O.</p>
<p class="css-hidden">CSS HIDDEN LEAK MARKER</p>
<p class="css-invisible">CSS INVISIBLE LEAK MARKER</p>
""".strip()

    stylesheet = """
.css-emphasis { font-style: italic; }
.css-strong { font-weight: 700; }
.css-underline { text-decoration: underline; }
.css-strike { text-decoration: line-through; }
.css-super { vertical-align: super; }
.css-sub { vertical-align: sub; }
.css-hidden { display: none; }
.css-invisible { visibility: hidden; }
""".strip()

    with ZipFile(path, "w") as epub:
        epub.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
        epub.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
""",
            compress_type=ZIP_DEFLATED,
        )
        epub.writestr(
            "OEBPS/chapter-1.xhtml",
            f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <title>{_xml(EPUB_TITLE)}</title>
    <link rel="stylesheet" type="text/css" href="fixture.css"/>
  </head>
  <body>{chapter_body}</body>
</html>
""",
            compress_type=ZIP_DEFLATED,
        )
        epub.writestr(
            "OEBPS/fixture.css",
            stylesheet,
            compress_type=ZIP_DEFLATED,
        )
        epub.writestr(
            "OEBPS/content.opf",
            f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">mobile-e2e-reading</dc:identifier>
    <dc:title>{_xml(EPUB_TITLE)}</dc:title>
  </metadata>
  <manifest>
    <item id="chapter-1" href="chapter-1.xhtml" media-type="application/xhtml+xml"/>
    <item id="fixture-css" href="fixture.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="chapter-1"/>
  </spine>
</package>
""",
            compress_type=ZIP_DEFLATED,
        )


def _write_comic(path: Path, *, force: bool) -> None:
    if path.exists() and not force:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as comic:
        comic.writestr("001-mobile-e2e-page.png", _PNG_1X1_RED)
        comic.writestr("002-mobile-e2e-page.png", _PNG_1X1_BLUE)


def _write_audiobook(path: Path, *, force: bool) -> None:
    path.mkdir(parents=True, exist_ok=True)
    metadata_path = path / "metadata.json"
    subtitle_path = path / "audio.srt"
    audio_path = path / "audio.wav"

    if force or not metadata_path.exists():
        metadata_path.write_text(
            json.dumps(
                {
                    "title": AUDIOBOOK_TITLE,
                    "author": "LumoraLingo E2E",
                    "description": "Deterministic audiobook fixture for mobile Maestro E2E.",
                },
                indent=2,
                sort_keys=True,
            )
            + "\n",
            encoding="utf-8",
        )
    if force or not subtitle_path.exists():
        subtitle_path.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\nMobile E2E Audiobook subtitle.\n",
            encoding="utf-8",
        )
    if force or not audio_path.exists():
        _write_tone_wav(audio_path)


def _write_tone_wav(path: Path) -> None:
    sample_rate = 8000
    duration_seconds = 1
    amplitude = 8000
    frequency = 440
    frame_count = sample_rate * duration_seconds
    with wave.open(str(path), "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(sample_rate)
        for frame_index in range(frame_count):
            sample = int(
                amplitude
                * math.sin(2 * math.pi * frequency * frame_index / sample_rate)
            )
            audio.writeframes(struct.pack("<h", sample))


def _xml(value: str) -> str:
    return escape(value, quote=True)


def _default_content_root() -> Path:
    from app.config import settings

    return settings.content_root


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Seed deterministic mobile Maestro E2E content."
    )
    parser.add_argument(
        "--content-root",
        type=Path,
        default=None,
        help="Backend CONTENT_ROOT to populate. Defaults to app.config settings.content_root.",
    )
    parser.add_argument(
        "--force", action="store_true", help="Overwrite existing fixture files."
    )
    args = parser.parse_args()

    content_root = args.content_root or _default_content_root()
    result = seed_mobile_e2e_content(content_root, force=args.force)

    print(f"Seeded mobile E2E content under: {result.content_root}")
    print(f"EPUB: {result.epub_path} ({EPUB_TITLE})")
    print(f"Comic: {result.comic_path} ({COMIC_TITLE})")
    print(f"Audiobook: {result.audiobook_dir} ({AUDIOBOOK_TITLE})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
