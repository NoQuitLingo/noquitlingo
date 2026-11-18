"""Small synthetic images and actual managed-file owners; no external provider."""

from io import BytesIO
from types import SimpleNamespace

from PIL import Image

from app.models.ai_tools.cache_orm import GeneratedImage
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.ai_tools.image_generation import ImageGenerationService
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FilesystemObjectStore, ManagedStorage
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.helpers.managed_storage import fake_s3

IMAGE_TABLES = (
    ManagedObject.__table__,
    ManagedObjectPublication.__table__,
    ManagedObjectReference.__table__,
    GeneratedImage.__table__,
)


def raster(format="PNG", color="red"):
    output = BytesIO()
    with Image.new("RGB", (8, 8), color) as image:
        image.save(output, format=format)
    return output.getvalue()


def make_owner(root, sessions, *, storage="local"):
    s3, provider = fake_s3()
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(root / "objects"),
            s3=s3,
            default=storage,
        ),
    )
    scratch = root / "work"
    scratch.mkdir(parents=True)
    files.workspaces = StorageWorkspaces(
        scratch / "preparation",
        DiskBudget(scratch, total_bytes=64 * 1024**2, min_free_bytes=0),
        files.work,
    )
    config = SimpleNamespace(ENABLE_IMAGE_GENERATION=True, ZHIPU_API_KEY="synthetic")
    owner = ImageGenerationService(files, sessions, config)
    return owner, files, provider
