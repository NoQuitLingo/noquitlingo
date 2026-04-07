from __future__ import annotations

import argparse
import base64
import io
import json
import os
import re
import xml.etree.ElementTree as ET
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.request import Request, urlopen
from urllib.error import URLError

from PIL import Image


DEFAULT_MODE_CAPABILITIES = {
    "reading": "native",
    "sentence_study": "derivable",
    "podcast_normal": "unsupported",
    "podcast_intensive": "unsupported",
    "audiobook_casual": "unsupported",
    "audiobook_timeline": "unsupported",
}

DATE_PATTERN = re.compile(r"(20\d{2})[._-](\d{2})[._-](\d{2})")
DEFAULT_RESOURCES_DIR = Path("resources/epub")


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


def _resolve_cover_href_from_opf(content_opf: str) -> str | None:
    try:
        root = ET.fromstring(content_opf)
    except ET.ParseError:
        return None

    ns: dict[str, str] = {}
    for prefix, uri in root.attrib.items():
        if prefix.startswith("xmlns"):
            ns[prefix.split("}")[-1]] = uri
    if not ns.get("opf"):
        for child in root:
            tag = child.tag.split("}")[-1] if "}" in child.tag else child.tag
            if tag == "metadata":
                for meta in child:
                    attr = meta.attrib.get("refines", "")
                    if attr.startswith("#"):
                        pass

    manifest = None
    for child in root:
        tag = child.tag.split("}")[-1] if "}" in child.tag else child.tag
        if tag == "manifest":
            manifest = child
            break

    if manifest is None:
        return None

    cover_id: str | None = None
    cover_href: str | None = None

    for item in manifest:
        item_tag = item.tag.split("}")[-1] if "}" in item.tag else item.tag
        if item_tag != "item":
            continue

        props = item.attrib.get("properties", "")
        item_id = item.attrib.get("id", "")
        href: str | None = item.attrib.get("href")

        if not href:
            continue

        if "cover-image" in props:
            return href
        if item_id == cover_id and cover_href is None:
            cover_href = href

    return cover_href


def _extract_cover_base64_from_epub(epub_path: Path) -> str | None:
    try:
        with zipfile.ZipFile(epub_path, "r") as zf:
            names = zf.namelist()

            opf_files = [n for n in names if n.lower().endswith(".opf")]
            if not opf_files:
                return None

            opf_path = opf_files[0]
            opf_dir = str(Path(opf_path).parent)
            if opf_dir == ".":
                opf_dir = ""

            content_opf = zf.read(opf_path).decode("utf-8", errors="replace")
            cover_rel_href = _resolve_cover_href_from_opf(content_opf)

            if not cover_rel_href:
                img_files = [
                    n
                    for n in names
                    if any(
                        n.lower().endswith(ext)
                        for ext in (".jpg", ".jpeg", ".png", ".gif", ".webp")
                    )
                    and "cover" in n.lower()
                ]
                if img_files:
                    cover_rel_href = img_files[0]
                else:
                    img_files = [
                        n
                        for n in names
                        if any(
                            n.lower().endswith(ext) for ext in (".jpg", ".jpeg", ".png")
                        )
                        and opf_dir
                        and n.startswith(opf_dir)
                    ]
                    if img_files:
                        cover_rel_href = img_files[0]

            if not cover_rel_href:
                return None

            if opf_dir:
                cover_path = f"{opf_dir}/{cover_rel_href}"
            else:
                cover_path = cover_rel_href
            cover_path = cover_path.replace("\\", "/")

            if cover_path not in names:
                return None

            img_data = zf.read(cover_path)

            lower = cover_path.lower()
            if lower.endswith(".gif"):
                mime = "image/gif"
                img_io = io.BytesIO(img_data)
                with Image.open(img_io) as im:
                    if im.mode == "P":
                        im = im.convert("RGBA")
                    buf = io.BytesIO()
                    im.save(buf, format="WEBP", quality=80)
                    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
                    return f"data:image/webp;base64,{b64}"
            elif lower.endswith(".webp"):
                mime = "image/webp"
                img_io = io.BytesIO(img_data)
                with Image.open(img_io) as im:
                    if im.mode not in ("RGB", "L"):
                        im = im.convert("RGB")
                    buf = io.BytesIO()
                    im.save(buf, format="WEBP", quality=80)
                    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
                    return f"data:image/webp;base64,{b64}"
            elif lower.endswith(".png"):
                mime = "image/png"
                img_io = io.BytesIO(img_data)
                with Image.open(img_io) as im:
                    if im.mode == "P":
                        im = im.convert("RGBA")
                    elif im.mode == "RGBA":
                        background = Image.new("RGB", im.size, (255, 255, 255))
                        background.paste(im, mask=im.split()[3])
                        im = background
                    buf = io.BytesIO()
                    im.save(buf, format="JPEG", quality=80, optimize=True)
                    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
                    return f"data:image/jpeg;base64,{b64}"
            else:
                img_io = io.BytesIO(img_data)
                with Image.open(img_io) as im:
                    w, h = im.size
                    max_dim = 320
                    if max(w, h) > max_dim:
                        ratio = max_dim / max(w, h)
                        new_w = int(w * ratio)
                        new_h = int(h * ratio)
                        im = im.resize((new_w, new_h), Image.LANCZOS)
                    if im.mode not in ("RGB", "L"):
                        im = im.convert("RGB")
                    buf = io.BytesIO()
                    im.save(buf, format="JPEG", quality=80, optimize=True)
                    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
                    return f"data:image/jpeg;base64,{b64}"

    except Exception:
        return None


def _download_epub(url: str, dest: Path, skip_existing: bool = True) -> Path | None:
    if skip_existing and dest.exists():
        return dest
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        request = Request(
            url, headers={"User-Agent": "lumoralingo-source-json-generator"}
        )
        with urlopen(request, timeout=30) as resp:  # noqa: S310
            data = resp.read()
        dest.write_bytes(data)
        return dest
    except Exception:
        return None


def _local_epub_url(source_id: str, item_id: str, resources_dir: Path) -> str:
    epub_dest = resources_dir / source_id / item_id
    return str(epub_dest)


def fetch_covers_for_source(
    source_id: str,
    source_json_path: Path,
    resources_dir: Path,
    skip_existing: bool = True,
    force_extraction: bool = False,
) -> tuple[int, int, int]:
    payload = read_json(source_json_path)
    items: list[dict[str, Any]] = payload.get("items", [])
    if not isinstance(items, list):
        raise ValueError(f"Invalid items list in {source_json_path}")

    downloaded = 0
    skipped_existing = 0
    skipped_cover = 0
    errors = 0

    for item in items:
        item_id: str = item.get("item_id", "")
        resources: dict[str, Any] = item.get("resources", {})
        native: list[dict[str, Any]] = resources.get("native", [])

        cover_url = item.get("cover_url")
        if cover_url and not skip_existing:
            pass

        existing_cover = item.get("cover_url")
        if (
            existing_cover
            and existing_cover.startswith("data:image")
            and not force_extraction
        ):
            skipped_cover += 1
            continue

        remote_url: str | None = None
        for res in native:
            if (
                res.get("kind") == "document"
                and res.get("mime") == "application/epub+zip"
            ):
                remote_url = res.get("download_url")
                break

        if not remote_url:
            errors += 1
            continue

        epub_dest = resources_dir / source_id / item_id
        if not epub_dest.exists():
            result = _download_epub(remote_url, epub_dest, skip_existing=skip_existing)
            if result is None:
                errors += 1
                continue
            downloaded += 1
        else:
            skipped_existing += 1

        cover_b64 = _extract_cover_base64_from_epub(epub_dest)
        if cover_b64:
            item["cover_url"] = cover_b64
        else:
            errors += 1

    write_json(source_json_path, payload)
    return downloaded, skipped_existing, errors


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Generate source items JSON and optionally fetch EPUB covers."
    )
    parser.add_argument("--source-id", default=None)
    parser.add_argument("--source-title", default=None)
    parser.add_argument("--source-description", default=None)
    parser.add_argument("--item-title-prefix", default=None)
    parser.add_argument("--source-output", default=None)
    parser.add_argument("--items-url", default=None)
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
    parser.add_argument(
        "--resources-dir",
        type=Path,
        default=DEFAULT_RESOURCES_DIR,
    )
    parser.add_argument(
        "--fetch-covers",
        action="store_true",
    )
    parser.add_argument(
        "--no-skip-existing",
        dest="skip_existing",
        action="store_false",
        default=True,
    )
    parser.add_argument(
        "--source-json",
        type=Path,
        default=None,
        help="Path to existing source JSON. When set, skip URL gathering and JSON building, "
        "directly process this JSON for cover fetching.",
    )
    parser.add_argument(
        "--force-cover-extraction",
        action="store_true",
        help="Force re-extract covers even if base64 cover already exists in JSON. "
        "Useful when changing cover resize/quality settings.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()

    is_fetch_only = args.fetch_covers and args.source_json
    if not is_fetch_only:
        required = [
            "source_id",
            "source_title",
            "source_description",
            "item_title_prefix",
            "source_output",
            "items_url",
        ]
        missing = [f"--{r.replace('_', '-')}" for r in required if not getattr(args, r)]
        if missing:
            raise SystemExit(f"Missing required arguments: {', '.join(missing)}")

    if is_fetch_only:
        if not Path(args.source_json).exists():
            raise SystemExit(f"Source JSON not found: {args.source_json}")
        print(f"Fetch-only mode: processing {args.source_json}")
        downloaded, skipped_existing, errors = fetch_covers_for_source(
            source_id=args.source_id,
            source_json_path=Path(args.source_json),
            resources_dir=args.resources_dir,
            skip_existing=args.skip_existing,
            force_extraction=args.force_cover_extraction,
        )
        print(
            f"Covers: downloaded={downloaded}, "
            f"skipped_existing={skipped_existing}, "
            f"errors={errors}"
        )
        return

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

    if args.fetch_covers:
        print(f"Fetching covers into: {args.resources_dir}")
        downloaded, skipped_existing, errors = fetch_covers_for_source(
            source_id=args.source_id,
            source_json_path=source_output,
            resources_dir=args.resources_dir,
            skip_existing=args.skip_existing,
        )
        print(
            f"Covers: downloaded={downloaded}, "
            f"skipped_existing={skipped_existing}, "
            f"errors={errors}"
        )


if __name__ == "__main__":
    main()
