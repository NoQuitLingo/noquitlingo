from app.services.content.core.content_bundle_overlay_service import (
    _equivalent_epub_unit_source_ids,
)


def _alias(target: str) -> dict:
    return {
        "progress_unit": "sentence",
        "old_total": 10,
        "default_source_id": target,
        "segments": [
            {
                "old_start": 0,
                "old_end": 10,
                "source_id": target,
                "new_start": 0,
                "new_total": 10,
                "reason": "exact",
            }
        ],
    }


def test_equivalent_epub_unit_source_ids_excludes_other_chapters():
    current = "epub:0123456789abcdef@u8:4"
    payload = {
        "schema_version": 1,
        "aliases": {
            "epub:0123456789abcdef@u7:9": _alias(current),
            "epub:0123456789abcdef@u7:10": _alias("epub:0123456789abcdef@u8:5"),
        },
        "unmapped_source_ids": [],
    }

    assert _equivalent_epub_unit_source_ids(payload, current) == {
        current,
        "epub:0123456789abcdef@u7:9",
    }
