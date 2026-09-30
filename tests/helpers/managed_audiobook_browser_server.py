"""Owned real-app fixture for the managed audiobook browser journey.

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
from zipfile import ZIP_STORED, ZipFile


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
    return expected


async def serve(root: Path, port: int) -> None:
    # The parent supplies a credential-free environment and an empty cwd before
    # any application import. No developer .env or shared content directory loads.
    import uvicorn

    import app.models.orm  # noqa: F401
    from app.api.routers.content_interfaces import audiobook
    from app.app_factory import create_app
    from app.core.db import Base, engine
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
