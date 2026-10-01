"""Small recorded rebuild identity, separate from immutable content identity.

A build fingerprint can include output bytes and therefore cannot always be
predicted without parsing. This policy digest records only the versions that
make an existing managed publication eligible for a targeted rebuild. It is not
an access grant, source digest, artifact key, or reason to import a local folder.
"""

from dataclasses import dataclass
import hashlib
import json


@dataclass(frozen=True)
class ManagedBuildPolicy:
    fingerprint: str
    converter_version: int | None = None


def current_managed_build_policy(
    kind: str, *, source_format: str | None = None
) -> ManagedBuildPolicy:
    # Resolve domain constants at call time so one owner remains authoritative.
    # These modules are already loaded by their atomic activation callers; the
    # scheduler prepares all policies before opening its eligibility session.
    recipe: dict = {"version": 1, "kind": kind}
    converter_version = None
    if kind == "epub":
        from app.models.content.cover_variant_schemas import COVER_VARIANT_RECIPE
        from app.services.content.reading.epub_import_builder import (
            EPUB_IMPORT_BUILD_VERSION,
        )
        from app.services.content.reading.epub_unit_migration import (
            EPUB_REFERENCE_MIGRATION_POLICY_VERSION,
        )
        from app.services.content.reading.reading_content_indexer import (
            EPUB_WORD_COUNT_MODEL_VERSION,
        )
        from app.services.content_providers.epub.artifact import (
            current_epub_schema_identity,
        )

        if source_format not in {"epub", "mobi", "azw", "azw3"}:
            raise ValueError("Unsupported managed EPUB source format")
        recipe.update(
            import_version=EPUB_IMPORT_BUILD_VERSION,
            schema=current_epub_schema_identity(),
            reference_policy=EPUB_REFERENCE_MIGRATION_POLICY_VERSION,
            word_count=EPUB_WORD_COUNT_MODEL_VERSION,
            covers=COVER_VARIANT_RECIPE,
        )
        if source_format != "epub":
            from app.services.content.reading.book_conversion_service import (
                LOCAL_BOOK_MATERIALIZATION_VERSION,
            )

            converter_version = LOCAL_BOOK_MATERIALIZATION_VERSION
            recipe["converter"] = converter_version
    elif kind == "pdf":
        from app.models.content.cover_variant_schemas import COVER_VARIANT_RECIPE
        from app.services.content.reading.pdf_import import PDF_IMPORT_BUILD_VERSION
        from app.services.content.reading.reading_content_indexer import (
            PDF_UNIT_MODEL_VERSION,
        )

        recipe.update(
            import_version=PDF_IMPORT_BUILD_VERSION,
            unit_model=PDF_UNIT_MODEL_VERSION,
            covers=COVER_VARIANT_RECIPE,
        )
    elif kind == "comic":
        from app.models.content.cover_variant_schemas import COVER_VARIANT_RECIPE
        from app.services.content.comic.comic_import import COMIC_IMPORT_BUILD_VERSION

        recipe.update(
            import_version=COMIC_IMPORT_BUILD_VERSION, covers=COVER_VARIANT_RECIPE
        )
    elif kind == "audiobook":
        from app.services.content.audiobook.audiobook_import import (
            AUDIOBOOK_IMPORT_BUILD_VERSION,
        )

        recipe["import_version"] = AUDIOBOOK_IMPORT_BUILD_VERSION
    else:
        raise ValueError("Unsupported managed publication kind")
    encoded = json.dumps(recipe, sort_keys=True, separators=(",", ":")).encode("ascii")
    return ManagedBuildPolicy(hashlib.sha256(encoded).hexdigest(), converter_version)


def record_managed_build_policy(item, *, kind: str) -> None:
    """Called only with successful managed index activation in its transaction.

    Unknown historical rows remain unrecorded until explicit conversion; absence
    must never turn cold startup or cache loss into a mass reparse.
    """
    detail = dict(item.detail_json or {})
    policy = current_managed_build_policy(
        kind, source_format=detail.get("source_format")
    )
    detail["managed_build_policy"] = policy.fingerprint
    if policy.converter_version is not None:
        detail["managed_converter_version"] = policy.converter_version
    else:
        detail.pop("managed_converter_version", None)
    item.detail_json = detail
