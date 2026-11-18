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
from app.services.core.storage_workspace import StorageWorkspaces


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
    workspaces = None

    def build():
        root = settings.content_root
        local = FilesystemObjectStore(root / ".managed-objects")
        s3 = S3ObjectStore(s3_config) if s3_config is not None else None
        storage = ManagedStorage(local, s3=s3, default=settings.CONTENT_STORAGE_BACKEND)
        materializations = None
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
            workspaces = StorageWorkspaces(
                scratch_root / "preparations",
                budget,
                work,
                materializations=materializations,
            )
            return storage, materializations, workspaces
        except BaseException:
            try:
                if materializations is not None:
                    materializations._scratch.close()
            finally:
                storage.close()
            raise

    try:
        # Setup itself is an owned task: cancellation cannot orphan a newly
        # constructed SDK client or private cache directory.
        storage, materializations, workspaces = await work.run(
            build, discard=_discard_setup
        )
        return ManagedFiles(
            session_factory,
            storage,
            work=work,
            materializations=materializations,
            workspaces=workspaces,
            read_cache=StorageReadCache(
                total_bytes=settings.CONTENT_STORAGE_MEMORY_BYTES,
                retained_bytes=settings.CONTENT_STORAGE_READ_CACHE_BYTES,
            ),
        )
    except BaseException:
        try:
            if workspaces is not None:
                await workspaces.aclose()
        finally:
            try:
                if materializations is not None:
                    await materializations.aclose()
            finally:
                try:
                    if storage is not None:
                        await work.run(storage.close)
                finally:
                    await work.aclose()
        raise


def _discard_setup(result) -> None:
    storage, materializations, workspaces = result
    # No cache operations/leases exist before construction returns.
    try:
        workspaces._scratch.close()
    finally:
        try:
            materializations._scratch.close()
        finally:
            storage.close()
