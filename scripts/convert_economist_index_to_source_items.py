from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any


DEFAULT_MODE_CAPABILITIES = {
    "reading": "native",
    "sentence_study": "derivable",
    "podcast_normal": "unsupported",
    "podcast_intensive": "unsupported",
    "audiobook_casual": "unsupported",
    "audiobook_timeline": "unsupported",
}


def _read_json(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")


def _convert_book(book: dict[str, Any]) -> dict[str, Any]:
    item_id = book["book_id"]
    url = book["url"]
    mime = book.get("mime") or "application/epub+zip"

    return {
        "item_id": item_id,
        "item_type": "book",
        "title": book.get("title") or item_id,
        "published_at": book.get("published_at"),
        "cover_url": None,
        "summary": None,
        "author": book.get("author"),
        "lang": book.get("lang"),
        "collection_id": book.get("collection_id"),
        "is_latest": bool(book.get("is_latest", False)),
        "tags": book.get("tags") or [],
        "resources": {
            "native": [
                {
                    "resource_id": "res_epub_main",
                    "kind": "document",
                    "mime": mime,
                    "download_url": url,
                    "size_bytes": None,
                    "checksum": None,
                }
            ]
        },
        "mode_capabilities": DEFAULT_MODE_CAPABILITIES,
    }


def convert_old_index_to_source_items(old_payload: dict[str, Any]) -> dict[str, Any]:
    books = old_payload.get("books") or []
    if not isinstance(books, list):
        raise ValueError("Invalid input: 'books' must be a list")

    return {
        "version": 1,
        "source_id": old_payload["source_id"],
        "title": old_payload.get("title"),
        "description": old_payload.get("description"),
        "updated_at": old_payload.get("updated_at"),
        "items": [_convert_book(book) for book in books],
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Convert old economist source index schema (books[]) to "
            "content-source-subscription v1 items schema (items[])."
        )
    )
    parser.add_argument(
        "--input",
        default="github-epub-source-index.json",
        help="Path to old JSON file (default: github-epub-source-index.json)",
    )
    parser.add_argument(
        "--output",
        default="source-awesome-english-ebooks-01_economist.json",
        help=(
            "Path to converted output JSON "
            "(default: source-awesome-english-ebooks-01_economist.json)"
        ),
    )
    args = parser.parse_args()

    input_path = Path(args.input)
    output_path = Path(args.output)

    old_payload = _read_json(input_path)
    new_payload = convert_old_index_to_source_items(old_payload)
    _write_json(output_path, new_payload)

    print(f"Converted: {input_path} -> {output_path}")
    print(f"source_id: {new_payload.get('source_id')}")
    print(f"items: {len(new_payload.get('items', []))}")


if __name__ == "__main__":
    main()
