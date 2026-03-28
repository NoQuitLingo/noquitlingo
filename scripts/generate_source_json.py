from __future__ import annotations

import argparse
import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.request import Request, urlopen


DEFAULT_MODE_CAPABILITIES = {
    "reading": "native",
    "sentence_study": "derivable",
    "podcast_normal": "unsupported",
    "podcast_intensive": "unsupported",
    "audiobook_casual": "unsupported",
    "audiobook_timeline": "unsupported",
}

DATE_PATTERN = re.compile(r"(20\d{2})[._-](\d{2})[._-](\d{2})")


def now_utc_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def read_json(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as f:
        payload = json.load(f)
    if not isinstance(payload, dict):
        raise ValueError(f"Invalid JSON object: {path}")
    return payload


def write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")


def load_epub_urls(file_path: Path) -> list[str]:
    urls: list[str] = []
    for raw in file_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        urls.append(line)
    return urls


def fetch_github_tree(
    owner: str,
    repo: str,
    ref: str,
    token: str | None = None,
) -> dict[str, Any]:
    api_url = f"https://api.github.com/repos/{owner}/{repo}/git/trees/{ref}?recursive=1"
    headers: dict[str, str] = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "lumoralingo-source-json-generator",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    request = Request(api_url, headers=headers)
    with urlopen(request) as resp:  # noqa: S310
        payload = json.loads(resp.read().decode("utf-8"))

    if not isinstance(payload, dict):
        raise ValueError("Invalid GitHub tree payload")
    return payload


def extract_epub_paths_from_github_tree(
    tree_payload: dict[str, Any],
    path_prefix: str,
) -> list[str]:
    raw_tree = tree_payload.get("tree")
    if not isinstance(raw_tree, list):
        raise ValueError("Invalid GitHub tree payload: missing tree list")

    normalized_prefix = path_prefix.strip().strip("/")
    if not normalized_prefix:
        raise ValueError("path_prefix is required")
    normalized_prefix = f"{normalized_prefix}/"

    paths: set[str] = set()
    for entry in raw_tree:
        if not isinstance(entry, dict):
            continue
        if entry.get("type") != "blob":
            continue
        path = entry.get("path")
        if not isinstance(path, str):
            continue
        if not path.startswith(normalized_prefix):
            continue
        if not path.endswith(".epub"):
            continue
        paths.add(path)

    return sorted(paths)


def paths_to_raw_urls(
    *,
    owner: str,
    repo: str,
    ref: str,
    paths: list[str],
) -> list[str]:
    base = f"https://raw.githubusercontent.com/{owner}/{repo}/refs/heads/{ref}/"
    return [f"{base}{path}" for path in paths]


def fetch_epub_urls_from_github(
    *,
    owner: str,
    repo: str,
    ref: str,
    path_prefix: str,
    token: str | None,
) -> list[str]:
    tree_payload = fetch_github_tree(owner=owner, repo=repo, ref=ref, token=token)
    paths = extract_epub_paths_from_github_tree(tree_payload, path_prefix)
    return paths_to_raw_urls(owner=owner, repo=repo, ref=ref, paths=paths)


def extract_item_id(epub_url: str) -> str:
    marker = "/refs/heads/master/"
    if marker not in epub_url:
        raise ValueError(f"Unsupported URL format (missing '{marker}'): {epub_url}")
    item_id = epub_url.split(marker, 1)[1].strip("/")
    if not item_id.lower().endswith(".epub"):
        raise ValueError(f"Unsupported URL format (not an EPUB path): {epub_url}")
    return item_id


def extract_published_at(text: str) -> str | None:
    match = DATE_PATTERN.search(text)
    if match is None:
        return None
    yyyy, mm, dd = match.groups()
    return f"{yyyy}-{mm}-{dd}"


def build_item(
    epub_url: str,
    *,
    author: str | None,
    tags: list[str],
    item_title_prefix: str,
) -> dict[str, Any]:
    item_id = extract_item_id(epub_url)
    published_at = extract_published_at(item_id) or extract_published_at(epub_url)
    collection_id = published_at[:4] if published_at else None
    title = f"{item_title_prefix} {published_at}" if published_at else item_title_prefix

    return {
        "item_id": item_id,
        "item_type": "book",
        "title": title,
        "published_at": published_at,
        "cover_url": None,
        "summary": None,
        "author": author,
        "lang": "en",
        "collection_id": collection_id,
        "is_latest": False,
        "tags": tags,
        "resources": {
            "native": [
                {
                    "resource_id": "res_epub_main",
                    "kind": "document",
                    "mime": "application/epub+zip",
                    "download_url": epub_url,
                    "size_bytes": None,
                    "checksum": None,
                }
            ]
        },
        "mode_capabilities": DEFAULT_MODE_CAPABILITIES,
    }


def _mark_latest(items: list[dict[str, Any]]) -> None:
    latest_key = ""
    latest_index = -1
    for idx, item in enumerate(items):
        published_at = item.get("published_at") or ""
        item_id = item.get("item_id") or ""
        key = f"{published_at}|{item_id}"
        if key >= latest_key:
            latest_key = key
            latest_index = idx

    for item in items:
        item["is_latest"] = False
    if latest_index >= 0:
        items[latest_index]["is_latest"] = True


def build_source_items_payload(
    *,
    source_id: str,
    source_title: str,
    source_description: str,
    epub_urls: list[str],
    author: str | None,
    tags: list[str],
    item_title_prefix: str,
    updated_at: str,
) -> dict[str, Any]:
    unique_urls = list(dict.fromkeys(epub_urls))
    items = [
        build_item(
            url,
            author=author,
            tags=tags,
            item_title_prefix=item_title_prefix,
        )
        for url in unique_urls
    ]
    _mark_latest(items)
    return {
        "version": 1,
        "source_id": source_id,
        "title": source_title,
        "description": source_description,
        "updated_at": updated_at,
        "items": items,
    }


def upsert_discover_source(
    *,
    discover_payload: dict[str, Any],
    source_id: str,
    source_title: str,
    source_description: str,
    items_url: str,
    updated_at: str,
) -> dict[str, Any]:
    result = dict(discover_payload)
    raw_sources = result.get("sources")
    if not isinstance(raw_sources, list):
        raw_sources = []

    next_sources: list[dict[str, Any]] = []
    replaced = False
    for entry in raw_sources:
        if not isinstance(entry, dict):
            continue
        if entry.get("source_id") == source_id:
            replaced = True
            next_sources.append(
                {
                    "source_id": source_id,
                    "source_type": "reading",
                    "title": source_title,
                    "description": source_description,
                    "cover_url": None,
                    "supports": ["reading", "sentence_study"],
                    "items_url": items_url,
                }
            )
            continue
        next_sources.append(entry)

    if not replaced:
        next_sources.append(
            {
                "source_id": source_id,
                "source_type": "reading",
                "title": source_title,
                "description": source_description,
                "cover_url": None,
                "supports": ["reading", "sentence_study"],
                "items_url": items_url,
            }
        )

    result["version"] = 1
    result["updated_at"] = updated_at
    result["sources"] = next_sources
    return result


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Generate source items JSON and optionally upsert discover index JSON."
    )
    parser.add_argument("--source-id", required=True)
    parser.add_argument("--source-title", required=True)
    parser.add_argument("--source-description", required=True)
    parser.add_argument("--item-title-prefix", required=True)
    parser.add_argument("--source-output", required=True)
    parser.add_argument("--items-url", required=True)
    parser.add_argument("--author", default=None)
    parser.add_argument("--tags", default="")
    parser.add_argument("--updated-at", default=now_utc_iso())
    parser.add_argument("--epub-url", action="append", default=[])
    parser.add_argument("--epub-urls-file", default=None)
    parser.add_argument("--github-owner", default=None)
    parser.add_argument("--github-repo", default=None)
    parser.add_argument("--github-ref", default="master")
    parser.add_argument("--github-path-prefix", default=None)
    parser.add_argument("--github-token-env", default="GITHUB_TOKEN")
    parser.add_argument("--urls-output", default=None)
    parser.add_argument("--discover-input", default=None)
    parser.add_argument("--discover-output", default=None)
    return parser.parse_args()


def main() -> None:
    args = parse_args()

    epub_urls = list(args.epub_url)
    if args.epub_urls_file:
        epub_urls.extend(load_epub_urls(Path(args.epub_urls_file)))

    if args.github_owner or args.github_repo or args.github_path_prefix:
        if not (args.github_owner and args.github_repo and args.github_path_prefix):
            raise SystemExit(
                "GitHub auto mode requires --github-owner, --github-repo, and --github-path-prefix together."
            )
        token = os.getenv(args.github_token_env, "").strip() or None
        github_urls = fetch_epub_urls_from_github(
            owner=args.github_owner,
            repo=args.github_repo,
            ref=args.github_ref,
            path_prefix=args.github_path_prefix,
            token=token,
        )
        epub_urls.extend(github_urls)

    if not epub_urls:
        raise SystemExit("No EPUB URLs provided. Use --epub-url or --epub-urls-file.")

    if args.urls_output:
        unique_urls = list(dict.fromkeys(epub_urls))
        urls_output = Path(args.urls_output)
        urls_output.parent.mkdir(parents=True, exist_ok=True)
        urls_output.write_text("\n".join(unique_urls) + "\n", encoding="utf-8")
        print(f"Wrote URL list: {urls_output} ({len(unique_urls)} urls)")

    tags = [part.strip() for part in args.tags.split(",") if part.strip()]

    source_payload = build_source_items_payload(
        source_id=args.source_id,
        source_title=args.source_title,
        source_description=args.source_description,
        epub_urls=epub_urls,
        author=args.author,
        tags=tags,
        item_title_prefix=args.item_title_prefix,
        updated_at=args.updated_at,
    )
    source_output = Path(args.source_output)
    write_json(source_output, source_payload)
    print(f"Wrote source items: {source_output} ({len(source_payload['items'])} items)")

    if args.discover_input:
        discover_input = Path(args.discover_input)
        discover_payload = read_json(discover_input)
        updated_discover = upsert_discover_source(
            discover_payload=discover_payload,
            source_id=args.source_id,
            source_title=args.source_title,
            source_description=args.source_description,
            items_url=args.items_url,
            updated_at=args.updated_at,
        )
        discover_output = Path(args.discover_output or args.discover_input)
        write_json(discover_output, updated_discover)
        print(f"Wrote discover index: {discover_output}")


if __name__ == "__main__":
    main()
