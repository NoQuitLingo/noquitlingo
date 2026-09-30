"""Pure EPUB navigation metadata over a decoded package and article descriptors."""

from collections.abc import Mapping, Sequence
import posixpath
from typing import Any

from app.services.content_providers.epub.logical_units import (
    split_toc_href,
    toc_path_aliases,
)
from app.services.content_providers.epub.types import EpubPackage, EpubTocItem
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION, build_epub_source_id


def project_epub_toc(
    package: EpubPackage,
    articles: Sequence[Mapping[str, Any]],
    *,
    source_item_id: str,
) -> list[dict[str, Any]]:
    """Apply the provider's TOC policy without constructing or discovering a provider."""
    if not isinstance(source_item_id, str) or not source_item_id.strip():
        raise ValueError("EPUB item_id must not be empty")
    if package.toc:
        article_paths = _build_article_path_index(package, articles)
        return [
            _map_toc_item(item, article_paths, source_item_id, articles)
            for item in package.toc
        ]
    return _build_article_title_toc(source_item_id, articles)


def _build_article_path_index(
    package: EpubPackage, articles: Sequence[Mapping[str, Any]]
) -> dict[str, int]:
    path_index: dict[str, int] = {}
    opf_dir = package.opf_dir or ""
    for chapter_index, article in enumerate(articles):
        for raw_path in {
            article.get("document_path"),
            article.get("source_id"),
            article.get("href"),
            article.get("toc_href"),
        }:
            if not raw_path:
                continue
            path = str(raw_path).replace("\\", "/")
            path_index.setdefault(path, chapter_index)
            if opf_dir and not path.startswith(f"{opf_dir}/"):
                normalized_path = posixpath.normpath(posixpath.join(opf_dir, path))
                path_index.setdefault(normalized_path, chapter_index)
        document_path = str(article.get("document_path") or "").replace("\\", "/")
        start_fragment = article.get("start_fragment")
        if document_path and start_fragment:
            for alias in toc_path_aliases(document_path, package):
                path_index[f"{alias}#{start_fragment}"] = chapter_index
    return path_index


def _map_toc_item(
    item: EpubTocItem,
    article_paths: dict[str, int],
    book_id: str,
    articles: Sequence[Mapping[str, Any]],
    inherited_article_path: str | None = None,
) -> dict[str, Any]:
    path, fragment = split_toc_href(item.href)
    exact_path = f"{path}#{fragment}" if path and fragment else None
    article_path = exact_path if exact_path in article_paths else None
    if article_path is None and path in article_paths:
        article_path = path
    target_path = article_path or (inherited_article_path if fragment else None)
    payload: dict[str, Any] = {
        "id": item.id,
        "title": item.title,
        "href": item.href,
        "children": [
            _map_toc_item(
                child,
                article_paths,
                book_id,
                articles,
                target_path or inherited_article_path,
            )
            for child in item.children
        ],
    }
    if fragment:
        payload["fragment"] = fragment
    if target_path and target_path in article_paths:
        chapter_index = article_paths[target_path]
        payload["source_id"] = _build_article_source_id(
            book_id, chapter_index, articles
        )
        payload["chapter_index"] = chapter_index
    return payload


def _build_article_title_toc(
    book_id: str, articles: Sequence[Mapping[str, Any]]
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for chapter_index, article in enumerate(articles):
        items.append(
            {
                "id": f"chapter-{chapter_index}",
                "title": article.get("title") or f"Chapter {chapter_index + 1}",
                "href": article.get("document_path") or article.get("source_id"),
                "source_id": _build_article_source_id(book_id, chapter_index, articles),
                "chapter_index": chapter_index,
                "children": [],
            }
        )
    return items


def _build_article_source_id(
    book_id: str, chapter_index: int, articles: Sequence[Mapping[str, Any]]
) -> str:
    article = articles[chapter_index] if 0 <= chapter_index < len(articles) else {}
    return build_epub_source_id(
        book_id,
        chapter_index,
        unit_model_version=int(
            article.get("unit_model_version") or EPUB_UNIT_MODEL_VERSION
        ),
    )
