"""Owned real-app fixture shared by the managed-content browser journeys.

Only the external ASR engine is substituted. Authentication, uploads, validation,
publication, SQL, media, background jobs and request admission are production code.
Run through tests/e2e/test_managed_audiobook_browser.py, never against a shared DB.
"""

import asyncio
import hashlib
import io
import json
from pathlib import Path
import struct
import sys
import time
import wave
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

from PIL import Image


def _prepare_comic_fixtures(root: Path) -> None:
    pages = [{"width": 96, "height": 144}, {"width": 112, "height": 160}]
    images = []
    for shape, color in zip(pages, [(30, 80, 140), (160, 70, 40)], strict=True):
        output = io.BytesIO()
        with Image.new("RGB", (shape["width"], shape["height"]), color) as image:
            image.save(output, format="PNG")
        images.append(output.getvalue())

    zip_title = "Managed browser comic ZIP"
    epub_title = "Managed browser comic EPUB"
    zip_entries = {
        "001.png": images[0],
        "002.png": images[1],
        "ComicInfo.xml": f"<ComicInfo><Title>{zip_title}</Title></ComicInfo>",
    }
    # Real image-page EPUB: stored mimetype first, namespaced package/container,
    # navigation, manifest and two linear XHTML spine items. Image filenames run
    # opposite to the spine so the browser also observes the parser's page order.
    epub_entries = {
        "mimetype": "application/epub+zip",
        "META-INF/container.xml": """<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="EPUB/package.opf"
    media-type="application/oebps-package+xml" /></rootfiles>
</container>""",
        "EPUB/package.opf": f"""<?xml version="1.0" encoding="utf-8"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf"
  unique-identifier="book-id" prefix="rendition: http://www.idpf.org/vocab/rendition/#">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">urn:managed-browser:comic-epub</dc:identifier>
    <dc:title>{epub_title}</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />
    <item id="p1" href="text/page1.xhtml" media-type="application/xhtml+xml" />
    <item id="p2" href="text/page2.xhtml" media-type="application/xhtml+xml" />
    <item id="i1" href="images/002.png" media-type="image/png" properties="cover-image" />
    <item id="i2" href="images/001.png" media-type="image/png" />
  </manifest>
  <spine><itemref idref="p1" /><itemref idref="p2" /></spine>
</package>""",
        "EPUB/nav.xhtml": """<html xmlns="http://www.w3.org/1999/xhtml"
  xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>Contents</title></head><body><nav epub:type="toc"><ol>
    <li><a href="text/page1.xhtml">Page 1</a></li>
    <li><a href="text/page2.xhtml">Page 2</a></li>
  </ol></nav></body>
</html>""",
    }
    for number, (shape, image) in enumerate(zip(pages, images, strict=True), start=1):
        image_name = f"{3 - number:03d}.png"
        epub_entries[f"EPUB/text/page{number}.xhtml"] = f"""<html
  xmlns="http://www.w3.org/1999/xhtml"><head><title>Page {number}</title>
  <meta name="viewport" content="width={shape["width"]}, height={shape["height"]}" />
  </head><body><img src="../images/{image_name}" alt="Page {number}" /></body>
</html>"""
        epub_entries[f"EPUB/images/{image_name}"] = image

    fixtures = []
    for format_name, title, entries in (
        ("zip", zip_title, zip_entries),
        ("epub", epub_title, epub_entries),
    ):
        filename = f"managed-comic.{format_name}"
        with ZipFile(root / filename, "x") as archive:
            for name, payload in entries.items():
                # Fixed metadata makes the complete archive byte-identical across
                # fixture runs, not only across Alice/Bob's independent uploads.
                entry = ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
                entry.compress_type = ZIP_STORED if name == "mimetype" else ZIP_DEFLATED
                archive.writestr(entry, payload)
        fixtures.append(
            {
                "filename": filename,
                "title": title,
                "format": format_name,
                "pages": pages,
            }
        )
    (root / "comic-fixture.json").write_text(json.dumps(fixtures), encoding="utf-8")


def _prepare_reading_fixture(root: Path) -> None:
    title = "Managed browser reading book"
    entries = {
        "mimetype": "application/epub+zip",
        "META-INF/container.xml": """<container version="1.0"
 xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>
 <rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml" />
 </rootfiles></container>""",
        "EPUB/package.opf": f"""<package version="3.0"
 xmlns="http://www.idpf.org/2007/opf" unique-identifier="book-id">
 <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
 <dc:identifier id="book-id">urn:managed-browser:reading</dc:identifier>
 <dc:title>{title}</dc:title><dc:language>en</dc:language>
 <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata>
 <manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />
 <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml" /></manifest>
 <spine><itemref idref="chapter" /></spine></package>""",
        "EPUB/nav.xhtml": """<html xmlns="http://www.w3.org/1999/xhtml"
 xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>
 <body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">A quiet garden</a></li>
 </ol></nav></body></html>""",
        "EPUB/chapter.xhtml": """<html xmlns="http://www.w3.org/1999/xhtml">
 <head><title>A quiet garden</title></head><body><h1>A quiet garden</h1>"""
        + "".join(
            f"<p>The careful reader visited garden number {number} in the morning. "
            "A small bird waited near the wooden gate.</p>"
            for number in range(1, 13)
        )
        + "</body></html>",
    }
    filename = "managed-reading.epub"
    with ZipFile(root / filename, "x") as archive:
        for name, payload in entries.items():
            entry = ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            entry.compress_type = ZIP_STORED if name == "mimetype" else ZIP_DEFLATED
            archive.writestr(entry, payload)
    (root / "reading-fixture.json").write_text(
        json.dumps({"filename": filename, "title": title}), encoding="utf-8"
    )


def prepare_fixture(root: Path) -> dict:
    tracks = {}
    with ZipFile(root / "managed-browser.zip", "x", compression=ZIP_STORED) as archive:
        archive.writestr("metadata.json", json.dumps({"title": "Managed browser book"}))
        for number in (1, 2):
            payload = io.BytesIO()
            with wave.open(payload, "wb") as audio:
                audio.setnchannels(1)
                audio.setsampwidth(2)
                audio.setframerate(16_000)
                # Different, valid PCM recordings; long enough for live playback
                # to continue throughout the controlled background operation.
                audio.writeframes(struct.pack("<h", number * 64) * (16_000 * 120))
            data = payload.getvalue()
            archive.writestr(f"{number:02d} Chapter {number}.wav", data)
            tracks[str(number)] = hashlib.sha256(data).hexdigest()
    expected = {
        "title": "Managed browser book",
        "text": "The second chapter keeps its own words and recording.",
        "audio_sha256": tracks,
    }
    (root / "fixture.json").write_text(json.dumps(expected), encoding="utf-8")
    _prepare_comic_fixtures(root)
    _prepare_reading_fixture(root)
    return expected


async def serve(root: Path, port: int) -> None:
    # The parent supplies a credential-free environment and an empty cwd before
    # any application import. No developer .env or shared content directory loads.
    import uvicorn

    import app.models.orm  # noqa: F401
    from app.api.routers.content_interfaces import audiobook
    from app.app_factory import create_app
    from app.core.db import AsyncSessionLocal, Base, engine
    from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
    from app.services.transcription import (
        BaseTranscriptionEngine,
        TranscriptionResult,
        TranscriptionSegment,
    )

    expected = prepare_fixture(root)

    class ControlledEngine(BaseTranscriptionEngine):
        name = "managed-browser-fixture"

        def transcribe(self, source):
            assert source.source_url is None
            with source.to_local_path().open("rb") as handle:
                digest = hashlib.file_digest(handle, "sha256").hexdigest()
            assert digest == expected["audio_sha256"]["2"]
            (root / "asr-entered").write_text(digest, encoding="ascii")
            deadline = time.monotonic() + 90
            while not (root / "asr-release").exists():
                if time.monotonic() >= deadline:
                    raise TimeoutError("Browser fixture did not release the engine")
                time.sleep(0.05)
            text = expected["text"]
            return TranscriptionResult(
                [TranscriptionSegment(0.0, 100.0, text)], text, 120.0, "en"
            )

    audiobook._resolve_audiobook_transcription_engine = lambda *_: ControlledEngine()
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    # Only content is seeded. Public evidence/plan/confirm endpoints must create
    # the learner's Clip identities; authentication and learning state stay real.
    # These loopback sentinels have no media route: the browser must admit the
    # exact owned offline fixture, never fetch an external publisher recording.
    async with AsyncSessionLocal.begin() as db:
        feed = PodcastFeed(
            rss_url=f"http://127.0.0.1:{port}/__podcast-offline-only__.xml",
            title="Managed browser podcast feed",
            episode_count=1,
        )
        db.add(feed)
        await db.flush()
        segments = [
            {
                "start_time": float(index),
                "end_time": index + 0.9,
                "text": f"Clip verification sentence {index + 1}.",
            }
            for index in range(4)
        ]
        episode = PodcastEpisode(
            feed_id=feed.id,
            guid="managed-browser-podcast-clip-source",
            title="Managed browser podcast episode",
            audio_url=f"http://127.0.0.1:{port}/__podcast-offline-only__.webm",
            # RSS metadata stores whole seconds. Native browser metadata for
            # podcast-clip-source.webm.base64 supplies the exact 4.108 seconds.
            duration_seconds=4,
            transcript_status="completed",
            transcript_text=" ".join(segment["text"] for segment in segments),
            transcript_segments=segments,
        )
        db.add(episode)
        await db.flush()
        podcast_fixture = {"id": episode.id, "title": episode.title}
    (root / "podcast-fixture.json").write_text(
        json.dumps(podcast_fixture), encoding="utf-8"
    )
    app = create_app()
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=port, access_log=False)
    )

    async def control():
        while not server.started:
            await asyncio.sleep(0.05)
        assert app.state.database_ready and app.state.content_upload_module is not None
        (root / "server-ready").touch(exist_ok=False)
        while not (root / "server-stop").exists():
            await asyncio.sleep(0.05)
        server.should_exit = True

    owner = asyncio.create_task(control())
    try:
        await server.serve()
        if owner.done():
            owner.result()
    finally:
        owner.cancel()
        await asyncio.gather(owner, return_exceptions=True)
        await engine.dispose()


if __name__ == "__main__":
    fixture_root = Path(sys.argv[1]).resolve()
    assert Path.cwd().resolve() == fixture_root
    assert not (fixture_root / ".env").exists()
    asyncio.run(serve(fixture_root, int(sys.argv[2])))
