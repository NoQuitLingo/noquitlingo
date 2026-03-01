from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List

import httpx


OWNER = "hehonghui"
REPO = "awesome-english-ebooks"
REF = "master"
BASE_DIR = "01_economist"
OUT_FILE = "github-epub-source-index.json"

EPUB_PATH_RE = re.compile(
    r"^01_economist/te_(\d{4}\.\d{2}\.\d{2})/TheEconomist\.(\d{4}\.\d{2}\.\d{2})\.epub$"
)


def _load_dotenv_file(dotenv_path: Path) -> Dict[str, str]:
    values: Dict[str, str] = {}
    if not dotenv_path.exists():
        return values
    for raw_line in dotenv_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value
        if key:
            values[key] = value
    return values


def _build_headers() -> Dict[str, str]:
    token = os.getenv("GITHUB_TOKEN", "").strip()
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "nce-github-epub-index-generator",
    }
    if token:
        headers["Authorization"] = (
            token if token.lower().startswith("bearer ") else f"Bearer {token}"
        )
    return headers


def _to_book_item(path: str, date_dot: str) -> Dict[str, object]:
    date_iso = date_dot.replace(".", "-")
    return {
        "book_id": path,
        "collection_id": date_iso[:4],
        "title": f"The Economist {date_iso}",
        "url": (
            f"https://raw.githubusercontent.com/{OWNER}/{REPO}/refs/heads/{REF}/{path}"
        ),
        "mime": "application/epub+zip",
        "published_at": date_iso,
        "is_latest": False,
        "lang": "en",
        "author": "The Economist",
        "tags": ["economist", "weekly"],
    }


def main() -> None:
    repo_root = Path(__file__).resolve().parents[1]
    _load_dotenv_file(repo_root / ".env")

    url = f"https://api.github.com/repos/{OWNER}/{REPO}/git/trees/{REF}?recursive=1"
    with httpx.Client(timeout=40.0, headers=_build_headers()) as client:
        response = client.get(url)
        response.raise_for_status()
        payload = response.json()

    tree = payload.get("tree") if isinstance(payload, dict) else None
    if not isinstance(tree, list):
        raise RuntimeError("Unexpected GitHub tree response")

    books: List[Dict[str, object]] = []
    for node in tree:
        if not isinstance(node, dict):
            continue
        if node.get("type") != "blob":
            continue
        path = str(node.get("path") or "")
        match = EPUB_PATH_RE.match(path)
        if not match:
            continue
        folder_date = match.group(1)
        file_date = match.group(2)
        if folder_date != file_date:
            continue
        books.append(_to_book_item(path, folder_date))

    books.sort(key=lambda item: str(item.get("published_at") or ""))
    if books:
        books[-1]["is_latest"] = True

    output = {
        "version": 1,
        "source_id": f"{REPO}-{BASE_DIR}",
        "title": "Awesome English Ebooks - Economist",
        "description": "Weekly Economist EPUB index",
        "updated_at": datetime.now(timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z"),
        "books": books,
    }

    out_path = repo_root / OUT_FILE
    out_path.write_text(
        json.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    print(f"generated={out_path}")
    print(f"book_count={len(books)}")
    if books:
        print(f"latest={books[-1].get('book_id')}")


if __name__ == "__main__":
    main()
