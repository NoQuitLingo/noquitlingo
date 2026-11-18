from __future__ import annotations

import json
from typing import Any

from pydantic import BaseModel


def dump_entry_payload_json(model: BaseModel) -> bytes:
    """Serialize materialized artifact payloads without empty default containers."""
    data = model.model_dump(mode="json")
    compacted = _prune_empty_containers(data)
    return json.dumps(
        compacted,
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")


def _prune_empty_containers(value: Any) -> Any:
    if isinstance(value, dict):
        return {
            key: compacted
            for key, item in value.items()
            for compacted in [
                item if key == "metadata" else _prune_empty_containers(item)
            ]
            if compacted not in (None, [], {})
        }
    if isinstance(value, list):
        return [
            compacted
            for item in value
            for compacted in [_prune_empty_containers(item)]
            if compacted not in (None, [], {})
        ]
    return value
