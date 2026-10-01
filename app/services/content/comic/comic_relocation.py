"""Prepare exact reviewed legacy Comic page identity using existing byte mappings.

The private page map is captured/reviewed before migration, not inferred from
current natural/spine ordering. Current import validates every selected image;
this adapter preserves the approved order and indexed presentation controls.
"""

from dataclasses import replace
import hashlib
from pathlib import Path
import shutil
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.services.content.comic.comic_import import (
    COMIC_CANDIDATE_NAME,
    COMIC_DIRECTORY_MAX_BYTES,
    ComicImportCandidate,
    ComicImportError,
    build_comic_import_candidate,
    load_comic_import_candidate,
)
from app.services.content_providers.comic.archive_reader import _normalize_entry_name
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes


class RetainedComicPageMap(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)
    version: Literal[1]
    source_id: str = Field(min_length=1, max_length=1024)
    document_revision: str = Field(pattern=r"^sha256:[0-9a-f]{64}$")
    pages: tuple[Annotated[str, Field(min_length=1, max_length=4096)], ...] = Field(
        min_length=1, max_length=10_000
    )

    @model_validator(mode="after")
    def unambiguous(self):
        if len(set(self.pages)) != len(self.pages) or any(
            _normalize_entry_name(name) != name for name in self.pages
        ):
            raise ValueError("invalid retained page identity")
        return self


def build_comic_relocation_candidate(
    source: Path,
    page_map: Path,
    output_dir: Path,
    *,
    item_id: str,
    filename: str,
    title: str,
    revision: str,
    page_count: int,
    cover_asset_path: str,
    comic_metadata: dict,
):
    """Worker-only; caller owns roots, fingerprints, workspace and final SQL fence."""
    size = page_map.stat().st_size
    if not 0 < size <= COMIC_DIRECTORY_MAX_BYTES:
        raise ComicImportError("content.candidate_metadata_limit")
    with page_map.open("rb") as stream:
        encoded = stream.read(size + 1)
    if len(encoded) != size:
        raise ComicImportError("content.source_changed")
    retained = RetainedComicPageMap.model_validate_json(encoded)
    if (
        retained.source_id != f"comic:{item_id}:0"
        or retained.document_revision != revision
        or len(retained.pages) != page_count
        or cover_asset_path not in {f"pages/{n}" for n in range(page_count)}
    ):
        raise ComicImportError("content.page_identity_changed")
    # This call is create-only and owns failure cleanup. Never catch its failure
    # and remove an output directory that was present before the call.
    summary = build_comic_import_candidate(
        source, output_dir, item_id=item_id, filename=filename
    )
    try:
        candidate = load_comic_import_candidate(output_dir, summary)
        by_name = {page.entry_name: page for page in candidate.pages}
        if summary.revision != revision or set(by_name) != set(retained.pages):
            raise ComicImportError("content.page_identity_changed")
        old_cover = retained.pages[int(cover_asset_path.removeprefix("pages/"))]
        current_cover = candidate.pages[
            int(candidate.metadata.cover_asset_path.removeprefix("pages/"))
        ].entry_name
        if old_cover != current_cover:
            # Prepared small covers must still describe the same original page.
            raise ComicImportError("content.cover_identity_changed")
        raw = candidate.model_dump(mode="json")
        raw["pages"] = [
            {
                **by_name[name].model_dump(mode="json"),
                "index": n,
                "asset_path": f"pages/{n}",
                "roles": ["cover"] if name == old_cover else [],
            }
            for n, name in enumerate(retained.pages)
        ]
        raw["metadata"].update(
            title=title,
            cover_asset_path=cover_asset_path,
            comic_metadata=comic_metadata,
        )
        raw["metadata"]["build_fingerprint"] = hashlib.sha256(
            canonical_json_bytes(
                {
                    "recipe": "retained-comic-v1",
                    "candidate": candidate.metadata.build_fingerprint,
                    "page_map": retained.model_dump(mode="json"),
                    "title": title,
                    "cover": cover_asset_path,
                    "metadata": comic_metadata,
                }
            )
        ).hexdigest()
        # Revalidate all identity/extent/cover controls after reordering, not an
        # unchecked model_copy. Only our new private candidate may be rewritten.
        result = ComicImportCandidate.model_validate_json(canonical_json_bytes(raw))
        encoded = canonical_json_bytes(result.model_dump(mode="json"))
        if len(encoded) > COMIC_DIRECTORY_MAX_BYTES:
            raise ComicImportError("content.candidate_metadata_limit")
        (output_dir / COMIC_CANDIDATE_NAME).write_bytes(encoded)
        return replace(
            summary,
            candidate_sha256=hashlib.sha256(encoded).hexdigest(),
            candidate_size=len(encoded),
        )
    except BaseException:
        shutil.rmtree(output_dir)
        raise
