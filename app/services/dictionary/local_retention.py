"""Approve structured lookup copies from distributable or user-owned sources.

No dataset export or HTML retention is introduced here. A successful lookup is
bound to the registry's source-record hashes, never its artifact format version.
"""

import hashlib
import json
import re
from urllib.parse import quote


def lookup_content_key(
    word: str, source_ids: list[str] | None, learning_language: str = "en"
) -> str:
    ids = ",".join(sorted(set(source_ids or []))) or "all"
    encoded = quote(word, safe="-_.!~*'()")
    # Existing offline copies and validators are the English partition.
    scope = "" if learning_language == "en" else f"{learning_language}/"
    return f"dictionary-lookup/{scope}{encoded}/{ids}/v1"


def lookup_content_revision(results) -> str:
    identities = sorted(
        [[row.source_id, row.source_record_hash or None] for row in results],
        key=lambda row: row[0],
    )
    return hashlib.sha256(
        json.dumps(identities, separators=(",", ":")).encode()
    ).hexdigest()


def may_retain_lookup(results, sources, learning_language: str = "en") -> bool:
    known = {source.source_id: source for source in sources}
    return bool(results) and all(
        row.source_id in known
        and known[row.source_id].headword_language == learning_language
        and known[row.source_id].status == "ready"
        and (
            known[row.source_id].kind in {"local", "custom"}
            or (
                known[row.source_id].license is not None
                and known[row.source_id].license.redistributable
            )
        )
        and (
            not row.found or re.fullmatch(r"[a-f0-9]{64}", row.source_record_hash or "")
        )
        for row in results
    )
