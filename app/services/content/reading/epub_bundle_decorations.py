"""Request-private, encoded bundle state; no account models cross projection.

The caller validates/charges account data before writing, owns the workspace,
then drops those models before retiring their RAM. Only finite file descriptors
remain. Reopening these successful JSON outputs never decodes personal data.
"""

from collections.abc import Mapping
from dataclasses import dataclass, replace
from pathlib import Path

from app.services.content.core.bundle_decorations import (
    BUNDLE_DECORATION_FIELDS,
    RESUME_METADATA_FIELDS,
)
from app.services.content_providers.epub.span_json import EncodedJson, JsonWriter
from app.services.core.managed_storage import StorageError


@dataclass(frozen=True)
class _JsonFile:
    name: str
    path: Path
    size: int


@dataclass(frozen=True)
class PreparedBundleDecorations:
    metadata: tuple[_JsonFile, ...]
    fields: tuple[_JsonFile, ...]

    @property
    def size(self) -> int:
        return sum(field.size for field in (*self.metadata, *self.fields))

    def __contains__(self, name: str) -> bool:
        return any(field.name == name for field in self.fields)

    @property
    def has_highlights(self) -> bool:
        return any(
            field.name == "highlights" and field.size > 2 for field in self.fields
        )

    def without(self, name: str) -> "PreparedBundleDecorations":
        # Only optional fields can be retired after output admission refusal.
        if name not in {"collocation_bootstrap", "highlights"}:
            raise ValueError("cannot omit mandatory bundle state")
        return replace(
            self, fields=tuple(field for field in self.fields if field.name != name)
        )

    def open(self, owners):
        """Open under the article's single blocking owner and fixed buffers."""

        def value(field):
            stream = owners.enter_context(field.path.open("rb", buffering=0))
            stream.seek(0, 2)
            if stream.tell() != field.size:
                raise StorageError("storage.integrity_failed")
            stream.seek(0)
            return EncodedJson(stream, field.size)

        return {
            "metadata": {field.name: value(field) for field in self.metadata},
            **{field.name: value(field) for field in self.fields},
        }


def write_bundle_decorations(root, decorations, *, maximum):
    """Encode only project_bundle_decorations output while its charge is live.

    A failed write belongs to the caller's workspace and is never delivered.
    File names come only from the existing closed field sets, not account data.
    """
    metadata = decorations.get("metadata", {})
    if (
        type(maximum) is not int
        or maximum < 0
        or not isinstance(metadata, Mapping)
        or any(name not in RESUME_METADATA_FIELDS for name in metadata)
        or any(
            name not in BUNDLE_DECORATION_FIELDS and name != "metadata"
            for name in decorations
        )
    ):
        raise StorageError("storage.invalid_request")
    remaining = maximum

    def write(prefix, name, value):
        nonlocal remaining
        path = root / f"{prefix}-{name}.json"
        with path.open("xb", buffering=0) as stream:
            writer = JsonWriter(stream, maximum=remaining)
            writer.value(value)
        remaining -= writer.size
        return _JsonFile(name, path, writer.size)

    return PreparedBundleDecorations(
        tuple(write("resume", name, value) for name, value in metadata.items()),
        tuple(
            write("field", name, decorations[name])
            for name in BUNDLE_DECORATION_FIELDS
            if name in decorations
        ),
    )
