"""Explicit runtime construction; neither credentials nor a default moves content."""

from app.config import Settings
from app.core.db import AsyncSessionFactory
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
    StorageError,
)
from app.services.core.s3_storage import S3ObjectStore, S3StorageConfig
from app.services.core.storage_materialization import (
    DiskBudget,
    StorageMaterializations,
)
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_work import StorageWork


async def create_managed_files(
    settings: Settings, session_factory: AsyncSessionFactory
) -> ManagedFiles:
    """The App lifespan owns one returned instance and awaits aclose on shutdown.

    No provider call is a startup dependency. Explicit S3 selection validates
    credentials/configuration locally; receipts cannot be rebound by this switch.
    """
    if (
        settings.CONTENT_STORAGE_READ_CACHE_BYTES
        > settings.CONTENT_STORAGE_MEMORY_BYTES
    ):
        raise StorageError("storage.invalid_configuration")
    s3_config = None
    if settings.CONTENT_STORAGE_BACKEND == "s3" or (
        settings.AWS_BUCKET_NAME
        and settings.AWS_ACCESS_KEY_ID.get_secret_value()
        and settings.AWS_SECRET_ACCESS_KEY.get_secret_value()
    ):
        s3_config = S3StorageConfig.from_settings(settings)
    work = StorageWork()
    storage = None
    materializations = None

    def build():
        root = settings.content_root
        local = FilesystemObjectStore(root / ".managed-objects")
        s3 = S3ObjectStore(s3_config) if s3_config is not None else None
        storage = ManagedStorage(local, s3=s3, default=settings.CONTENT_STORAGE_BACKEND)
        try:
            scratch_root = root / ".managed-work"
            scratch_root.mkdir(parents=True, exist_ok=True)
            budget = DiskBudget(
                scratch_root,
                total_bytes=settings.CONTENT_STORAGE_WORK_BYTES,
                min_free_bytes=settings.CONTENT_STORAGE_MIN_FREE_BYTES,
            )
            materializations = StorageMaterializations(
                scratch_root / "materializations",
                budget,
                storage,
                work,
            )
            return storage, materializations
        except BaseException:
            storage.close()
            raise

    try:
        # Setup itself is an owned task: cancellation cannot orphan a newly
        # constructed SDK client or private cache directory.
        storage, materializations = await work.run(build, discard=_discard_setup)
        return ManagedFiles(
            session_factory,
            storage,
            work=work,
            materializations=materializations,
            read_cache=StorageReadCache(
                total_bytes=settings.CONTENT_STORAGE_MEMORY_BYTES,
                retained_bytes=settings.CONTENT_STORAGE_READ_CACHE_BYTES,
            ),
        )
    except BaseException:
        if materializations is not None:
            await materializations.aclose()
        if storage is not None:
            await work.run(storage.close)
        await work.aclose()
        raise


def _discard_setup(result) -> None:
    storage, materializations = result
    # No cache operations/leases exist before construction returns.
    materializations.root.rmdir()
    storage.close()
