from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Prepare one EPUB with Calibre's viewer renderer."
    )
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--source-sha256", required=True)
    return parser


def main() -> int:
    args = _parser().parse_args()
    from calibre.srv.render_book import render

    actual_sha256 = hashlib.sha256(args.input.read_bytes()).hexdigest()
    if actual_sha256 != args.source_sha256:
        raise RuntimeError("EPUB bytes changed after benchmark inventory")
    args.output.mkdir(parents=True, exist_ok=False)
    render(
        str(args.input.resolve()),
        str(args.output.resolve()),
        book_hash=actual_sha256,
        serialize_metadata=True,
        extract_annotations=True,
        virtualize_resources=False,
        max_workers=1,
    )
    manifest = args.output / "calibre-book-manifest.json"
    if not manifest.is_file():
        raise RuntimeError("Calibre did not produce calibre-book-manifest.json")
    payload = json.loads(manifest.read_text(encoding="utf-8"))
    print(
        json.dumps(
            {
                "status": "completed",
                "source_sha256": actual_sha256,
                "render_manifest_version": payload.get("version"),
                "spine_count": len(payload.get("spine") or []),
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
