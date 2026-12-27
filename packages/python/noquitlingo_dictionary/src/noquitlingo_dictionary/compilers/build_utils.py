from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from noquitlingo_dictionary.schemas.entry import DictionaryEntry, DictionaryTranslation


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(8 * 1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def input_inventory(paths: list[Path], *, root: Path) -> list[dict[str, Any]]:
    return [
        {
            "path": path.relative_to(root).as_posix(),
            "size_bytes": path.stat().st_size,
            "sha256": sha256_file(path),
        }
        for path in sorted(paths)
    ]


def inventory_hash(inventory: list[dict[str, Any]]) -> str:
    return (
        "sha256:"
        + hashlib.sha256(
            json.dumps(inventory, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()
    )


def dedupe_translations(
    values: list[DictionaryTranslation],
) -> list[DictionaryTranslation]:
    result = []
    seen = set()
    for value in values:
        key = (value.language, value.text)
        if key not in seen:
            seen.add(key)
            result.append(value)
    return result


def project_entry_language(
    entry: DictionaryEntry, *, source_id: str, languages: set[str]
) -> DictionaryEntry:
    """Select translations in place of another package, retaining every original field."""

    def select(value: Any) -> Any:
        if isinstance(value, list):
            return [select(item) for item in value]
        if isinstance(value, dict):
            return {
                key: (
                    [item for item in items if item["language"] in languages]
                    if key.endswith("translations") and isinstance(items, list)
                    else items
                    if key == "metadata"
                    else select(items)
                )
                for key, items in value.items()
                # Provenance is opaque: it can legitimately contain similarly named fields.
            }
        return value

    data = entry.model_dump(mode="json")
    metadata = data.pop("metadata")
    data = select(data)
    data["metadata"] = metadata
    data["source_id"] = source_id
    return DictionaryEntry.model_validate(data)
