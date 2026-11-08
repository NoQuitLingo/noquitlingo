"""Pure logical-unit planning for EPUB content.

The provider owns file I/O and physical document extraction. This module owns the
complete deterministic choice between official TOC ranges, TOC fragments,
heading splits, and spine fallback units.
"""

import hashlib
from itertools import chain, zip_longest
import posixpath
import re
from collections.abc import Callable, Iterable, Sequence
from dataclasses import replace
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import unquote

from bs4 import BeautifulSoup

from app.content_contracts.content_schemas import BlockType, ContentBlock
from app.services.content.core.epub_article_projection import (
    get_article_progress_unit,
    should_include_article_unit,
)
from app.services.content_providers.epub.types import (
    EpubPackage,
    EpubTocItem,
    package_document_path,
)
from app.services.content_providers.epub.scratch import EpubScratch
from app.services.content_providers.epub.rich_content import sentence_anchor_text
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION

StructuredBlockExtractor = Callable[[BeautifulSoup, str], List[ContentBlock]]
ArticleSentenceCounter = Callable[[Dict[str, Any]], int]


def split_toc_href(href: Optional[str]) -> tuple[Optional[str], Optional[str]]:
    if not href:
        return None, None
    path, separator, fragment = href.partition("#")
    return path or None, fragment if separator else None


def iter_toc_items(items: List[EpubTocItem]) -> List[EpubTocItem]:
    flattened: List[EpubTocItem] = []
    for item in items:
        flattened.append(item)
        flattened.extend(iter_toc_items(list(item.children)))
    return flattened


def toc_path_aliases(path: str, package: EpubPackage) -> set[str]:
    normalized = posixpath.normpath(path.replace("\\", "/"))
    aliases = {normalized}
    opf_dir = (package.opf_dir or "").strip("/")
    if opf_dir:
        prefix = f"{opf_dir}/"
        if normalized.startswith(prefix):
            aliases.add(normalized[len(prefix) :])
        else:
            aliases.add(posixpath.normpath(posixpath.join(opf_dir, normalized)))
    return aliases


def same_epub_path(
    path: Optional[str], document_path: str, package: Optional[EpubPackage]
) -> bool:
    if not path or not package:
        return False
    normalized = posixpath.normpath(path.replace("\\", "/"))
    return normalized in toc_path_aliases(document_path, package)


def classify_content_profile(
    *, sentence_count: int, image_count: int, fixed_layout: bool = False
) -> str:
    if fixed_layout:
        return "fixed_layout"
    if sentence_count >= 3:
        return "prose"
    if image_count > 0:
        return "image_pages"
    return "mixed"


def is_filename_like_title(title: str) -> bool:
    normalized = " ".join(str(title or "").strip().replace("\\", "/").split())
    if not normalized:
        return False
    lower = normalized.lower()
    basename = posixpath.basename(lower)
    if re.fullmatch(r".+\.(xhtml|html|htm)", lower):
        return True
    filename_patterns = (
        r"index_split_\d+\.(xhtml|html|htm)",
        r"part\d+\.(xhtml|html|htm)",
        r"toc\d*\.(xhtml|html|htm)",
        r"copyright[-_\d]*\.(xhtml|html|htm)",
    )
    return any(re.fullmatch(pattern, basename) for pattern in filename_patterns)


def is_generated_title(title: str) -> bool:
    normalized = " ".join(str(title or "").strip().split())
    if not normalized:
        return False
    lower = normalized.lower().replace("\\", "/")
    exact_titles = {
        "cover",
        "cover page",
        "contents",
        "content",
        "table of contents",
        "document outline",
        "toc",
        "title page",
        "copyright",
        "copyright page",
        "目录",
        "目錄",
        "封面",
        "书名页",
        "書名頁",
        "版权信息",
        "版權信息",
        "版权页",
        "版權頁",
        "优质app推荐",
        "优质App推荐".lower(),
    }
    if lower in exact_titles:
        return True
    if re.fullmatch(r"[a-z]*[._-]?\d{4}[._-]\d{2}[._-]\d{2}", lower):
        return True
    generated_markers = (
        "signup_front",
        "signup_back",
        "ss_us_adult_signup",
        "adult_signup",
    )
    return any(marker in lower for marker in generated_markers)


def is_navigation_title(title: str) -> bool:
    normalized = " ".join(str(title or "").strip().split()).lower()
    return normalized in {
        "start",
        "begin",
        "beginning",
        "home",
        "next",
        "previous",
        "prev",
        "back",
        "nav",
        "navigation",
        "开始",
        "開始",
        "上一页",
        "下一页",
        "返回",
    }


def is_chapter_heading_candidate(text: str) -> bool:
    normalized = " ".join(str(text or "").strip().split())
    if not normalized or len(normalized) > 120:
        return False
    if is_filename_like_title(normalized):
        return False
    if is_generated_title(normalized) or is_navigation_title(normalized):
        return False
    lower = normalized.lower().rstrip(":：")
    if re.fullmatch(
        r"(?:chapter|chap\.?|part|book|section)\s+([0-9]{1,4}|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)",
        lower,
    ):
        return True
    if re.fullmatch(
        r"第[0-9一二三四五六七八九十百千万零〇两]+[章节回部篇卷]", normalized
    ):
        return True
    if re.fullmatch(r"[0-9]{1,3}", normalized):
        return True
    return False


def is_generated_file_stem(stem: str) -> bool:
    normalized = str(stem or "").strip().lower()
    if not normalized:
        return False
    if re.search(r"\d{4}[._-]\d{2}[._-]\d{2}", normalized):
        return True
    return bool(
        re.fullmatch(
            r"(index_split_\d+|part\d+|toc\d*|titlepage|cover|contents|copyright[-_\d]*)",
            normalized,
        )
    )


class _BlockSummary:
    def __init__(self, *, first_nonempty_preview=False):
        self.sentence_count = 0
        self.image_count = 0
        self.raw_images = []
        self.preview = None
        self._preview_seen = False
        self._first_nonempty_preview = first_nonempty_preview
        self.digest = hashlib.sha256()

    def observe(self, block):
        if block.type == BlockType.IMAGE:
            self.image_count += 1
            if block.image_path:
                self.raw_images.append(
                    {
                        "path": block.image_path,
                        "alt": block.alt or "",
                        "caption": block.caption,
                    }
                )
        if block.type != BlockType.PARAGRAPH:
            return
        sentences = block.sentences or []
        self.sentence_count += len(sentences)
        if not self._preview_seen and sentences:
            if self._first_nonempty_preview:
                self.preview = next((value for value in sentences if value), None)
                self._preview_seen = self.preview is not None
            else:
                self.preview = sentences[0]
                self._preview_seen = True
        for sentence in sentences:
            encoded = sentence_anchor_text(str(sentence)).encode("utf-8")
            self.digest.update(len(encoded).to_bytes(8, "big"))
            self.digest.update(encoded)


def sentence_anchor_digest(blocks: List[ContentBlock]) -> str:
    digest = hashlib.sha256()
    for block in blocks:
        if block.type != BlockType.PARAGRAPH:
            continue
        for sentence in block.sentences or []:
            encoded = sentence_anchor_text(str(sentence)).encode("utf-8")
            digest.update(len(encoded).to_bytes(8, "big"))
            digest.update(encoded)
    return digest.hexdigest()


def v4_sentence_anchor_map(blocks: List[ContentBlock]) -> list[int]:
    """Map stale v4 sentence ordinals to v5 after list-item recovery."""

    anchor_map: list[int] = []
    current_sentence_index = 0
    for block_index, block in enumerate(blocks):
        sentence_count = (
            len(block.sentences or []) if block.type == BlockType.PARAGRAPH else 0
        )
        was_v4_subtitle = (
            sentence_count > 0
            and block.list_kind is not None
            and block_index < 3
            and len(str(block.text or "")) < 100
            and not str(block.text or "").endswith(".")
        )
        if not was_v4_subtitle:
            anchor_map.extend(
                range(current_sentence_index, current_sentence_index + sentence_count)
            )
        current_sentence_index += sentence_count
    return anchor_map


class _LogicalUnitPlanner:
    def __init__(
        self,
        *,
        extract_structured_blocks: StructuredBlockExtractor,
        get_block_sentence_count: ArticleSentenceCounter,
        scratch: EpubScratch | None = None,
    ) -> None:
        self._scratch = scratch
        self._extract_blocks = extract_structured_blocks
        self._count_sentences = get_block_sentence_count
        self._eligible_document_paths: set[str] | None = None
        self._eligible_sentence_count: int | None = None

    def _extract_structured_blocks(
        self, soup: BeautifulSoup, document_base_path: str = ""
    ) -> List[ContentBlock]:
        return self._extract_blocks(soup, document_base_path)

    def get_block_sentence_count(self, article: Dict[str, Any]) -> int:
        return self._count_sentences(article)

    _split_toc_href = staticmethod(split_toc_href)
    _iter_toc_items = staticmethod(iter_toc_items)
    _same_epub_path = staticmethod(same_epub_path)
    _classify_content_profile = staticmethod(classify_content_profile)
    _is_filename_like_title = staticmethod(is_filename_like_title)
    _is_generated_title = staticmethod(is_generated_title)
    _is_navigation_title = staticmethod(is_navigation_title)
    _is_chapter_heading_candidate = staticmethod(is_chapter_heading_candidate)
    _is_generated_file_stem = staticmethod(is_generated_file_stem)

    def _has_generated_path_marker(self, article: Dict[str, Any]) -> bool:
        path_values = {
            str(article.get("source_file_title") or ""),
            str(article.get("source_id") or ""),
            str(article.get("document_path") or ""),
            str(article.get("href") or ""),
        }
        combined = " ".join(path_values).lower().replace("\\", "/")
        return any(
            marker in combined
            for marker in (
                "signup_front",
                "signup_back",
                "ss_us_adult_signup",
                "adult_signup",
                "cover.xhtml",
                "cover.html",
            )
        )

    def _title_matches_source_file_stem(
        self, title: str, item_name: str, document_path: str
    ) -> bool:
        normalized_title = " ".join(str(title or "").strip().split()).lower()
        if not normalized_title:
            return False
        for path in {
            item_name,
            document_path,
            posixpath.basename(item_name),
            posixpath.basename(document_path),
        }:
            normalized_path = str(path or "").replace("\\", "/").strip().lower()
            if not normalized_path:
                continue
            basename = posixpath.basename(normalized_path)
            stem = re.sub(r"\.(xhtml|html|htm)$", "", basename)
            if stem and normalized_title == stem and self._is_generated_file_stem(stem):
                return True
        return False

    def _is_front_matter_unit(self, article: Dict[str, Any]) -> bool:
        title = str(article.get("title") or "")
        sentence_count = self.get_block_sentence_count(article)
        content_profile = str(article.get("content_profile") or "")
        if article.get("is_toc"):
            return True
        if self._has_generated_path_marker(article):
            return True
        if (
            " ".join(title.split()).casefold().startswith("also by ")
            and content_profile == "prose"
            and not any(
                block.type == BlockType.PARAGRAPH
                and not block.list_kind
                and block.white_space != "pre"
                and block.semantic_role in {None, "p", "div"}
                and sum(
                    not any(
                        link.kind == "link"
                        and link.start < sentence.end
                        and link.end > sentence.start
                        for link in block.inline_spans
                    )
                    for sentence in block.sentence_spans
                )
                >= 3
                for block in self._article_blocks(article)
            )
        ):
            # Separate book-list titles are not narrative sentences merely
            # because a converter wrapped them in distinct paragraph divs.
            return True
        if self._title_matches_source_file_stem(
            title,
            str(article.get("source_id") or ""),
            str(article.get("document_path") or ""),
        ):
            # A converter filename is not evidence that its narrative is front matter.
            spans = article.get("document_spans") or []
            return not (
                content_profile == "prose"
                and re.fullmatch(r"(?:part|index_split_)\d+", title.strip().lower())
                and len(spans) == 1
                and spans[0].get("document_path") == article.get("document_path")
                and spans[0].get("logical_start") == 0
                and any(
                    block.type == BlockType.PARAGRAPH
                    and not block.list_kind
                    and block.white_space != "pre"
                    and block.semantic_role in {None, "p", "div"}
                    and sum(
                        not any(
                            link.kind == "link"
                            and link.start < sentence.end
                            and link.end > sentence.start
                            for link in block.inline_spans
                        )
                        for sentence in block.sentence_spans
                    )
                    >= 3
                    for block in self._article_blocks(article)
                )
            )
        if self._is_generated_title(title):
            if title.strip().lower() == "cover":
                return (
                    content_profile in {"image_pages", "mixed", "fixed_layout"}
                    or sentence_count <= 1
                )
            # Content is an ambiguous converter label, not proof that an
            # ordinary story is navigation. Never borrow positive evidence
            # across a merged document boundary or relax explicit exclusions.
            spans = article.get("document_spans") or []
            if (
                title.strip().lower() == "content"
                and content_profile == "prose"
                and len(spans) == 1
                and spans[0].get("document_path") == article.get("document_path")
                and spans[0].get("logical_start") == 0
            ):
                expected_count = int(spans[0].get("logical_end") or 0)
                offset = 0
                has_prose = False
                for block in self._article_blocks(article):
                    if block.type == BlockType.PARAGRAPH:
                        offset += len(block.sentences or [])
                    if offset > expected_count:
                        return True
                    links = [span for span in block.inline_spans if span.kind == "link"]
                    if links and (
                        any(
                            not re.match(
                                r"(?:[a-z][a-z0-9+.-]*:|//)",
                                str(link.attributes.get("href") or "").strip(),
                                re.IGNORECASE,
                            )
                            for link in links
                        )
                        or self._is_navigation_toc_section((block,), 0, 1, title)
                    ):
                        return True
                    if links:
                        # Linked headings have no paragraph sentence spans;
                        # reject wholly linked labels regardless of block kind.
                        text = str(block.text or "")
                        cursor = 0
                        uncovered = False
                        for link in sorted(
                            links, key=lambda span: (span.start, span.end)
                        ):
                            if any(
                                char.isalnum()
                                for char in text[cursor : max(cursor, link.start)]
                            ):
                                uncovered = True
                                break
                            cursor = max(cursor, link.end)
                        if not uncovered and not any(
                            char.isalnum() for char in text[cursor:]
                        ):
                            return True
                    if (
                        block.type != BlockType.PARAGRAPH
                        or block.list_kind
                        or block.white_space == "pre"
                        or block.semantic_role not in {None, "p", "div"}
                    ):
                        continue
                    unlinked = sum(
                        not any(
                            link.start < sentence.end and link.end > sentence.start
                            for link in links
                        )
                        for sentence in block.sentence_spans
                    )
                    if unlinked >= 3:
                        has_prose = True
                if has_prose and offset == expected_count:
                    return False
            return True
        return False

    def _first_meaningful_short_body_line(
        self, article: Dict[str, Any]
    ) -> Optional[str]:
        for block in article.get("blocks") or []:
            text = " ".join(str(getattr(block, "text", "") or "").split())
            if not text and isinstance(block, dict):
                text = " ".join(str(block.get("text") or "").split())
            if not text or len(text) > 120:
                continue
            if self._is_filename_like_title(text) or self._is_generated_title(text):
                continue
            if self._is_navigation_title(text):
                continue
            return text
        return None

    def _select_visible_unit_title(
        self,
        article: Dict[str, Any],
        index: int,
        *,
        preferred_title: Optional[str] = None,
    ) -> str:
        if (
            not preferred_title
            and not article.get("heading_title")
            and article.get("split_strategy") == "spine"
            and article.get("content_profile") == "prose"
        ):
            raw_title = " ".join(str(article.get("title") or "").split())
            recovered_title = str(article.get("source_file_title") or "")
            first = next(
                (
                    block
                    for block in self._article_blocks(article)
                    if str(block.text or "").strip()
                ),
                None,
            )
            source_heading = (
                first is not None
                and first.type == BlockType.HEADING
                and " ".join(str(first.text or "").split()) == raw_title
            )
            if not source_heading and not (
                recovered_title and recovered_title != raw_title
            ):
                # Converter cuts and a short opening sentence are not chapter titles.
                return f"Reading passage {index + 1}"
        candidates = [
            preferred_title,
            article.get("heading_title"),
            article.get("title"),
            self._first_meaningful_short_body_line(article),
        ]
        for candidate in candidates:
            title = " ".join(str(candidate or "").split())
            if not title:
                continue
            if self._is_filename_like_title(title):
                continue
            if self._is_generated_title(title):
                continue
            if self._is_navigation_title(title):
                continue
            return title
        return f"Reading passage {index + 1}"

    def _recover_copyright_alias_article(
        self, article: Dict[str, Any], package: Optional[EpubPackage]
    ) -> Optional[Dict[str, Any]]:
        """A shared-file Copyright TOC alias is not a whole-book exclusion."""
        title = " ".join(str(article.get("title") or "").split())
        if (
            package is None
            or title.casefold() != "copyright"
            or article.get("is_toc")
            or article.get("content_profile") != "prose"
            or self._has_generated_path_marker(article)
        ):
            return None
        path = str(article.get("document_path") or "")
        aliases = [
            item
            for item in self._iter_toc_items(list(package.toc))
            if self._same_epub_path(self._split_toc_href(item.href)[0], path, package)
        ]
        labels = {
            " ".join(str(item.title or "").split()).casefold() for item in aliases
        }
        if len(labels) < 2 or not any(
            not self._split_toc_href(item.href)[1]
            and " ".join(str(item.title or "").split()).casefold() == "copyright"
            for item in aliases
        ):
            return None
        book_title = " ".join(str(package.title or "").split())
        if (
            not book_title
            or self._is_generated_title(book_title)
            or self._is_filename_like_title(book_title)
        ):
            return None
        blocks = self._article_blocks(article)
        visible = [
            index
            for index, block in enumerate(blocks)
            if block.type in {BlockType.PARAGRAPH, BlockType.HEADING}
            and not any(span.kind == "link" for span in block.inline_spans)
            and len(str(block.text or "")) <= 120
            and " ".join(str(block.text or "").split()).casefold()
            in labels - {"copyright"}
        ]
        if not visible:
            return None
        # A linked label, title/byline or catalogue is not narrative evidence.
        # Keep the complete unchanged canonical document, not a guessed TOC cut.
        for index, block in enumerate(blocks):
            if (
                index <= min(visible)
                or block.type != BlockType.PARAGRAPH
                or block.list_kind
                or block.white_space == "pre"
                or block.semantic_role not in {None, "p", "div"}
            ):
                continue
            links = [span for span in block.inline_spans if span.kind == "link"]
            if (
                sum(
                    not any(
                        link.start < sentence.end and link.end > sentence.start
                        for link in links
                    )
                    for sentence in block.sentence_spans
                )
                >= 3
            ):
                return {**article, "title": book_title, "source_file_title": title}
        return None

    def _recover_converter_title_article(
        self, article: Dict[str, Any]
    ) -> Optional[Dict[str, Any]]:
        title = str(article.get("title") or "").strip()
        if (
            article.get("is_toc")
            or article.get("content_profile") != "prose"
            or self._has_generated_path_marker(article)
            or not re.fullmatch(r"(?:part|index_split_)\d+", title.lower())
            or not self._title_matches_source_file_stem(
                title,
                str(article.get("source_id") or ""),
                str(article.get("document_path") or ""),
            )
        ):
            return None
        blocks = self._article_blocks(article)
        first_index, first = next(
            (
                (index, block)
                for index, block in enumerate(blocks)
                if str(block.text or "").strip()
            ),
            (-1, None),
        )
        if first is None or any(span.kind == "link" for span in first.inline_spans):
            return None
        visible_title = " ".join(str(first.text).split())
        if (
            len(visible_title) > 120
            or self._is_filename_like_title(visible_title)
            or self._is_generated_title(visible_title)
            or self._is_navigation_title(visible_title)
            or self._is_generated_file_stem(visible_title)
        ):
            return None
        # A title/byline or a set of linked chapter labels is not body evidence.
        # Require a later ordinary paragraph with three complete unlinked
        # canonical sentences; keep source blocks and all offsets unchanged.
        for block_index, block in enumerate(blocks):
            if block_index <= first_index or (
                block.type != BlockType.PARAGRAPH
                or block.list_kind
                or block.white_space == "pre"
                or block.semantic_role not in {None, "p", "div"}
            ):
                continue
            links = [span for span in block.inline_spans if span.kind == "link"]
            unlinked = sum(
                not any(
                    link.start < sentence.end and link.end > sentence.start
                    for link in links
                )
                for sentence in block.sentence_spans
            )
            if unlinked >= 3:
                return {**article, "title": visible_title, "source_file_title": title}
        return None

    def _plan_logical_articles(
        self, articles: List[Dict[str, Any]], package: Optional[EpubPackage]
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
        eligible_articles = [
            article
            for article in articles
            if not article.get("is_toc") and not self._is_front_matter_unit(article)
        ]
        if not eligible_articles:
            eligible_articles = [
                article for article in articles if not article.get("is_toc")
            ]
        self._eligible_document_paths = {
            str(article.get("document_path") or "")
            for article in eligible_articles
            if article.get("document_path")
        }
        self._eligible_sentence_count = sum(
            self.get_block_sentence_count(article) for article in eligible_articles
        )

        candidates = [
            candidate
            for candidate in (
                self._build_toc_spine_candidate(articles, package),
                self._build_toc_fragment_candidate(articles, package),
                self._build_heading_fallback_candidate(articles, package),
                self._build_spine_fallback_candidate(articles, package),
            )
            if candidate is not None and candidate.get("units")
        ]
        if not candidates:
            # A converter's file-stem <title> is not evidence that a whole
            # prose document is generated front matter. Rescue only otherwise
            # rejected books, using a visible title plus independent body text.
            recovered = []
            recovery_warnings = set()
            for article in articles:
                value = self._recover_converter_title_article(article)
                if value is not None:
                    recovery_warnings.add("converter_file_title_recovered")
                else:
                    value = self._recover_copyright_alias_article(article, package)
                    if value is not None:
                        recovery_warnings.add(
                            "shared_document_copyright_alias_recovered"
                        )
                if value is not None:
                    recovered.append(value)
            if recovered:
                self._eligible_document_paths = {
                    str(article["document_path"]) for article in recovered
                }
                self._eligible_sentence_count = sum(
                    self.get_block_sentence_count(article) for article in recovered
                )
                candidate = self._build_spine_fallback_candidate(recovered, package)
                if candidate is not None and candidate.get("units"):
                    candidate["warnings"] = sorted(
                        {*candidate["warnings"], *recovery_warnings}
                    )
                    candidates.append(candidate)
        if not candidates:
            pages = self._recover_fixed_layout_pages(
                articles,
                package,
                {
                    "strategy": "spine_fallback",
                    "units": [],
                    "metrics": {},
                    "warnings": [],
                },
            )
            if pages.get("units"):
                candidates.append(pages)
        if not candidates:
            report = self._build_parse_report(
                {
                    "strategy": "none",
                    "units": [],
                    "metrics": {"unit_count": 0, "useful_unit_count": 0},
                    "warnings": ["collapsed_units"],
                    "score": -999,
                },
                package,
            )
            return [], report

        selected = self._select_logical_candidate(candidates)
        mixed_toc = self._recover_complete_mixed_toc(
            articles, package, selected, candidates
        )
        if mixed_toc is not None:
            selected = mixed_toc
        recovered_pages = self._recover_numeric_page_toc_ranges(
            articles, package, selected, candidates
        )
        if recovered_pages is not None:
            selected = recovered_pages
        if selected.get("strategy") == "toc_fragment" and not selected.get(
            "corroborated_mixed_toc"
        ):
            expanded = self._build_toc_fragment_candidate(
                articles, package, include_document_starts=True
            )
            if expanded is not None:
                # Repair the selected fragment plan, not the ranking of books
                # already served by a complete spine/heading/range strategy.
                selected = self._preserve_containing_toc_range(expanded, candidates)
        recovered_range = self._recover_navigation_toc_range(
            articles, package, selected
        )
        if recovered_range is None:
            recovered_range = self._recover_mixed_navigation_toc_range(
                articles, package, selected
            )
        else:
            recovered_range = self._prefer_reachable_navigation_suffixes(
                articles, package, selected, recovered_range
            )
        if recovered_range is not None:
            selected = recovered_range
        selected = self._recover_fixed_layout_pages(articles, package, selected)
        continued = self._recover_toc_continuations(articles, package, selected)
        if continued is not None:
            selected = continued
        authored = self._recover_short_authored_toc_sections(
            articles, package, selected
        )
        if authored is not None:
            selected = authored
        styled = self._recover_strong_paragraph_sections(articles, package, selected)
        if styled is not None:
            selected = styled
        # Repair the final retained plan: a prefix must not displace owners
        # established by short-authored or other existing recovery policies.
        internal = self._recover_toc_internal_prefixes(articles, package, selected)
        if internal is not None:
            selected = internal
        numbered = self._recover_spaced_numbered_sections(articles, package, selected)
        if numbered is not None:
            selected = numbered
        report = self._build_parse_report(selected, package)
        if report.get("quality_status") == "failed":
            return [], report

        logical_articles = [dict(article) for article in selected.get("units", [])]
        for index, article in enumerate(logical_articles):
            article["title"] = self._select_visible_unit_title(article, index)
            article["logical_unit_index"] = index
            article["parse_quality_status"] = report.get("quality_status")
            article["parse_report"] = report
            article["fallback_strategy"] = selected.get("strategy")
            if (
                self._degraded_parse_requires_mixed_profile(report)
                and article.get("content_profile") == "prose"
            ):
                article["content_profile"] = "mixed"
                article["progress_unit"] = get_article_progress_unit("mixed")
            article["unit_model_version"] = EPUB_UNIT_MODEL_VERSION
        return logical_articles, report

    def _recover_complete_mixed_toc(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        selected: Dict[str, Any],
        candidates: List[Dict[str, Any]],
    ) -> Optional[Dict[str, Any]]:
        """Reconsider a complete, corroborated mixed TOC, not partial fragments.

        Whole-document starts normally expand only an already winning fragment
        plan. A giant spine fallback can therefore defeat a genuine chapter plan
        before its first chapters and ancillary documents ever enter the score.
        Keep the ordinary weights and guards; certify complete source ownership
        before admitting this narrowly corroborated alternative.
        """
        fragment_plan = next(
            (c for c in candidates if c.get("strategy") == "toc_fragment"), None
        )
        if (
            package is None
            or selected.get("strategy") != "spine_fallback"
            or "giant_unit" not in selected.get("warnings", [])
            or fragment_plan is None
            or (fragment_plan.get("metrics") or {}).get("fragment_match_rate") != 1
            or int(
                (fragment_plan.get("metrics") or {}).get("matched_fragment_count") or 0
            )
            < 3
        ):
            return None

        old_units = selected.get("units") or []
        old_by_path = {str(u.get("document_path") or ""): u for u in old_units}
        if "" in old_by_path or len(old_by_path) != len(old_units):
            return None
        sources = {
            str(a.get("document_path") or ""): a
            for a in articles
            if str(a.get("document_path") or "") in old_by_path
        }
        if len(sources) != len(old_by_path) or sum(
            str(a.get("document_path") or "") in old_by_path for a in articles
        ) != len(sources):
            return None
        positions = {
            str(a.get("document_path") or ""): i for i, a in enumerate(articles)
        }
        blocks_by_path = {path: self._article_blocks(a) for path, a in sources.items()}
        targets: Dict[str, list[tuple[int, Optional[str], EpubTocItem]]] = {
            path: [] for path in sources
        }
        fragment_indexes = {}
        for path, blocks in blocks_by_path.items():
            indexes = {}
            for index, block in enumerate(blocks):
                if block.source_fragment:
                    key = block.source_fragment
                    indexes[key] = index if key not in indexes else None
            fragment_indexes[path] = indexes

        def title_key(value):
            return " ".join(str(value or "").split()).casefold()

        last_document = -1
        for item in self._iter_toc_items(list(package.toc)):
            path, fragment = self._split_toc_href(item.href)
            matches = [p for p in sources if self._same_epub_path(path, p, package)]
            if len(matches) > 1:
                return None
            if not matches:
                continue
            document = matches[0]
            if positions[document] < last_document:
                return None
            last_document = positions[document]
            blocks = blocks_by_path[document]
            if fragment:
                aliases = {fragment, unquote(fragment)}
                indexes = {
                    fragment_indexes[document][alias]
                    for alias in aliases
                    if alias in fragment_indexes[document]
                }
                if len(indexes) != 1 or None in indexes:
                    return None
                start = next(iter(indexes))
                heading = blocks[start]
                if (
                    heading.type != BlockType.HEADING
                    or heading.level not in {1, 2, 3}
                    or title_key(heading.text) != title_key(item.title)
                    or not any(char.isalpha() for char in str(item.title or ""))
                    or self._is_generated_title(item.title)
                    or self._is_navigation_title(item.title)
                    or self._is_filename_like_title(item.title)
                ):
                    return None
            else:
                start = 0
            if targets[document] and start <= targets[document][-1][0]:
                return None
            targets[document].append((start, fragment, item))

        fragmented = {
            p for p, entries in targets.items() if any(f for _, f, _ in entries)
        }
        if not fragmented or not any(targets[p][0][1] is None for p in fragmented):
            return None
        for path in fragmented:
            entries = targets[path]
            if entries[0][0] != 0:
                return None
            if entries[0][1] is None:
                first = next(
                    (b for b in blocks_by_path[path] if str(b.text or "").strip()), None
                )
                if (
                    first is None
                    or first.type != BlockType.HEADING
                    or first.level not in {1, 2, 3}
                    or title_key(first.text) != title_key(entries[0][2].title)
                ):
                    return None

        expanded = self._build_toc_fragment_candidate(
            articles,
            package,
            include_document_starts=True,
            preserve_zero_sentence_prefix=True,
        )
        if expanded is None:
            return None
        units = []
        for old in old_units:
            path = str(old["document_path"])
            if path not in fragmented:
                # Preserve even an unindexed zero-sentence ancillary article.
                units.append(dict(old))
                continue
            pieces = [u for u in expanded["units"] if u.get("document_path") == path]
            blocks = blocks_by_path[path]
            if not pieces or any(
                left != right
                for left, right in zip_longest(
                    blocks, chain.from_iterable(self._article_blocks(u) for u in pieces)
                )
            ):
                return None
            total = self.get_block_sentence_count(sources[path])
            whole_digest = self._sentence_anchor_digest(blocks)
            old_spans = old.get("document_spans") or []
            if (
                len(old_spans) != 1
                or old_spans[0].get("document_path") != path
                or old_spans[0].get("physical_start") != 0
                or old_spans[0].get("physical_end") != total
                or old_spans[0].get("logical_start") != 0
                or old_spans[0].get("logical_end") != total
                or old_spans[0].get("sentence_anchor_digest") != whole_digest
            ):
                return None
            cursor = 0
            for piece in pieces:
                count = self.get_block_sentence_count(piece)
                spans = piece.get("document_spans") or []
                if (
                    count < 3
                    or len(spans) != 1
                    or spans[0].get("document_path") != path
                    or spans[0].get("physical_start") != cursor
                    or spans[0].get("physical_end") != cursor + count
                    or spans[0].get("logical_start") != 0
                    or spans[0].get("logical_end") != count
                    or spans[0].get("sentence_anchor_digest")
                    != self._sentence_anchor_digest(self._article_blocks(piece))
                ):
                    return None
                # The complete actual block partition above, not merely these
                # declarations, binds fragment content to physical coordinates.
                piece = dict(piece)
                piece["document_spans"] = [
                    {
                        **spans[0],
                        "physical_document_sentence_anchor_digest": whole_digest,
                        "physical_document_sentence_count": total,
                    }
                ]
                units.append(piece)
                cursor += count
            if cursor != total:
                return None
        # Recompute coverage after retaining ancillary articles; carry only
        # the independently resolved TOC counters from the expansion.
        candidate = self._make_candidate(
            "toc_fragment",
            units,
            package,
            extra_metrics={
                key: expanded["metrics"][key]
                for key in (
                    "toc_fragment_count",
                    "matched_fragment_count",
                    "whole_document_toc_entry_count",
                    "fragment_match_rate",
                )
            },
        )
        if candidate["score"] <= selected["score"]:
            return None
        candidate["corroborated_mixed_toc"] = True
        return candidate

    def _recover_numeric_page_toc_ranges(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        selected: Dict[str, Any],
        candidates: List[Dict[str, Any]],
    ) -> Optional[Dict[str, Any]]:
        """Prefer corroborated official Parts to irregular printed-page splits.

        Prove whole-document containment before subdividing ownership. Only this
        recovery carries old digest subspans into the complete official ranges;
        ordinary scoring, range merging and repeated-path guards stay unchanged.
        """
        if (
            package is None
            or selected.get("strategy") != "heading_fallback"
            or int(
                (selected.get("metrics") or {}).get("numeric_sequence_anomaly_count")
                or 0
            )
            <= 0
        ):
            return None
        old_units = list(selected.get("units") or ())
        paths = [str(article.get("document_path") or "") for article in articles]
        identities = [
            posixpath.normpath(unquote(path).replace("\\", "/").split("#", 1)[0])
            .lstrip("./")
            .casefold()
            for path in paths
        ]
        if not all(identities) or len(set(identities)) != len(paths):
            return None
        aliases: Dict[str, int] = {}
        for index, path in enumerate(paths):
            for alias in toc_path_aliases(path, package):
                if alias in aliases and aliases[alias] != index:
                    return None
                aliases[alias] = index
        targets = []
        # The ordinary builder sorts/coalesces anchors. Inspect the original TOC
        # first: that output cannot prove unique, ordered, document-only targets.
        for item in self._iter_toc_items(list(package.toc)):
            path, fragment = self._split_toc_href(item.href)
            title = " ".join(str(item.title or "").split())
            index = (
                aliases.get(posixpath.normpath(path.replace("\\", "/")))
                if path
                else None
            )
            if (
                fragment is not None
                or index is None
                or not title
                or len(title) > 120
                or not any(char.isalpha() for char in title)
                or self._is_generated_title(title)
                or self._is_filename_like_title(title)
                or self._is_navigation_title(title)
                or self._is_generated_file_stem(title)
                or (targets and index <= targets[-1][0])
            ):
                return None
            targets.append((index, title))
        if len(targets) < 3:
            return None
        ranges = next(
            (
                candidate
                for candidate in candidates
                if candidate.get("strategy") == "toc_spine_range"
            ),
            None,
        )
        if (
            ranges is None
            or len(ranges.get("units") or ()) != len(targets)
            or int((ranges.get("metrics") or {}).get("useful_unit_count") or 0)
            != len(targets)
            or float((ranges.get("metrics") or {}).get("sentence_coverage_ratio") or 0)
            < 0.9
            or set(ranges.get("warnings") or ()).intersection(
                {"weak_toc", "collapsed_units", "generated_units"}
            )
            or not self._range_covers_fragment_units(ranges, selected)
        ):
            return None
        grouped: Dict[str, List[Dict[str, Any]]] = {
            paths[index]: [] for index, _ in targets
        }
        for old in old_units:
            spans = old.get("document_spans") or ()
            owned = self._article_blocks(old)
            title = str(old.get("title") or "").strip()
            path = str(old.get("document_path") or "")
            if (
                path not in grouped
                or len(spans) != 1
                or spans[0].get("document_path") != path
                or not re.fullmatch(r"\d{1,3}", title)
                or not owned
                or owned[0].type != BlockType.PARAGRAPH
                or str(owned[0].text or "").strip() != title
                or owned[0].list_kind is not None
                or owned[0].white_space != "normal"
                or owned[0].semantic_role not in {None, "p"}
                or not owned[0].sentences
                or any(span.kind == "link" for span in owned[0].inline_spans)
            ):
                return None
            grouped[path].append(old)
        if [id(old) for owners in grouped.values() for old in owners] != [
            id(old) for old in old_units
        ]:
            return None
        recovered = []
        for (index, title), unit in zip(targets, ranges["units"]):
            source = articles[index]
            path = paths[index]
            spans = unit.get("document_spans") or ()
            blocks = self._article_blocks(source)
            if (
                not grouped[path]
                or len(spans) != 1
                or spans[0].get("document_path") != path
                or unit.get("document_path") != path
                or " ".join(str(unit.get("title") or "").split()) != title
                or source.get("is_toc")
                or self._is_front_matter_unit(source)
                or source.get("content_profile") != "prose"
                or not blocks
                or blocks[0].type != BlockType.HEADING
                or " ".join(str(blocks[0].text or "").split()).casefold()
                != title.casefold()
            ):
                return None
            partition = self._numeric_page_owner_partition(source, grouped[path])
            if partition is None:
                return None
            recovered.append({**unit, "document_spans": partition})
        return self._make_candidate(
            "toc_spine_range",
            recovered,
            package,
            extra_metrics={"recovered_numeric_page_document_count": len(recovered)},
        )

    def _numeric_page_owner_partition(
        self, source: Dict[str, Any], owners: List[Dict[str, Any]]
    ) -> Optional[List[Dict[str, Any]]]:
        """Stream physical boundaries once, then compare disjoint old slices.

        Positive-sentence numeric starts make each requested boundary unique.
        Keep only O(owner-count) offsets, not a full scratch-backed prefix array.
        Old previous-version maps remain in their physical coordinates untouched.
        """
        blocks = self._article_blocks(source)
        path = str(source.get("document_path") or "")
        requested = {}
        last_end = -1
        for old in owners:
            span = old["document_spans"][0]
            start, end = span.get("physical_start"), span.get("physical_end")
            owned = self._article_blocks(old)
            count = self.get_block_sentence_count(old)
            if (
                type(start) is not int
                or type(end) is not int
                or not 0 <= start < end
                or start < last_end
                or start in requested
                or end - start != count
                or span.get("logical_start") != 0
                or span.get("logical_end") != count
                or span.get("sentence_anchor_digest")
                != self._sentence_anchor_digest(owned)
            ):
                return None
            requested[start] = (old, span)
            last_end = end
        positions = {}
        total = 0
        for index, block in enumerate(blocks):
            if index and block.type == BlockType.HEADING:
                return None  # Do not swallow actual semantic chapter boundaries.
            weight = (
                len(block.sentences or ()) if block.type == BlockType.PARAGRAPH else 0
            )
            if weight and total in requested:
                positions[total] = index
            total += weight
        physical_spans = source.get("document_spans") or ()
        if (
            len(positions) != len(requested)
            or not positions
            or positions[min(positions)] == 0
            or len(physical_spans) != 1
            or physical_spans[0].get("document_path") != path
            or physical_spans[0].get("physical_start") != 0
            or physical_spans[0].get("physical_end") != total
        ):
            return None
        partition = []
        block_cursor = sentence_cursor = 0

        def complement(stop: int, sentence_end: int) -> bool:
            if block_cursor == stop:
                return sentence_cursor == sentence_end
            piece = self._build_segment_article(
                article=source,
                segment_blocks=blocks[block_cursor:stop],
                title=str(source.get("title") or ""),
                href=path,
                start_fragment=None,
                end_fragment=None,
                split_strategy="toc_spine_range",
                sentence_start=sentence_cursor,
                physical_sentence_count=total,
                for_merge=True,
            )
            spans = () if piece is None else piece.get("document_spans") or ()
            if len(spans) != 1 or spans[0].get("physical_end") != sentence_end:
                return False
            partition.append(
                {
                    **spans[0],
                    "logical_start": sentence_cursor,
                    "logical_end": sentence_end,
                }
            )
            return True

        for start, (old, span) in requested.items():
            begin = positions[start]
            owned = self._article_blocks(old)
            stop = begin + len(owned)
            if (
                begin < block_cursor
                or stop > len(blocks)
                or span["physical_end"] > total
                or not all(
                    left == right for left, right in zip(blocks[begin:stop], owned)
                )
                or not complement(begin, start)
            ):
                return None
            partition.append(
                {**span, "logical_start": start, "logical_end": span["physical_end"]}
            )
            block_cursor, sentence_cursor = stop, span["physical_end"]
        if not complement(len(blocks), total):
            return None
        return partition

    def _recover_fixed_layout_pages(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        selected: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Retain proven physical page art without changing admitted owners.

        Run after ordinary ranking. A page is not a prefix of its neighbor:
        retain each missing, explicitly pre-paginated canvas as its own unit.
        Partial/multi-document or repeated ownership is deliberately excluded.
        """
        if package is None or (package.layout or "").strip().lower() != "pre-paginated":
            return selected
        physical: Dict[str, Dict[str, Any]] = {}
        for article in articles:
            path = str(article.get("document_path") or "")
            if not path or path in physical:
                return selected
            physical[path] = article
        identities = [
            posixpath.normpath(unquote(path).replace("\\", "/").split("#", 1)[0])
            .lstrip("./")
            .casefold()
            for path in physical
        ]
        if not all(identities) or len(set(identities)) != len(physical):
            # Persisted aliases normalize escapes/case; raw ZIP uniqueness is
            # insufficient if a recovered page would collide with an old owner.
            return selected
        qualified = {
            path: article
            for path, article in physical.items()
            if article.get("content_profile") == "fixed_layout"
            and article.get("progress_unit") == "page"
            and len(
                images := [
                    block
                    for block in self._article_blocks(article)
                    if block.type == BlockType.IMAGE
                ]
            )
            == 1
            and images[0].semantic_role == "fixed_layout_background"
        }
        if not qualified:
            return selected
        units = list(selected.get("units") or [])
        owned: set[str] = set()
        for unit in units:
            spans = unit.get("document_spans") or []
            path = str(unit.get("document_path") or "")
            source = physical.get(path)
            if source is None or path in owned or len(spans) != 1:
                return selected
            count = self.get_block_sentence_count(source)
            span = spans[0]
            if (
                not isinstance(span, dict)
                or span.get("document_path") != path
                or span.get("physical_start") != 0
                or span.get("physical_end") != count
                or span.get("logical_start") != 0
                or span.get("logical_end") != count
                or unit.get("content_profile") != "fixed_layout"
                or unit.get("progress_unit") != "page"
            ):
                return selected
            blocks, source_blocks = (
                self._article_blocks(unit),
                self._article_blocks(source),
            )
            if len(blocks) != len(source_blocks) or any(
                left != right for left, right in zip(blocks, source_blocks)
            ):
                return selected
            owned.add(path)
        missing = [article for path, article in qualified.items() if path not in owned]
        if not missing:
            return selected
        units = [
            {**unit, "title": self._select_visible_unit_title(unit, index)}
            for index, unit in enumerate(units)
        ]
        for article in missing:
            unit = self._build_spine_unit(article)
            # This is presentation-page admission, not generated prose/title
            # recovery. Keep the exact original title as provenance and give an
            # otherwise filtered canvas a truthful page label, never a sentence.
            if (
                unit.get("is_toc")
                or self._is_front_matter_unit(unit)
                or self._is_filename_like_title(str(unit.get("title") or ""))
            ):
                unit.setdefault("source_file_title", unit.get("title"))
                unit["title"] = f"Page {int(article.get('spine_index') or 0) + 1}"
            unit["is_toc"] = False
            units.append(unit)
        positions = {path: index for index, path in enumerate(physical)}
        units.sort(key=lambda unit: positions[str(unit["document_path"])])
        covered = {str(unit["document_path"]) for unit in units}
        # Extend the reading universe only after ranking; source-proven page
        # admission must not change which old candidate won the competition.
        self._eligible_document_paths = (self._eligible_document_paths or set()) | set(
            qualified
        )
        self._eligible_sentence_count = sum(
            self.get_block_sentence_count(article)
            for path, article in physical.items()
            if path in self._eligible_document_paths
        )
        previous_metrics = dict(selected.get("metrics") or {})
        complete = covered == set(physical)
        metrics = self._candidate_metrics(
            units,
            package=package,
            raw_filename_title_count=0
            if complete
            else int(previous_metrics.get("filename_title_count") or 0),
            dropped_generated_units=0
            if complete
            else int(previous_metrics.get("dropped_generated_unit_count") or 0),
        )
        metrics = {
            **previous_metrics,
            **metrics,
            "recovered_fixed_layout_page_count": len(missing),
        }
        strategy = str(selected.get("strategy") or "spine_fallback")
        old_derived = set(self._candidate_warnings(strategy, previous_metrics, package))
        warnings = (
            (set(selected.get("warnings") or []) - old_derived)
            | set(self._candidate_warnings(strategy, metrics, package))
            | {"fixed_layout_pages_recovered"}
        )
        candidate = {
            **selected,
            "strategy": strategy,
            "units": units,
            "metrics": metrics,
            "warnings": sorted(warnings),
        }
        candidate["score"] = self._score_toc_candidate(candidate)
        return candidate

    def _prefer_reachable_navigation_suffixes(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        selected: Dict[str, Any],
        recovered: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Integrate short recovered prose without sacrificing admitted owners.

        Ordinary range recovery can leave a dedication as a separate two-line
        unit, correctly stored but absent from Reading. Reuse the existing
        block-contiguous mixed recovery, never lower catalog admission. Keep
        the successful ordinary plan if that alternative cannot prove every
        old admitted span and the short prose each have one reachable owner.
        """
        if not (recovered.get("metrics") or {}).get(
            "recovered_navigation_suffix_document_count"
        ):
            return recovered

        def eligible(unit: Dict[str, Any]) -> bool:
            return should_include_article_unit(
                self.get_block_sentence_count(unit),
                str(unit.get("content_profile") or ""),
            )

        short = [
            unit
            for unit in recovered.get("units") or ()
            if 0 < self.get_block_sentence_count(unit) < 3
            and not eligible(unit)
            and all(
                block.type == BlockType.PARAGRAPH
                and not block.list_kind
                and block.white_space != "pre"
                and block.semantic_role in {None, "p", "div"}
                and not any(span.kind == "link" for span in block.inline_spans)
                for block in self._article_blocks(unit)
            )
        ]
        if not short:
            return recovered
        short_ids = {id(unit) for unit in short}

        def span_key(span: Dict[str, Any]) -> tuple[Any, ...]:
            return tuple(
                span.get(field)
                for field in (
                    "document_path",
                    "physical_start",
                    "physical_end",
                    "sentence_anchor_digest",
                )
            )

        def owner_key(unit: Dict[str, Any]) -> tuple[Any, ...]:
            return (
                unit.get("document_path"),
                unit.get("title"),
                unit.get("progress_unit"),
                tuple(span_key(span) for span in unit.get("document_spans") or ()),
            )

        recovered_owners: dict[tuple[Any, ...], list[Dict[str, Any]]] = {}
        for unit in recovered.get("units") or ():
            recovered_owners.setdefault(owner_key(unit), []).append(unit)
        retained = []
        for old in selected.get("units") or ():
            matches = recovered_owners.get(owner_key(old), [])
            if len(matches) != 1:
                return recovered
            owner = matches[0]
            old_blocks = self._article_blocks(old)
            blocks = self._article_blocks(owner)
            prefix = len(blocks) - len(old_blocks)
            if (
                prefix < 0
                or any(
                    block.type != BlockType.HEADING or block.sentences
                    for block in blocks[:prefix]
                )
                or any(
                    block != old_block
                    for block, old_block in zip(blocks[prefix:], old_blocks)
                )
            ):
                return recovered
            # Ordinary recovery may already have restored a zero-sentence story
            # heading to its first old chapter. Keep that exact heading owner,
            # rather than letting complement integration move it to a neighbor.
            retained.append(owner)
        alternative = self._recover_mixed_navigation_toc_range(
            articles,
            package,
            {**selected, "units": retained},
            allow_navigation_only=True,
        )
        if alternative is None:
            return recovered

        owners: dict[tuple[Any, ...], list[tuple[int, int]]] = {}
        units = alternative["units"]
        for index, unit in enumerate(units):
            if eligible(unit):
                for ordinal, span in enumerate(unit.get("document_spans") or ()):
                    owners.setdefault(span_key(span), []).append((index, ordinal))
        for old in recovered.get("units") or ():
            admitted = eligible(old)
            if not admitted and id(old) not in short_ids:
                continue
            spans = old.get("document_spans") or ()
            matches = [owners.get(span_key(span), []) for span in spans]
            if not matches or any(len(match) != 1 for match in matches):
                return recovered
            locations = [match[0] for match in matches]
            if len({index for index, _ in locations}) != 1:
                return recovered
            ordinals = [ordinal for _, ordinal in locations]
            if ordinals != sorted(set(ordinals)):
                return recovered
            target = units[locations[0][0]]
            if admitted and (
                target.get("title") != old.get("title")
                or target.get("progress_unit") != old.get("progress_unit")
            ):
                return recovered
            if not self._has_unique_block_slice(
                self._article_blocks(target), self._article_blocks(old)
            ):
                return recovered
        return alternative

    @staticmethod
    def _has_unique_block_slice(
        blocks: Sequence[ContentBlock], preserved: Sequence[ContentBlock]
    ) -> bool:
        """Exact linear-time containment, including zero-sentence headings."""
        if not preserved:
            return False
        prefix = [0] * len(preserved)
        matched = 0
        for index in range(1, len(preserved)):
            while matched and preserved[matched] != preserved[index]:
                matched = prefix[matched - 1]
            if preserved[matched] == preserved[index]:
                matched += 1
            prefix[index] = matched
        matched = count = 0
        for block in blocks:
            while matched and preserved[matched] != block:
                matched = prefix[matched - 1]
            if preserved[matched] == block:
                matched += 1
            if matched == len(preserved):
                count += 1
                if count > 1:
                    return False
                matched = prefix[matched - 1]
        return count == 1

    def _build_toc_spine_candidate(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        *,
        recover_navigation_suffixes: bool = False,
    ) -> Optional[Dict[str, Any]]:
        """Merge Calibre continuation files into official TOC-sized units."""
        if package is None or not package.toc:
            return None

        anchors: list[tuple[int, EpubTocItem, Optional[str]]] = []
        for item in self._iter_toc_items(list(package.toc)):
            path, fragment = self._split_toc_href(item.href)
            if not path:
                continue
            article_index = next(
                (
                    index
                    for index, article in enumerate(articles)
                    if self._same_epub_path(
                        path, str(article.get("document_path") or ""), package
                    )
                ),
                None,
            )
            if article_index is None:
                continue
            same_document = [anchor for anchor in anchors if anchor[0] == article_index]
            if same_document:
                if any(
                    existing_fragment != fragment
                    for _, _, existing_fragment in same_document
                ):
                    return None
                continue
            anchors.append((article_index, item, fragment))

        anchors.sort(key=lambda value: value[0])
        if len(anchors) < 2:
            return None

        units: list[Dict[str, Any]] = []
        recovered_suffix_documents = 0
        for position, (start_index, toc_item, fragment) in enumerate(anchors):
            end_index = (
                anchors[position + 1][0]
                if position + 1 < len(anchors)
                else len(articles)
            )
            source_articles = articles[start_index:end_index]
            if not source_articles:
                continue
            merged = self._merge_article_units(source_articles, toc_item, fragment)
            if (
                recover_navigation_suffixes
                and not fragment
                and len(source_articles) > 1
                and self._is_front_matter_unit(merged)
                and self._is_navigation_toc_section(
                    self._article_blocks(source_articles[0]),
                    0,
                    len(self._article_blocks(source_articles[0])),
                    toc_item.title,
                )
            ):
                # A generated CONTENTS label describes the first navigation
                # page, not every untargeted continuation before the next TOC
                # start. Recover the COMPLETE contiguous suffix, including its
                # images/headings, only inside collapsed-navigation recovery.
                suffix = source_articles[1:]
                title = self._navigation_suffix_title(suffix)
                if title is not None:
                    merged = self._merge_article_units(
                        suffix, replace(toc_item, title=title), None
                    )
                    recovered_suffix_documents += len(suffix)
            units.append(merged)
        if len(units) < 2:
            return None
        return self._make_candidate(
            "toc_spine_range",
            units,
            package,
            extra_metrics={
                "recovered_navigation_suffix_document_count": recovered_suffix_documents
            }
            if recover_navigation_suffixes
            else None,
        )

    def _navigation_suffix_title(self, articles: List[Dict[str, Any]]) -> Optional[str]:
        title = None
        for article in articles:
            blocks = self._article_blocks(article)
            if article.get("is_toc") or self._is_navigation_toc_section(
                blocks, 0, len(blocks), str(article.get("title") or "")
            ):
                return None
            if title is not None:
                continue
            for block in blocks:
                if block.type not in {BlockType.HEADING, BlockType.PARAGRAPH} or any(
                    span.kind == "link" for span in block.inline_spans
                ):
                    continue
                text = " ".join(str(block.text or "").split())
                if (
                    text
                    and len(text) <= 120
                    and not self._is_generated_title(text)
                    and not self._is_filename_like_title(text)
                    and not self._is_navigation_title(text)
                ):
                    title = text
                    break
        return title

    def _preserve_complete_heading_partition(
        self,
        article: Dict[str, Any],
        old_units: List[Dict[str, Any]],
    ) -> Optional[List[Dict[str, Any]]]:
        """Keep exact old owners only when their blocks tile a physical body.

        A leading title heading may precede the first old chapter. Restore that
        zero-sentence prefix to its first owner; never infer image/paragraph
        coverage from sentence counts or discard an unowned body gap.
        """
        path = str(article.get("document_path") or "")
        blocks = self._article_blocks(article)
        if not path or not blocks or not old_units:
            return None
        owners = sorted(
            old_units, key=lambda unit: int(unit.get("physical_sentence_start") or 0)
        )
        sentence_cursor = 0
        for unit in owners:
            spans = unit.get("document_spans") or ()
            if (
                unit.get("document_path") != path
                or len(spans) != 1
                or spans[0].get("document_path") != path
                or int(spans[0].get("physical_start") or 0) != sentence_cursor
            ):
                return None
            sentence_cursor = int(spans[0].get("physical_end") or 0)
            if sentence_cursor <= int(spans[0].get("physical_start") or 0):
                return None
        if sentence_cursor != self.get_block_sentence_count(article):
            return None

        first_blocks = self._article_blocks(owners[0])
        if not first_blocks:
            return None
        cursor = 0
        while cursor < len(blocks) and blocks[cursor] != first_blocks[0]:
            block = blocks[cursor]
            if block.type != BlockType.HEADING or block.sentences:
                return None
            cursor += 1
        prefix_length = cursor
        first_end = 0
        for owner_index, unit in enumerate(owners):
            for block in self._article_blocks(unit):
                if cursor >= len(blocks) or blocks[cursor] != block:
                    return None
                cursor += 1
            if owner_index == 0:
                first_end = cursor
        if cursor != len(blocks):
            return None
        if prefix_length:
            old = owners[0]
            restored = self._build_segment_article(
                article=article,
                segment_blocks=blocks[:first_end],
                title=str(old.get("title") or ""),
                href=str(old.get("href") or path),
                start_fragment=old.get("start_fragment"),
                end_fragment=old.get("end_fragment"),
                split_strategy=str(old.get("split_strategy") or "heading_fallback"),
                sentence_start=0,
                physical_sentence_count=sentence_cursor,
                heading_title=old.get("heading_title"),
                toc_href=old.get("toc_href"),
            )
            if restored is None:
                return None
            owners[0] = restored
        return owners

    def _recover_navigation_toc_range(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        selected: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """Recover a collapsed heading plan, without changing ordinary ranking."""
        metrics = selected.get("metrics") or {}
        if (
            package is None
            or not package.toc
            or selected.get("strategy") != "heading_fallback"
            or float(metrics.get("document_coverage_ratio") or 0) >= 0.5
            or float(metrics.get("sentence_coverage_ratio") or 0) >= 0.5
        ):
            return None

        # An explicit start must identify one physical document. A nested NCX
        # parent is not evidence that its child targets the same document.
        paths = [str(article.get("document_path") or "") for article in articles]
        migration_paths = [
            posixpath.normpath(unquote(path).replace("\\", "/").split("#", 1)[0])
            .lstrip("./")
            .casefold()
            for path in paths
        ]
        # Migration intentionally normalizes case/escapes. Refuse this recovery
        # if that would conflate distinct physical members or empty identities.
        if (
            not all(paths)
            or not all(migration_paths)
            or len(set(migration_paths)) != len(paths)
        ):
            return None
        alias_indexes: dict[str, set[int]] = {}
        for index, article in enumerate(articles):
            path = str(article.get("document_path") or "")
            if path:
                for alias in toc_path_aliases(path, package):
                    alias_indexes.setdefault(alias, set()).add(index)
        resolved: list[tuple[EpubTocItem, Optional[int], Optional[str]]] = []
        document_starts: set[int] = set()
        for item in self._iter_toc_items(list(package.toc)):
            path, fragment = self._split_toc_href(item.href)
            # Match the factory's directed lookup exactly. Expanding the TOC
            # path too can resolve a boundary the factory would then skip.
            indexes = (
                alias_indexes.get(posixpath.normpath(path.replace("\\", "/")), set())
                if path
                else set()
            )
            if len(indexes) > 1 or (fragment and len(indexes) != 1):
                return None
            index = next(iter(indexes), None)
            resolved.append((item, index, fragment))
            if index is not None and not fragment:
                document_starts.add(index)

        # Suppress only positively identified navigation fragments that have
        # their own explicit whole-document start. Genuine chapter fragments,
        # missing anchors and ambiguous ownership still refuse range recovery.
        filtered: list[EpubTocItem] = []
        suppressed = 0
        positions: dict[int, dict[str, int]] = {}
        for item, index, fragment in resolved:
            if fragment:
                if index is None or index not in document_starts:
                    return None
                blocks = self._article_blocks(articles[index])
                if index not in positions:
                    positions[index] = {}
                    for block_index, block in enumerate(blocks):
                        if block.source_fragment:
                            positions[index].setdefault(
                                block.source_fragment, block_index
                            )
                start = positions[index].get(
                    fragment, positions[index].get(unquote(fragment))
                )
                if start is None:
                    return None
                following = [
                    positions[index].get(value, positions[index].get(unquote(value)))
                    for _, other_index, value in resolved
                    if other_index == index and value
                ]
                end = min(
                    (
                        value
                        for value in following
                        if value is not None and value > start
                    ),
                    default=len(blocks),
                )
                if not self._is_navigation_toc_section(blocks, start, end, item.title):
                    return None
                suppressed += 1
                continue
            # Flatten only this private range view; the original package and
            # its hierarchy remain unchanged for every other strategy/report.
            filtered.append(replace(item, children=()))
        if not suppressed:
            return None
        recovered = self._build_toc_spine_candidate(
            articles,
            replace(package, toc=filtered),
            recover_navigation_suffixes=True,
        )
        if recovered is None:
            return None
        recovered_suffix_documents = int(
            (recovered.get("metrics") or {}).get(
                "recovered_navigation_suffix_document_count"
            )
            or 0
        )
        units = list(recovered["units"])
        old_paths = {
            str(span.get("document_path") or "")
            for unit in selected.get("units") or ()
            for span in unit.get("document_spans") or ()
        }
        navigation_labels: dict[str, list[str]] = {}
        for item, index, fragment in resolved:
            if fragment and index is not None:
                navigation_labels.setdefault(paths[index], []).append(item.title)
        path_indexes = {path: index for index, path in enumerate(paths)}
        preserved_navigation_paths: set[str] = set()
        preserved_continuation_documents = 0
        preserved_body_heading_paths: set[str] = set()
        preserved_body_heading_units = 0
        kept_units = []
        for unit in units:
            spans = unit.get("document_spans") or ()
            if spans:
                path = str(spans[0].get("document_path") or "")
                if path in old_paths and path in navigation_labels:
                    index = path_indexes[path]
                    article = articles[index]
                    blocks = self._article_blocks(article)
                    span_paths = [
                        str(span.get("document_path") or "") for span in spans
                    ]
                    suffix = articles[index + 1 : index + len(spans)]
                    toc_item = next(
                        (
                            item
                            for item, target, fragment in resolved
                            if target == index
                            and not fragment
                            and item.href == unit.get("toc_href")
                        ),
                        None,
                    )
                    if (
                        toc_item is not None
                        and unit.get("document_path") == path
                        and not unit.get("start_fragment")
                        and span_paths == paths[index : index + len(spans)]
                        and not old_paths.intersection(span_paths[1:])
                        and all(
                            int(span.get("physical_start") or 0) == 0
                            and int(span.get("physical_end") or 0)
                            == self.get_block_sentence_count(articles[index + offset])
                            for offset, span in enumerate(spans)
                        )
                        and any(
                            self._is_navigation_toc_section(
                                blocks, 0, len(blocks), label
                            )
                            for label in navigation_labels[path]
                        )
                    ):
                        # Keep every old navigation slice with its exact owner.
                        # A leading whole navigation page may share an official
                        # range with untargeted front/body continuation files:
                        # rebuild that COMPLETE contiguous suffix, never trim
                        # sentences or remove a middle/ambiguous physical page.
                        if suffix:
                            kept_units.append(
                                self._merge_article_units(suffix, toc_item, None)
                            )
                            preserved_continuation_documents += len(suffix)
                        preserved_navigation_paths.add(path)
                        continue
                elif (
                    path in old_paths
                    and len(spans) == 1
                    and unit.get("document_path") == path
                    and not unit.get("start_fragment")
                    and int(spans[0].get("physical_start") or 0) == 0
                    and int(spans[0].get("physical_end") or 0)
                    == self.get_block_sentence_count(articles[path_indexes[path]])
                ):
                    # A complete old heading partition already owns this one
                    # physical body. Retain those owners rather than replacing
                    # them with a differently titled whole-document unit.
                    # Partial/multi-document overlaps still refuse recovery.
                    owners = self._preserve_complete_heading_partition(
                        articles[path_indexes[path]],
                        [
                            old_unit
                            for old_unit in selected.get("units") or ()
                            if old_unit.get("document_path") == path
                        ],
                    )
                    if owners is not None:
                        kept_units.extend(owners)
                        preserved_body_heading_paths.add(path)
                        preserved_body_heading_units += len(owners)
                        continue
            kept_units.append(unit)
        if preserved_navigation_paths or preserved_body_heading_paths:
            if not kept_units:
                return None
            recovered = self._make_candidate("toc_spine_range", kept_units, package)
            units = list(recovered["units"])
        covered_paths = {
            str(span.get("document_path") or "")
            for unit in units
            for span in unit.get("document_spans") or ()
        }
        preserved = preserved_body_heading_units
        for old_unit in selected.get("units") or ():
            old_spans = old_unit.get("document_spans") or ()
            if str(old_unit.get("document_path") or "") in preserved_body_heading_paths:
                # The shared range predicate deliberately rejects repeated
                # physical paths. For this explicitly proven disjoint body
                # partition only, require one containing OWNER, not a synthetic
                # combined range. Final title/ownership validation still runs.
                owners = [
                    unit
                    for unit in units
                    if self._range_covers_fragment_units(
                        {"units": [unit]}, {"units": [old_unit]}
                    )
                ]
                if len(owners) != 1:
                    return None
                continue
            if self._range_covers_fragment_units(recovered, {"units": [old_unit]}):
                continue
            # An old selected navigation slice can be filtered out by the
            # ordinary whole-document policy. Keep it unchanged, but never
            # duplicate a partially covered document or lose its old anchors.
            if len(old_spans) != 1 or any(
                str(span.get("document_path") or "") in covered_paths
                for span in old_spans
            ):
                return None
            units.append(old_unit)
            preserved += 1
        if preserved:
            order = {
                str(article.get("document_path") or ""): index
                for index, article in enumerate(articles)
            }
            units.sort(
                key=lambda unit: (
                    order.get(str(unit.get("document_path") or ""), len(articles)),
                    int(
                        (unit.get("document_spans") or [{}])[0].get("physical_start")
                        or 0
                    ),
                )
            )
            recovered = self._make_candidate("toc_spine_range", units, package)

        # Physical containment alone does not prove migration ownership. A
        # partial old heading must still have a unique same-document/title
        # owner, rather than falling through to an unrelated global title.
        for old_unit in selected.get("units") or ():
            title = " ".join(str(old_unit.get("title") or "").casefold().split())
            matches = [
                unit
                for unit in recovered.get("units") or ()
                if unit.get("document_path") == old_unit.get("document_path")
                and " ".join(str(unit.get("title") or "").casefold().split()) == title
            ]
            if len(matches) != 1 or not self._range_covers_fragment_units(
                {"units": matches}, {"units": [old_unit]}
            ):
                return None
        recovered_metrics = recovered.get("metrics") or {}
        if (
            int(recovered_metrics.get("useful_unit_count") or 0) < 3
            or float(recovered_metrics.get("document_coverage_ratio") or 0) < 0.9
            or float(recovered_metrics.get("sentence_coverage_ratio") or 0) < 0.9
            or float(recovered_metrics.get("sentence_overflow_ratio") or 0) > 0.05
            or set(recovered.get("warnings") or ()).intersection(
                {"weak_toc", "collapsed_units"}
            )
        ):
            return None
        recovered["warnings"] = sorted(
            {*recovered.get("warnings", []), "navigation_toc_range_recovered"}
        )
        recovered_metrics["suppressed_navigation_fragment_count"] = suppressed
        recovered_metrics["recovered_navigation_suffix_document_count"] = (
            recovered_suffix_documents
        )
        recovered_metrics["preserved_heading_unit_count"] = preserved
        recovered_metrics["preserved_navigation_document_count"] = len(
            preserved_navigation_paths
        )
        recovered_metrics["preserved_body_heading_document_count"] = len(
            preserved_body_heading_paths
        )
        recovered_metrics["preserved_navigation_continuation_document_count"] = (
            preserved_continuation_documents
        )
        return recovered

    def _locate_retained_heading_owners(
        self,
        articles: List[Dict[str, Any]],
        offsets: List[int],
        units: List[Dict[str, Any]],
        *,
        allow_empty_heading: bool = False,
    ) -> Optional[List[tuple[int, int, Dict[str, Any]]]]:
        paths = {
            str(article.get("document_path") or ""): index
            for index, article in enumerate(articles)
        }
        retained = []
        for unit in units:
            spans = unit.get("document_spans") or ()
            path = str(unit.get("document_path") or "")
            if (
                len(spans) != 1
                or path not in paths
                or spans[0].get("document_path") != path
            ):
                return None
            index = paths[path]
            blocks = self._article_blocks(articles[index])
            owned = self._article_blocks(unit)
            prefix = self._recovery_sentence_prefix(blocks)
            span = spans[0]
            start = int(span.get("physical_start") or 0)
            end = int(span.get("physical_end") or 0)
            count = self.get_block_sentence_count(unit)
            if (
                not owned
                or count < 0
                or (
                    count == 0
                    and not (
                        allow_empty_heading
                        and owned[0].type == BlockType.HEADING
                        and unit.get("start_fragment")
                    )
                )
                or end - start != count
                or int(span.get("logical_start") or 0) != 0
                or int(span.get("logical_end") or 0) != count
                or span.get("sentence_anchor_digest")
                != self._sentence_anchor_digest(owned)
            ):
                return None
            matches = [
                begin
                for begin in range(len(blocks))
                if begin + len(owned) <= len(blocks)
                and prefix[begin] == start
                and prefix[begin + len(owned)] == end
                and all(
                    blocks[begin + offset] == block
                    for offset, block in enumerate(owned)
                )
            ]
            if len(matches) != 1:
                return None
            begin = offsets[index] + matches[0]
            retained.append((begin, begin + len(owned), unit))
        retained.sort(key=lambda value: value[0])
        if any(first[1] > second[0] for first, second in zip(retained, retained[1:])):
            return None
        return retained

    @staticmethod
    def _recovery_sentence_prefix(blocks: Sequence[ContentBlock]) -> List[int]:
        prefix = [0]
        for block in blocks:
            prefix.append(
                prefix[-1]
                + (
                    len(block.sentences or ())
                    if block.type == BlockType.PARAGRAPH
                    else 0
                )
            )
        return prefix

    def _recovery_interval_pieces(
        self,
        articles: List[Dict[str, Any]],
        offsets: List[int],
        begin: int,
        end: int,
        *,
        sentence_offsets: Optional[Dict[tuple[int, int], int]] = None,
    ) -> List[Dict[str, Any]]:
        pieces = []
        for index, article in enumerate(articles):
            if offsets[index + 1] <= begin or offsets[index] >= end:
                continue
            blocks = self._article_blocks(article)
            start = max(begin - offsets[index], 0)
            stop = min(end - offsets[index], len(blocks))
            if sentence_offsets is None:
                prefix = self._recovery_sentence_prefix(blocks)
                sentence_start, physical_count = prefix[start], prefix[-1]
            else:
                sentence_start = sentence_offsets.get((index, start))
                physical_count = sentence_offsets.get((index, len(blocks)))
                if sentence_start is None or physical_count is None:
                    return []
            piece = self._build_segment_article(
                article=article,
                segment_blocks=blocks[start:stop],
                title=str(article.get("title") or ""),
                href=str(article.get("document_path") or ""),
                start_fragment=None,
                end_fragment=None,
                split_strategy="toc_spine_range",
                sentence_start=sentence_start,
                physical_sentence_count=physical_count,
                for_merge=True,
            )
            if piece is not None:
                pieces.append(piece)
        return pieces

    def _recover_short_authored_toc_sections(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        selected: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """Keep short authored children inside a proved parent, not a sibling.

        Ordinary candidate scoring and standalone admission remain unchanged.
        Complete old digest spans and new complements partition each recovered
        owner; unit-level learning conflicts still refuse atomic activation.
        """
        if (
            package is None
            or not package.toc
            or selected.get("strategy") != "toc_fragment"
            or selected.get("corroborated_mixed_toc")
            or float(
                (selected.get("metrics") or {}).get("sentence_coverage_ratio") or 0
            )
            >= 1
        ):
            return None
        paths = [str(article.get("document_path") or "") for article in articles]
        identities = [
            posixpath.normpath(unquote(path).replace("\\", "/").split("#", 1)[0])
            .lstrip("./")
            .casefold()
            for path in paths
        ]
        if not all(identities) or len(set(identities)) != len(paths):
            return None

        records = {}
        by_href = {}

        def visit(items, ancestors=()):
            for ordinal, item in enumerate(items):
                key = ancestors + (ordinal,)
                records[key] = item
                by_href.setdefault(item.href, []).append(key)
                visit(list(item.children), key)

        visit(list(package.toc))

        def title_key(value):
            return " ".join(str(value or "").split()).casefold()

        def heading_at(source, fragment, title):
            aliases = {fragment, unquote(fragment)}
            matches = [
                block
                for block in self._article_blocks(source)
                if block.source_fragment in aliases
            ]
            if len(matches) != 1:
                return None
            block = matches[0]
            if (
                block.type != BlockType.HEADING
                or block.level not in {1, 2, 3}
                or title_key(block.text) != title_key(title)
            ):
                return None
            return block

        def physically_contains(parent_source, parent_heading, source):
            parent_positions = [
                index
                for index, item in enumerate(package.spine)
                if self._same_epub_path(
                    item.normalized_path,
                    str(parent_source.get("document_path") or ""),
                    package,
                )
            ]
            source_positions = [
                index
                for index, item in enumerate(package.spine)
                if self._same_epub_path(
                    item.normalized_path,
                    str(source.get("document_path") or ""),
                    package,
                )
            ]
            if (
                len(parent_positions) != 1
                or len(source_positions) != 1
                or parent_positions[0] > source_positions[0]
            ):
                return False
            for position in range(parent_positions[0], source_positions[0] + 1):
                item = package.spine[position]
                matches = [
                    article
                    for article in articles
                    if self._same_epub_path(
                        item.normalized_path,
                        str(article.get("document_path") or ""),
                        package,
                    )
                ]
                if (
                    not item.linear
                    or len(matches) != 1
                    or matches[0].get("is_toc")
                    or self._is_front_matter_unit(matches[0])
                    or matches[0].get("content_profile") != "prose"
                ):
                    return False
                blocks = self._article_blocks(matches[0])
                begin = 0
                if position == parent_positions[0]:
                    positions = [
                        index
                        for index, block in enumerate(blocks)
                        if block == parent_heading
                    ]
                    if len(positions) != 1:
                        return False
                    if matches[0] is source and positions[0] != 0:
                        return False
                    begin = positions[0] + 1
                # TOC ancestry cannot move a child before its real parent or
                # past another physical heading that closes that parent.
                if any(
                    block.type == BlockType.HEADING
                    and (block.level is None or block.level <= parent_heading.level)
                    for block in blocks[begin:]
                ):
                    return False
            return True

        old_units = list(selected.get("units") or ())
        replacements = {}
        recovered_sections = recovered_sentences = matched_added = 0
        for source, path in zip(articles, paths, strict=True):
            if (
                source.get("is_toc")
                or self._is_front_matter_unit(source)
                or source.get("content_profile") != "prose"
            ):
                continue
            spine_items = [
                item
                for item in package.spine
                if self._same_epub_path(item.normalized_path, path, package)
            ]
            if len(spine_items) != 1 or not spine_items[0].linear:
                continue
            old = [unit for unit in old_units if unit.get("document_path") == path]
            if len(old) < 2 or any(
                len(unit.get("document_spans") or ()) != 1
                or unit["document_spans"][0].get("document_path") != path
                for unit in old
            ):
                continue
            parts = self._split_article_by_toc_fragments(
                source, package, retain_short_for_recovery=True
            )
            short = [
                part for part in parts if 0 < self.get_block_sentence_count(part) < 3
            ]
            if not short:
                continue
            targets = [by_href.get(part.get("toc_href"), []) for part in parts]
            if any(len(keys) != 1 for keys in targets):
                continue
            keys = [values[0] for values in targets]
            declared = [
                key
                for key, item in records.items()
                if self._same_epub_path(
                    self._split_toc_href(item.href)[0], path, package
                )
            ]
            if len(declared) != len(keys) or set(declared) != set(keys):
                # An unresolved/duplicate target is not an authored interval.
                continue
            common = keys[0]
            while common and any(key[: len(common)] != common for key in keys):
                common = common[:-1]
            parent = records.get(common)
            if (
                parent is None
                or not parent.children
                or self._is_generated_title(parent.title)
                or self._is_navigation_title(parent.title)
                or self._is_filename_like_title(parent.title)
                or any(
                    key != common and (key[:-1] != common or records[key].children)
                    for key in keys
                )
            ):
                continue
            parent_path, parent_fragment = self._split_toc_href(parent.href)
            parent_sources = [
                article
                for article in articles
                if self._same_epub_path(
                    parent_path, str(article.get("document_path") or ""), package
                )
            ]
            if (
                len(parent_sources) != 1
                or not parent_fragment
                or parent_sources[0].get("is_toc")
                or self._is_front_matter_unit(parent_sources[0])
            ):
                continue
            parent_heading = heading_at(
                parent_sources[0], parent_fragment, parent.title
            )
            if parent_heading is None or not physically_contains(
                parent_sources[0], parent_heading, source
            ):
                continue
            if parent_sources[0] is source and keys[0] != common:
                continue
            valid = True
            for part, key in zip(parts, keys, strict=True):
                item = records[key]
                target_path, fragment = self._split_toc_href(item.href)
                owners = [
                    article
                    for article in articles
                    if self._same_epub_path(
                        target_path, str(article.get("document_path") or ""), package
                    )
                ]
                blocks = self._article_blocks(part)
                if (
                    len(owners) != 1
                    or owners[0] is not source
                    or not fragment
                    or not blocks
                    or heading_at(source, fragment, item.title) != blocks[0]
                    or self._is_generated_title(item.title)
                    or self._is_navigation_title(item.title)
                    or self._is_filename_like_title(item.title)
                    or (key != common and blocks[0].level <= parent_heading.level)
                ):
                    valid = False
                    break
            if not valid or any(
                block.type == BlockType.PARAGRAPH
                and (
                    block.list_kind
                    or block.white_space == "pre"
                    or block.semantic_role not in {None, "p", "div"}
                    or any(span.kind == "link" for span in block.inline_spans)
                )
                for part in short
                for block in self._article_blocks(part)
            ):
                continue
            blocks = self._article_blocks(source)
            if any(
                left != right
                for left, right in zip_longest(
                    blocks,
                    chain.from_iterable(self._article_blocks(part) for part in parts),
                )
            ):
                continue
            retained = [
                part for part in parts if self.get_block_sentence_count(part) >= 3
            ]
            if len(retained) != len(old) or any(
                any(
                    before.get(field) != after.get(field)
                    for field in (
                        "title",
                        "toc_href",
                        "start_fragment",
                        "end_fragment",
                        "sentence_anchor_digest",
                        "physical_sentence_start",
                        "physical_sentence_end",
                        "document_spans",
                    )
                )
                or any(
                    left != right
                    for left, right in zip_longest(
                        self._article_blocks(before), self._article_blocks(after)
                    )
                )
                for before, after in zip(old, retained)
            ):
                continue
            if (
                self._locate_retained_heading_owners([source], [0, len(blocks)], old)
                is None
            ):
                continue
            spans = []
            cursor = 0
            for part in parts:
                count = self.get_block_sentence_count(part)
                evidence = part.get("document_spans") or ()
                if (
                    len(evidence) != 1
                    or evidence[0].get("physical_end") != cursor + count
                    or evidence[0].get("physical_start") != cursor
                ):
                    valid = False
                    break
                if count:
                    spans.append(
                        {
                            **evidence[0],
                            "logical_start": cursor,
                            "logical_end": cursor + count,
                        }
                    )
                cursor += count
            if not valid or cursor != self.get_block_sentence_count(source):
                continue
            first_fragment = parts[0].get("start_fragment")
            owner = self._merge_article_units(
                parts,
                EpubTocItem(
                    id=parent.id, title=parent.title, href=parts[0]["toc_href"]
                ),
                first_fragment,
            )
            owner["document_spans"] = spans
            owner["split_strategy"] = "toc_authored_parent"
            replacements[path] = owner
            recovered_sections += len(short)
            recovered_sentences += sum(
                self.get_block_sentence_count(part) for part in short
            )
            matched_added += len(parts) - len(old)
        if not replacements:
            return None
        units = []
        emitted = set()
        for unit in old_units:
            path = str(unit.get("document_path") or "")
            if path not in replacements:
                units.append(unit)
            elif path not in emitted:
                units.append(replacements[path])
                emitted.add(path)
        previous = selected.get("metrics") or {}
        extra = {
            key: previous[key]
            for key in (
                "toc_fragment_count",
                "matched_fragment_count",
                "whole_document_toc_entry_count",
                "fragment_match_rate",
            )
            if key in previous
        }
        extra.update(
            recovered_short_authored_section_count=recovered_sections,
            recovered_short_authored_sentence_count=recovered_sentences,
            recovered_authored_parent_document_count=len(replacements),
        )
        extra["matched_fragment_count"] = (
            int(previous.get("matched_fragment_count") or 0) + matched_added
        )
        extra["fragment_match_rate"] = extra["matched_fragment_count"] / max(
            int(previous.get("toc_fragment_count") or 0), 1
        )
        result = self._make_candidate(
            "toc_fragment", units, package, extra_metrics=extra
        )
        if len(result["units"]) != len(units) or float(
            result["metrics"].get("sentence_overflow_ratio") or 0
        ) > float(previous.get("sentence_overflow_ratio") or 0):
            return None
        result["warnings"] = sorted(
            {
                *result["warnings"],
                *selected.get("warnings", []),
                "short_authored_toc_sections_recovered",
            }
        )
        return result

    def _recover_strong_paragraph_sections(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        selected: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """Recover a sparse, bookended title series without reinterpreting bold prose.

        This is a last-resort canonical-content heuristic, not CSS classification
        or an official TOC. Keep covers, leading matter and converter continuations;
        never change source blocks, ordinary heading admission or candidate scores.
        """
        warnings = set(selected.get("warnings") or ())
        if (
            package is None
            or selected.get("strategy") != "spine_fallback"
            or not {"weak_toc", "giant_unit"} <= warnings
            or self._classify_parse_quality(selected) != "degraded"
            or any(
                not self._is_generated_title(item.title)
                and not self._is_navigation_title(item.title)
                and not self._is_filename_like_title(item.title)
                for item in self._iter_toc_items(list(package.toc or ()))
            )
        ):
            return None

        paths = [str(article.get("document_path") or "") for article in articles]
        identities = [
            posixpath.normpath(unquote(path).replace("\\", "/").split("#", 1)[0])
            .lstrip("./")
            .casefold()
            for path in paths
        ]
        if not all(paths) or not all(identities) or len(set(identities)) != len(paths):
            return None
        sources = dict(zip(paths, articles))
        old_units = list(selected.get("units") or ())
        old_paths = [str(unit.get("document_path") or "") for unit in old_units]
        if (
            not old_paths
            or len(set(old_paths)) != len(old_paths)
            or any(path not in sources for path in old_paths)
        ):
            return None
        body_positions = [
            i
            for i, path in enumerate(old_paths)
            if sources[path].get("content_profile") == "prose"
        ]
        if not body_positions or body_positions != list(
            range(body_positions[0], body_positions[-1] + 1)
        ):
            return None
        body = [sources[old_paths[i]] for i in body_positions]
        positions = {path: index for index, path in enumerate(paths)}
        source_positions = [
            positions[str(article["document_path"])] for article in body
        ]
        if source_positions != list(
            range(source_positions[0], source_positions[-1] + 1)
        ):
            return None
        indexes = [article.get("spine_index") for article in body]
        if any(type(index) is not int for index in indexes) or any(
            left >= right for left, right in zip(indexes, indexes[1:])
        ):
            return None
        offsets = [0]
        boundaries = []
        sentence_offsets = {}
        for source_index, article in enumerate(body):
            blocks = self._article_blocks(article)
            sentence_cursor = 0
            sentence_offsets[source_index, 0] = 0
            for index, block in enumerate(blocks):
                if block.type != BlockType.PARAGRAPH:
                    continue
                sentence_start = sentence_cursor
                paragraph_count = len(block.sentences or ())
                sentence_cursor += paragraph_count
                spans = block.inline_spans or ()
                sentence_spans = block.sentence_spans or ()
                if not sentence_spans:
                    if any(span.kind == "strong" and span.start == 0 for span in spans):
                        return None
                    continue
                extent = sentence_spans[len(sentence_spans) - 1].end
                if not any(
                    span.kind == "strong" and span.start == 0 and span.end == extent
                    for span in spans
                ):
                    continue
                # Inspect only a short, single-sentence possible title. Ordinary
                # body text (including giant Scratch-backed paragraphs) stays lazy.
                if (
                    len(spans) != 1
                    or len(sentence_spans) != 1
                    or extent > 120
                    or block.list_kind
                    or block.white_space == "pre"
                    or block.semantic_role not in {None, "p", "div"}
                ):
                    return None
                text = str(block.text or "")
                title = " ".join(text.split())
                first_letter = next((char for char in title if char.isalpha()), "")
                if (
                    not title
                    or len(title) > 120
                    or len(title.split()) > 12
                    or not first_letter.isupper()
                    or title[0] in "\"'\u2018\u2019\u201c\u201d\u00ab\u00bb"
                    or title[-1] in ".!?;:\u3002\uff01\uff1f"
                    or block.list_kind
                    or block.white_space == "pre"
                    or block.semantic_role not in {None, "p", "div"}
                    or len(spans) != 1
                    or len(block.sentences or ()) != 1
                    or len(sentence_spans) != 1
                    or sentence_spans[0].start != 0
                    or sentence_spans[0].end != len(text)
                    or self._is_generated_title(title)
                    or self._is_navigation_title(title)
                    or self._is_filename_like_title(title)
                ):
                    return None
                boundaries.append((offsets[-1] + index, title))
                sentence_offsets[source_index, index] = sentence_start
                # Bound an optional heuristic, not the size of supported books.
                if len(boundaries) > 256:
                    return None
            offsets.append(offsets[-1] + len(blocks))
            sentence_offsets[source_index, len(blocks)] = sentence_cursor
        titles = [title.casefold() for _, title in boundaries]
        if (
            len(boundaries) < 5
            or len(set(titles)) != len(titles)
            or titles[0] != "prologue"
            or titles[-1] != "epilogue"
            or boundaries[0][0] >= offsets[1]
            or boundaries[-1][0] < offsets[-2]
        ):
            return None

        # Expensive ownership/digest checks belong only to a complete cohort,
        # not every otherwise degraded book that has no styled-title evidence.
        physical_anchors = {}
        for unit, path in zip(old_units, old_paths, strict=True):
            source = sources[path]
            count = self.get_block_sentence_count(source)
            whole_digest = self._sentence_anchor_digest(self._article_blocks(source))
            spans = unit.get("document_spans") or ()
            source_spans = source.get("document_spans") or ()
            if (
                len(spans) != 1
                or len(source_spans) != 1
                or spans[0] != source_spans[0]
                or spans[0].get("document_path") != path
                or spans[0].get("physical_start") != 0
                or spans[0].get("physical_end") != count
                or spans[0].get("logical_start") != 0
                or spans[0].get("logical_end") != count
                or spans[0].get("sentence_anchor_digest") != whole_digest
                or self.get_block_sentence_count(unit) != count
                or any(
                    left != right
                    for left, right in zip_longest(
                        self._article_blocks(source), self._article_blocks(unit)
                    )
                )
            ):
                return None
            physical_anchors[path] = (count, whole_digest)
        for article in body:
            items = [
                item
                for item in package.spine
                if self._same_epub_path(
                    item.normalized_path, str(article["document_path"]), package
                )
            ]
            if len(items) != 1 or not items[0].linear or article.get("is_toc"):
                return None

        recovered = []
        starts = [begin for begin, _ in boundaries]
        if starts[0]:
            prefix = self._recovery_interval_pieces(
                body, offsets, 0, starts[0], sentence_offsets=sentence_offsets
            )
            count = sum(self.get_block_sentence_count(piece) for piece in prefix)
            if 0 < count < 3:
                return None
            if count:
                recovered.append(
                    self._merge_article_units(
                        prefix,
                        EpubTocItem(
                            "",
                            str(body[0].get("title") or ""),
                            str(body[0]["document_path"]),
                        ),
                        None,
                    )
                )
            else:
                # Only zero-sentence leading context can join the first label.
                starts[0] = 0
        for ordinal, ((_, title), begin) in enumerate(
            zip(boundaries, starts, strict=True)
        ):
            end = starts[ordinal + 1] if ordinal + 1 < len(starts) else offsets[-1]
            pieces = self._recovery_interval_pieces(
                body, offsets, begin, end, sentence_offsets=sentence_offsets
            )
            if not pieces:
                return None
            ordinary_blocks = ordinary_sentences = 0
            cursor = begin
            for piece in pieces:
                for block in self._article_blocks(piece):
                    position = cursor
                    cursor += 1
                    if position <= boundaries[ordinal][0]:
                        continue
                    if (
                        block.type == BlockType.HEADING
                        or block.semantic_role == "heading"
                    ):
                        return None
                    if (
                        block.type != BlockType.PARAGRAPH
                        or block.list_kind
                        or block.white_space == "pre"
                        or block.semantic_role not in {None, "p", "div"}
                    ):
                        continue
                    sentence_spans = block.sentence_spans or ()
                    if (
                        sentence_spans
                        and sentence_spans[len(sentence_spans) - 1].end <= 120
                        and self._is_chapter_heading_candidate(str(block.text or ""))
                    ):
                        return None
                    unlinked = sum(
                        not any(
                            span.kind == "link"
                            and span.start < sentence.end
                            and span.end > sentence.start
                            for span in block.inline_spans
                        )
                        for sentence in block.sentence_spans
                    )
                    ordinary_blocks += bool(unlinked)
                    ordinary_sentences += unlinked
            if ordinary_blocks < 8 or ordinary_sentences < 24:
                return None
            unit = self._merge_article_units(
                pieces, EpubTocItem("", title, str(pieces[0]["document_path"])), None
            )
            unit.pop("toc_href", None)
            unit.update(
                title=title,
                heading_title=title,
                split_strategy="strong_paragraph_sections",
            )
            recovered.append(unit)
        # Prefix metadata is not an invented official TOC target either.
        for unit in recovered:
            unit.pop("toc_href", None)
            unit["split_strategy"] = "strong_paragraph_sections"
        units = [
            *old_units[: body_positions[0]],
            *recovered,
            *old_units[body_positions[-1] + 1 :],
        ]
        if any(
            left != right
            for left, right in zip_longest(
                chain.from_iterable(self._article_blocks(unit) for unit in old_units),
                chain.from_iterable(self._article_blocks(unit) for unit in units),
            )
        ):
            return None
        # Fragment digests cannot certify a repartitioned document on their own.
        # Exact source/block tiling above permits the existing migration reader
        # to prove the complete unchanged physical sentence layout once per doc.
        for unit in recovered:
            for span in unit.get("document_spans") or ():
                proof = physical_anchors.get(str(span.get("document_path") or ""))
                if proof is None:
                    return None
                span["physical_document_sentence_count"] = proof[0]
                span["physical_document_sentence_anchor_digest"] = proof[1]
        result = self._make_candidate(
            "heading_fallback",
            units,
            package,
            extra_metrics={"recovered_strong_paragraph_section_count": len(boundaries)},
        )
        if (
            len(result["units"]) != len(units)
            or result["metrics"].get("total_sentence_count")
            != selected["metrics"].get("total_sentence_count")
            or float(result["metrics"].get("sentence_overflow_ratio") or 0) > 0
            or self._classify_parse_quality(result)
            not in {"ready", "ready_with_warnings"}
        ):
            return None
        result["warnings"] = sorted(
            {*result["warnings"], "strong_paragraph_sections_recovered"}
        )
        return result

    def _recover_toc_continuations(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        selected: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """Complete unheaded file continuations without replacing chapter owners."""
        metrics = selected.get("metrics") or {}
        old_units = list(selected.get("units") or ())
        strategy = selected.get("strategy")
        numeric_boundaries: Optional[set[tuple[int, int]]] = None
        if strategy == "heading_fallback":
            numbers = []
            for unit in old_units:
                match = re.fullmatch(
                    r"chapter\s+([1-9][0-9]*)",
                    " ".join(str(unit.get("title") or "").casefold().split()),
                )
                numbers.append(int(match[1]) if match else None)
            if len(numbers) < 3 or numbers != list(range(1, len(numbers) + 1)):
                # Mixed chapter/page headings need not form a whole-book
                # CHAPTER 1..N family. Admit only a bare-number file boundary:
                # its successor must be the next owner or a short trailing
                # numeric label before a named chapter. Prove that locally.
                # This cheap gate avoids ownership scans for unrelated books.
                numeric_boundaries = set()
                for left, right in zip(old_units, old_units[1:]):
                    previous = str(left.get("title") or "").strip()
                    following = str(right.get("title") or "").strip()
                    if (
                        re.fullmatch(r"[1-9][0-9]*", previous)
                        and (
                            (
                                re.fullmatch(r"[1-9][0-9]*", following)
                                and int(following) == int(previous) + 1
                            )
                            or re.fullmatch(
                                r"chapter\s+[1-9][0-9]*", following, re.IGNORECASE
                            )
                        )
                        and left.get("document_path")
                        and right.get("document_path")
                        and left["document_path"] != right["document_path"]
                    ):
                        numeric_boundaries.add((id(left), id(right)))
                if not numeric_boundaries:
                    return None
        if (
            package is None
            or strategy not in {"toc_fragment", "heading_fallback"}
            or len(old_units) < 2
            or (
                strategy == "toc_fragment"
                and (
                    not package.toc
                    or set(selected.get("warnings") or ()).intersection(
                        {"weak_toc", "collapsed_units", "low_fragment_match_rate"}
                    )
                )
            )
        ):
            return None
        paths = [str(article.get("document_path") or "") for article in articles]
        identities = [
            posixpath.normpath(unquote(path).replace("\\", "/").split("#", 1)[0])
            .lstrip("./")
            .casefold()
            for path in paths
        ]
        indexes = [article.get("spine_index") for article in articles]
        if (
            not all(paths)
            or not all(identities)
            or len(set(identities)) != len(paths)
            or any(
                type(index) is not int
                or not 0 <= index < len(package.spine)
                or not self._same_epub_path(
                    package.spine[index].normalized_path, path, package
                )
                or package.spine[index].linear is not True
                for path, index in zip(paths, indexes)
            )
            or any(a >= b for a, b in zip(indexes, indexes[1:]))
        ):
            return None
        selected_paths = {
            span.get("document_path")
            for unit in old_units
            for span in unit.get("document_spans") or ()
        }
        missing = set(paths) - selected_paths
        targets = {}
        for item in self._iter_toc_items(list(package.toc)):
            path, fragment = self._split_toc_href(item.href)
            for actual in paths:
                if self._same_epub_path(path, actual, package):
                    targets.setdefault(actual, set()).update(
                        (fragment, unquote(fragment)) if fragment else (None,)
                    )
        offsets = [0]
        for article in articles:
            offsets.append(offsets[-1] + len(self._article_blocks(article)))
        owners = self._locate_retained_heading_owners(articles, offsets, old_units)
        if (
            not owners
            or len(owners) != len(old_units)
            or any(owner[2] is not unit for owner, unit in zip(owners, old_units))
        ):
            return None

        path_indexes = {path: index for index, path in enumerate(paths)}
        original_units = list(old_units)
        original_ids = {id(unit) for unit in original_units}
        # Judge a TOC chapter's length after joining its physical-file cut.
        with_tails = []
        for ordinal, owner in enumerate(owners):
            with_tails.append(owner[2])
            index = path_indexes[str(owner[2]["document_path"])]
            if ordinal + 1 == len(owners):
                continue
            following = owners[ordinal + 1]
            if (
                owner[1] >= offsets[index + 1]
                or following[0] <= offsets[index + 1]
                or path_indexes[str(following[2]["document_path"])] != index + 1
            ):
                continue
            for tail in self._split_article_by_toc_fragments(
                articles[index], package, retain_short_for_recovery=True
            ):
                blocks = self._article_blocks(tail)
                if (
                    not 0 <= self.get_block_sentence_count(tail) < 3
                    or not tail.get("start_fragment")
                    or self._is_front_matter_unit(tail)
                    or not blocks
                    or blocks[0].type != BlockType.HEADING
                ):
                    continue
                located = self._locate_retained_heading_owners(
                    articles, offsets, [tail], allow_empty_heading=True
                )
                if (
                    located
                    and located[0][0] >= owner[1]
                    and located[0][1] == offsets[index + 1]
                ):
                    with_tails.append(tail)
        if len(with_tails) != len(old_units):
            old_units = with_tails
            owners = self._locate_retained_heading_owners(
                articles, offsets, old_units, allow_empty_heading=True
            )
            if not owners or any(
                owner[2] is not unit for owner, unit in zip(owners, old_units)
            ):
                return None
        recovered_units = []
        recovered_blocks = 0
        recovered_paths = set()
        unresolved_gaps = 0
        for ordinal, (begin, end, old) in enumerate(owners):
            stop = owners[ordinal + 1][0] if ordinal + 1 < len(owners) else offsets[-1]
            source_index = path_indexes[str(old["document_path"])]
            if numeric_boundaries is not None and (
                ordinal + 1 == len(owners)
                or (id(old), id(owners[ordinal + 1][2])) not in numeric_boundaries
                or path_indexes[str(owners[ordinal + 1][2]["document_path"])]
                != source_index + 1
            ):
                if id(old) in original_ids:
                    recovered_units.append(old)
                continue
            # Same-file gaps may contain deliberately short authored sections.
            # This repair only joins a chapter cut at a physical file boundary.
            if end == stop or end != offsets[source_index + 1]:
                if id(old) in original_ids:
                    recovered_units.append(old)
                continue
            gap_indexes = [
                index
                for index in range(source_index + 1, len(articles))
                if offsets[index] < stop and offsets[index + 1] > end
            ]
            if not gap_indexes or any(
                indexes[index] != indexes[index - 1] + 1
                or articles[index].get("is_toc")
                or self._is_front_matter_unit(articles[index])
                or articles[index].get("content_profile") != "prose"
                or (paths[index] in missing and paths[index] in targets)
                for index in gap_indexes
            ):
                if id(old) in original_ids:
                    recovered_units.append(old)
                unresolved_gaps += 1
                continue
            # A zero-sentence part label belongs outside the preceding chapter.
            final_index = gap_indexes[-1]
            final_blocks = self._article_blocks(articles[final_index])
            local_stop = stop - offsets[final_index]
            while local_stop and final_blocks[local_stop - 1].type == BlockType.HEADING:
                local_stop -= 1
            if numeric_boundaries is not None:
                successor = str(int(str(old.get("title") or "").strip()) + 1)
                next_title = str(owners[ordinal + 1][2].get("title") or "").strip()
                if next_title != successor:
                    marker = final_blocks[local_stop - 1] if local_stop else None
                    if (
                        marker is None
                        or marker.type != BlockType.PARAGRAPH
                        or str(marker.text or "").strip() != successor
                        or len(marker.sentences or ()) > 1
                    ):
                        if id(old) in original_ids:
                            recovered_units.append(old)
                        unresolved_gaps += 1
                        continue
                    # This already-unselected page label precedes the new
                    # chapter; do not make it a learning sentence in the old
                    # owner. Only the genuine leading prose crosses the seam.
                    local_stop -= 1
            gap_stop = offsets[final_index] + local_stop
            pieces = self._recovery_interval_pieces(articles, offsets, end, gap_stop)
            if not pieces or any(
                block.type == BlockType.HEADING
                or self._is_chapter_heading_candidate(str(block.text or ""))
                or (
                    block.source_fragment
                    and block.source_fragment
                    in targets.get(str(piece.get("document_path") or ""), set())
                )
                for piece in pieces
                for block in self._article_blocks(piece)
            ):
                if id(old) in original_ids:
                    recovered_units.append(old)
                unresolved_gaps += 1
                continue
            unit = self._merge_article_units(
                [old, *pieces],
                EpubTocItem(
                    id="",
                    title=str(old.get("title") or ""),
                    href=str(
                        old.get("toc_href")
                        or old.get("href")
                        or old.get("document_path")
                        or ""
                    ),
                ),
                old.get("start_fragment"),
            )
            old_span = old["document_spans"][0]
            if id(old) not in original_ids and self.get_block_sentence_count(unit) < 3:
                continue
            if (
                id(old) in original_ids
                and unit.get("progress_unit") != old.get("progress_unit")
            ) or any(
                unit["document_spans"][0].get(field) != old_span.get(field)
                for field in (
                    "document_path",
                    "physical_start",
                    "physical_end",
                    "sentence_anchor_digest",
                    "logical_start",
                    "logical_end",
                )
            ):
                return None
            unit["document_spans"][0] = dict(old_span)
            expected = chain.from_iterable(
                self._article_blocks(piece) for piece in [old, *pieces]
            )
            sentinel = object()
            for block in self._article_blocks(unit):
                if block != next(expected, sentinel):
                    return None
            if next(expected, sentinel) is not sentinel:
                return None
            if old.get("heading_title") is not None:
                unit["heading_title"] = old["heading_title"]
            recovered_units.append(unit)
            recovered_blocks += gap_stop - end
            recovered_paths.update(piece["document_path"] for piece in pieces)
        if not recovered_blocks:
            return None
        extra = {
            key: metrics[key]
            for key in (
                "toc_fragment_count",
                "matched_fragment_count",
                "whole_document_toc_entry_count",
                "fragment_match_rate",
            )
            if key in metrics
        }
        if (
            len(recovered_units) > len(original_units)
            and "matched_fragment_count" in extra
        ):
            extra["matched_fragment_count"] += len(recovered_units) - len(
                original_units
            )
            extra["fragment_match_rate"] = extra["matched_fragment_count"] / max(
                int(extra.get("toc_fragment_count") or 0), 1
            )
        extra.update(
            recovered_continuation_document_count=len(recovered_paths),
            preserved_fragment_unit_count=len(original_units),
            recovered_continuation_block_count=recovered_blocks,
            unresolved_continuation_gap_count=unresolved_gaps,
            unowned_leading_block_count=owners[0][0],
            unowned_leading_sentence_count=sum(
                len(block.sentences or ())
                for i, article in enumerate(articles)
                if offsets[i] < owners[0][0]
                for block in self._article_blocks(article)[
                    : max(0, owners[0][0] - offsets[i])
                ]
                if block.type == BlockType.PARAGRAPH
            ),
        )
        result = self._make_candidate(
            strategy, recovered_units, package, extra_metrics=extra
        )
        if (
            len(result["units"]) < len(original_units)
            or float(result["metrics"].get("sentence_overflow_ratio") or 0) > 0
        ):
            return None
        result["warnings"] = sorted(
            {
                *result["warnings"],
                (
                    "toc_continuations_recovered"
                    if strategy == "toc_fragment"
                    else "heading_continuations_recovered"
                ),
                *(["unresolved_toc_continuations"] if unresolved_gaps else []),
            }
        )
        return result

    def _recover_spaced_numbered_sections(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        selected: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """Recover a complete numbered/POV cohort, not arbitrary spaced digits.

        This optional final repair leaves ordinary heading recognition unchanged.
        """
        old_units = list(selected.get("units") or ())
        if (
            package is None
            or selected.get("strategy") != "heading_fallback"
            or self._classify_parse_quality(selected) != "degraded"
            or not {"numeric_sequence_anomaly", "giant_unit"}
            <= set(selected.get("warnings") or ())
            or not old_units
            or any(
                unit.get("split_strategy") != "heading_fallback" for unit in old_units
            )
        ):
            return None

        paths = [str(article.get("document_path") or "") for article in articles]
        identities = [
            posixpath.normpath(unquote(path).replace("\\", "/").split("#", 1)[0])
            .lstrip("./")
            .casefold()
            for path in paths
        ]
        if not all(paths) or not all(identities) or len(set(identities)) != len(paths):
            return None
        eligible = self._eligible_document_paths or set()
        positions = [index for index, path in enumerate(paths) if path in eligible]
        if not positions or positions != list(range(positions[0], positions[-1] + 1)):
            return None
        body = [articles[index] for index in positions]
        if any(article.get("content_profile") != "prose" for article in body):
            return None
        spine_indexes = [article.get("spine_index") for article in body]
        if any(type(index) is not int for index in spine_indexes) or any(
            left >= right for left, right in zip(spine_indexes, spine_indexes[1:])
        ):
            return None
        package_positions = []
        physical_paths = {}
        opf_prefix = f"{package.opf_dir}/" if package.opf_dir else ""

        def reader_path(zip_path: str) -> str:
            # Match artifact._package_document_path exactly, not OPF aliases.
            return (
                zip_path[len(opf_prefix) :]
                if opf_prefix and zip_path.startswith(opf_prefix)
                else zip_path
            )

        for article in body:
            members = [
                (index, item)
                for index, item in enumerate(package.spine)
                if reader_path(item.normalized_path) == str(article["document_path"])
            ]
            if (
                len(members) != 1
                or not members[0][1].linear
                or article.get("is_toc")
                or members[0][0] != article["spine_index"]
            ):
                return None
            package_positions.append(members[0][0])
            physical_paths[str(article["document_path"])] = members[0][
                1
            ].normalized_path
        if package_positions != list(
            range(package_positions[0], package_positions[-1] + 1)
        ) or len(set(physical_paths.values())) != len(body):
            return None

        def decode_local_uri(href: str) -> Optional[tuple[str, str]]:
            path, fragment = self._split_toc_href(href)
            path = path or ""
            if (
                not fragment
                or fragment.strip() != fragment
                or any(
                    re.search(r"%(?![0-9a-fA-F]{2})", part) for part in (path, fragment)
                )
                or any(value in path.lower() for value in ("%2f", "%5c"))
            ):
                return None
            try:
                decoded = unquote(path, errors="strict")
                fragment = unquote(fragment, errors="strict")
            except UnicodeError:
                return None
            if (
                not fragment
                or "\\" in decoded
                or decoded.startswith("/")
                or re.match(r"[a-z][a-z0-9+.-]*:", decoded, re.IGNORECASE)
                or any(
                    original != ".." and value == ".."
                    for original, value in zip(
                        path.split("/"), decoded.split("/"), strict=True
                    )
                )
            ):
                return None
            # Decode URI components once; physical element IDs remain literal.
            return decoded, fragment

        def viewpoint_label(block: ContentBlock) -> Optional[str]:
            if (
                block.type != BlockType.PARAGRAPH
                or block.list_kind
                or block.white_space == "pre"
                or block.semantic_role not in {None, "p", "div"}
                or any(
                    span.kind not in {"emphasis", "strong"}
                    for span in block.inline_spans or ()
                )
                or len(block.sentence_spans or ()) != 1
                or block.sentence_spans[0].start != 0
                or block.sentence_spans[0].end > 60
            ):
                return None
            text = " ".join(str(block.text or "").split())
            words = text.split()
            if (
                not text
                or len(text) > 60
                or not 1 <= len(words) <= 6
                or not text[0].isupper()
                or any(not (char.isalpha() or char in " '-") for char in text)
            ):
                return None
            return text.casefold()

        def linked_navigation(
            block: ContentBlock, document_path: str
        ) -> Optional[tuple[str, str]]:
            text = str(block.text or "")
            if (
                block.type != BlockType.PARAGRAPH
                or block.list_kind
                or block.white_space == "pre"
                or block.semantic_role not in {None, "p", "div"}
                or not text
                or len(text) > 120
                or len(block.inline_spans or ()) != 1
            ):
                return None
            link = block.inline_spans[0]
            if (
                link.kind != "link"
                or not 0 <= link.start < link.end <= len(text)
                or text[: link.start].strip()
                or text[link.end :].strip()
            ):
                return None
            decoded = decode_local_uri(str(link.attributes.get("href") or ""))
            owner = physical_paths.get(document_path)
            if decoded is None or owner is None:
                return None
            relative, fragment = decoded
            # Inline hrefs resolve from the physical ZIP member, never from the
            # possibly OPF-stripped article provenance path.
            target = posixpath.normpath(
                posixpath.join(posixpath.dirname(owner), relative)
                if relative
                else owner
            )
            if target == ".." or target.startswith("../") or target.startswith("/"):
                return None
            matches = [
                value
                for value, zip_path in physical_paths.items()
                if zip_path == target
            ]
            return (matches[0], fragment) if len(matches) == 1 else None

        offsets = [0]
        boundaries = []
        boundary_documents = {}
        fragment_counts: Dict[tuple[int, str], int] = {}
        sentence_offsets = {}
        labels: Dict[str, int] = {}
        for source_index, article in enumerate(body):
            blocks = self._article_blocks(article)
            cursor = 0
            sentence_offsets[source_index, 0] = 0
            for block_index, block in enumerate(blocks):
                fragment = block.source_fragment
                if fragment:
                    key = (source_index, fragment)
                    fragment_counts[key] = fragment_counts.get(key, 0) + 1
                start = cursor
                if block.type == BlockType.PARAGRAPH:
                    cursor += len(block.sentences or ())
                if (
                    block.type != BlockType.PARAGRAPH
                    or block.list_kind
                    or block.white_space == "pre"
                    or block.semantic_role not in {None, "p", "div"}
                    or block.inline_spans
                    or len(block.sentence_spans or ()) != 1
                    or block.sentence_spans[0].start != 0
                    or block.sentence_spans[0].end > 16
                    or block_index + 1 >= len(blocks)
                ):
                    continue
                raw_title = str(block.text or "")
                if any(char.isspace() and char != " " for char in raw_title):
                    continue
                text = " ".join(raw_title.split())
                if not re.fullmatch(r"[1-9][0-9]{0,2}|[1-9](?: [0-9]){1,2}", text):
                    continue
                label = viewpoint_label(blocks[block_index + 1])
                if label is None:
                    continue
                number = int(text.replace(" ", ""))
                boundaries.append(
                    (
                        offsets[-1] + block_index,
                        number,
                        " " in text,
                        block.source_fragment,
                    )
                )
                boundary_documents[offsets[-1] + block_index] = source_index
                sentence_offsets[source_index, block_index] = start
                labels[label] = labels.get(label, 0) + 1
                # Bound this optional heuristic, not supported book length.
                if len(boundaries) > 256:
                    return None
            sentence_offsets[source_index, len(blocks)] = cursor
            offsets.append(offsets[-1] + len(blocks))
        numbers = [number for _, number, _, _ in boundaries]
        spaced = [number for _, number, separated, _ in boundaries if separated]
        if (
            not 20 <= len(boundaries) <= 256
            or numbers != list(range(1, len(boundaries) + 1))
            or not spaced
            or min(spaced) <= 1
            or max(spaced) >= len(boundaries)
            or not 2 <= len(labels) <= 4
            or any(count < 3 for count in labels.values())
            or boundaries[0][0] >= offsets[1]
        ):
            return None
        marker_fragments = {}
        for begin, _, _, fragment in boundaries:
            if fragment:
                key = (boundary_documents[begin], fragment)
                if fragment_counts.get(key) != 1:
                    return None
                marker_fragments[key] = begin

        # Corroborate chapter numbering independently of the numeric body scan.
        # These declarations do not repair or invent resolved TOC aliases.
        navigation_numbers = []
        navigation_targets = []
        for block in self._article_blocks(body[0])[: boundaries[0][0]]:
            title = " ".join(str(block.text or "").split())
            match = re.fullmatch(r"chapter ([1-9][0-9]{0,2})", title, re.IGNORECASE)
            if match is None:
                continue
            target = linked_navigation(block, str(body[0]["document_path"]))
            if target is None:
                return None
            number = int(match.group(1))
            if number > len(boundaries):
                return None
            navigation_numbers.append(number)
            navigation_targets.append(target)
            target_index = paths.index(target[0])
            if target_index not in positions:
                return None
            body_index = positions.index(target_index)
            marker_begin = marker_fragments.get((body_index, target[1]))
            if marker_begin is not None and boundaries[number - 1][0] != marker_begin:
                return None
        if navigation_numbers != numbers or len(set(navigation_targets)) != len(
            navigation_targets
        ):
            return None

        retained = self._locate_retained_heading_owners(body, offsets, old_units)
        if retained is None or [unit for _, _, unit in retained] != old_units:
            return None
        first = boundaries[0][0]
        markers = {
            begin: (number, separated) for begin, number, separated, _ in boundaries
        }
        suppressed = 0
        for begin, end, unit in retained:
            source_index = next(
                index
                for index, article in enumerate(body)
                if article["document_path"] == unit["document_path"]
            )
            existing_fragment = unit.get("start_fragment")
            if existing_fragment:
                claimed = marker_fragments.get((source_index, existing_fragment))
                if claimed is not None and claimed != begin:
                    return None
            for raw_alias in (
                unit.get("href"),
                unit.get("toc_href"),
                unit.get("source_id"),
            ):
                if not raw_alias:
                    continue
                alias_path, alias_fragment = self._split_toc_href(str(raw_alias))
                if not alias_path or not alias_fragment:
                    continue
                decoded = decode_local_uri(str(raw_alias))
                if decoded is None:
                    return None
                alias_path, alias_fragment = decoded
                for marker_index, marker_article in enumerate(body):
                    if self._same_epub_path(
                        alias_path, str(marker_article["document_path"]), package
                    ):
                        claimed = marker_fragments.get((marker_index, alias_fragment))
                        if claimed is not None and claimed != begin:
                            return None
            if begin >= first:
                marker = markers.get(begin)
                if (
                    marker is None
                    or marker[1]
                    or str(unit.get("title") or "").strip() != str(marker[0])
                ):
                    return None
                continue
            if end > first:
                return None
            # A linked TOC label is not an alias for the real numbered chapter.
            owned = self._article_blocks(unit)
            if len(owned) > 8 or self.get_block_sentence_count(unit) > 8:
                return None
            characters = 0
            for block in owned:
                if linked_navigation(block, str(unit["document_path"])) is None:
                    return None
                characters += len(str(block.text or ""))
                if characters > 512:
                    return None
            suppressed += self.get_block_sentence_count(unit)

        unchanged = {
            (begin, end): unit for begin, end, unit in retained if begin >= first
        }
        physical = {
            str(article["document_path"]): (
                sentence_offsets[index, len(self._article_blocks(article))],
                self._sentence_anchor_digest(self._article_blocks(article)),
            )
            for index, article in enumerate(body)
        }
        recovered = []
        expected_count = 0
        for index, (begin, number, _, fragment) in enumerate(boundaries):
            end = (
                boundaries[index + 1][0] if index + 1 < len(boundaries) else offsets[-1]
            )
            views = []
            interval_count = 0
            for source_index, article in enumerate(body):
                if offsets[source_index + 1] <= begin or offsets[source_index] >= end:
                    continue
                blocks = self._article_blocks(article)
                local_start = max(begin - offsets[source_index], 0)
                local_end = min(end - offsets[source_index], len(blocks))
                count = (
                    sentence_offsets[source_index, local_end]
                    - sentence_offsets[source_index, local_start]
                )
                if count <= 0:
                    return None
                interval_count += count
                views.append(blocks[local_start:local_end])
            ordinary_blocks = ordinary_sentences = 0
            position = begin
            for view in views:
                for block in view:
                    current = position
                    position += 1
                    if current <= begin + 1 or (
                        block.type != BlockType.PARAGRAPH
                        or block.list_kind
                        or block.white_space == "pre"
                        or block.semantic_role not in {None, "p", "div"}
                    ):
                        continue
                    count = sum(
                        not any(
                            span.kind == "link"
                            and span.start < sentence.end
                            and span.end > sentence.start
                            for span in block.inline_spans
                        )
                        for sentence in block.sentence_spans
                    )
                    ordinary_blocks += bool(count)
                    ordinary_sentences += count
            if ordinary_blocks < 8 or ordinary_sentences < 24:
                return None
            expected_count += interval_count
            old = unchanged.get((begin, end))
            if old is not None:
                recovered.append(old)
                continue
            pieces = self._recovery_interval_pieces(
                body, offsets, begin, end, sentence_offsets=sentence_offsets
            )
            if (
                len(pieces) != len(views)
                or sum(self.get_block_sentence_count(piece) for piece in pieces)
                != interval_count
            ):
                return None
            unit = (
                dict(pieces[0])
                if len(pieces) == 1
                else self._merge_article_units(
                    pieces,
                    EpubTocItem("", str(number), str(pieces[0]["document_path"])),
                    fragment,
                )
            )
            unit.pop("toc_href", None)
            unit.update(
                title=str(number),
                heading_title=str(number),
                split_strategy="spaced_numbered_sections",
                start_fragment=fragment,
                end_fragment=(
                    boundaries[index + 1][3]
                    if len(pieces) == 1
                    and index + 1 < len(boundaries)
                    and boundary_documents[boundaries[index + 1][0]]
                    == boundary_documents[begin]
                    else None
                ),
            )
            unit["document_spans"] = [
                {
                    **span,
                    "physical_document_sentence_count": physical[
                        str(span["document_path"])
                    ][0],
                    "physical_document_sentence_anchor_digest": physical[
                        str(span["document_path"])
                    ][1],
                }
                for span in unit.get("document_spans") or ()
            ]
            recovered.append(unit)
        raw = chain.from_iterable(
            self._article_blocks(article)[first if index == 0 else 0 :]
            for index, article in enumerate(body)
        )
        if any(
            left != right
            for left, right in zip_longest(
                raw,
                chain.from_iterable(self._article_blocks(unit) for unit in recovered),
            )
        ):
            return None
        result = self._make_candidate(
            "heading_fallback",
            recovered,
            package,
            extra_metrics={
                "recovered_spaced_numbered_section_count": len(boundaries),
                "recovered_spaced_numbered_sentence_count": expected_count
                - int((selected.get("metrics") or {}).get("total_sentence_count") or 0)
                + suppressed,
                "suppressed_linked_heading_sentence_count": suppressed,
            },
        )
        if (
            len(result["units"]) != len(boundaries)
            or [
                self._select_visible_unit_title(unit, index)
                for index, unit in enumerate(result["units"])
            ]
            != [str(number) for number in numbers]
            or result["metrics"].get("total_sentence_count") != expected_count
            or float(result["metrics"].get("sentence_overflow_ratio") or 0) > 0
            or self._classify_parse_quality(result)
            not in {"ready", "ready_with_warnings"}
        ):
            return None
        result["warnings"] = sorted(
            {*result["warnings"], "spaced_numbered_sections_recovered"}
        )
        return result

    def _recover_toc_internal_prefixes(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        selected: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """Append a proved converter prefix without repartitioning old owners.

        Ordinary continuation recovery handles wholly omitted documents. Here
        both documents already have retained owners, and only an immediate TOC
        parent's continuation before its first child can cross the file seam.
        """
        old_units = list(selected.get("units") or ())
        metrics = selected.get("metrics") or {}
        if (
            package is None
            or not package.toc
            or selected.get("strategy") != "toc_fragment"
            or selected.get("corroborated_mixed_toc")
            or len(old_units) < 2
            or float(metrics.get("sentence_coverage_ratio") or 0) >= 1
            or set(selected.get("warnings") or ()).intersection(
                {"weak_toc", "collapsed_units", "low_fragment_match_rate"}
            )
            or any(
                article.get("is_toc")
                or self._is_front_matter_unit(article)
                or article.get("content_profile") != "prose"
                for article in articles
            )
        ):
            return None

        def identity(path):
            return (
                posixpath.normpath(unquote(path).replace("\\", "/").split("#", 1)[0])
                .lstrip("./")
                .casefold()
            )

        paths = [str(article.get("document_path") or "") for article in articles]
        identities = [identity(path) for path in paths]
        spine_paths = [
            package_document_path(package, item.normalized_path)
            for item in package.spine
        ]
        spine_identities = [identity(path) for path in spine_paths]
        member_identities = [identity(item.normalized_path) for item in package.spine]
        indexes = [article.get("spine_index") for article in articles]
        if (
            not all(paths)
            or not all(identities)
            or len(set(identities)) != len(paths)
            or not all(spine_identities)
            or len(set(spine_identities)) != len(spine_identities)
            or not all(member_identities)
            or len(set(member_identities)) != len(member_identities)
            or any(
                type(index) is not int
                or not 0 <= index < len(package.spine)
                or spine_paths[index] != path
                or package.spine[index].linear is not True
                for path, index in zip(paths, indexes)
            )
            or any(left >= right for left, right in zip(indexes, indexes[1:]))
        ):
            return None
        offsets = [0]
        for article in articles:
            offsets.append(offsets[-1] + len(self._article_blocks(article)))
        owners = self._locate_retained_heading_owners(articles, offsets, old_units)
        if not owners or any(
            owner[2] is not unit for owner, unit in zip(owners, old_units)
        ):
            return None
        path_indexes = {path: index for index, path in enumerate(paths)}
        gaps = {}
        for ordinal, (previous, following) in enumerate(zip(owners, owners[1:])):
            previous_index = path_indexes[previous[2]["document_path"]]
            next_index = path_indexes[following[2]["document_path"]]
            if (
                next_index == previous_index + 1
                and previous[1] == offsets[next_index]
                and offsets[next_index] < following[0] < offsets[next_index + 1]
            ):
                gaps[ordinal] = (previous_index, next_index, following[0])
        if not gaps:
            return None

        def unresolved():
            return {
                **selected,
                "metrics": {**metrics, "unresolved_internal_prefix_count": len(gaps)},
                "warnings": sorted(
                    {*selected.get("warnings", ()), "unresolved_internal_toc_prefix"}
                ),
            }

        # Index actual source IDs without decoding them. Unlike ordinary
        # splitting, certification cannot silently choose a repeated target.
        fragments = []
        for article in articles:
            positions = {}
            for index, block in enumerate(self._article_blocks(article)):
                if block.source_fragment:
                    positions.setdefault(block.source_fragment, []).append(index)
            fragments.append(positions)
        records = []

        def visit(items, ancestors=()):
            for ordinal, item in enumerate(items):
                key = ancestors + (ordinal,)
                records.append((key, item))
                visit(item.children, key)

        visit(package.toc)
        targets = []
        by_href = {}
        for ordinal, (key, item) in enumerate(records):
            path, fragment = self._split_toc_href(item.href)
            matches = [
                index
                for index, actual in enumerate(paths)
                if self._same_epub_path(path, actual, package)
            ]
            if len(matches) != 1:
                return unresolved()
            index = matches[0]
            if fragment:
                literal = fragments[index].get(fragment, [])
                decoded = fragments[index].get(unquote(fragment), [])
                if (
                    len(literal) > 1
                    or len(decoded) > 1
                    or (literal and decoded and literal != decoded)
                    or not (literal or decoded)
                ):
                    return unresolved()
                block_index = (literal or decoded)[0]
            else:
                block_index = 0
            position = offsets[index] + block_index
            if targets and position <= targets[-1][3]:
                return unresolved()
            targets.append((key, item, index, position))
            if item.href in by_href:
                return unresolved()
            by_href[item.href] = ordinal

        recovered_units = list(old_units)
        recovered_blocks = 0
        recovered_sentences = 0
        core_fields = (
            "document_path",
            "physical_start",
            "physical_end",
            "logical_start",
            "logical_end",
            "sentence_anchor_digest",
        )
        for ordinal, (previous_index, next_index, stop) in gaps.items():
            previous = owners[ordinal]
            following = owners[ordinal + 1]
            old = previous[2]
            child = following[2]
            parent_target = by_href.get(old.get("toc_href") or old.get("href"))
            child_target = by_href.get(child.get("toc_href") or child.get("href"))
            if parent_target is None or child_target != parent_target + 1:
                return unresolved()
            parent_key, _, parent_doc, parent_position = targets[parent_target]
            child_key, _, child_doc, child_position = targets[child_target]
            if (
                child_key != parent_key + (0,)
                or parent_doc != previous_index
                or child_doc != next_index
                or parent_position != previous[0]
                or child_position != following[0]
                or indexes[next_index] != indexes[previous_index] + 1
                or any(
                    target[2] == next_index
                    and not self._split_toc_href(target[1].href)[1]
                    for target in targets
                )
            ):
                return unresolved()
            previous_blocks = self._article_blocks(articles[previous_index])
            previous_count = self._recovery_sentence_prefix(previous_blocks)[-1]
            if old["document_spans"][0].get("physical_end") != previous_count:
                return unresolved()
            prefix = self._article_blocks(articles[next_index])[
                : stop - offsets[next_index]
            ]
            closing_labels = {
                "the end",
                "end",
                "finis",
                "conclusion",
                "colophon",
                "about the author",
            }
            for block in chain(previous_blocks[-1:], prefix):
                text = str(block.text or "").strip()
                if (
                    block.type not in {BlockType.PARAGRAPH, BlockType.IMAGE}
                    or block.semantic_role
                    not in (
                        {None, "image"} if block.type == BlockType.IMAGE else {None}
                    )
                    or block.list_kind is not None
                    or block.white_space != "normal"
                    or self._is_chapter_heading_candidate(text)
                    or self._is_generated_title(text)
                    or self._is_navigation_title(text)
                    or " ".join(text.casefold().split()).rstrip(".:") in closing_labels
                    or any(
                        span.kind in {"link", "strong"} for span in block.inline_spans
                    )
                ):
                    return unresolved()
            if not any(
                block.type == BlockType.PARAGRAPH and len(block.sentences or ()) >= 3
                for block in prefix
            ):
                return unresolved()
            pieces = self._recovery_interval_pieces(
                articles, offsets, offsets[next_index], stop
            )
            if len(pieces) != 1 or len(pieces[0].get("document_spans") or ()) != 1:
                return unresolved()
            piece = pieces[0]
            added = self.get_block_sentence_count(piece)
            count = self.get_block_sentence_count(old)
            merged = self._merge_article_units(
                [old, piece],
                EpubTocItem(
                    id="", title=str(old.get("title") or ""), href=old.get("toc_href")
                ),
                old.get("start_fragment"),
            )
            old_span = old["document_spans"][0]
            appended = {
                **piece["document_spans"][0],
                "logical_start": count,
                "logical_end": count + added,
            }
            if (
                merged.get("progress_unit") != old.get("progress_unit")
                or merged.get("content_profile") != old.get("content_profile")
                or len(merged["document_spans"]) != 2
                or any(
                    actual.get(field) != expected.get(field)
                    for actual, expected in zip(
                        merged["document_spans"], [old_span, appended]
                    )
                    for field in core_fields
                )
                or appended.get("document_path") != paths[next_index]
                or appended.get("physical_start") != 0
                or appended.get("physical_end") != added
            ):
                return unresolved()
            # Full previous-model maps/pairs use physical ordinals. Retain
            # them verbatim; only the appended logical offsets are translated.
            merged["document_spans"] = [dict(old_span), appended]
            for field in (
                "title",
                "href",
                "toc_href",
                "start_fragment",
                "end_fragment",
            ):
                if field in old:
                    merged[field] = old[field]
                else:
                    merged.pop(field, None)
            expected_blocks = chain(self._article_blocks(old), prefix)
            sentinel = object()
            if any(
                left != right
                for left, right in zip_longest(
                    self._article_blocks(merged), expected_blocks, fillvalue=sentinel
                )
            ):
                return unresolved()
            recovered_units[ordinal] = merged
            recovered_blocks += len(prefix)
            recovered_sentences += added

        extra = {
            key: metrics[key]
            for key in (
                "toc_fragment_count",
                "matched_fragment_count",
                "whole_document_toc_entry_count",
                "fragment_match_rate",
            )
            if key in metrics
        }
        extra.update(
            recovered_internal_prefix_count=len(gaps),
            recovered_internal_prefix_block_count=recovered_blocks,
            recovered_internal_prefix_sentence_count=recovered_sentences,
            preserved_fragment_unit_count=len(old_units),
        )
        result = self._make_candidate(
            "toc_fragment", recovered_units, package, extra_metrics=extra
        )
        if (
            len(result["units"]) != len(old_units)
            or any(
                unit != recovered_units[index]
                for index, unit in enumerate(result["units"])
            )
            or float(result["metrics"].get("sentence_overflow_ratio") or 0) > 0
        ):
            return unresolved()
        result["warnings"] = sorted(
            {
                *selected.get("warnings", ()),
                *result["warnings"],
                "toc_internal_prefixes_recovered",
            }
        )
        return result

    def _recover_mixed_navigation_toc_range(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        selected: Dict[str, Any],
        *,
        allow_navigation_only: bool = False,
    ) -> Optional[Dict[str, Any]]:
        """Recover a collapsed mixed TOC with exact, nonoverlapping block owners.

        Unlike the ordinary range factory, genuine fragment boundaries remain.
        Old heading owners are located by complete canonical blocks and physical
        bounds, never by repeated numeric titles. Small complements are joined
        to a contiguous neighbor without relaxing catalog admission; each old
        owner retains its own sentence-digest span inside any resulting unit.
        """
        metrics = selected.get("metrics") or {}
        if (
            package is None
            or not package.toc
            or selected.get("strategy") != "heading_fallback"
            or float(metrics.get("document_coverage_ratio") or 0) >= 0.5
            or float(metrics.get("sentence_coverage_ratio") or 0) >= 0.5
        ):
            return None
        paths = [str(article.get("document_path") or "") for article in articles]
        identities = [
            posixpath.normpath(unquote(path).replace("\\", "/").split("#", 1)[0])
            .lstrip("./")
            .casefold()
            for path in paths
        ]
        if not all(paths) or not all(identities) or len(set(identities)) != len(paths):
            return None
        aliases: dict[str, set[int]] = {}
        offsets = [0]
        for index, article in enumerate(articles):
            offsets.append(offsets[-1] + len(self._article_blocks(article)))
            for alias in toc_path_aliases(paths[index], package):
                aliases.setdefault(alias, set()).add(index)
        resolved = []
        whole = set()
        for item in self._iter_toc_items(list(package.toc)):
            path, fragment = self._split_toc_href(item.href)
            if not path and not fragment:
                continue
            normalized = posixpath.normpath(str(path or "").replace("\\", "/"))
            indexes = aliases.get(normalized, set())
            if len(indexes) != 1:
                spine_targets = [
                    spine_item
                    for spine_item in package.spine
                    if normalized
                    in toc_path_aliases(spine_item.normalized_path, package)
                ]
                if (
                    not indexes
                    and not fragment
                    and spine_targets
                    and all(not spine_item.linear for spine_item in spine_targets)
                ):
                    # An explicitly non-linear whole-document navigation target
                    # is outside the retained Reading spine, not a lost boundary.
                    # Missing linear targets and all unresolved fragments refuse.
                    continue
                return None
            index = next(iter(indexes))
            resolved.append((item, index, fragment))
            if not fragment:
                whole.add(index)
        fragment_positions = {}
        for _, index, fragment in resolved:
            if not fragment:
                continue
            if index not in whole:
                return None
            blocks = self._article_blocks(articles[index])
            matches = [
                position
                for position, block in enumerate(blocks)
                if block.source_fragment in {fragment, unquote(fragment)}
            ]
            if len(matches) != 1:
                return None
            fragment_positions[(index, fragment)] = matches[0]
        boundaries = {}
        suppressed = genuine = 0
        for item, index, fragment in resolved:
            start = fragment_positions[(index, fragment)] if fragment else 0
            if fragment:
                blocks = self._article_blocks(articles[index])
                following = [
                    value
                    for (target, _), value in fragment_positions.items()
                    if target == index and value > start
                ]
                end = min(following, default=len(blocks))
                if self._is_navigation_toc_section(blocks, start, end, item.title):
                    suppressed += 1
                    continue
                genuine += 1
            position = offsets[index] + start
            previous = boundaries.get(position)
            if previous is not None and previous[1] != index:
                # Empty physical targets must not alias a later body boundary.
                return None
            if previous is None or fragment:
                boundaries[position] = (item, index, fragment)
        # Navigation-only integration is considered only after ordinary range
        # recovery succeeded; that caller separately conserves every admitted
        # old span and proves the short suffix becomes reachable. The ordinary
        # mixed-recovery entry point still requires a genuine fragment.
        if (
            not suppressed
            or (not genuine and not allow_navigation_only)
            or len(boundaries) < 2
        ):
            return None
        owners = self._locate_retained_heading_owners(
            articles, offsets, list(selected.get("units") or ())
        )
        if not owners:
            return None
        groups = []
        used_owners = 0
        ordered = sorted(boundaries.items())
        for ordinal, (begin, (item, _, fragment)) in enumerate(ordered):
            end = ordered[ordinal + 1][0] if ordinal + 1 < len(ordered) else offsets[-1]
            cursor = begin
            for old_begin, old_end, old in owners:
                if old_end <= begin or old_begin >= end:
                    continue
                if old_begin < begin or old_end > end:
                    return None
                if cursor < old_begin:
                    groups.append(
                        {
                            "begin": cursor,
                            "end": old_begin,
                            "pieces": self._recovery_interval_pieces(
                                articles, offsets, cursor, old_begin
                            ),
                            "item": item,
                            "fragment": fragment,
                            "old": [],
                        }
                    )
                groups.append(
                    {
                        "begin": old_begin,
                        "end": old_end,
                        "pieces": [old],
                        "item": replace(item, title=str(old.get("title") or "")),
                        "fragment": old.get("start_fragment"),
                        "old": [old],
                    }
                )
                used_owners += 1
                cursor = old_end
            if cursor < end:
                groups.append(
                    {
                        "begin": cursor,
                        "end": end,
                        "pieces": self._recovery_interval_pieces(
                            articles, offsets, cursor, end
                        ),
                        "item": item,
                        "fragment": fragment,
                        "old": [],
                    }
                )
        if used_owners != len(owners):
            return None
        retained_groups = []
        recovered_suffix_documents = 0
        for group in groups:
            pieces = group["pieces"]
            if not pieces:
                continue
            unit = self._merge_article_units(pieces, group["item"], group["fragment"])
            if not group["old"] and self._is_front_matter_unit(unit):
                first = pieces[0]
                first_blocks = self._article_blocks(first)
                if (
                    len(pieces) > 1
                    and self._is_navigation_toc_section(
                        first_blocks, 0, len(first_blocks), group["item"].title
                    )
                    and (title := self._navigation_suffix_title(pieces[1:])) is not None
                ):
                    # Drop only the positively proven leading navigation page;
                    # keep every subsequent body/image block before the next start.
                    group["begin"] += len(first_blocks)
                    group["pieces"] = pieces[1:]
                    group["item"] = replace(group["item"], title=title)
                    group["fragment"] = None
                    recovered_suffix_documents += len(pieces) - 1
                else:
                    continue
            retained_groups.append(group)
        index = 0
        while index < len(retained_groups):
            group = retained_groups[index]
            count = sum(
                self.get_block_sentence_count(piece) for piece in group["pieces"]
            )
            has_pages = any(
                piece.get("content_profile") in {"image_pages", "fixed_layout"}
                for piece in group["pieces"]
            )
            if count >= 3 or has_pages:
                index += 1
                continue
            before = retained_groups[index - 1] if index else None
            after = (
                retained_groups[index + 1] if index + 1 < len(retained_groups) else None
            )
            neighbor = (
                before
                if before is not None
                and before["end"] == group["begin"]
                and len(before["old"]) + len(group["old"]) <= 1
                else after
                if after is not None
                and group["end"] == after["begin"]
                and len(after["old"]) + len(group["old"]) <= 1
                else None
            )
            if neighbor is None:
                # Keep ordinary short-unit policy; never fabricate an image
                # profile or throw away a complement to make recovery succeed.
                return None
            if neighbor is before:
                neighbor["pieces"].extend(group["pieces"])
                neighbor["end"] = group["end"]
            else:
                neighbor["pieces"] = group["pieces"] + neighbor["pieces"]
                neighbor["begin"] = group["begin"]
            neighbor["old"].extend(group["old"])
            retained_groups.pop(index)
            index = max(index - 1, 0)
        units = []
        for group in retained_groups:
            pieces = group["pieces"]
            unit = self._merge_article_units(pieces, group["item"], group["fragment"])
            for old in group["old"]:
                if unit.get("progress_unit") != old.get("progress_unit"):
                    return None
                unit["title"] = old["title"]
                if old.get("heading_title") is not None:
                    unit["heading_title"] = old["heading_title"]
                old_span = old["document_spans"][0]
                matches = [
                    span
                    for span in unit["document_spans"]
                    if all(
                        span.get(field) == old_span.get(field)
                        for field in (
                            "document_path",
                            "physical_start",
                            "physical_end",
                            "sentence_anchor_digest",
                        )
                    )
                ]
                if len(matches) != 1:
                    return None
            units.append(unit)
        recovered = self._make_candidate("toc_spine_range", units, package)
        recovered_metrics = recovered.get("metrics") or {}
        if (
            int(recovered_metrics.get("useful_unit_count") or 0) < 3
            or float(recovered_metrics.get("document_coverage_ratio") or 0) < 0.9
            or float(recovered_metrics.get("sentence_coverage_ratio") or 0) < 0.9
            or float(recovered_metrics.get("sentence_overflow_ratio") or 0) > 0.05
            or set(recovered.get("warnings") or ()).intersection(
                {"weak_toc", "collapsed_units"}
            )
            or len(recovered["units"]) != len(units)
        ):
            return None
        recovered["warnings"] = sorted(
            {
                *recovered.get("warnings", []),
                "mixed_navigation_toc_range_recovered"
                if genuine
                else "navigation_toc_short_suffix_recovered",
            }
        )
        recovered_metrics.update(
            suppressed_navigation_fragment_count=suppressed,
            retained_genuine_fragment_count=genuine,
            preserved_heading_unit_count=len(owners),
            recovered_navigation_suffix_document_count=recovered_suffix_documents,
        )
        return recovered

    @staticmethod
    def _navigation_footer_sentence(
        text: str, uncovered: str, hrefs: list[str]
    ) -> bool:
        normalized = " ".join(text.casefold().split())
        outside = " ".join(uncovered.casefold().split())
        if re.fullmatch(
            r"be the first to (?:learn|hear|know)(?: of| about)? "
            r"(?:new releases|special offers|updates)"
            r"(?: and (?:new releases|special offers|updates))*[:.!]?",
            normalized,
        ):
            return True
        if not any(
            href.startswith(("http://", "https://", "mailto:")) for href in hrefs
        ):
            return False
        if re.search(r"\b(?:mailing list|newsletter)\b", normalized) and re.fullmatch(
            r"(?:join(?: our| the)?|subscribe(?: to)?(?: our| the)?|sign up(?: for)?(?: our| the)?)\s*[:.!]?",
            outside,
        ):
            return True
        if re.search(
            r"\b(?:facebook|twitter|tweets|instagram)\b", normalized
        ) and re.fullmatch(
            r"(?:like us on|follow (?:our|us on))(?: (?:facebook|twitter|tweets|instagram))?\s*[:.!]?",
            outside,
        ):
            return True
        return any(href.startswith("mailto:") for href in hrefs) and bool(
            re.fullmatch(
                r"contact us (?:at|via)(?: \(or via (?:the|our) social(?: network)? links(?: below)?\))? and let us know[.!]?",
                outside,
            )
        )

    @classmethod
    def _is_navigation_toc_section(
        cls, blocks: Sequence[ContentBlock], start: int, end: int, title: str
    ) -> bool:
        """Require linked navigation; validate and bound footer sentences too."""
        label = " ".join(str(title or "").casefold().split())
        if not re.search(
            r"\b(?:contents?|catalog(?:ue)?|index)\b|\blist of (?:titles|chapters)\b|\bbrowse (?:e[- ]?books|books|titles)\b",
            label,
        ):
            return False
        linked_sentences = unlinked_sentences = unlinked_characters = 0
        footer_sentences = footer_characters = 0
        for block in blocks[start:end]:
            if block.type != BlockType.PARAGRAPH:
                continue
            text = str(block.text or "")
            links = sorted(
                (span.start, span.end, span.attributes["href"])
                for span in block.inline_spans
                if span.kind == "link" and span.attributes.get("href")
            )
            if any(not 0 <= left <= right <= len(text) for left, right, _ in links):
                return False
            if len(block.sentences) != len(block.sentence_spans) or any(
                not 0 <= span.start <= span.end <= len(text)
                for span in block.sentence_spans
            ):
                return False
            if " ".join(text.casefold().split()) == label:
                continue
            if not block.sentence_spans and any(char.isalnum() for char in text):
                return False
            records = []
            for sentence in block.sentence_spans:
                cursor = sentence.start
                outside: list[str] = []
                hrefs: list[str] = []
                for left, right, href in links:
                    if right <= cursor or left >= sentence.end:
                        continue
                    outside.append(text[cursor : max(cursor, left)])
                    cursor = max(cursor, min(right, sentence.end))
                    hrefs.append(href)
                outside.append(text[cursor : sentence.end])
                records.append(
                    (
                        text[sentence.start : sentence.end],
                        "".join(outside),
                        hrefs,
                    )
                )
            # The optional short request question is allowed only together
            # with one exact contact-mailto sentence, not arbitrary prose
            # before or after an outbound link in the same paragraph.
            contact_question = (
                len(records) == 2
                and bool(
                    re.fullmatch(
                        r"is there (?:an?|any) (?:author|artist)(?: or (?:an? )?(?:author|artist))? you would like to see in (?:a|our|the) series\?",
                        " ".join(records[0][0].casefold().split()),
                    )
                )
                and any(href.startswith("mailto:") for href in records[1][2])
                and cls._navigation_footer_sentence(*records[1])
            )
            for index, (sentence_text, uncovered, hrefs) in enumerate(records):
                if hrefs and not any(char.isalnum() for char in uncovered):
                    linked_sentences += 1
                elif cls._navigation_footer_sentence(
                    sentence_text, uncovered, hrefs
                ) or (index == 0 and contact_question):
                    footer_sentences += 1
                    footer_characters += len(sentence_text)
                    if footer_sentences > 8 or footer_characters > 512:
                        return False
                else:
                    unlinked_sentences += 1
                    unlinked_characters += len(sentence_text)
                    if unlinked_sentences > 1 or unlinked_characters > 160:
                        return False
        return linked_sentences > 0 and linked_sentences >= unlinked_sentences

    def _article_blocks(self, article: Dict[str, Any]) -> Sequence[ContentBlock]:
        # Candidate plans never mutate blocks. Keep scratch-backed sequences
        # lazy, including heading/TOC slices within one oversized document.
        return article.get("blocks") or ()

    def _join_text(self, parts: Iterable[str]):
        return self._scratch.joined_text(parts) if self._scratch else " ".join(parts)

    def _summarize_blocks(self, blocks):
        summary = _BlockSummary()

        def text_parts():
            for block in blocks:
                summary.observe(block)
                part = str(block.text or "").strip()
                if part:
                    yield part

        full_text = self._join_text(text_parts())
        return full_text, summary

    def _copy_anchors(self, article, field):
        values = article.get(field) or []
        return values if self._scratch else list(values)

    _sentence_anchor_digest = staticmethod(sentence_anchor_digest)
    _v4_sentence_anchor_map = staticmethod(v4_sentence_anchor_map)

    def _merge_article_units(
        self,
        source_articles: List[Dict[str, Any]],
        toc_item: EpubTocItem,
        fragment: Optional[str],
    ) -> Dict[str, Any]:
        blocks = self._scratch.sequence() if self._scratch else []
        document_spans: list[dict[str, Any]] = []
        sentence_offset = 0
        for article in source_articles:
            article_blocks = self._article_blocks(article)
            sentence_count = 0
            for block in article_blocks:
                blocks.append(block)
                if block.type == BlockType.PARAGRAPH:
                    sentence_count += len(block.sentences or [])
            document_spans.append(
                {
                    "document_path": article.get("document_path"),
                    "physical_start": int(article.get("physical_sentence_start") or 0),
                    "physical_end": int(
                        article.get("physical_sentence_end") or sentence_count
                    ),
                    "logical_start": sentence_offset,
                    "logical_end": sentence_offset + sentence_count,
                    "sentence_anchor_digest": article.get("sentence_anchor_digest")
                    or self._sentence_anchor_digest(article_blocks),
                    "previous_unit_model_version": int(
                        article.get("previous_unit_model_version") or 0
                    ),
                    "previous_sentence_anchor_map": self._copy_anchors(
                        article, "previous_sentence_anchor_map"
                    ),
                    "previous_sentence_anchor_pairs": self._copy_anchors(
                        article, "previous_sentence_anchor_pairs"
                    ),
                }
            )
            sentence_offset += sentence_count

        first = source_articles[0]
        document_path = str(first.get("document_path") or "")
        full_text, summary = self._summarize_blocks(blocks)
        raw_images = summary.raw_images
        content_profile = self._classify_content_profile(
            sentence_count=sentence_offset,
            image_count=len(raw_images),
            fixed_layout=any(
                article.get("content_profile") == "fixed_layout"
                for article in source_articles
            ),
        )
        return {
            **first,
            "title": toc_item.title,
            "full_text": full_text,
            "blocks": blocks,
            "raw_images": raw_images,
            # Positive body evidence cannot undo explicit navigation status.
            "is_toc": bool(first.get("is_toc"))
            if toc_item.title.strip().lower() == "content"
            else False,
            "block_sentence_count": sentence_offset,
            "sentence_anchor_digest": summary.digest.hexdigest(),
            "previous_unit_model_version": int(
                first.get("previous_unit_model_version") or 0
            ),
            "previous_sentence_anchor_map": [],
            "previous_sentence_anchor_pairs": [],
            "preview_sentence": summary.preview,
            "content_profile": content_profile,
            "progress_unit": get_article_progress_unit(content_profile),
            "href": f"{document_path}#{fragment}" if fragment else document_path,
            "toc_href": toc_item.href,
            "start_fragment": fragment,
            "end_fragment": None,
            "split_strategy": "toc_spine_range",
            "document_spans": document_spans,
            "physical_sentence_start": 0,
            "physical_sentence_end": sentence_offset,
            "physical_sentence_count": sentence_offset,
            "logical_sentence_start": 0,
            "logical_sentence_end": sentence_offset,
        }

    def _candidate_sort_key(self, candidate: Dict[str, Any]) -> tuple[float, int]:
        strategy_priority = {
            "toc_spine_range": 4,
            "toc_fragment": 3,
            "heading_fallback": 2,
            "spine_fallback": 1,
            "none": 0,
        }
        return (
            float(candidate.get("score") or 0),
            strategy_priority.get(str(candidate.get("strategy") or ""), 0),
        )

    def _select_logical_candidate(
        self, candidates: List[Dict[str, Any]]
    ) -> Dict[str, Any]:
        selected = self._select_scored_candidate(candidates)
        return self._preserve_containing_toc_range(selected, candidates)

    def _preserve_containing_toc_range(
        self, selected: Dict[str, Any], candidates: List[Dict[str, Any]]
    ) -> Dict[str, Any]:
        if selected.get("strategy") == "toc_fragment" and int(
            (selected.get("metrics") or {}).get("whole_document_toc_entry_count") or 0
        ):
            for candidate in candidates:
                if candidate.get("strategy") == "toc_spine_range" and (
                    self._range_covers_fragment_units(candidate, selected)
                ):
                    # Adding whole-document starts must not displace a valid
                    # official range that also retains its continuation files.
                    return candidate
        return selected

    def _select_scored_candidate(
        self, candidates: List[Dict[str, Any]]
    ) -> Dict[str, Any]:
        selected = max(candidates, key=self._candidate_sort_key)
        if selected.get("strategy") != "heading_fallback":
            return selected

        toc_candidates = [
            candidate
            for candidate in candidates
            if candidate.get("strategy") == "toc_fragment"
        ]
        if not toc_candidates:
            return selected
        toc_candidate = max(toc_candidates, key=self._candidate_sort_key)
        toc_metrics = dict(toc_candidate.get("metrics") or {})
        selected_metrics = dict(selected.get("metrics") or {})
        if (
            int(selected_metrics.get("numeric_sequence_anomaly_count") or 0) > 0
            and all(
                re.fullmatch(r"\d{1,3}", str(unit.get("title") or "").strip())
                for unit in selected.get("units", [])
            )
            and int(toc_metrics.get("dropped_generated_unit_count") or 0) > 0
            and int(toc_metrics.get("useful_unit_count") or 0) >= 2
            and float(toc_metrics.get("fragment_match_rate") or 0) >= 0.65
            and float(toc_metrics.get("sentence_coverage_ratio") or 0) >= 0.90
            and not set(toc_candidate.get("warnings") or []).intersection(
                {"low_fragment_match_rate", "weak_toc", "collapsed_units"}
            )
        ):
            # A verified main-text range plus back matter can be more faithful
            # than irregular numeric page labels misread as chapter headings.
            # Require near-complete reading coverage and explicit front-matter
            # exclusion; ordinary numeric chapter sequences are unchanged.
            return toc_candidate
        if self._toc_candidate_has_dominant_coverage(
            toc_candidate=toc_candidate,
            selected_candidate=selected,
            candidates=candidates,
        ):
            return toc_candidate
        return selected

    def _range_covers_fragment_units(
        self, range_candidate: Dict[str, Any], fragment_candidate: Dict[str, Any]
    ) -> bool:
        covered: dict[str, tuple[int, int]] = {}
        for unit in range_candidate.get("units", []):
            spans = unit.get("document_spans") or []
            if not spans:
                return False
            for span in spans:
                path = str(span.get("document_path") or "")
                start, end = span.get("physical_start"), span.get("physical_end")
                if (
                    not path
                    or path in covered
                    or not isinstance(start, int)
                    or not isinstance(end, int)
                    or not 0 <= start <= end
                ):
                    # A repeated physical path cannot identify an occurrence
                    # unambiguously. Keep ordinary scoring in that case.
                    return False
                covered[path] = (start, end)
        for unit in fragment_candidate.get("units", []):
            spans = unit.get("document_spans") or []
            if not spans:
                return False
            for span in spans:
                bounds = covered.get(str(span.get("document_path") or ""))
                start, end = span.get("physical_start"), span.get("physical_end")
                if (
                    bounds is None
                    or not isinstance(start, int)
                    or not isinstance(end, int)
                    or not bounds[0] <= start <= end <= bounds[1]
                ):
                    return False
        return bool(covered and fragment_candidate.get("units"))

    def _toc_candidate_has_dominant_coverage(
        self,
        *,
        toc_candidate: Dict[str, Any],
        selected_candidate: Dict[str, Any],
        candidates: List[Dict[str, Any]],
    ) -> bool:
        toc_metrics = dict(toc_candidate.get("metrics") or {})
        selected_metrics = dict(selected_candidate.get("metrics") or {})
        toc_warnings = set(toc_candidate.get("warnings") or [])
        if toc_warnings.intersection(
            {"low_fragment_match_rate", "weak_toc", "collapsed_units"}
        ):
            return False
        if float(toc_metrics.get("fragment_match_rate") or 0) < 0.65:
            return False
        if int(toc_metrics.get("useful_unit_count") or 0) < 3:
            return False

        toc_sentences = int(toc_metrics.get("total_sentence_count") or 0)
        selected_sentences = int(selected_metrics.get("total_sentence_count") or 0)
        max_sentences = max(
            (
                int(
                    dict(candidate.get("metrics") or {}).get("total_sentence_count")
                    or 0
                )
                for candidate in candidates
            ),
            default=0,
        )
        if max_sentences <= 0:
            return False
        return bool(
            toc_sentences / max_sentences >= 0.70
            and selected_sentences / max_sentences < 0.50
            and toc_sentences >= selected_sentences * 1.5
        )

    def _build_toc_fragment_candidate(
        self,
        articles: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        *,
        include_document_starts: bool = False,
        preserve_zero_sentence_prefix: bool = False,
    ) -> Optional[Dict[str, Any]]:
        if package is None or not package.toc:
            return None
        units: List[Dict[str, Any]] = []
        total_fragments = 0
        matched_fragments = 0
        document_start_units = 0
        for item in self._iter_toc_items(list(package.toc)):
            _path, fragment = self._split_toc_href(item.href)
            if fragment:
                total_fragments += 1
        for article in articles:
            if article.get("is_toc") or self._is_front_matter_unit(article):
                continue
            split_articles = self._split_article_by_toc_fragments(
                article,
                package,
                include_document_starts=include_document_starts,
                preserve_zero_sentence_prefix=preserve_zero_sentence_prefix,
            )
            matched_fragments += sum(
                bool(unit.get("start_fragment")) for unit in split_articles
            )
            document_start_units += sum(
                unit.get("start_fragment") is None for unit in split_articles
            )
            units.extend(split_articles)
        if not matched_fragments:
            # Pure whole-document navigation keeps the official spine-range
            # planner; this candidate handles a genuinely mixed/fragment TOC.
            return None
        return self._make_candidate(
            "toc_fragment",
            units,
            package,
            extra_metrics={
                "toc_fragment_count": total_fragments,
                "matched_fragment_count": matched_fragments,
                "whole_document_toc_entry_count": document_start_units,
                "fragment_match_rate": matched_fragments / max(total_fragments, 1),
            },
        )

    def _build_heading_fallback_candidate(
        self, articles: List[Dict[str, Any]], package: Optional[EpubPackage]
    ) -> Optional[Dict[str, Any]]:
        units: List[Dict[str, Any]] = []
        for article in articles:
            if article.get("is_toc") or self._is_front_matter_unit(article):
                continue
            split = self._split_article_by_headings(article)
            if not split and self.get_block_sentence_count(article) >= 3:
                # A partial heading plan must not discard another prose document.
                return None
            units.extend(split)
        if len(units) < 2:
            return None
        return self._make_candidate("heading_fallback", units, package)

    def _build_spine_fallback_candidate(
        self, articles: List[Dict[str, Any]], package: Optional[EpubPackage]
    ) -> Optional[Dict[str, Any]]:
        units: List[Dict[str, Any]] = []
        for article in articles:
            if article.get("is_toc"):
                continue
            units.append(self._build_spine_unit(article))
        if not units:
            return None
        return self._make_candidate("spine_fallback", units, package)

    def _build_spine_unit(self, article: Dict[str, Any]) -> Dict[str, Any]:
        retained = dict(article)
        sentence_count = self.get_block_sentence_count(retained)
        title = str(retained.get("title") or "")
        if self._is_filename_like_title(title):
            retained.setdefault("source_file_title", title)
        retained.update(
            {
                "href": retained.get("document_path"),
                "split_strategy": "spine",
                "unit_model_version": EPUB_UNIT_MODEL_VERSION,
                "physical_sentence_start": 0,
                "physical_sentence_end": sentence_count,
                "physical_sentence_count": sentence_count,
                "logical_sentence_start": 0,
                "logical_sentence_end": sentence_count,
            }
        )
        return retained

    def _make_candidate(
        self,
        strategy: str,
        units: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        *,
        extra_metrics: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        filtered_units: List[Dict[str, Any]] = []
        dropped_generated_units = 0
        raw_filename_title_count = 0
        for unit in units:
            copied = dict(unit)
            raw_title = str(copied.get("title") or "")
            raw_filename_like = self._is_filename_like_title(raw_title)
            if raw_filename_like:
                copied.setdefault("source_file_title", raw_title)
            if self._is_front_matter_unit(copied):
                if raw_filename_like:
                    raw_filename_title_count += 1
                dropped_generated_units += 1
                continue
            filtered_units.append(copied)

        metrics = self._candidate_metrics(
            filtered_units,
            package=package,
            raw_filename_title_count=raw_filename_title_count,
            dropped_generated_units=dropped_generated_units,
        )
        metrics.update(extra_metrics or {})
        warnings = self._candidate_warnings(strategy, metrics, package)
        candidate = {
            "strategy": strategy,
            "units": filtered_units,
            "metrics": metrics,
            "warnings": warnings,
        }
        candidate["score"] = self._score_toc_candidate(candidate)
        return candidate

    def _candidate_metrics(
        self,
        units: List[Dict[str, Any]],
        *,
        package: Optional[EpubPackage],
        raw_filename_title_count: int,
        dropped_generated_units: int,
    ) -> Dict[str, Any]:
        sentence_counts = [self.get_block_sentence_count(unit) for unit in units]
        raw_titles = [str(unit.get("title") or "") for unit in units]
        visible_titles = [
            self._select_visible_unit_title(unit, index)
            for index, unit in enumerate(units)
        ]
        normalized_titles = [
            " ".join(title.split()).lower() for title in visible_titles
        ]
        duplicate_title_ratio = 0.0
        if normalized_titles:
            duplicate_title_ratio = 1 - (
                len(set(normalized_titles)) / max(len(normalized_titles), 1)
            )
        filename_title_count = raw_filename_title_count + sum(
            1 for title in raw_titles if self._is_filename_like_title(title)
        )
        visible_generated_title_count = sum(
            1 for title in visible_titles if self._is_generated_title(title)
        )
        generated_unit_count = dropped_generated_units + visible_generated_title_count
        useful_unit_count = sum(
            1
            for unit, sentence_count in zip(units, sentence_counts)
            if sentence_count >= 3
            or unit.get("content_profile") in {"image_pages", "fixed_layout"}
        )
        selected_documents = {
            str(span.get("document_path") or "")
            for unit in units
            for span in unit.get("document_spans") or []
            if isinstance(span, dict) and span.get("document_path")
        }
        selected_documents.update(
            str(unit.get("document_path") or "")
            for unit in units
            if unit.get("document_path")
        )
        eligible_documents = self._eligible_document_paths
        if eligible_documents is None:
            linear_document_count = (
                sum(
                    1
                    for item in package.spine
                    if item.linear
                    and (
                        str(item.media_type or "").lower().split(";", 1)[0]
                        in {
                            "application/xhtml+xml",
                            "text/html",
                            "application/html",
                        }
                        or item.normalized_path.lower().endswith(
                            (".xhtml", ".html", ".htm")
                        )
                    )
                )
                if package is not None
                else len(selected_documents)
            )
            selected_eligible_documents = selected_documents
        else:
            linear_document_count = len(eligible_documents)
            selected_eligible_documents = selected_documents & eligible_documents
        document_coverage_ratio = len(selected_eligible_documents) / max(
            linear_document_count, 1
        )
        total_sentence_count = sum(sentence_counts)
        eligible_sentence_count = self._eligible_sentence_count
        sentence_coverage_ratio = (
            min(total_sentence_count / eligible_sentence_count, 1.0)
            if eligible_sentence_count
            else 1.0
        )
        sentence_overflow_ratio = (
            max(total_sentence_count - eligible_sentence_count, 0)
            / eligible_sentence_count
            if eligible_sentence_count
            else 0.0
        )
        unselected_documents = sorted(
            (eligible_documents or set()) - selected_eligible_documents
        )
        selected_outside_eligible = sorted(
            selected_documents - (eligible_documents or selected_documents)
        )

        # Document and sentence coverage use the retained reading-document
        # universe, not every linear package page. Generated title/contents
        # pages must not penalize a correct fragment split, while a Notes-only
        # candidate cannot win merely because it contains many sentences.
        return {
            "unit_count": len(units),
            "useful_unit_count": useful_unit_count,
            "total_sentence_count": total_sentence_count,
            "max_sentence_count": max(sentence_counts, default=0),
            "filename_title_count": filename_title_count,
            "generated_unit_count": generated_unit_count,
            "visible_generated_title_count": visible_generated_title_count,
            "dropped_generated_unit_count": dropped_generated_units,
            "numeric_sequence_anomaly_count": self._numeric_sequence_anomaly_count(
                visible_titles
            ),
            "empty_unit_count": sum(1 for count in sentence_counts if count == 0),
            "duplicate_title_ratio": duplicate_title_ratio,
            "selected_document_count": len(selected_eligible_documents),
            "selected_document_count_raw": len(selected_documents),
            "linear_document_count": linear_document_count,
            "eligible_document_count": linear_document_count,
            "document_coverage_ratio": document_coverage_ratio,
            "eligible_sentence_count": eligible_sentence_count,
            "sentence_coverage_ratio": sentence_coverage_ratio,
            "sentence_overflow_ratio": sentence_overflow_ratio,
            "unselected_documents": unselected_documents,
            "selected_outside_eligible_documents": selected_outside_eligible,
            "sample_titles": self._sample_titles(visible_titles),
        }

    def _numeric_sequence_anomaly_count(self, titles: List[str]) -> int:
        numbers: List[int] = []
        for title in titles:
            normalized = " ".join(str(title or "").strip().split())
            if re.fullmatch(r"\d{1,3}", normalized):
                numbers.append(int(normalized))
        if len(numbers) < 5:
            return 0
        anomalies = 0
        for current, next_value in zip(numbers, numbers[1:]):
            if next_value == current or next_value > current + 1:
                anomalies += 1
        return anomalies

    def _sample_titles(self, titles: List[str]) -> Dict[str, List[str]]:
        return {
            "first": titles[:5],
            "last": titles[-5:] if len(titles) > 5 else [],
        }

    def _candidate_warnings(
        self, strategy: str, metrics: Dict[str, Any], package: Optional[EpubPackage]
    ) -> List[str]:
        warnings: set[str] = set()
        if self._is_weak_package_toc(package):
            warnings.add("weak_toc")
        if int(metrics.get("filename_title_count") or 0) > 0:
            warnings.add("filename_titles")
        if int(metrics.get("generated_unit_count") or 0) > 0:
            warnings.add("generated_units")
        if int(metrics.get("max_sentence_count") or 0) > 1200:
            warnings.add("giant_unit")
        if (
            int(metrics.get("unit_count") or 0) <= 1
            and int(metrics.get("max_sentence_count") or 0) >= 50
        ):
            warnings.add("collapsed_units")
        if (
            int(metrics.get("toc_fragment_count") or 0) > 0
            and float(metrics.get("fragment_match_rate") or 0) < 0.65
        ):
            warnings.add("low_fragment_match_rate")
        if int(metrics.get("numeric_sequence_anomaly_count") or 0) > 0:
            warnings.add("numeric_sequence_anomaly")
        if float(metrics.get("document_coverage_ratio") or 0) < 0.5:
            warnings.add("low_document_coverage")
        if float(metrics.get("sentence_coverage_ratio") or 0) < 0.5:
            warnings.add("low_sentence_coverage")
        if float(metrics.get("sentence_overflow_ratio") or 0) > 0.05:
            warnings.add("sentence_coverage_overflow")
        if (
            float(metrics.get("duplicate_title_ratio") or 0) >= 0.25
            and int(metrics.get("unit_count") or 0) <= 5
        ):
            warnings.add("duplicate_titles")
        if strategy == "heading_fallback":
            warnings.add("heading_fallback_used")
        elif strategy == "spine_fallback" and (
            "collapsed_units" in warnings
            or "filename_titles" in warnings
            or "weak_toc" in warnings
        ):
            warnings.add("spine_fallback_used")
        return sorted(warnings)

    def _is_weak_package_toc(self, package: Optional[EpubPackage]) -> bool:
        if package is None or not package.toc:
            return False
        flattened = self._iter_toc_items(list(package.toc))
        if len(flattened) == 1:
            only = flattened[0]
            return self._is_navigation_title(only.title) or self._is_generated_title(
                only.title
            )
        useful = [
            item
            for item in flattened
            if not self._is_navigation_title(item.title)
            and not self._is_generated_title(item.title)
            and not self._is_filename_like_title(item.title)
        ]
        return len(useful) < max(2, len(flattened) // 3)

    def _score_toc_candidate(self, candidate: Dict[str, Any]) -> float:
        metrics = dict(candidate.get("metrics") or {})
        strategy = str(candidate.get("strategy") or "")
        warnings = set(candidate.get("warnings") or [])
        unit_count = int(metrics.get("unit_count") or 0)
        useful_count = int(metrics.get("useful_unit_count") or 0)
        max_sentences = int(metrics.get("max_sentence_count") or 0)
        score = 0.0
        if useful_count >= 3:
            score += 45
        elif useful_count == 2:
            score += 25
        elif useful_count == 1:
            score += 5
        score += min(useful_count, 20)
        score += 80 * float(metrics.get("document_coverage_ratio") or 0)
        score += 50 * float(metrics.get("sentence_coverage_ratio") or 0)
        if strategy == "toc_spine_range":
            # A complete official TOC range is a stronger logical-unit signal
            # than converter-created physical spine continuations.
            score += 35
        elif strategy == "toc_fragment":
            fragment_match_rate = float(metrics.get("fragment_match_rate") or 0)
            score += 20 * fragment_match_rate
            if (
                fragment_match_rate >= 0.90
                and float(metrics.get("document_coverage_ratio") or 0) >= 0.50
                and float(metrics.get("sentence_coverage_ratio") or 0) >= 0.70
            ):
                # A near-complete, high-coverage fragment map is preferable to
                # exposing a few giant physical converter files as chapters.
                score += 20
        elif strategy == "heading_fallback":
            score += 8 if useful_count >= 2 else 0
        elif strategy == "spine_fallback" and useful_count >= 2:
            score += 6
        score -= 25 * int(metrics.get("filename_title_count") or 0)
        visible_generated_count = int(metrics.get("visible_generated_title_count") or 0)
        score -= 35 * visible_generated_count
        if int(metrics.get("generated_unit_count") or 0) > visible_generated_count:
            score -= 8
        score -= 30 * float(metrics.get("duplicate_title_ratio") or 0)
        if max_sentences > 1200:
            score -= 45
        elif max_sentences > 300:
            score -= 15
        if "weak_toc" in warnings and unit_count <= 1:
            score -= 35
        if "collapsed_units" in warnings:
            score -= 45
        if "low_fragment_match_rate" in warnings:
            score -= 60 if float(metrics.get("fragment_match_rate") or 0) < 0.4 else 35
        if "low_document_coverage" in warnings:
            score -= 80
        if "low_sentence_coverage" in warnings:
            score -= 65
        if "sentence_coverage_overflow" in warnings:
            score -= min(
                50,
                100 * float(metrics.get("sentence_overflow_ratio") or 0),
            )
        return score

    def _build_parse_report(
        self, candidate: Dict[str, Any], package: Optional[EpubPackage]
    ) -> Dict[str, Any]:
        metrics = dict(candidate.get("metrics") or {})
        warnings = sorted(set(candidate.get("warnings") or []))
        report = {
            "quality_status": "ready",
            "strategy": candidate.get("strategy"),
            "warnings": warnings,
            "metrics": metrics,
            "sample_titles": metrics.get("sample_titles") or {"first": [], "last": []},
        }
        report["quality_status"] = self._classify_parse_quality(report)
        return report

    def _classify_parse_quality(self, report: Dict[str, Any]) -> str:
        metrics = dict(report.get("metrics") or {})
        warnings = set(report.get("warnings") or [])
        if int(metrics.get("unit_count") or 0) == 0:
            return "failed"
        if int(metrics.get("useful_unit_count") or 0) == 0:
            return (
                "degraded"
                if int(metrics.get("max_sentence_count") or 0) > 0
                else "failed"
            )
        if "collapsed_units" in warnings or (
            "filename_titles" in warnings and int(metrics.get("unit_count") or 0) <= 1
        ):
            return "degraded"
        if "giant_unit" in warnings and int(metrics.get("unit_count") or 0) <= 2:
            return "degraded"
        if (
            "weak_toc" in warnings
            and int(metrics.get("unit_count") or 0) <= 1
            and int(metrics.get("max_sentence_count") or 0) == 0
            and int(metrics.get("empty_unit_count") or 0)
            >= int(metrics.get("unit_count") or 0)
        ):
            return "degraded"
        if "numeric_sequence_anomaly" in warnings:
            return "degraded"
        if "duplicate_titles" in warnings:
            return "degraded"
        if (
            report.get("strategy") == "heading_fallback"
            and int(metrics.get("unit_count") or 0) <= 2
            and int(metrics.get("max_sentence_count") or 0) < 50
        ):
            return "degraded"
        if warnings:
            return "ready_with_warnings"
        return "ready"

    def _degraded_parse_requires_mixed_profile(self, report: Dict[str, Any]) -> bool:
        if report.get("quality_status") != "degraded":
            return False
        metrics = dict(report.get("metrics") or {})
        warnings = set(report.get("warnings") or [])
        unit_count = int(metrics.get("unit_count") or 0)
        if "collapsed_units" in warnings:
            return True
        if "giant_unit" in warnings and unit_count <= 2:
            return True
        if (
            report.get("strategy") == "heading_fallback"
            and unit_count <= 2
            and int(metrics.get("max_sentence_count") or 0) < 50
        ):
            return True
        return False

    def _build_segment_article(
        self,
        *,
        article: Dict[str, Any],
        segment_blocks: Sequence[ContentBlock],
        title: str,
        href: str,
        start_fragment: Optional[str],
        end_fragment: Optional[str],
        split_strategy: str,
        sentence_start: int,
        physical_sentence_count: int,
        heading_title: Optional[str] = None,
        toc_href: Optional[str] = None,
        for_merge: bool = False,
    ) -> Optional[Dict[str, Any]]:
        sentence_count = sum(
            len(block.sentences or [])
            for block in segment_blocks
            if block.type == BlockType.PARAGRAPH
        )
        # Short physical pieces are private merge inputs, never standalone
        # admitted chapters. The finished recovery units and catalog retain
        # their existing three-sentence/image-page admission rules.
        if sentence_count < 3 and not for_merge:
            return None

        full_text, summary = self._summarize_blocks(segment_blocks)
        image_count = summary.image_count
        preview_sentence = summary.preview
        content_profile = self._classify_content_profile(
            sentence_count=sentence_count,
            image_count=image_count,
            fixed_layout=for_merge and article.get("content_profile") == "fixed_layout",
        )
        anchor_digest = summary.digest.hexdigest()
        document_spans = [
            {
                **dict(span),
                "physical_start": sentence_start,
                "physical_end": sentence_start + sentence_count,
                "logical_start": 0,
                "logical_end": sentence_count,
                "sentence_anchor_digest": anchor_digest,
            }
            for span in article.get("document_spans") or []
            if isinstance(span, dict)
            and str(span.get("document_path") or "")
            == str(article.get("document_path") or "")
        ]
        split_article = dict(article)
        split_article.update(
            {
                "title": title,
                "full_text": full_text,
                "blocks": segment_blocks,
                "raw_images": summary.raw_images,
                "is_toc": False,
                "block_sentence_count": sentence_count,
                "sentence_anchor_digest": anchor_digest,
                "previous_unit_model_version": int(
                    article.get("previous_unit_model_version") or 0
                ),
                "previous_sentence_anchor_map": self._copy_anchors(
                    article, "previous_sentence_anchor_map"
                ),
                "previous_sentence_anchor_pairs": self._copy_anchors(
                    article, "previous_sentence_anchor_pairs"
                ),
                "preview_sentence": preview_sentence,
                "content_profile": content_profile,
                "progress_unit": get_article_progress_unit(content_profile),
                "href": href,
                "start_fragment": start_fragment,
                "end_fragment": end_fragment,
                "split_strategy": split_strategy,
                "unit_model_version": EPUB_UNIT_MODEL_VERSION,
                "physical_sentence_start": sentence_start,
                "physical_sentence_end": sentence_start + sentence_count,
                "physical_sentence_count": physical_sentence_count,
                "logical_sentence_start": 0,
                "logical_sentence_end": sentence_count,
                "document_spans": document_spans,
            }
        )
        if heading_title is not None:
            split_article["heading_title"] = heading_title
        if toc_href is not None:
            split_article["toc_href"] = toc_href
        return split_article

    def _sentence_offsets_for_splits(self, blocks, starts):
        """Count once; retain offsets only for the actual split boundaries."""
        selected_starts = set(starts)
        offsets = {}
        total = 0
        for block_index, block in enumerate(blocks):
            if block_index in selected_starts:
                offsets[block_index] = total
            if block.type == BlockType.PARAGRAPH:
                total += len(block.sentences or [])
        return total, offsets

    def _split_article_by_headings(
        self, article: Dict[str, Any]
    ) -> List[Dict[str, Any]]:
        if article.get("content_profile") != "prose":
            return []

        blocks = self._article_blocks(article)
        if not blocks:
            return []

        boundaries: List[tuple[int, ContentBlock]] = []
        for block_index, block in enumerate(blocks):
            if block.type not in {BlockType.HEADING, BlockType.PARAGRAPH}:
                continue
            text = str(block.text or "").strip()
            if self._is_chapter_heading_candidate(text):
                boundaries.append((block_index, block))

        if len(boundaries) < 2:
            return []
        if any(
            block.type == BlockType.IMAGE or str(block.text or "").strip()
            for block in blocks[: boundaries[0][0]]
        ):
            # Prefer continuous reading over a split that loses its opening.
            return []

        physical_sentence_count, sentence_offsets = self._sentence_offsets_for_splits(
            blocks, (block_index for block_index, _ in boundaries)
        )
        split_articles: List[Dict[str, Any]] = []
        for boundary_index, (start_block, heading_block) in enumerate(boundaries):
            end_block = (
                boundaries[boundary_index + 1][0]
                if boundary_index + 1 < len(boundaries)
                else len(blocks)
            )
            segment_blocks = blocks[start_block:end_block]
            sentence_start = sentence_offsets[start_block]
            heading_title = str(heading_block.text or "").strip()
            split_article = self._build_segment_article(
                article=article,
                segment_blocks=segment_blocks,
                title=heading_title,
                heading_title=heading_title,
                href=str(article.get("document_path") or ""),
                start_fragment=heading_block.source_fragment,
                end_fragment=boundaries[boundary_index + 1][1].source_fragment
                if boundary_index + 1 < len(boundaries)
                else None,
                split_strategy="heading_fallback",
                sentence_start=sentence_start,
                physical_sentence_count=physical_sentence_count,
            )
            if split_article is None:
                # Do not drop short labels/sections merely to make a heading plan.
                return []
            split_articles.append(split_article)

        return split_articles if len(split_articles) >= 2 else []

    def _split_article_by_toc_fragments(
        self,
        article: Dict[str, Any],
        package: Optional[EpubPackage],
        *,
        include_document_starts: bool = False,
        preserve_zero_sentence_prefix: bool = False,
        retain_short_for_recovery: bool = False,
    ) -> List[Dict[str, Any]]:
        if (
            package is None
            or not package.toc
            or article.get("content_profile") != "prose"
        ):
            return []

        document_path = str(article.get("document_path") or "").replace("\\", "/")
        if not document_path:
            return []

        blocks = self._article_blocks(article)
        if not blocks:
            return []

        fragment_to_block_index: Dict[str, int] = {}
        for block_index, block in enumerate(blocks):
            fragment = block.source_fragment
            if fragment and fragment not in fragment_to_block_index:
                fragment_to_block_index[fragment] = block_index

        candidates: List[tuple[int, Optional[str], EpubTocItem]] = []
        document_start: Optional[EpubTocItem] = None
        seen_block_indexes: set[int] = set()
        for toc_item in self._iter_toc_items(list(package.toc)):
            path, fragment = self._split_toc_href(toc_item.href)
            if not self._same_epub_path(path, document_path, package):
                continue
            if not fragment:
                if document_start is None:
                    document_start = toc_item
                continue
            fragment_candidates = [fragment]
            try:
                decoded = unquote(fragment)
            except Exception:
                decoded = fragment
            if decoded != fragment:
                fragment_candidates.append(decoded)
            block_index = next(
                (
                    fragment_to_block_index[value]
                    for value in fragment_candidates
                    if value in fragment_to_block_index
                ),
                None,
            )
            if block_index is None or block_index in seen_block_indexes:
                continue
            seen_block_indexes.add(block_index)
            candidates.append((block_index, fragment, toc_item))

        # Preserve a resolved fragment's label at block zero. Otherwise an
        # explicit whole-document TOC target supplies its real start boundary.
        if (
            include_document_starts
            and document_start is not None
            and 0 not in seen_block_indexes
        ):
            candidates.append((0, None, document_start))
        candidates.sort(key=lambda candidate: candidate[0])
        if not candidates:
            return []
        if any(
            current[0] >= next_candidate[0]
            for current, next_candidate in zip(candidates, candidates[1:])
        ):
            return []

        if (
            preserve_zero_sentence_prefix
            and len(candidates) > 1
            and candidates[0][0] == 0
            and candidates[0][1] is None
        ):
            prefix = blocks[: candidates[1][0]]
            if all(
                not (block.type == BlockType.PARAGRAPH and block.sentences)
                and block.type != BlockType.IMAGE
                and (
                    not str(block.text or "").strip() or block.type == BlockType.HEADING
                )
                for block in prefix
            ):
                # A corroborated section label has no sentence coordinate but
                # still belongs in the first essay's unchanged block stream.
                _, fragment, item = candidates[1]
                candidates = [(0, fragment, item), *candidates[2:]]

        physical_sentence_count, sentence_offsets = self._sentence_offsets_for_splits(
            blocks, (block_index for block_index, _, _ in candidates)
        )
        split_articles: List[Dict[str, Any]] = []
        for candidate_index, (start_block, fragment, toc_item) in enumerate(candidates):
            end_block = (
                candidates[candidate_index + 1][0]
                if candidate_index + 1 < len(candidates)
                else len(blocks)
            )
            segment_blocks = blocks[start_block:end_block]
            sentence_start = sentence_offsets[start_block]
            end_fragment = (
                candidates[candidate_index + 1][1]
                if candidate_index + 1 < len(candidates)
                else None
            )
            split_article = self._build_segment_article(
                article=article,
                segment_blocks=segment_blocks,
                title=toc_item.title,
                href=f"{document_path}#{fragment}" if fragment else document_path,
                toc_href=toc_item.href,
                start_fragment=fragment,
                end_fragment=end_fragment,
                split_strategy="toc_fragment",
                sentence_start=sentence_start,
                physical_sentence_count=physical_sentence_count,
                for_merge=retain_short_for_recovery,
            )
            if split_article is not None:
                split_articles.append(split_article)

        # This document may contain a single chapter while other documents
        # supply the remaining TOC fragments. Keep its one valid reading range.
        return split_articles


def plan_logical_units(
    articles: List[Dict[str, Any]],
    package: Optional[EpubPackage],
    *,
    extract_structured_blocks: StructuredBlockExtractor,
    get_block_sentence_count: ArticleSentenceCounter,
    scratch: EpubScratch | None = None,
) -> tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Plan complete logical units and their parse report without provider state."""

    planner = _LogicalUnitPlanner(
        extract_structured_blocks=extract_structured_blocks,
        get_block_sentence_count=get_block_sentence_count,
        scratch=scratch,
    )
    return planner._plan_logical_articles(articles, package)
