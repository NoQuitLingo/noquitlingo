from __future__ import annotations

import gzip
import hashlib
import html
import json
import posixpath
import re
import time
import unicodedata
import warnings as warnings_module
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from collections.abc import Mapping
from pathlib import Path
from typing import Any
from zipfile import ZipFile

from bs4 import BeautifulSoup, NavigableString, Tag, XMLParsedAsHTMLWarning
from bs4.element import Comment, Declaration, Doctype, ProcessingInstruction


LEDGER_SCHEMA_VERSION = 4
NORMALIZATION_SCHEMA_VERSION = 5

_IGNORED_TAGS = {"head", "script", "style", "template", "noscript"}
_NON_BODY_TEXT_NODES = (Comment, Declaration, Doctype, ProcessingInstruction)
_BLOCK_TAGS = {
    "address",
    "aside",
    "blockquote",
    "dd",
    "details",
    "div",
    "dl",
    "dt",
    "figcaption",
    "figure",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "li",
    "main",
    "math",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "ul",
}
_LEAF_BLOCK_TAGS = {
    "address",
    "dd",
    "dt",
    "figcaption",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "li",
    "math",
    "p",
    "pre",
    "td",
    "th",
}
_SEMANTIC_TAGS = {
    "a": "link",
    "b": "strong",
    "blockquote": "blockquote",
    "br": "hard_break",
    "code": "code",
    "em": "emphasis",
    "figcaption": "figcaption",
    "figure": "figure",
    "hr": "horizontal_rule",
    "i": "emphasis",
    "img": "image",
    "image": "image",
    "li": "list_item",
    "math": "math",
    "ol": "ordered_list",
    "pre": "preformatted",
    "ruby": "ruby",
    "rt": "ruby_annotation",
    "s": "strikethrough",
    "strong": "strong",
    "sub": "subscript",
    "sup": "superscript",
    "table": "table",
    "td": "table_cell",
    "th": "table_header",
    "tr": "table_row",
    "u": "underline",
    "ul": "unordered_list",
}
_TOKEN_RE = re.compile(r"\w+(?:[’'-]\w+)*|[^\w\s]", re.UNICODE)


def normalize_text(value: Any) -> str:
    text = unicodedata.normalize("NFC", str(value or ""))
    text = text.replace("\u00ad", "").replace("\u00a0", " ")
    return re.sub(r"\s+", " ", text).strip()


def stable_sha256(value: Any) -> str:
    payload = json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _attributes(tag: Tag) -> dict[str, str]:
    result: dict[str, str] = {}
    for key, value in tag.attrs.items():
        normalized_key = str(key).rsplit(":", 1)[-1].lower()
        if isinstance(value, list):
            result[normalized_key] = " ".join(str(part) for part in value)
        else:
            result[normalized_key] = str(value)
    return result


def _exclusion_reason(tag: Tag) -> str | None:
    name = str(tag.name or "").lower()
    if name in {"script", "noscript"}:
        return "script"
    if name in {"style", "link"} and (
        name == "style" or "stylesheet" in str(tag.get("rel") or "").lower()
    ):
        return "style"
    if name == "nav":
        nav_type = " ".join(
            str(tag.get(key) or "") for key in ("epub:type", "type", "role")
        ).lower()
        classes = " ".join(tag.get("class") or []).lower()
        if "toc" in nav_type or "navigation" in nav_type or "calibre_nav" in classes:
            return "generated_navigation"
    attrs = _attributes(tag)
    style = attrs.get("style", "").replace(" ", "").lower()
    if (
        "hidden" in attrs
        or attrs.get("aria-hidden", "").lower() == "true"
        or "display:none" in style
        or "visibility:hidden" in style
    ):
        return "hidden_content"
    return None


def _build_tag_paths(root: Tag) -> dict[int, str]:
    """Build deterministic DOM paths in one traversal."""
    paths: dict[int, str] = {id(root): "body"}

    def walk(parent: Tag) -> None:
        sibling_counts: Counter[str] = Counter()
        parent_path = paths[id(parent)]
        for child in parent.children:
            if not isinstance(child, Tag):
                continue
            name = str(child.name or "unknown").lower()
            sibling_counts[name] += 1
            fragment = str(child.get("id") or "").strip()
            suffix = f"#{fragment}" if fragment else f":{sibling_counts[name]}"
            paths[id(child)] = f"{parent_path}/{name}{suffix}"
            walk(child)

    walk(root)
    return paths


def _is_body_text_node(node: Any) -> bool:
    return isinstance(node, NavigableString) and not isinstance(
        node, _NON_BODY_TEXT_NODES
    )


def _raw_visible_text(tag: Tag) -> str:
    parts: list[str] = []

    def walk(node: Any, *, is_root: bool = False) -> None:
        if isinstance(node, NavigableString):
            if _is_body_text_node(node):
                parts.append(str(node))
            return
        if not isinstance(node, Tag):
            return
        if _exclusion_reason(node) is not None:
            return
        name = str(node.name or "").lower()
        if name == "br":
            parts.append("\n")
            return
        if name in {"img", "image"}:
            return
        is_block = not is_root and name in _BLOCK_TAGS
        if is_block:
            parts.append("\n")
        for child in node.children:
            walk(child)
        if is_block:
            parts.append("\n")

    walk(tag, is_root=True)
    return "".join(parts)


def _resource_value(tag: Tag, *, document: str) -> str | None:
    from app.services.content_providers.epub.asset_service import resolve_document_href

    for key in ("src", "href", "xlink:href"):
        value = tag.get(key)
        if not value:
            continue
        try:
            return resolve_document_href(posixpath.dirname(document), str(value))
        except ValueError:
            return None
    return None


def _semantic_events(
    root: Tag,
    *,
    document: str,
    tag_paths: dict[int, str],
) -> tuple[list[dict[str, Any]], Counter[str], list[dict[str, Any]], list[str]]:
    events: list[dict[str, Any]] = []
    semantic_counts: Counter[str] = Counter()
    dispositions: list[dict[str, Any]] = []
    resources: list[str] = []
    text_offset = 0

    def emit(kind: str, **payload: Any) -> None:
        events.append({"order": len(events), "kind": kind, **payload})

    def walk(node: Any, excluded_by: str | None = None) -> None:
        nonlocal text_offset
        if isinstance(node, NavigableString):
            if not _is_body_text_node(node):
                return
            raw = str(node)
            normalized = normalize_text(raw)
            if not normalized:
                return
            if excluded_by:
                dispositions.append(
                    {
                        "document": document,
                        "path": "text",
                        "disposition": "excluded",
                        "reason": excluded_by,
                        "text_length": len(normalized),
                    }
                )
                return
            start = text_offset
            text_offset += len(normalized)
            emit("TEXT", text=normalized, text_start=start, text_end=text_offset)
            dispositions.append(
                {
                    "document": document,
                    "path": "text",
                    "disposition": "retained",
                    "text_start": start,
                    "text_end": text_offset,
                }
            )
            return
        if not isinstance(node, Tag):
            return
        name = str(node.name or "").lower()
        reason = excluded_by or _exclusion_reason(node)
        path = tag_paths.get(id(node), "body/unknown")
        if reason:
            dispositions.append(
                {
                    "document": document,
                    "path": path,
                    "tag": name,
                    "disposition": "excluded",
                    "reason": reason,
                    "text_length": len(normalize_text(_raw_visible_text(node))),
                }
            )
            return
        disposition = {
            "document": document,
            "path": path,
            "tag": name,
            "disposition": "retained",
        }
        dispositions.append(disposition)
        semantic = _SEMANTIC_TAGS.get(name)
        if semantic:
            semantic_counts[semantic] += 1
            if semantic == "hard_break":
                emit("HARD_BREAK", path=path)
                return
            if semantic == "horizontal_rule":
                emit("HORIZONTAL_RULE", path=path)
                return
            if semantic == "image":
                resource = _resource_value(node, document=document)
                if resource:
                    resources.append(resource)
                emit("RESOURCE", semantic=semantic, path=resource, source_path=path)
                return
            emit("OPEN_SEMANTIC", semantic=semantic, path=path)
        if name in {f"h{level}" for level in range(1, 7)}:
            emit("OPEN_HEADING", level=int(name[1]), path=path)
        for child in node.children:
            walk(child)
        if name in {f"h{level}" for level in range(1, 7)}:
            emit("CLOSE_HEADING", level=int(name[1]), path=path)
        if semantic and semantic not in {"hard_break", "horizontal_rule", "image"}:
            emit("CLOSE_SEMANTIC", semantic=semantic, path=path)

    walk(root)
    return events, semantic_counts, dispositions, resources


def _preserve_preformatted_text(value: str) -> str:
    return (
        unicodedata.normalize("NFC", value)
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace("\u00ad", "")
        .replace("\u00a0", " ")
    )


def _block_visible_text(
    tag: Tag, *, skip_nested_blocks: bool, preserve_whitespace: bool
) -> str:
    parts: list[str] = []

    def walk(node: Any, *, is_root: bool = False) -> None:
        if isinstance(node, NavigableString):
            if _is_body_text_node(node):
                parts.append(str(node))
            return
        if not isinstance(node, Tag) or _exclusion_reason(node):
            return
        name = str(node.name or "").lower()
        if skip_nested_blocks and not is_root and name in _BLOCK_TAGS:
            return
        if name == "br":
            parts.append("\n")
            return
        if name in {"img", "image"}:
            return
        for child in node.children:
            walk(child)

    walk(tag, is_root=True)
    raw = "".join(parts)
    return (
        _preserve_preformatted_text(raw) if preserve_whitespace else normalize_text(raw)
    )


def _has_excluded_ancestor(tag: Tag, *, root: Tag) -> bool:
    for parent in tag.parents:
        if not isinstance(parent, Tag):
            continue
        if _exclusion_reason(parent):
            return True
        if parent is root:
            break
    return False


def _extract_blocks(
    root: Tag,
    *,
    document: str,
    tag_paths: dict[int, str],
) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = []
    claimed: set[int] = set()
    all_tags = list(root.find_all(True))
    contains_leaf_block: set[int] = set()
    for leaf in all_tags:
        if str(leaf.name or "").lower() not in _LEAF_BLOCK_TAGS:
            continue
        for parent in leaf.parents:
            if not isinstance(parent, Tag) or parent is root:
                break
            contains_leaf_block.add(id(parent))
    for tag in all_tags:
        name = str(tag.name or "").lower()
        if (
            name in _IGNORED_TAGS
            or _exclusion_reason(tag)
            or _has_excluded_ancestor(tag, root=root)
        ):
            continue
        if name in {"img", "image"}:
            resource = _resource_value(tag, document=document)
            if resource:
                empty_digest = hashlib.sha256(b"").hexdigest()
                blocks.append(
                    {
                        "document": document,
                        "order": len(blocks),
                        "tag": name,
                        "text": "",
                        "text_sha256": empty_digest,
                        "text_length": 0,
                        "source_path": tag_paths.get(id(tag), "body/unknown"),
                        "semantics": {"image": 1},
                        "hard_break_offsets": [],
                        "resource": resource,
                        "alt": str(tag.get("alt") or ""),
                    }
                )
            continue
        if any(
            id(parent) in claimed for parent in tag.parents if isinstance(parent, Tag)
        ):
            continue
        is_leaf = name in _LEAF_BLOCK_TAGS
        has_nested_leaf = id(tag) in contains_leaf_block
        is_container_fallback = name in _BLOCK_TAGS and not has_nested_leaf
        if not is_leaf and not is_container_fallback:
            continue
        text = _block_visible_text(
            tag,
            skip_nested_blocks=is_leaf and has_nested_leaf,
            preserve_whitespace=name == "pre",
        )
        if not text and name not in {"hr"}:
            continue
        if not has_nested_leaf:
            claimed.add(id(tag))
        inline_counts = Counter(
            _SEMANTIC_TAGS.get(str(child.name or "").lower())
            for child in tag.find_all(True)
            if _SEMANTIC_TAGS.get(str(child.name or "").lower())
        )
        if name in _SEMANTIC_TAGS:
            inline_counts[_SEMANTIC_TAGS[name]] += 1
        hard_break_offsets: list[int] = []
        running = 0
        for descendant in tag.descendants:
            if _is_body_text_node(descendant):
                running += len(normalize_text(descendant))
            elif isinstance(descendant, Tag) and descendant.name == "br":
                hard_break_offsets.append(running)
        block: dict[str, Any] = {
            "document": document,
            "order": len(blocks),
            "tag": name,
            "text": text,
            "text_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            "text_length": len(text),
            "source_path": tag_paths.get(id(tag), "body/unknown"),
            "semantics": dict(
                sorted((key, count) for key, count in inline_counts.items() if key)
            ),
            "hard_break_offsets": hard_break_offsets,
        }
        if name.startswith("h") and len(name) == 2 and name[1].isdigit():
            block["heading_level"] = int(name[1])
        resource = _resource_value(tag, document=document)
        if resource:
            block["resource"] = resource
        blocks.append(block)
    return blocks


def _parse_markup(content: bytes) -> tuple[BeautifulSoup, str, list[str]]:
    warnings: list[str] = []
    soup = BeautifulSoup(content, "xml")
    strict_body = soup.find("body")
    strict_text = normalize_text(_raw_visible_text(strict_body or soup))
    strict_has_image = bool(
        strict_body is not None and strict_body.find(["img", "image"])
    )
    if strict_body is not None and (strict_text or strict_has_image):
        return soup, "xhtml", warnings
    warnings.append("strict_xhtml_missing_or_empty_body")
    with warnings_module.catch_warnings():
        warnings_module.simplefilter("ignore", XMLParsedAsHTMLWarning)
        recovered = BeautifulSoup(content, "lxml")
    return recovered, "html5_recovery", warnings


def _document_ledger(
    content: bytes,
    *,
    document: str,
    spine_index: int | None,
    linear: bool = True,
    prepared_dom: bool = False,
) -> dict[str, Any]:
    if prepared_dom:
        # Calibre's JSON tree is already the prepared viewer DOM. Parsing its
        # lossless markup projection as XML makes BeautifulSoup discard
        # indentation-only text nodes inside <pre>; HTML parsing preserves the
        # exact prepared text while retaining the existing ledger walker.
        with warnings_module.catch_warnings():
            warnings_module.simplefilter("ignore", XMLParsedAsHTMLWarning)
            soup = BeautifulSoup(content, "lxml")
        parser_mode = "calibre_prepared_dom"
        warnings: list[str] = []
    else:
        soup, parser_mode, warnings = _parse_markup(content)
    root = soup.find("body") or soup
    tag_paths = _build_tag_paths(root)
    events, semantic_counts, dispositions, resources = _semantic_events(
        root, document=document, tag_paths=tag_paths
    )
    blocks = _extract_blocks(root, document=document, tag_paths=tag_paths)
    text = normalize_text(_raw_visible_text(root))
    payload = {
        "document": document,
        "spine_index": spine_index,
        "linear": linear,
        "parser_mode": parser_mode,
        "warnings": warnings,
        "text": text,
        "text_length": len(text),
        "text_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
        "blocks": blocks,
        "events": events,
        "semantic_counts": dict(sorted(semantic_counts.items())),
        "resources": sorted(set(resources)),
        "dispositions": dispositions,
    }
    payload["digest"] = stable_sha256(
        {
            key: payload[key]
            for key in (
                "document",
                "spine_index",
                "blocks",
                "events",
                "semantic_counts",
                "resources",
            )
        }
    )
    return payload


def _package_document_path(package: Any, normalized_path: str) -> str:
    prefix = f"{package.opf_dir}/" if package.opf_dir else ""
    return (
        normalized_path[len(prefix) :]
        if prefix and normalized_path.startswith(prefix)
        else normalized_path
    )


def build_source_ledger(epub_path: Path) -> dict[str, Any]:
    from app.services.content_providers.epub.package_reader import read_epub_package

    started = time.perf_counter()
    package = read_epub_package(epub_path)
    documents: list[dict[str, Any]] = []
    seen: set[str] = set()
    with ZipFile(epub_path) as zf:
        for spine_index, item in enumerate(package.spine):
            if not item.linear or item.normalized_path in seen:
                continue
            seen.add(item.normalized_path)
            if not str(item.media_type or "").lower().startswith(
                ("application/xhtml", "text/html")
            ) and not item.normalized_path.lower().endswith(
                (".xhtml", ".html", ".htm")
            ):
                continue
            document = _package_document_path(package, item.normalized_path)
            documents.append(
                _document_ledger(
                    zf.read(item.normalized_path),
                    document=document,
                    spine_index=spine_index,
                    linear=True,
                )
            )
    ledger = _finalize_ledger(
        kind="source",
        documents=documents,
        metadata={
            "opf_path": package.opf_path,
            "opf_dir": package.opf_dir,
            "title": package.title,
            "linear_spine_count": sum(1 for item in package.spine if item.linear),
        },
    )
    ledger["elapsed_seconds"] = time.perf_counter() - started
    return ledger


def _json_tree_to_markup(node: dict[str, Any]) -> str:
    # Calibre serializes comments ("c") and processing instructions/other
    # metadata ("o") as non-element nodes. Their payload is not rendered body
    # text; preserve only the visible tail that follows the special node.
    if not node.get("n") and node.get("s") in {"c", "o"}:
        return html.escape(str(node.get("l") or ""), quote=False)
    name = re.sub(r"[^A-Za-z0-9:_-]", "", str(node.get("n") or "span")) or "span"
    attrs: list[str] = []
    seen: set[str] = set()
    for raw in node.get("a") or []:
        if not isinstance(raw, list) or len(raw) < 2:
            continue
        key = re.sub(r"[^A-Za-z0-9:_-]", "", str(raw[0]))
        if not key or key in seen:
            continue
        seen.add(key)
        attrs.append(f' {key}="{html.escape(str(raw[1]), quote=True)}"')
    content = html.escape(str(node.get("x") or ""), quote=False)
    content += "".join(
        _json_tree_to_markup(child)
        for child in node.get("c") or []
        if isinstance(child, dict)
    )
    tail = html.escape(str(node.get("l") or ""), quote=False)
    if name.lower() in {"br", "hr", "img", "image", "link", "meta"}:
        return f"<{name}{''.join(attrs)}/>" + tail
    return f"<{name}{''.join(attrs)}>{content}</{name}>" + tail


def _match_source_document(name: str, source_documents: set[str]) -> str | None:
    """Map one prepared-DOM path to one unambiguous package-relative source path."""

    from urllib.parse import unquote

    normalized = posixpath.normpath(unquote(name).replace("\\", "/")).lstrip("./")
    candidates = sorted(
        source
        for source in source_documents
        if normalized == source or normalized.endswith(f"/{source}")
    )
    return candidates[0] if len(candidates) == 1 else None


def build_calibre_ledger(
    prepared_root: Path,
    *,
    calibre_version: str,
    source_documents: set[str] | None = None,
) -> dict[str, Any]:
    started = time.perf_counter()
    manifest_path = prepared_root / "calibre-book-manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    documents: list[dict[str, Any]] = []
    generated_documents: list[dict[str, Any]] = []
    normalized_source_documents = {
        posixpath.normpath(value.replace("\\", "/")).lstrip("./")
        for value in (source_documents or set())
    }
    for spine_index, name in enumerate(manifest.get("spine") or []):
        metadata = (manifest.get("files") or {}).get(name) or {}
        if not metadata.get("is_html"):
            continue
        payload = json.loads((prepared_root / name).read_text(encoding="utf-8"))
        if payload.get("version") != 1 or not isinstance(payload.get("tree"), dict):
            raise ValueError(f"Unsupported Calibre prepared DOM schema in {name}")
        markup = _json_tree_to_markup(payload["tree"]).encode("utf-8")
        matched_source_document = (
            _match_source_document(str(name), normalized_source_documents)
            if normalized_source_documents
            else None
        )
        document = _document_ledger(
            markup,
            document=matched_source_document or str(name).replace("\\", "/"),
            spine_index=spine_index,
            linear=True,
            prepared_dom=True,
        )
        document["calibre_manifest"] = {
            "length": metadata.get("length"),
            "has_maths": metadata.get("has_maths"),
            "anchor_count": len(metadata.get("anchor_map") or []),
        }
        if normalized_source_documents and matched_source_document is None:
            generated_documents.append(
                {
                    "document": document["document"],
                    "spine_index": spine_index,
                    "text_length": document["text_length"],
                    "block_count": len(document["blocks"]),
                    "semantic_counts": document["semantic_counts"],
                    "reason": "calibre_generated_document",
                }
            )
            continue
        documents.append(document)
    ledger = _finalize_ledger(
        kind="calibre",
        documents=documents,
        metadata={
            "calibre_version": calibre_version,
            "render_manifest_version": manifest.get("version"),
            "book_format": manifest.get("book_format"),
            "book_hash": manifest.get("book_hash"),
            "has_maths": manifest.get("has_maths"),
            "spine_count": len(manifest.get("spine") or []),
            "source_corresponding_spine_count": len(documents),
            "generated_document_count": len(generated_documents),
            "generated_documents": generated_documents,
        },
    )
    ledger["elapsed_seconds"] = time.perf_counter() - started
    return ledger


def _content_block_payload(block: Any, *, document: str, order: int) -> dict[str, Any]:
    if hasattr(block, "model_dump"):
        raw = block.model_dump(mode="json")
    else:
        raw = dict(block)
    block_type = raw.get("type")
    if hasattr(block_type, "value"):
        block_type = block_type.value
    text = normalize_text(raw.get("text") or "")
    semantics = Counter()
    for span in raw.get("inline_spans") or []:
        if isinstance(span, dict) and span.get("kind"):
            semantics[str(span["kind"])] += 1
    hard_break_offsets = [
        int(span.get("start") or 0)
        for span in raw.get("inline_spans") or []
        if isinstance(span, dict) and span.get("kind") == "hard_break"
    ]
    payload = {
        "document": document,
        "order": order,
        "tag": str(block_type or "unknown"),
        "text": text,
        "text_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
        "text_length": len(text),
        "source_path": raw.get("source_fragment"),
        "semantics": dict(sorted(semantics.items())),
        "hard_break_offsets": hard_break_offsets,
        "sentences": [normalize_text(value) for value in raw.get("sentences") or []],
    }
    if raw.get("level") is not None:
        payload["heading_level"] = raw.get("level")
    if raw.get("image_path"):
        payload["resource"] = str(raw["image_path"])
    return payload


def _rich_block_payload(block: Any, *, order: int) -> dict[str, Any]:
    text = str(block.text or "")
    semantics = Counter(span.kind for span in block.inline_spans)
    own_semantic = _SEMANTIC_TAGS.get(str(block.kind or "").lower())
    if own_semantic:
        semantics[own_semantic] += 1
    payload: dict[str, Any] = {
        "document": block.source_range.document,
        "order": order,
        "tag": block.kind,
        "text": text,
        "text_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
        "text_length": len(text),
        "source_path": block.source_path,
        "source_range": {
            "document": block.source_range.document,
            "start": block.source_range.start,
            "end": block.source_range.end,
        },
        "semantics": dict(sorted(semantics.items())),
        "hard_break_offsets": [
            span.start for span in block.inline_spans if span.kind == "hard_break"
        ],
        "inline_spans": [
            {
                "kind": span.kind,
                "start": span.start,
                "end": span.end,
                "attributes": dict(span.attributes),
            }
            for span in block.inline_spans
        ],
        "sentence_spans": [
            {"start": span.start, "end": span.end} for span in block.sentence_spans
        ],
        "sentences": list(block.sentences),
        "semantic_role": block.semantic_role,
        "white_space": block.white_space,
    }
    if block.heading_level is not None:
        payload["heading_level"] = block.heading_level
    if block.resource:
        payload["resource"] = block.resource
    return payload


def _sentences_reconstruct_block(block: Any) -> bool:
    if not block.sentence_spans:
        return not block.sentences
    cursor = 0
    for span in block.sentence_spans:
        if block.text[cursor : span.start].strip():
            return False
        if not block.text[span.start : span.end]:
            return False
        cursor = span.end
    return not block.text[cursor:].strip()


_ARTICLE_COMPATIBILITY_EXCLUDED_FIELDS = {
    "artifact_key",
    "artifact_schema_version",
    "build_fingerprint",
    "document_schema_version",
    "epub_parse_report",
    "index_schema_version",
    "parse_report",
    "parser_schema_version",
}
_INDEX_DETAIL_COMPATIBILITY_EXCLUDED_FIELDS = {
    "artifact_key",
    "artifact_schema_version",
    "document_schema_version",
    "epub_parse_report",
    "filename",
    "index_schema_version",
    "parser_schema_version",
}


def _json_compatible(value: Any) -> Any:
    if hasattr(value, "model_dump"):
        return value.model_dump(mode="json")
    if isinstance(value, Mapping):
        return {str(key): _json_compatible(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_compatible(item) for item in value]
    enum_value = getattr(value, "value", None)
    if enum_value is not None and not isinstance(value, (str, bytes)):
        return enum_value
    return value


def _identity_neutral_article(article: Mapping[str, Any]) -> dict[str, Any]:
    return {
        str(key): _json_compatible(value)
        for key, value in article.items()
        if key not in _ARTICLE_COMPATIBILITY_EXCLUDED_FIELDS
    }


def _identity_neutral_index_entry(entry: Mapping[str, Any]) -> dict[str, Any]:
    payload = {
        str(key): _json_compatible(value)
        for key, value in entry.items()
        if key != "detail_json"
    }
    detail = entry.get("detail_json")
    payload["detail_json"] = {
        str(key): _json_compatible(value)
        for key, value in (detail.items() if isinstance(detail, Mapping) else ())
        if key not in _INDEX_DETAIL_COMPATIBILITY_EXCLUDED_FIELDS
    }
    return payload


def _epub_category_labels(
    artifact: Any, articles: tuple[Mapping[str, Any], ...]
) -> list[str]:
    labels: set[str] = set()
    document_count = len(artifact.documents)
    labels.add(
        "documents:over_100"
        if document_count > 100
        else "documents:multi"
        if document_count > 1
        else "documents:single"
    )
    for document in artifact.documents:
        labels.add(f"parser:{document.parser_mode}")
        labels.update(
            f"semantic:{semantic}"
            for semantic, count in document.semantic_counts.items()
            if int(count) > 0
        )
    for article in articles:
        labels.add(f"profile:{article.get('content_profile') or 'unknown'}")
        if article.get("split_strategy"):
            labels.add(f"split:{article['split_strategy']}")
        if article.get("fallback_strategy"):
            labels.add(f"fallback:{article['fallback_strategy']}")
        if article.get("start_fragment") or article.get("end_fragment"):
            labels.add("boundary:fragment")
    return sorted(labels)


def _noquitlingo_compatibility_snapshot(
    artifact: Any,
    articles: tuple[Mapping[str, Any], ...],
    candidate: Any,
) -> dict[str, Any]:
    article_payloads = [_identity_neutral_article(article) for article in articles]
    block_payloads = [
        {
            "article_index": article_index,
            "block_index": block_index,
            "block": _json_compatible(block),
        }
        for article_index, article in enumerate(articles)
        for block_index, block in enumerate(article.get("blocks") or ())
    ]
    index_payloads = [
        _identity_neutral_index_entry(entry) for entry in candidate.entries
    ]
    indexed_unit_texts = [
        {
            "source_id": entry.get("source_id"),
            "sentences": [
                str(sentence)
                for sentence in entry.get("_migration_sentence_texts") or []
            ],
        }
        for entry in candidate.entries
    ]
    indexed_unit_text_hashes = [
        {
            "source_id": payload["source_id"],
            "sha256": stable_sha256(payload["sentences"]),
            "sentence_count": len(payload["sentences"]),
        }
        for payload in indexed_unit_texts
    ]
    indexed_images: list[dict[str, Any]] = []
    for entry in candidate.entries:
        detail = entry.get("detail_json")
        try:
            article_index = int(
                detail.get("article_index") if isinstance(detail, Mapping) else -1
            )
        except (TypeError, ValueError):
            continue
        if article_index < 0 or article_index >= len(articles):
            continue
        for block_index, block in enumerate(
            articles[article_index].get("blocks") or ()
        ):
            block_payload = _json_compatible(block)
            if str(block_payload.get("type") or "") != "image":
                continue
            indexed_images.append(
                {
                    "source_id": entry.get("source_id"),
                    "block_index": block_index,
                    "image_path": block_payload.get("image_path"),
                    "alt": block_payload.get("alt"),
                    "caption": block_payload.get("caption"),
                    "source_fragment": block_payload.get("source_fragment"),
                }
            )
    legacy_payload = {
        "documents": [
            {
                "document": document.document_path,
                "previous_unit_model_version": document.previous_unit_model_version,
                "previous_sentence_count": document.previous_sentence_count,
                "previous_sentence_anchor_pairs": list(
                    document.previous_sentence_anchor_pairs
                ),
            }
            for document in artifact.documents
        ],
        "articles": [
            {
                "article_index": index,
                "sentence_anchor_digest": article.get("sentence_anchor_digest"),
                "previous_unit_model_version": article.get(
                    "previous_unit_model_version"
                ),
                "previous_sentence_anchor_map": article.get(
                    "previous_sentence_anchor_map"
                ),
                "previous_sentence_anchor_pairs": article.get(
                    "previous_sentence_anchor_pairs"
                ),
                "document_spans": article.get("document_spans"),
            }
            for index, article in enumerate(articles)
        ],
    }
    category_labels = _epub_category_labels(artifact, articles)
    return {
        "schema_version": 1,
        "content_block_projection_sha256": stable_sha256(block_payloads),
        "article_projection_sha256": stable_sha256(article_payloads),
        "production_index_projection_sha256": stable_sha256(index_payloads),
        "indexed_text_sha256": stable_sha256(indexed_unit_texts),
        "indexed_unit_text_hashes": indexed_unit_text_hashes,
        "indexed_image_sequence_sha256": stable_sha256(indexed_images),
        "legacy_migration_sha256": stable_sha256(legacy_payload),
        "category_labels": category_labels,
        "category_labels_sha256": stable_sha256(category_labels),
        "counts": {
            "article_count": len(articles),
            "content_block_count": len(block_payloads),
            "index_entry_count": len(candidate.entries),
            "indexed_sentence_count": sum(
                len(payload["sentences"]) for payload in indexed_unit_texts
            ),
            "indexed_image_count": len(indexed_images),
        },
    }


def build_noquitlingo_ledger(epub_path: Path) -> dict[str, Any]:
    from app.services.content.reading.epub_index_builder import (
        build_epub_index_candidate,
    )
    from app.services.content_providers.epub.artifact import (
        build_parsed_epub_artifact,
        project_artifact_articles,
    )
    from app.services.content_providers.epub.artifact_codec import _json_value
    from app.services.content_providers.epub.document_parser import (
        compare_image_projection,
    )
    from app.services.content_providers.epub.package_reader import read_epub_package
    from app.services.content_providers.epub_provider import EpubProvider
    from app.services.core.source_id import parse_source_id

    started = time.perf_counter()
    package = read_epub_package(epub_path)
    artifact = build_parsed_epub_artifact(package)
    # The offline ledger deliberately materializes a full comparison payload;
    # worker-private lazy values must not leak into JSON or scalar operations.
    articles = tuple(_json_value(article) for article in artifact.articles)

    class ArtifactBackedProjectionProvider(EpubProvider):
        """Expose one immutable artifact through the canonical candidate facade."""

        def __init__(self) -> None:
            pass

        def get_articles(self, filename_or_id: str) -> list[dict[str, Any]]:
            del filename_or_id
            return list(project_artifact_articles(artifact))

        def get_parse_report(self, filename_or_id: str) -> dict[str, Any]:
            del filename_or_id
            return dict(artifact.parse_report)

        def get_book_id(self, filename_or_id: str) -> str:
            del filename_or_id
            return artifact.source_item_id

    candidate = build_epub_index_candidate(
        ArtifactBackedProjectionProvider(), epub_path.name
    )

    retained_supported_image_events: list[dict[str, str]] = []
    projected_image_blocks: list[dict[str, str]] = []
    unprojected_supported_image_events: list[dict[str, str]] = []
    unexpected_projected_image_blocks: list[dict[str, str]] = []
    for document in artifact.documents:
        retained_supported_image_events.extend(
            {
                "document": document.document_path,
                "path": event.source_path,
                "resource": str(event.resource),
            }
            for event in document.events
            if event.semantic == "image" and event.resource
        )
        projected_image_blocks.extend(
            {
                "document": document.document_path,
                "path": block.source_path,
                "resource": str(block.resource),
            }
            for block in document.blocks
            if block.kind == "image" and block.resource
        )
        image_comparison = compare_image_projection(document)
        unprojected_supported_image_events.extend(
            {
                "document": document.document_path,
                "path": path,
                "resource": resource,
            }
            for path, resource in image_comparison.unprojected_events
        )
        unexpected_projected_image_blocks.extend(
            {
                "document": document.document_path,
                "path": path,
                "resource": resource,
            }
            for path, resource in image_comparison.unexpected_blocks
        )

    profile_counts = Counter(
        str(article.get("content_profile") or "unknown") for article in articles
    )
    image_only_non_image_profile_articles = []
    for unit_index, article in enumerate(articles):
        raw_images = article.get("raw_images") or []
        sentence_count = int(article.get("block_sentence_count") or 0)
        content_profile = str(article.get("content_profile") or "unknown")
        if (
            raw_images
            and sentence_count == 0
            and content_profile not in {"image_pages", "fixed_layout"}
        ):
            image_only_non_image_profile_articles.append(
                {
                    "unit_index": unit_index,
                    "title": str(article.get("title") or ""),
                    "content_profile": content_profile,
                    "image_count": len(raw_images),
                    "documents": [
                        str(span.get("document_path"))
                        for span in article.get("document_spans") or []
                        if isinstance(span, dict) and span.get("document_path")
                    ],
                }
            )
    entry_source_item_ids = sorted(
        {
            parsed.item_id
            for entry in candidate.entries
            if (parsed := parse_source_id(str(entry.get("source_id") or "")))
            is not None
            and parsed.source_type == "epub"
        }
    )
    parse_metrics = candidate.parse_report.get("metrics")
    production_projection = {
        "retained_supported_image_events": retained_supported_image_events,
        "projected_image_blocks": projected_image_blocks,
        "unprojected_supported_image_events": unprojected_supported_image_events,
        "unexpected_projected_image_blocks": unexpected_projected_image_blocks,
        "article_count": candidate.article_count,
        "content_profile_counts": dict(sorted(profile_counts.items())),
        "raw_image_count": sum(
            len(article.get("raw_images") or []) for article in articles
        ),
        "parse_quality_status": candidate.parse_quality_status,
        "useful_unit_count": (
            parse_metrics.get("useful_unit_count")
            if isinstance(parse_metrics, dict)
            else None
        ),
        "index_entry_count": len(candidate.entries),
        "index_source_item_id": candidate.source_item_id,
        "index_entry_source_item_ids": entry_source_item_ids,
        "index_source_item_identity_mismatches": [
            source_item_id
            for source_item_id in entry_source_item_ids
            if source_item_id != candidate.source_item_id
        ],
        "image_only_non_image_profile_articles": (
            image_only_non_image_profile_articles
        ),
    }
    selected_documents: list[str] = []
    sentence_reconstruction_failures: list[dict[str, Any]] = []
    unit_spans: list[dict[str, Any]] = []
    for unit_index, article in enumerate(articles):
        spans = article.get("document_spans") or []
        unit_documents = [
            str(span.get("document_path") or "")
            for span in spans
            if isinstance(span, dict) and span.get("document_path")
        ]
        if not unit_documents and article.get("document_path"):
            unit_documents = [str(article["document_path"])]
        selected_documents.extend(unit_documents)
        unit_spans.append(
            {
                "unit_index": unit_index,
                "title": article.get("title"),
                "documents": unit_documents,
                "start_fragment": article.get("start_fragment"),
                "end_fragment": article.get("end_fragment"),
                "sentence_count": int(article.get("block_sentence_count") or 0),
                "artifact_key": article.get("artifact_key"),
            }
        )

    documents: list[dict[str, Any]] = []
    global_block_order = 0
    for document in artifact.documents:
        document_blocks: list[dict[str, Any]] = []
        for block in document.blocks:
            payload = _rich_block_payload(block, order=global_block_order)
            if not _sentences_reconstruct_block(block):
                sentence_reconstruction_failures.append(
                    {
                        "block_order": global_block_order,
                        "document": document.document_path,
                        "text_sha256": payload["text_sha256"],
                    }
                )
            document_blocks.append(payload)
            global_block_order += 1
        events = [
            {
                "order": event.order,
                "kind": event.kind,
                "path": event.source_path,
                "semantic": event.semantic,
                "text_start": event.text_start,
                "text_end": event.text_end,
                "resource": event.resource,
            }
            for event in document.events
        ]
        dispositions = [
            {
                "document": document.document_path,
                "path": disposition.source_path,
                "tag": disposition.tag,
                "disposition": disposition.disposition,
                "reason": disposition.reason,
                "text_length": disposition.text_length,
            }
            for disposition in document.dispositions
        ]
        document_text = str(document.text)
        document_payload: dict[str, Any] = {
            "document": document.document_path,
            "spine_index": document.spine_index,
            "linear": document.linear,
            "status": document.status,
            "parser_mode": document.parser_mode,
            "warnings": list(document.warnings),
            "error": document.error,
            "text": document_text,
            "text_length": len(document_text),
            "text_sha256": hashlib.sha256(document_text.encode("utf-8")).hexdigest(),
            "blocks": document_blocks,
            "events": events,
            "semantic_counts": dict(document.semantic_counts),
            "resources": list(document.resources),
            "dispositions": dispositions,
            "css_property_dispositions": [
                {
                    "category": item.category,
                    "property_name": item.property_name,
                    "declaration_count": item.declaration_count,
                    "matched_element_count": item.matched_element_count,
                }
                for item in document.css_property_dispositions
            ],
        }
        document_payload["digest"] = stable_sha256(
            {
                key: document_payload[key]
                for key in (
                    "document",
                    "spine_index",
                    "status",
                    "blocks",
                    "events",
                    "semantic_counts",
                    "resources",
                )
            }
        )
        documents.append(document_payload)

    linear_documents = [
        _package_document_path(package, item.normalized_path)
        for item in package.spine
        if item.linear
        and (
            str(item.media_type or "")
            .lower()
            .startswith(("application/xhtml", "text/html"))
            or item.normalized_path.lower().endswith((".xhtml", ".html", ".htm"))
        )
    ]
    selected_set = {path.replace("\\", "/") for path in selected_documents}
    parse_report = dict(artifact.parse_report)
    document_dispositions = list(parse_report.get("document_dispositions") or [])
    ledger = _finalize_ledger(
        kind="noquitlingo",
        documents=documents,
        metadata={
            "artifact_key": artifact.artifact_key,
            "parser_schema_version": artifact.parser_schema_version,
            "unit_model_version": artifact.unit_model_version,
            "index_schema_version": artifact.index_schema_version,
            "parse_report": parse_report,
            "unit_count": len(articles),
            "unit_spans": unit_spans,
            "linear_documents": linear_documents,
            "selected_documents": sorted(selected_set),
            "document_dispositions": document_dispositions,
            "sentence_reconstruction_failures": sentence_reconstruction_failures,
            "production_projection": production_projection,
            "compatibility": _noquitlingo_compatibility_snapshot(
                artifact, articles, candidate
            ),
        },
    )
    ledger["elapsed_seconds"] = time.perf_counter() - started
    return ledger


def _finalize_ledger(
    *, kind: str, documents: list[dict[str, Any]], metadata: dict[str, Any]
) -> dict[str, Any]:
    blocks: list[dict[str, Any]] = []
    semantics: Counter[str] = Counter()
    resources: list[str] = []
    for document in documents:
        for block in document["blocks"]:
            copied = dict(block)
            copied["order"] = len(blocks)
            blocks.append(copied)
        semantics.update(document["semantic_counts"])
        resources.extend(document["resources"])
    ledger = {
        "schema_version": LEDGER_SCHEMA_VERSION,
        "normalization_schema_version": NORMALIZATION_SCHEMA_VERSION,
        "kind": kind,
        "metadata": metadata,
        "documents": documents,
        "blocks": blocks,
        "semantic_counts": dict(sorted(semantics.items())),
        "resources": sorted(set(resources)),
        "text": normalize_text(
            " ".join(document["text"] for document in documents if document["text"])
        ),
    }
    ledger["summary"] = _ledger_summary(ledger)
    ledger["digest"] = _ledger_digest(ledger)
    return ledger


def _ledger_summary(ledger: dict[str, Any]) -> dict[str, Any]:
    dispositions = [
        disposition
        for document in ledger.get("documents") or []
        for disposition in document.get("dispositions") or []
    ]
    return {
        "document_count": len(ledger.get("documents") or []),
        "block_count": len(ledger.get("blocks") or []),
        "text_length": len(str(ledger.get("text") or "")),
        "text_sha256": hashlib.sha256(
            str(ledger.get("text") or "").encode("utf-8")
        ).hexdigest(),
        "semantic_counts": dict(ledger.get("semantic_counts") or {}),
        "resource_count": len(ledger.get("resources") or []),
        "retained_disposition_count": sum(
            item.get("disposition") == "retained" for item in dispositions
        ),
        "excluded_disposition_count": sum(
            item.get("disposition") == "excluded" for item in dispositions
        ),
        "exclusion_reason_counts": dict(
            sorted(
                Counter(
                    str(item.get("reason"))
                    for item in dispositions
                    if item.get("reason")
                ).items()
            )
        ),
    }


def _ledger_digest(ledger: dict[str, Any]) -> str:
    return stable_sha256(
        {
            "schema_version": ledger.get("schema_version"),
            "normalization_schema_version": ledger.get("normalization_schema_version"),
            "kind": ledger.get("kind"),
            "metadata": ledger.get("metadata"),
            "documents": ledger.get("documents"),
            "blocks": ledger.get("blocks"),
            "semantic_counts": ledger.get("semantic_counts"),
            "resources": ledger.get("resources"),
            "text": ledger.get("text"),
        }
    )


def _block_matches(
    reference: list[dict[str, Any]], candidate: list[dict[str, Any]]
) -> dict[str, Any]:
    positions: dict[str, list[int]] = defaultdict(list)
    for index, block in enumerate(reference):
        text = str(block.get("text") or "")
        if text:
            positions[text].append(index)
    used: set[int] = set()
    earliest_scan: dict[str, int] = defaultdict(int)
    cursor = 0
    matches: list[dict[str, int]] = []
    reordered: list[dict[str, Any]] = []
    added: list[dict[str, Any]] = []
    duplicated: list[dict[str, Any]] = []
    for candidate_index, block in enumerate(candidate):
        text = str(block.get("text") or "")
        if not text:
            continue
        choices = positions.get(text, [])
        forward_index = bisect_left(choices, cursor)
        while forward_index < len(choices) and choices[forward_index] in used:
            forward_index += 1
        if forward_index < len(choices):
            reference_index = choices[forward_index]
            used.add(reference_index)
            cursor = reference_index + 1
            matches.append({"reference": reference_index, "candidate": candidate_index})
        elif choices:
            scan = earliest_scan[text]
            while scan < len(choices) and choices[scan] in used:
                scan += 1
            earliest_scan[text] = scan
            if scan < len(choices):
                reference_index = choices[scan]
                used.add(reference_index)
                earliest_scan[text] = scan + 1
                matches.append(
                    {"reference": reference_index, "candidate": candidate_index}
                )
                reordered.append(
                    {
                        "reference_order": reference_index,
                        "candidate_order": candidate_index,
                        "text_sha256": block.get("text_sha256"),
                    }
                )
            else:
                duplicated.append(
                    {
                        "candidate_order": candidate_index,
                        "text_sha256": block.get("text_sha256"),
                        "text_length": len(text),
                    }
                )
        else:
            added.append(
                {
                    "candidate_order": candidate_index,
                    "text_sha256": block.get("text_sha256"),
                    "text_length": len(text),
                    "example": text[:160],
                }
            )
    missing = [
        {
            "reference_order": index,
            "document": block.get("document"),
            "tag": block.get("tag"),
            "text_sha256": block.get("text_sha256"),
            "text_length": int(block.get("text_length") or 0),
            "example": str(block.get("text") or "")[:160],
        }
        for index, block in enumerate(reference)
        if block.get("text") and index not in used
    ]
    return {
        "match_count": len(matches),
        "matches": matches,
        "missing": missing,
        "added": added,
        "duplicated": duplicated,
        "reordered": reordered,
        "missing_text_length": sum(item["text_length"] for item in missing),
        "added_text_length": sum(item["text_length"] for item in added),
    }


def _ordered_greedy_match(source: list[str], target: list[str]) -> int:
    positions: dict[str, list[int]] = defaultdict(list)
    for index, token in enumerate(target):
        positions[token].append(index)
    cursor = -1
    matching = 0
    for token in source:
        choices = positions.get(token)
        if not choices:
            continue
        choice_index = bisect_right(choices, cursor)
        if choice_index >= len(choices):
            continue
        cursor = choices[choice_index]
        matching += 1
    return matching


def _token_similarity(reference: str, candidate: str) -> dict[str, Any]:
    """Measure ordered token coverage in O(n log n), without fuzzy acceptance.

    Greedy subsequence matching is evaluated in both directions. Taking the
    stronger alignment prevents one source-only cover label at the beginning
    from consuming a much later repeated token and collapsing an otherwise
    exact book-length comparison. True large reorders remain visible in both
    directions and in the block-order gate.
    """
    reference_tokens = _TOKEN_RE.findall(reference)
    candidate_tokens = _TOKEN_RE.findall(candidate)
    matching = max(
        _ordered_greedy_match(candidate_tokens, reference_tokens),
        _ordered_greedy_match(reference_tokens, candidate_tokens),
    )
    matching = min(matching, len(reference_tokens), len(candidate_tokens))
    return {
        "reference_token_count": len(reference_tokens),
        "candidate_token_count": len(candidate_tokens),
        "matching_token_count": matching,
        "reference_coverage": matching / max(len(reference_tokens), 1),
        "candidate_coverage": matching / max(len(candidate_tokens), 1),
        "sequence_ratio": (2 * matching)
        / max(len(reference_tokens) + len(candidate_tokens), 1),
    }


def _block_text_similarity(
    reference: dict[str, Any],
    candidate: dict[str, Any],
    matches: dict[str, Any],
) -> dict[str, Any]:
    reference_blocks = reference.get("blocks") or []
    candidate_blocks = candidate.get("blocks") or []
    reference_count = sum(
        len(_TOKEN_RE.findall(str(block.get("text") or "")))
        for block in reference_blocks
    )
    candidate_count = sum(
        len(_TOKEN_RE.findall(str(block.get("text") or "")))
        for block in candidate_blocks
    )
    matching = sum(
        len(
            _TOKEN_RE.findall(
                str(reference_blocks[int(item["reference"])].get("text") or "")
            )
        )
        for item in matches.get("matches") or []
    )
    matching = min(matching, reference_count, candidate_count)
    return {
        "reference_token_count": reference_count,
        "candidate_token_count": candidate_count,
        "matching_token_count": matching,
        "reference_coverage": matching / max(reference_count, 1),
        "candidate_coverage": matching / max(candidate_count, 1),
        "sequence_ratio": (2 * matching) / max(reference_count + candidate_count, 1),
    }


def _source_range_anomalies(
    noquitlingo: dict[str, Any],
) -> dict[str, list[dict[str, Any]]]:
    overlaps: list[dict[str, Any]] = []
    reordered: list[dict[str, Any]] = []
    prior_by_document: dict[str, tuple[int, int]] = {}
    for block_index, block in enumerate(noquitlingo.get("blocks") or []):
        source_range = block.get("source_range")
        if not isinstance(source_range, dict):
            continue
        document = str(source_range.get("document") or block.get("document") or "")
        try:
            start = int(source_range["start"])
            end = int(source_range["end"])
        except (KeyError, TypeError, ValueError):
            continue
        if end < start:
            overlaps.append(
                {
                    "block_order": block_index,
                    "document": document,
                    "start": start,
                    "end": end,
                }
            )
            continue
        prior = prior_by_document.get(document)
        if prior is not None:
            prior_start, prior_end = prior
            if start < prior_start:
                reordered.append(
                    {
                        "block_order": block_index,
                        "document": document,
                        "start": start,
                        "prior_start": prior_start,
                    }
                )
            if start < prior_end:
                overlaps.append(
                    {
                        "block_order": block_index,
                        "document": document,
                        "start": start,
                        "end": end,
                        "prior_end": prior_end,
                    }
                )
        prior_by_document[document] = (start, max(end, prior[1] if prior else end))
    return {"overlaps": overlaps, "reordered": reordered}


def _logical_unit_span_anomalies(noquitlingo: dict[str, Any]) -> list[dict[str, Any]]:
    metadata = noquitlingo.get("metadata") or {}
    document_order = {
        str(document): index
        for index, document in enumerate(metadata.get("linear_documents") or [])
    }
    prior = -1
    failures: list[dict[str, Any]] = []
    for unit in metadata.get("unit_spans") or []:
        indexes = [
            document_order[str(document)]
            for document in unit.get("documents") or []
            if str(document) in document_order
        ]
        if not indexes:
            continue
        current = min(indexes)
        if current < prior:
            failures.append(
                {
                    "unit_index": unit.get("unit_index"),
                    "document_index": current,
                    "prior_document_index": prior,
                }
            )
        prior = max(prior, max(indexes))
    return failures


def _boundary_should_be_protected(
    before: str, after: str, *, at_block_start: bool = False
) -> bool:
    terminal = before.rstrip("\"'’”)]}»")
    if at_block_start and re.fullmatch(r"\s*\d+\.", terminal):
        return bool(after.strip())
    match = re.search(
        r"(?:^|[\s(\[{\"'“‘])([A-Za-z](?:[A-Za-z.]*)?)\.$",
        terminal,
    )
    if not match:
        return False
    raw_abbreviation = match.group(1)
    abbreviation = raw_abbreviation.lower()
    next_match = re.match(r"[\"'’“‘[(\s]*([\w’'-]+)", after)
    next_word = next_match.group(1) if next_match else ""
    if not next_word:
        return False

    if raw_abbreviation == "No" and next_word.isdigit():
        return True
    if abbreviation in {"inc", "corp", "ltd", "co"}:
        return next_word[0].islower()
    sentence_starters = {
        "a",
        "afterward",
        "afterwards",
        "an",
        "he",
        "i",
        "it",
        "later",
        "meanwhile",
        "next",
        "she",
        "suddenly",
        "that",
        "the",
        "there",
        "they",
        "this",
        "tomorrow",
        "we",
        "yesterday",
    }
    if abbreviation in {
        "capt",
        "col",
        "dr",
        "gen",
        "jr",
        "lt",
        "mr",
        "mrs",
        "ms",
        "mx",
        "prof",
        "rev",
        "sgt",
        "sr",
        "st",
    }:
        return next_word.lower() not in sentence_starters
    if len(abbreviation) == 1 or re.fullmatch(r"(?:[a-z]\.)+[a-z]?", abbreviation):
        return next_word[0].isupper()
    if abbreviation in {"e.g", "i.e", "vs"}:
        return next_word[0].islower()
    return False


def _protected_boundary_failures(
    calibre: dict[str, Any],
    noquitlingo: dict[str, Any],
    calibre_matches: dict[str, Any],
) -> list[dict[str, Any]]:
    match_by_candidate = {
        item["candidate"]: item["reference"] for item in calibre_matches["matches"]
    }
    failures: list[dict[str, Any]] = []
    for candidate_index, block in enumerate(noquitlingo.get("blocks") or []):
        if candidate_index not in match_by_candidate:
            continue
        sentences = block.get("sentences") or []
        for sentence_index in range(len(sentences) - 1):
            before = str(sentences[sentence_index]).strip()
            after = str(sentences[sentence_index + 1]).strip()
            if _boundary_should_be_protected(
                before, after, at_block_start=sentence_index == 0
            ):
                failures.append(
                    {
                        "candidate_block_order": candidate_index,
                        "calibre_block_order": match_by_candidate[candidate_index],
                        "sentence_index": sentence_index,
                        "before": before[-80:],
                        "after": after[:80],
                    }
                )
    return failures


_CSS_SEMANTIC_KINDS = frozenset(
    {
        "emphasis",
        "strong",
        "underline",
        "strikethrough",
        "superscript",
        "subscript",
    }
)


def _semantic_coverage_ranges(
    block: Mapping[str, Any],
    *,
    spans_key: str,
) -> Counter[tuple[str, int, int, str]]:
    """Compare visible character coverage, independent of DOM span segmentation."""

    text = str(block.get("text") or "")
    covered_by_kind = {kind: bytearray(len(text)) for kind in _CSS_SEMANTIC_KINDS}
    for span in block.get(spans_key) or []:
        if not isinstance(span, Mapping):
            continue
        kind = str(span.get("kind") or "")
        if kind == "footnote_reference":
            kind = "superscript"
        if kind not in _CSS_SEMANTIC_KINDS:
            continue
        start = max(0, min(int(span.get("start") or 0), len(text)))
        end = max(start, min(int(span.get("end") or 0), len(text)))
        covered_by_kind[kind][start:end] = b"\x01" * (end - start)

    result: Counter[tuple[str, int, int, str]] = Counter()
    for kind, coverage in covered_by_kind.items():
        visible_indexes = [
            index
            for index, covered in enumerate(coverage)
            if covered and not text[index].isspace()
        ]
        if not visible_indexes:
            continue
        range_start = visible_indexes[0]
        previous = range_start
        for index in visible_indexes[1:]:
            if any(not character.isspace() for character in text[previous + 1 : index]):
                result[
                    (kind, range_start, previous + 1, text[range_start : previous + 1])
                ] += 1
                range_start = index
            previous = index
        result[(kind, range_start, previous + 1, text[range_start : previous + 1])] += 1
    return result


def _candidate_css_ranges(
    block: Mapping[str, Any],
) -> Counter[tuple[str, int, int, str]]:
    return _semantic_coverage_ranges(block, spans_key="inline_spans")


def _oracle_css_ranges(block: Mapping[str, Any]) -> Counter[tuple[str, int, int, str]]:
    return _semantic_coverage_ranges(block, spans_key="ranges")


def _oracle_property_is_classified(property_name: str, known: set[str]) -> bool:
    vendor_prefix = r"^-(?:webkit|moz|ms|o)-"
    candidates = {property_name, re.sub(vendor_prefix, "", property_name)}
    normalized_known = known | {re.sub(vendor_prefix, "", value) for value in known}
    if candidates & normalized_known:
        return True

    aliases: set[str] = set()
    browser_expansion_aliases = {
        "-webkit-border-horizontal-spacing": "border-spacing",
        "-webkit-border-vertical-spacing": "border-spacing",
        "background-position-x": "background-position",
        "background-position-y": "background-position",
        "overflow-x": "overflow",
        "overflow-y": "overflow",
        "overflow-wrap": "word-wrap",
        "text-wrap-mode": "white-space",
        "white-space-collapse": "white-space",
    }
    direct_alias = browser_expansion_aliases.get(property_name)
    if direct_alias:
        aliases.add(direct_alias)
    if re.fullmatch(
        r"border-(?:top|right|bottom|left)-(?:color|style|width)", property_name
    ):
        suffix = property_name.rsplit("-", 1)[-1]
        aliases.update({"border", f"border-{suffix}"})
    if re.fullmatch(
        r"border-(?:top|bottom)-(?:left|right)-radius",
        property_name,
    ):
        aliases.add("border-radius")
    if aliases & normalized_known:
        return True
    legacy_break_aliases = {
        "break-after": "page-break-after",
        "break-before": "page-break-before",
        "break-inside": "page-break-inside",
    }
    if any(
        legacy_break_aliases.get(candidate) in normalized_known
        for candidate in candidates
    ):
        return True
    shorthand_prefixes = (
        "animation",
        "background",
        "border",
        "border-top",
        "border-right",
        "border-bottom",
        "border-left",
        "border-spacing",
        "column-rule",
        "columns",
        "flex",
        "font",
        "font-variant",
        "grid",
        "list-style",
        "margin",
        "outline",
        "padding",
        "text-decoration",
        "transition",
    )
    return any(
        shorthand in normalized_known
        and any(candidate.startswith(f"{shorthand}-") for candidate in candidates)
        for shorthand in shorthand_prefixes
    )


def _compare_css_oracle(
    css_oracle: Mapping[str, Any], noquitlingo: Mapping[str, Any]
) -> dict[str, Any]:
    candidate_documents = {
        str(document.get("document") or ""): document
        for document in noquitlingo.get("documents") or []
        if isinstance(document, Mapping) and document.get("document")
    }
    missing_ranges: list[dict[str, Any]] = []
    unexpected_ranges: list[dict[str, Any]] = []
    hidden_text_leaks: list[dict[str, Any]] = []
    unclassified: list[dict[str, Any]] = []
    calibre_generated_declaration_exemptions: list[dict[str, Any]] = []
    stylesheet_failures: list[dict[str, Any]] = []
    missing_documents: list[str] = []
    hidden_resources: set[str] = set()

    for oracle_document in css_oracle.get("documents") or []:
        if not isinstance(oracle_document, Mapping):
            continue
        document_path = str(oracle_document.get("document") or "")
        candidate_document = candidate_documents.get(document_path)
        if candidate_document is None:
            missing_documents.append(document_path)
            continue
        oracle_blocks = list(oracle_document.get("blocks") or [])
        candidate_blocks = list(candidate_document.get("blocks") or [])
        block_matches = _block_matches(oracle_blocks, candidate_blocks)
        matched_oracle = {
            int(item["reference"]) for item in block_matches.get("matches") or []
        }
        matched_candidate = {
            int(item["candidate"]) for item in block_matches.get("matches") or []
        }
        for match in block_matches.get("matches") or []:
            oracle_index = int(match["reference"])
            candidate_index = int(match["candidate"])
            reference_ranges = _oracle_css_ranges(oracle_blocks[oracle_index])
            candidate_ranges = _candidate_css_ranges(candidate_blocks[candidate_index])
            for key, count in (reference_ranges - candidate_ranges).items():
                missing_ranges.extend(
                    {
                        "document": document_path,
                        "oracle_block_order": oracle_index,
                        "candidate_block_order": candidate_index,
                        "kind": key[0],
                        "start": key[1],
                        "end": key[2],
                        "text": key[3][:160],
                    }
                    for _ in range(count)
                )
            for key, count in (candidate_ranges - reference_ranges).items():
                unexpected_ranges.extend(
                    {
                        "document": document_path,
                        "oracle_block_order": oracle_index,
                        "candidate_block_order": candidate_index,
                        "kind": key[0],
                        "start": key[1],
                        "end": key[2],
                        "text": key[3][:160],
                    }
                    for _ in range(count)
                )
        for oracle_index, block in enumerate(oracle_blocks):
            if oracle_index in matched_oracle:
                continue
            for key, count in _oracle_css_ranges(block).items():
                missing_ranges.extend(
                    {
                        "document": document_path,
                        "oracle_block_order": oracle_index,
                        "candidate_block_order": None,
                        "kind": key[0],
                        "start": key[1],
                        "end": key[2],
                        "text": key[3][:160],
                    }
                    for _ in range(count)
                )
        for candidate_index, block in enumerate(candidate_blocks):
            if candidate_index in matched_candidate:
                continue
            for key, count in _candidate_css_ranges(block).items():
                unexpected_ranges.extend(
                    {
                        "document": document_path,
                        "oracle_block_order": None,
                        "candidate_block_order": candidate_index,
                        "kind": key[0],
                        "start": key[1],
                        "end": key[2],
                        "text": key[3][:160],
                    }
                    for _ in range(count)
                )

        candidate_text = normalize_text(candidate_document.get("text") or "")
        oracle_visible_text = normalize_text(
            " ".join(str(block.get("text") or "") for block in oracle_blocks)
        )
        hidden_counts = Counter(
            normalized
            for hidden_text in oracle_document.get("hidden_texts") or []
            if (normalized := normalize_text(hidden_text))
        )
        for normalized, hidden_count in hidden_counts.items():
            leaked_count = max(
                0,
                candidate_text.count(normalized)
                - oracle_visible_text.count(normalized),
            )
            hidden_text_leaks.extend(
                {"document": document_path, "text": normalized[:160]}
                for _ in range(min(hidden_count, leaked_count))
            )

        known_properties = {
            str(item.get("property_name") or "").lower()
            for item in candidate_document.get("css_property_dispositions") or []
            if isinstance(item, Mapping) and item.get("property_name")
        }
        for property_name, count in sorted(
            (oracle_document.get("matched_declarations") or {}).items()
        ):
            normalized_property = str(property_name).lower()
            if not _oracle_property_is_classified(
                normalized_property, known_properties
            ):
                item = {
                    "document": document_path,
                    "property_name": normalized_property,
                    "declaration_count": int(count or 0),
                }
                if oracle_document.get("calibre_generated_style_context"):
                    calibre_generated_declaration_exemptions.append(item)
                else:
                    unclassified.append(item)
        stylesheet_failures.extend(
            {"document": document_path, "stylesheet": str(value)}
            for value in oracle_document.get("stylesheet_failures") or []
        )
        hidden_resources.update(
            str(value)
            for value in oracle_document.get("hidden_resources") or []
            if value
        )

    return {
        "missing_ranges": missing_ranges,
        "unexpected_ranges": unexpected_ranges,
        "hidden_text_leaks": hidden_text_leaks,
        "unclassified_matched_declarations": unclassified,
        "calibre_generated_declaration_exemptions": (
            calibre_generated_declaration_exemptions
        ),
        "stylesheet_failures": stylesheet_failures,
        "missing_documents": missing_documents,
        "hidden_resources": sorted(hidden_resources),
    }


def _css_adjusted_calibre_ledger(
    calibre: Mapping[str, Any], css_oracle: Mapping[str, Any]
) -> dict[str, Any]:
    blocks: list[dict[str, Any]] = []
    for block in css_oracle.get("blocks") or []:
        if not isinstance(block, Mapping):
            continue
        copied = dict(block)
        text = str(copied.get("text") or "")
        copied["text_sha256"] = hashlib.sha256(text.encode("utf-8")).hexdigest()
        copied["text_length"] = len(text)
        copied["order"] = len(blocks)
        blocks.append(copied)
    adjusted = dict(calibre)
    adjusted["blocks"] = blocks
    adjusted["text"] = normalize_text(
        " ".join(str(block.get("text") or "") for block in blocks)
    )
    return adjusted


def compare_ledgers(
    source: dict[str, Any],
    calibre: dict[str, Any],
    noquitlingo: dict[str, Any],
    *,
    css_oracle: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    calibre_reference = (
        _css_adjusted_calibre_ledger(calibre, css_oracle)
        if css_oracle is not None
        else calibre
    )
    source_blocks = source.get("blocks") or []
    calibre_blocks = calibre_reference.get("blocks") or []
    noquitlingo_blocks = noquitlingo.get("blocks") or []
    source_matches = _block_matches(source_blocks, noquitlingo_blocks)
    calibre_matches = _block_matches(calibre_blocks, noquitlingo_blocks)
    source_calibre_matches = _block_matches(source_blocks, calibre_blocks)

    # A malformed source document can be deterministically repaired by
    # Calibre's viewer pipeline (entity decoding, foster parenting, adoption
    # agency, etc.). Such source-vs-candidate deltas are explained only when
    # the same source block is absent from Calibre or the candidate block is
    # independently matched by Calibre. Candidate-vs-Calibre differences stay
    # strict unless the source ledger independently proves the same retained
    # block, order, and multiplicity.
    source_missing_from_calibre = {
        int(item["reference_order"]) for item in source_calibre_matches["missing"]
    }
    calibre_matched_candidate = {
        int(item["candidate"]) for item in calibre_matches["matches"]
    }
    calibre_reordered_candidate = {
        int(item["candidate_order"]) for item in calibre_matches["reordered"]
    }
    source_matched_candidate = {
        int(item["candidate"]) for item in source_matches["matches"]
    }
    source_reordered_candidate = {
        int(item["candidate_order"]) for item in source_matches["reordered"]
    }
    source_proven_candidate = source_matched_candidate - source_reordered_candidate
    explained_missing = [
        item
        for item in source_matches["missing"]
        if int(item["reference_order"]) in source_missing_from_calibre
    ]
    unexplained_missing = [
        item for item in source_matches["missing"] if item not in explained_missing
    ]

    def explained_candidate_delta(item: dict[str, Any]) -> bool:
        candidate_order = int(item["candidate_order"])
        return (
            candidate_order in calibre_matched_candidate
            and candidate_order not in calibre_reordered_candidate
        )

    explained_added = [
        item for item in source_matches["added"] if explained_candidate_delta(item)
    ]
    unexplained_added = [
        item for item in source_matches["added"] if item not in explained_added
    ]
    explained_duplicated = [
        item for item in source_matches["duplicated"] if explained_candidate_delta(item)
    ]
    unexplained_duplicated = [
        item
        for item in source_matches["duplicated"]
        if item not in explained_duplicated
    ]
    explained_reordered = [
        item for item in source_matches["reordered"] if explained_candidate_delta(item)
    ]
    unexplained_reordered = [
        item for item in source_matches["reordered"] if item not in explained_reordered
    ]

    # Calibre can intentionally omit source-backed cover labels or one of many
    # identical image-page labels. A candidate block that is independently
    # proven by the source, with the same order and multiplicity, is retained
    # source content rather than an unexplained candidate addition. Keep true
    # candidate-only additions, duplicates, and reorderings fail-closed.
    explained_calibre_added = [
        item
        for item in calibre_matches["added"]
        if int(item["candidate_order"]) in source_proven_candidate
    ]
    unexplained_calibre_added = [
        item for item in calibre_matches["added"] if item not in explained_calibre_added
    ]
    explained_calibre_duplicated = [
        item
        for item in calibre_matches["duplicated"]
        if int(item["candidate_order"]) in source_proven_candidate
    ]
    unexplained_calibre_duplicated = [
        item
        for item in calibre_matches["duplicated"]
        if item not in explained_calibre_duplicated
    ]
    explained_calibre_reordered = [
        item
        for item in calibre_matches["reordered"]
        if int(item["candidate_order"]) in source_proven_candidate
    ]
    unexplained_calibre_reordered = [
        item
        for item in calibre_matches["reordered"]
        if item not in explained_calibre_reordered
    ]

    css_comparison = (
        _compare_css_oracle(css_oracle, noquitlingo)
        if css_oracle is not None
        else {
            "missing_ranges": [],
            "unexpected_ranges": [],
            "hidden_text_leaks": [],
            "unclassified_matched_declarations": [],
            "calibre_generated_declaration_exemptions": [],
            "stylesheet_failures": [],
            "missing_documents": [],
            "hidden_resources": [],
        }
    )
    source_semantics = source.get("semantic_counts") or {}
    calibre_semantics = calibre.get("semantic_counts") or {}
    noquitlingo_semantics = noquitlingo.get("semantic_counts") or {}
    oracle_structural_semantics = (
        css_oracle.get("structural_semantic_counts") if css_oracle else None
    )
    if isinstance(oracle_structural_semantics, Mapping):
        reference_semantics = {
            semantic: int(count)
            for semantic, count in oracle_structural_semantics.items()
            if semantic not in _CSS_SEMANTIC_KINDS
        }
    else:
        reference_semantics = {
            semantic: int(count) for semantic, count in calibre_semantics.items()
        }
    lost_semantics = {
        semantic: max(0, count - int(noquitlingo_semantics.get(semantic, 0)))
        for semantic, count in reference_semantics.items()
        if count > int(noquitlingo_semantics.get(semantic, 0))
    }
    source_calibre_semantic_delta = {
        semantic: int(calibre_semantics.get(semantic, 0))
        - int(source_semantics.get(semantic, 0))
        for semantic in set(source_semantics) | set(calibre_semantics)
        if int(calibre_semantics.get(semantic, 0))
        != int(source_semantics.get(semantic, 0))
    }
    protected_boundaries = _protected_boundary_failures(
        calibre_reference, noquitlingo, calibre_matches
    )
    range_anomalies = _source_range_anomalies(noquitlingo)
    unit_span_anomalies = _logical_unit_span_anomalies(noquitlingo)
    metadata = noquitlingo.get("metadata") or {}
    dispositions = metadata.get("document_dispositions") or []
    source_documents = [
        str(document.get("document") or "")
        for document in source.get("documents") or []
        if document.get("document")
    ]
    linear_documents = [
        str(document)
        for document in (metadata.get("linear_documents") or source_documents)
    ]
    disposition_documents = {
        str(item.get("document")) for item in dispositions if item.get("document")
    }
    missing_document_dispositions = [
        document
        for document in linear_documents
        if document not in disposition_documents
    ]
    unexplained_documents = [
        item
        for item in dispositions
        if item.get("disposition") == "unexplained_missing"
    ]
    reconstruction_failures = metadata.get("sentence_reconstruction_failures") or []
    source_resources = set(source.get("resources") or [])
    calibre_resources = set(calibre.get("resources") or [])
    noquitlingo_resources = set(noquitlingo.get("resources") or [])
    css_hidden_resources = set(css_comparison["hidden_resources"])
    missing_resources = sorted(
        resource
        for resource in source_resources - noquitlingo_resources
        if resource in calibre_resources and resource not in css_hidden_resources
    )
    added_resources = sorted(
        resource
        for resource in noquitlingo_resources - source_resources
        if resource not in calibre_resources
    )
    explained_missing_resources = sorted(
        (source_resources - noquitlingo_resources) - set(missing_resources)
    )
    explained_added_resources = sorted(
        (noquitlingo_resources - source_resources) - set(added_resources)
    )
    missing_calibre_resources = sorted(
        (calibre_resources - noquitlingo_resources) - css_hidden_resources
    )
    added_calibre_resources = sorted(noquitlingo_resources - calibre_resources)
    production_projection = metadata.get("production_projection") or {}

    def evidence_count(key: str) -> int:
        value = production_projection.get(key)
        if isinstance(value, list):
            return len(value)
        try:
            return max(int(value or 0), 0)
        except (TypeError, ValueError):
            return 0

    article_count = evidence_count("article_count")
    index_entry_count = evidence_count("index_entry_count")
    gates = {
        "unexplained_missing_source_blocks": len(unexplained_missing),
        "duplicated_source_blocks": len(unexplained_duplicated),
        "reordered_source_blocks": len(unexplained_reordered)
        + len(range_anomalies["reordered"]),
        "overlapping_source_ranges": len(range_anomalies["overlaps"]),
        "unexplained_added_text_blocks": len(unexplained_added),
        "missing_calibre_blocks": len(calibre_matches["missing"]),
        "added_calibre_text_blocks": len(unexplained_calibre_added),
        "duplicated_calibre_blocks": len(unexplained_calibre_duplicated),
        "reordered_calibre_blocks": len(unexplained_calibre_reordered),
        "lost_supported_semantic_events": sum(lost_semantics.values()),
        "linear_spine_documents_without_disposition": len(
            missing_document_dispositions
        ),
        "unexplained_linear_spine_documents": len(unexplained_documents),
        "sentence_reconstruction_failures": len(reconstruction_failures),
        "protected_sentence_boundary_failures": len(protected_boundaries),
        "missing_source_resources": len(missing_resources),
        "unexplained_added_resources": len(added_resources),
        "missing_calibre_resources": len(missing_calibre_resources),
        "added_calibre_resources": len(added_calibre_resources),
        "non_monotonic_logical_unit_spans": len(unit_span_anomalies),
        "unprojected_supported_image_events": evidence_count(
            "unprojected_supported_image_events"
        ),
        "unexpected_projected_image_blocks": evidence_count(
            "unexpected_projected_image_blocks"
        ),
        "parsed_articles_without_index_entries": int(
            article_count > 0 and index_entry_count == 0
        ),
        "index_source_item_identity_mismatches": evidence_count(
            "index_source_item_identity_mismatches"
        ),
        "image_dominant_content_without_image_profile": evidence_count(
            "image_only_non_image_profile_articles"
        ),
        "missing_calibre_css_semantic_ranges": len(css_comparison["missing_ranges"]),
        "unexpected_css_semantic_ranges": len(css_comparison["unexpected_ranges"]),
        "hidden_calibre_text_leaks": len(css_comparison["hidden_text_leaks"]),
        "unclassified_matched_css_declarations": len(
            css_comparison["unclassified_matched_declarations"]
        ),
        "css_oracle_stylesheet_failures": len(css_comparison["stylesheet_failures"]),
        "css_oracle_missing_documents": len(css_comparison["missing_documents"]),
    }
    fidelity_status = "pass" if not any(gates.values()) else "fail"
    return {
        "fidelity_status": fidelity_status,
        "gates": gates,
        "source_to_noquitlingo": source_matches,
        "calibre_to_noquitlingo": calibre_matches,
        "source_to_calibre": source_calibre_matches,
        "explained_source_transformations": {
            "reason": "calibre_prepared_dom_normalization",
            "missing_blocks": explained_missing,
            "added_blocks": explained_added,
            "duplicated_blocks": explained_duplicated,
            "reordered_blocks": explained_reordered,
            "missing_resources": explained_missing_resources,
            "added_resources": explained_added_resources,
            "semantic_count_delta": dict(sorted(source_calibre_semantic_delta.items())),
        },
        "explained_calibre_differences": {
            "reason": "source_ledger_provenance",
            "added_blocks": explained_calibre_added,
            "duplicated_blocks": explained_calibre_duplicated,
            "reordered_blocks": explained_calibre_reordered,
        },
        "source_text_similarity": _block_text_similarity(
            source, noquitlingo, source_matches
        ),
        "calibre_text_similarity": _block_text_similarity(
            calibre_reference, noquitlingo, calibre_matches
        ),
        "semantic_reference_counts": dict(sorted(reference_semantics.items())),
        "lost_semantics": dict(sorted(lost_semantics.items())),
        "protected_sentence_boundaries": protected_boundaries,
        "unexplained_documents": unexplained_documents,
        "linear_spine_documents_without_disposition": missing_document_dispositions,
        "sentence_reconstruction_failures": reconstruction_failures,
        "source_range_anomalies": range_anomalies,
        "logical_unit_span_anomalies": unit_span_anomalies,
        "missing_source_resources": missing_resources,
        "unexplained_added_resources": added_resources,
        "missing_calibre_resources": missing_calibre_resources,
        "added_calibre_resources": added_calibre_resources,
        "production_projection": production_projection,
        "css_oracle": css_comparison,
    }


def write_gzip_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(
        path, "wt", encoding="utf-8", newline="\n", compresslevel=6
    ) as stream:
        json.dump(
            value, stream, ensure_ascii=False, sort_keys=True, separators=(",", ":")
        )
        stream.write("\n")


def read_gzip_json(path: Path) -> Any:
    with gzip.open(path, "rt", encoding="utf-8") as stream:
        return json.load(stream)
