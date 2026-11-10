"""Real managed-byte/publication fixtures, closed before their database owner."""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest_asyncio
from sqlalchemy import select

from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_parse_report_orm import ContentParseReport
from app.models.content.content_publication_schemas import (
    ContentPublicationSpec,
    ContentResourceSpec,
    ContentUnitSpec,
    WholeObjectDelivery,
)
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.content.core.content_publications import (
    activate_content_publication,
    prepare_content_publication,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FilesystemObjectStore, ManagedStorage
from tests.helpers.library_runtime import library_database, seed_runtime  # noqa: F401
from tests.helpers.managed_storage import fake_s3


def load_publication_migration():
    path = (
        Path(__file__).parents[2]
        / "alembic/versions/b5e8f1a3c647_add_content_publication_maps.py"
    )
    spec = spec_from_file_location("content_publication_migration", path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def publications(library_database, request, tmp_path):  # noqa: F811 - shared SQL fixture
    engine, sessions = library_database
    ids = await seed_runtime(engine, sessions)
    async with engine.begin() as conn:
        for table in (
            ManagedObject.__table__,
            ManagedObjectPublication.__table__,
            ManagedObjectReference.__table__,
            ContentParseReport.__table__,
        ):
            await conn.run_sync(table.create)

        def upgrade(c):
            with Operations.context(MigrationContext.configure(c)):
                load_publication_migration().upgrade()

        await conn.run_sync(upgrade)
    s3, provider = fake_s3()
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(tmp_path / "objects"), s3=s3, default=request.param
        ),
    )
    try:
        yield files, sessions, ids, provider
    finally:
        await files.aclose()


def pdf_spec(item_id, published, *, build="a"):
    return ContentPublicationSpec(
        kind="pdf",
        revision="sha256:" + published.receipt.sha256,
        build_fingerprint=build * 64,
        resources=(
            ContentResourceSpec(
                key="document",
                role="source",
                object_id=published.object_id,
                media_type="application/pdf",
                delivery=WholeObjectDelivery(),
            ),
        ),
        units=(
            ContentUnitSpec(
                source_id=f"pdf:stable-{item_id}:0",
                unit_index=0,
                resource_key="document",
            ),
        ),
    )


async def index_pdf(db, item_id, revision):
    item = await db.get(SourceItem, item_id)
    item.checksum = revision
    item.detail_json = {"source_format": "pdf", "indexed_pdf_revision": revision}
    unit = await db.scalar(
        select(SourceItemUnit).where(SourceItemUnit.source_item_id == item_id)
    )
    if unit is None:
        unit = SourceItemUnit(
            source_item_id=item_id, title="Pages", progress_unit="page", unit_index=0
        )
        db.add(unit)
    unit.source_id = f"pdf:stable-{item_id}:0"
    unit.source_type = "pdf"
    unit.status = "active"
    unit.detail_json = {"document_revision": revision}
    await db.flush()


async def publish_pdf(
    publications,
    tmp_path,
    *,
    item_id=None,
    operation="first",
    user="alice",
    payload=b"synthetic verified document bytes",
    build="a",
):
    files, sessions, ids, _ = publications
    item_id = item_id or ids[0]
    path = tmp_path / operation
    path.write_bytes(payload)
    published = await files.publish(
        path, operation_key=operation, content_type="application/pdf"
    )
    spec = pdf_spec(item_id, published, build=build)
    async with sessions() as db:
        await index_pdf(db, item_id, spec.revision)
        publication_id = await prepare_content_publication(
            db, item_id=item_id, operation_key=operation, spec=spec
        )
        await files.release_publication(db, operation)
        await activate_content_publication(
            db, item_id=item_id, publication_id=publication_id, user_id=user
        )
        await db.commit()
    return publication_id, published, spec
