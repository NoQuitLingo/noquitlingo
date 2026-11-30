"""Owned real-app fixture shared by the managed-content browser journeys.

The external ASR engine is substituted. The generated-image journey also
controls ImageGenerationService._call_zhipu_api and completion methods on the
shared llm_service singleton (explanation, suitability and reader collocations).
SentenceStudyService, SSE/API responses, native validation, managed publication,
SQL, authentication and byte admission remain production code. Provider controls
require the runner's explicit flag; existing journeys retain their configuration.
Email verification and Google/Apple sign-in control only external provider HTTP; auth/SQL stay real.
Run through tests/e2e/test_managed_audiobook_browser.py, never against a shared DB.
"""

import asyncio
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import struct
import sys
import time
from types import SimpleNamespace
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


def _prepare_cover_fixture(root: Path) -> None:
    """Separate ordinary EPUB; never alter the existing Reading/Comic inputs.

    Expected bytes pin the current derivative recipe independently of production
    preparation. The actual picker import must still decode, prepare, publish
    and activate both covers in the real native worker/storage/SQL pipeline.
    """
    title = "Managed browser prepared cover book"
    filename = "managed-cover.epub"
    variants = {}
    with Image.new("RGB", (600, 900), (30, 80, 140)) as image:
        image.paste((160, 70, 40), (0, 450, 600, 900))
        image.paste((220, 190, 70), (120, 180, 480, 360))
        with io.BytesIO() as output:
            image.save(output, format="PNG")
            png = output.getvalue()
        # The large derivative fits without scaling; the thumbnail must shrink.
        # Neither expected file is supplied to the importer or a serving route.
        for variant, size in (
            ("cover-large", (768, 1152)),
            ("cover-thumb", (320, 480)),
        ):
            image.thumbnail(size)
            with io.BytesIO() as output:
                image.save(output, format="WEBP", quality=82, method=4)
                data = output.getvalue()
            expected_filename = f"{variant}.expected.webp"
            with (root / expected_filename).open("xb") as output:
                output.write(data)
            variants[variant] = {
                "filename": expected_filename,
                "width": image.width,
                "height": image.height,
                "size_bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
            }

    entries = {
        "mimetype": "application/epub+zip",
        "META-INF/container.xml": """<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
 <rootfiles><rootfile full-path="EPUB/package.opf"
 media-type="application/oebps-package+xml" /></rootfiles></container>""",
        "EPUB/package.opf": f"""<?xml version="1.0" encoding="utf-8"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf" unique-identifier="book-id">
 <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
 <dc:identifier id="book-id">urn:managed-browser:prepared-cover</dc:identifier>
 <dc:title>{title}</dc:title><dc:language>en</dc:language>
 <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
 <meta name="cover" content="cover-image" /></metadata>
 <manifest>
 <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />
 <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml" />
 <item id="cover-image" href="images/cover.png" media-type="image/png" properties="cover-image" />
 </manifest><spine><itemref idref="chapter" /></spine></package>""",
        "EPUB/nav.xhtml": """<html xmlns="http://www.w3.org/1999/xhtml"
 xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>
 <body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">A painted cover</a></li>
 </ol></nav></body></html>""",
        "EPUB/chapter.xhtml": """<html xmlns="http://www.w3.org/1999/xhtml">
 <head><title>A painted cover</title></head><body><h1>A painted cover</h1>"""
        + "".join(
            f"<p>The reader opened book number {number} beside the garden window. "
            "Its painted cover showed a golden patch above the quiet red field.</p>"
            for number in range(1, 13)
        )
        + "</body></html>",
        "EPUB/images/cover.png": png,
    }
    with ZipFile(root / filename, "x") as archive:
        for name, payload in entries.items():
            entry = ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            entry.compress_type = ZIP_STORED if name == "mimetype" else ZIP_DEFLATED
            archive.writestr(entry, payload)
    (root / "cover-fixture.json").write_text(
        json.dumps({"filename": filename, "title": title, "variants": variants}),
        encoding="utf-8",
    )


def _prepare_original_image_fixture(root: Path) -> None:
    """A separate prose EPUB with two bounded originals and a real large PNG.

    No padding after an image terminator: seeded RGB noise produces a valid,
    decodable PNG whose ZIP input and decoded output both exceed the small lane.
    Only this journey enables it; existing Reading/Comic/cover inputs stay exact.
    """
    from random import Random

    title = "Managed browser original image book"
    chapter_title = "Pictures beside the garden"
    filename = "managed-original-images.epub"
    images = []
    payloads = {}
    for key, extension, width, height, color in (
        ("small-png", "png", 96, 64, (30, 80, 140)),
        ("small-jpeg", "jpg", 120, 80, (160, 70, 40)),
        ("large-png", "png", 1024, 768, None),
    ):
        image_path = f"EPUB/images/{key}.{extension}"
        image = (
            Image.frombytes(
                "RGB", (width, height), Random(1907).randbytes(width * height * 3)
            )
            if color is None
            else Image.new("RGB", (width, height), color)
        )
        with image, io.BytesIO() as output:
            image.save(output, format="JPEG" if extension == "jpg" else "PNG")
            payload = output.getvalue()
        payloads[image_path] = payload
        images.append(
            {
                "id": key,
                # Publication identity is archive-rooted; the parser preserves
                # the OPF-relative path in its reader image block.
                "archive_path": image_path,
                "path": image_path.removeprefix("EPUB/"),
                "alt": f"Garden original {key}",
                "media_type": "image/jpeg" if extension == "jpg" else "image/png",
                "width": width,
                "height": height,
                "size_bytes": len(payload),
                "sha256": hashlib.sha256(payload).hexdigest(),
            }
        )

    entries = {
        "mimetype": "application/epub+zip",
        "META-INF/container.xml": """<container version="1.0"
 xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>
 <rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml" />
 </rootfiles></container>""",
        "EPUB/package.opf": f"""<package version="3.0"
 xmlns="http://www.idpf.org/2007/opf" unique-identifier="book-id">
 <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
 <dc:identifier id="book-id">urn:managed-browser:original-images</dc:identifier>
 <dc:title>{title}</dc:title><dc:language>en</dc:language>
 <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata>
 <manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />
 <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml" />"""
        + "".join(
            f'<item id="{image["id"]}" href="{image["path"]}" '
            f'media-type="{image["media_type"]}" />'
            for image in images
        )
        + '</manifest><spine><itemref idref="chapter" /></spine></package>',
        "EPUB/nav.xhtml": f"""<html xmlns="http://www.w3.org/1999/xhtml"
 xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>
 <body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">{chapter_title}</a></li>
 </ol></nav></body></html>""",
        "EPUB/chapter.xhtml": f"""<html xmlns="http://www.w3.org/1999/xhtml">
 <head><title>{chapter_title}</title></head><body><h1>{chapter_title}</h1>
 <p>The reader examined three pictures beside the quiet garden gate.</p>"""
        + "".join(
            f'<p><img src="{image["path"]}" alt="{image["alt"]}" /></p>'
            for image in images
        )
        + "".join(
            f"<p>The careful reader visited garden number {number} in the morning. "
            "A small bird waited near the wooden gate while the gardener watered the flowers. "
            "The visitor opened a notebook and described the colors in complete English sentences.</p>"
            for number in range(1, 13)
        )
        + "</body></html>",
        **payloads,
    }
    with ZipFile(root / filename, "x") as archive:
        for name, payload in entries.items():
            entry = ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            entry.compress_type = ZIP_STORED if name == "mimetype" else ZIP_DEFLATED
            archive.writestr(entry, payload)
        for image in images:
            image["zip_member_bytes"] = archive.getinfo(
                image["archive_path"]
            ).compress_size
            sizes = (image["size_bytes"], image["zip_member_bytes"])
            assert all(
                size > 2 * 1024**2
                if image["id"] == "large-png"
                else 0 < size <= 2 * 1024**2
                for size in sizes
            )
    (root / "original-image-fixture.json").write_text(
        json.dumps(
            {
                "filename": filename,
                "title": title,
                "chapter_title": chapter_title,
                "images": images,
            }
        ),
        encoding="utf-8",
    )


def _install_original_image_read_observer(root: Path) -> None:
    """Count real store opens, without replacing bytes, admission or responses.

    The browser retires its document before HTTP probes so unrelated reader work
    cannot contaminate deltas. Only aggregate counts leave this owned process;
    receipts, paths, headers and account identities are never captured.
    """
    from threading import Lock

    from app.services.core.managed_storage import ManagedStorage

    marker = root / "original-image-store-reads.json"
    marker.write_text(json.dumps({"open_reads": 0}), encoding="ascii")
    original = ManagedStorage.open_read
    lock = Lock()
    count = 0

    def observed(self, receipt, *, start=None, end=None):
        nonlocal count
        with lock:
            count += 1
            pending = marker.with_suffix(".tmp")
            pending.write_text(json.dumps({"open_reads": count}), encoding="ascii")
            pending.replace(marker)
        return original(self, receipt, start=start, end=end)

    ManagedStorage.open_read = observed

    # Preserve finite causes for real streaming failures; response mapping hides
    # backend details by design. Never capture message text, paths or arguments.
    from app.services.content.core import managed_resource_response

    failure_marker = root / "original-image-failures.json"
    failures = []
    failure_marker.write_text(json.dumps({"failures": failures}), encoding="ascii")
    map_error = managed_resource_response._storage_error

    def observed_error(exc):
        mapped = map_error(exc)
        with lock:
            if len(failures) < 16:
                failures.append(
                    {
                        "type": type(exc).__name__,
                        "storage_code": getattr(exc, "code", None)
                        if type(exc).__module__.startswith("app.services.core")
                        else None,
                        "response_code": mapped.code,
                        "errno": exc.errno if isinstance(exc, OSError) else None,
                        "winerror": getattr(exc, "winerror", None)
                        if isinstance(exc, OSError)
                        else None,
                    }
                )
                pending = failure_marker.with_suffix(".tmp")
                pending.write_text(json.dumps({"failures": failures}), encoding="ascii")
                pending.replace(failure_marker)
        return mapped

    managed_resource_response._storage_error = observed_error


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
        "alternate_text": "Another transcript keeps the same recording and your place.",
        "audio_sha256": tracks,
    }
    (root / "fixture.json").write_text(json.dumps(expected), encoding="utf-8")
    _prepare_comic_fixtures(root)
    _prepare_reading_fixture(root)
    _prepare_cover_fixture(root)
    return expected


def _install_generated_image_provider_seams(root: Path) -> None:
    """Control external providers only; never replace domain services or HTTP.

    The image provider exclusively stages one exact valid 24x12 PNG. Production
    owns its workspace, fresh-process decoder, immutable storage and cache SQL.
    Shared LLM completions cover only this fixture's bird explanation, image
    suitability and the reader's explicit empty collocations. Unexpected tasks
    fail closed and leave a numeric marker even if a domain catches the error.
    No prompts, tokens, credentials or provider URLs are written to evidence.
    """
    from app.config import settings
    from app.services.ai_tools.image_generation import ImageGenerationService
    from app.services.core.llm import llm_service
    from app.services.learning.sentence_study_service import IMAGE_SUITABILITY_JSON_TOOL

    assert settings.ENABLE_IMAGE_GENERATION
    assert all(
        client is None
        for client in (
            llm_service.async_client,
            llm_service.dashscope_client,
            llm_service.voice_client,
        )
    ), "The owned fixture must not initialize network LLM clients"
    png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAABgAAAAMCAIAAAD3UuoiAAAAH0lEQVR4nGPcpyHH"
        "QA3ARBVTGEYNIgaMBjZhMPjCCACk8QEc9kPSAwAAAABJRU5ErkJggg=="
    )
    with (root / "generated-image.png").open("xb") as output:
        output.write(png)
    sentence = "A small bird waited near the wooden gate."
    image_prompt = "A small feathered bird waiting beside a wooden garden gate."
    marker = root / "generated-image-provider.json"
    counts = dict.fromkeys(
        (
            "image_calls",
            "explanation_calls",
            "suitability_calls",
            "collocation_calls",
            "unexpected_llm_calls",
        ),
        0,
    )

    def record(kind: str | None = None) -> None:
        if kind:
            counts[kind] += 1
        # Atomic small snapshots: the browser may read while a collocation task
        # completes. These counters deliberately contain no provider input.
        pending = marker.with_suffix(".tmp")
        pending.write_text(json.dumps(counts), encoding="ascii")
        pending.replace(marker)

    record()

    def unexpected():
        record("unexpected_llm_calls")
        raise AssertionError("Unexpected LLM task in generated-image browser fixture")

    async def image_provider(self, prompt, destination):
        assert prompt == image_prompt
        record("image_calls")

        def stage():
            with destination.open("xb") as output:
                output.write(png)

        await self.files.work.run(stage)

    async def chat_completion(*, messages, stream=False, **_kwargs):
        if len(messages) != 1 or messages[0].get("role") != "user":
            return unexpected()
        prompt = messages[0].get("content", "")
        if (
            stream
            and prompt.startswith(
                'Explain the meaning of "bird" in the following sentence'
            )
            and sentence in prompt
        ):
            record("explanation_calls")

            async def chunks():
                for content in (
                    "A bird is a small animal with feathers and wings. ",
                    "This bird is waiting beside the garden gate.",
                ):
                    yield SimpleNamespace(
                        choices=[
                            SimpleNamespace(delta=SimpleNamespace(content=content))
                        ]
                    )

            return chunks()
        if not stream and prompt.startswith(
            "Select a small set of English multi-word expressions worth highlighting."
        ):
            record("collocation_calls")
            return SimpleNamespace(
                choices=[
                    SimpleNamespace(
                        message=SimpleNamespace(content="-"), finish_reason="stop"
                    )
                ]
            )
        return unexpected()

    async def json_completion(*, messages, json_tool=None, **_kwargs):
        if (
            json_tool != IMAGE_SUITABILITY_JSON_TOOL
            or len(messages) != 1
            or 'word "bird"' not in messages[0].get("content", "")
            or sentence not in messages[0].get("content", "")
        ):
            return unexpected()
        record("suitability_calls")
        return json.dumps({"suitable": True, "image_prompt": image_prompt})

    ImageGenerationService._call_zhipu_api = image_provider
    llm_service.create_primary_chat_completion = chat_completion
    llm_service.create_primary_json_completion = json_completion


def _install_pdf_stream_observer(root: Path) -> None:
    """Count actual owned PDF stream lifetimes, without replacing transport."""
    from contextlib import asynccontextmanager

    from app.services.core.managed_files import ManagedFiles

    original = ManagedFiles.stream
    counts = {"opened": 0, "closed": 0, "active": 0, "maximum_active": 0}

    def record():
        temporary = root / "pdf-streams.tmp"
        temporary.write_text(json.dumps(counts), encoding="ascii")
        temporary.replace(root / "pdf-streams.json")

    record()

    @asynccontextmanager
    async def observed(self, *args, **kwargs):
        pdf = False
        try:
            async with original(self, *args, **kwargs) as stream:
                pdf = stream.receipt.content_type == "application/pdf"
                if pdf:
                    counts["opened"] += 1
                    counts["active"] += 1
                    counts["maximum_active"] = max(
                        counts["maximum_active"], counts["active"]
                    )
                    record()
                yield stream
        finally:
            if pdf:
                # Only after the real byte-worker/provider/lease owner exits.
                counts["closed"] += 1
                counts["active"] -= 1
                record()

    ManagedFiles.stream = observed


def _install_email_provider_seam(root: Path) -> None:
    """Control only Resend HTTP, retaining real random codes/auth/SQL/routes."""
    import httpx
    from app.services.core import email_verification

    async def handle(request):
        assert str(request.url) == "https://api.resend.com/emails"
        assert request.headers["Authorization"] == "Bearer re_synthetic_browser_fixture"
        message = json.loads(request.content)
        # Fixture-only synthetic inbox, never production logging/persistence.
        temporary = root / "email-message.tmp"
        temporary.write_text(json.dumps(message), encoding="utf-8")
        temporary.replace(root / "email-message.json")
        return httpx.Response(200, json={"id": "fixture-delivery"})

    email_verification.httpx = SimpleNamespace(
        AsyncClient=lambda **kwargs: httpx.AsyncClient(
            transport=httpx.MockTransport(handle), **kwargs
        ),
        HTTPError=httpx.HTTPError,
    )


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
    if os.environ.get("LUMORALINGO_MANAGED_EMAIL_PROVIDER") == "1":
        _install_email_provider_seam(root)
    if os.environ.get("LUMORALINGO_MANAGED_SOCIAL_PROVIDER") == "1":
        from app.config import settings
        from app.services.core import social_providers
        from tests.helpers.social_provider_fixtures import SyntheticProviders

        fake = SyntheticProviders(os.environ["AUTH_SOCIAL_PUBLIC_ORIGIN"])
        for name, value in fake.settings().items():
            setattr(settings, name, value)
        social_providers._http = fake.client
    if os.environ.get("LUMORALINGO_MANAGED_PDF") == "1":
        _install_pdf_stream_observer(root)
    if os.environ.get("LUMORALINGO_MANAGED_ORIGINAL_IMAGES") == "1":
        _prepare_original_image_fixture(root)
        _install_original_image_read_observer(root)
    if os.environ.get("LUMORALINGO_MANAGED_IMAGE_PROVIDER") == "1":
        _install_generated_image_provider_seams(root)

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
            text = expected[
                "alternate_text" if (root / "asr-alternate").exists() else "text"
            ]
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
