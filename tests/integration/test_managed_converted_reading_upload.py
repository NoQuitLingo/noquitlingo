# ruff: noqa: F811 -- shared SQLite/PostgreSQL x local/S3 fixture owners
"""Actual Calibre output -> supervised intake -> immutable private EPUB readers.

AZW here is the supported DRM-free MOBI container under its AZW extension, not a
claim about encrypted Kindle formats. No downloaded corpus or provider access.
"""

from io import BytesIO
import os
from pathlib import Path
import shutil
import subprocess
from zipfile import ZipFile
from urllib.parse import quote

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.models.content.content_orm import SourceItemUnit
from app.services.content.core.content_publications import (
    resolve_content_resource,
    withdraw_content_entry,
)
from app.services.core.process_isolation import run_in_fresh_process
from app.services.core.process_workspace import ProcessWorkspace
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.integration.test_managed_reading_upload import reading_upload  # noqa: F401
from tests.test_epub_import_builder import image_book
from tests.helpers.local_retention import assert_not_retained, assert_retained

pytestmark = pytest.mark.integration


def _generate_converted_inputs(root: Path, executable: str):
    """Only runs in an owned, disk/RSS/time-bounded fresh process."""
    profile = root / "calibre-profile"
    profile.mkdir()
    os.environ["CALIBRE_CONFIG_DIRECTORY"] = str(profile)
    os.environ["CALIBRE_TEMP_DIR"] = str(root / ".tmp")
    source, _ = image_book(root / "synthetic.epub")
    for extension in ("mobi", "azw3"):
        target = root / f"synthetic.{extension}"
        command = [executable, str(source), str(target)]
        if extension == "mobi":
            command.extend(["--mobi-file-type", "old"])
        with (root / f"{extension}-conversion.log").open("wb") as log:
            result = subprocess.run(
                command, stdout=log, stderr=subprocess.STDOUT, timeout=120, check=False
            )
        if result.returncode or not target.is_file():
            raise AssertionError(f"Synthetic {extension} conversion failed")
        if not 0 < target.stat().st_size < 1024**2:
            raise AssertionError("Synthetic converted input exceeded fixture bound")
    shutil.copyfile(root / "synthetic.mobi", root / "synthetic.azw")
    source.unlink()


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def converted_inputs(tmp_path_factory):
    executable = shutil.which("ebook-convert")
    if executable is None:
        pytest.skip("Real converted-book qualification needs installed ebook-convert")
    root = tmp_path_factory.mktemp("real-calibre-inputs")
    await run_in_fresh_process(
        _generate_converted_inputs,
        root,
        executable,
        timeout_seconds=300,
        max_rss_bytes=1024**3,
        workspace=ProcessWorkspace(root.resolve(), 256 * 1024**2),
    )
    return root, executable


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["mobi", "azw", "azw3"])
async def test_real_converted_intake_preserves_exact_render_and_private_reads(
    reading_upload, converted_inputs, tmp_path, monkeypatch, kind
):
    module, files, sessions, store, provider = reading_upload
    root, executable = converted_inputs
    module._config.EBOOK_CONVERT_BINARY = executable
    # Never use the developer's Calibre profile. Let supervised worker TEMP/TMP
    # route runtime conversion scratch into its admitted preparation workspace.
    profile = tmp_path / "runtime-calibre-profile"
    profile.mkdir()
    monkeypatch.setenv("CALIBRE_CONFIG_DIRECTORY", str(profile))
    monkeypatch.delenv("CALIBRE_TEMP_DIR", raising=False)
    payload = (root / f"synthetic.{kind}").read_bytes()
    published = {}
    publish = files.storage.publish

    def capture_exact_render(path, *args, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        assert files.workspaces.budget.used_bytes > 0
        if path.name in (f"original.{kind}", "render.epub"):
            assert path.stat().st_size < 1024**2
            published[path.name] = path.read_bytes()
        return publish(path, *args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", capture_exact_render)
    worker_calls = []
    from app.services.content.upload import module as upload_owner

    native = upload_owner.run_in_fresh_process

    async def checked_native(*args, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        assert kwargs["workspace"] is not None
        worker_calls.append(True)
        return await native(*args, **kwargs)

    monkeypatch.setattr(upload_owner, "run_in_fresh_process", checked_native)
    app = product_app(module, files, sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        received = await client.post(
            "/api/content/uploads",
            files={"file": (f"private-picker.{kind}", payload)},
        )
        assert received.status_code == 202, received.text
        accepted = received.json()
        await module._process_asset(accepted["asset_id"])
        response = await client.get(f"/api/content/uploads/{accepted['upload_id']}")
        assert response.status_code == 200, response.text
        ready = response.json()
        assert ready["status"] == "ready", ready
        assert ready["format"] == kind and "private-picker" not in ready["title"]
        assert len(worker_calls) == 1
        assert not list(store.incoming_root.iterdir())
        assert not list(store.managed_root.rglob("content.*"))
        assert not list(files.workspaces.root.iterdir())
        assert files.workspaces.budget.used_bytes == 0
        assert published[f"original.{kind}"] == payload
        render_bytes = published["render.epub"]
        with ZipFile(BytesIO(render_bytes)) as archive:
            assert archive.read("mimetype") == b"application/epub+zip"

        async with sessions() as db:
            resources = {
                key: await resolve_content_resource(
                    db,
                    user_id="alice",
                    item_id=ready["source_item_id"],
                    resource_key=key,
                )
                for key in ("source", "render", "canonical", "resources")
            }
            source_ids = list(
                await db.scalars(
                    select(SourceItemUnit.source_id)
                    .where(SourceItemUnit.source_item_id == ready["source_item_id"])
                    .order_by(SourceItemUnit.unit_index)
                )
            )
        assert len(source_ids) >= 3
        assert (
            resources["source"].resource.object_id
            != resources["render"].resource.object_id
        )
        for key, expected in (("source", payload), ("render", render_bytes)):
            async with files.stream(resources[key].resource.object_id) as stream:
                actual = await stream.read(len(expected) + 1)
                assert actual == expected
                assert await stream.read(1) == b""

        def forbidden(*args, **kwargs):
            raise AssertionError(
                "Managed converted-book reads cannot reparse/materialize"
            )

        monkeypatch.setattr(files, "materialize", forbidden)
        monkeypatch.setattr(upload_owner, "run_in_fresh_process", forbidden)
        opened = []

        def observe(operation):
            def checked(receipt, **kwargs):
                assert sessions.kw["bind"].pool.checkedout() == 0
                opened.append(receipt)
                return operation(receipt, **kwargs)

            return checked

        monkeypatch.setattr(
            files.storage, "open_read", observe(files.storage.open_read)
        )
        monkeypatch.setattr(
            files.storage, "read_range", observe(files.storage.read_range)
        )
        texts = []
        for source_id in source_ids:
            core = await client.get(
                "/api/content/reading/core", params={"source_id": source_id}
            )
            assert core.status_code == 200, core.text
            assert_retained(
                core,
                key=f"chapter-core/{quote(source_id, safe='')}/core-sentences",
                revision=resources["canonical"].revision,
            )
            texts.append(core.json()["full_text"])
        assert sum("This is the first useful sentence." in text for text in texts) == 3
        # Cores use only the bounded resource directory and canonical members,
        # never original MOBI/AZW or the complete converted EPUB.
        async with (
            files.lease(resources["canonical"].resource.object_id) as canonical,
            files.lease(resources["resources"].resource.object_id) as directory,
        ):
            assert opened and all(
                receipt in (canonical, directory) for receipt in opened
            )

        before = len(opened)
        foreign = await client.get(
            "/api/content/reading/core",
            params={"source_id": source_ids[0]},
            headers={"x-user": "bob"},
        )
        assert foreign.status_code == 404 and len(opened) == before
        assert_not_retained(foreign)
        puts = len(provider.calls)
        duplicate = await client.post(
            "/api/content/uploads",
            files={"file": (f"renamed.{kind}", payload)},
            headers={"x-user": "bob"},
        )
        assert duplicate.status_code == 200, duplicate.text
        assert duplicate.json()["asset_id"] == accepted["asset_id"]
        assert len(provider.calls) == puts and len(worker_calls) == 1
        async with sessions() as db:
            await withdraw_content_entry(
                db, item_id=ready["source_item_id"], user_id="alice"
            )
            await db.commit()
        query = {"source_id": source_ids[0]}
        assert (
            await client.get("/api/content/reading/core", params=query)
        ).status_code == 404
        assert (
            await client.get(
                "/api/content/reading/core", params=query, headers={"x-user": "bob"}
            )
        ).status_code == 200
        assert files.workspaces.budget.used_bytes == 0
