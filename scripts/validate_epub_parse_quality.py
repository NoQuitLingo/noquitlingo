# ruff: noqa: E402
import argparse
import asyncio
from collections import Counter
from collections.abc import Mapping, Sequence
import json
import sys
from pathlib import Path
from typing import Any

from sqlalchemy import func, select

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.core.db import AsyncSessionLocal
from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.reading.epub_index_builder import (
    EpubIndexCandidate,
    build_epub_index_candidate,
)
from app.services.content.reading.reading_content_indexer import _resolve_epub_filename
from app.services.content_providers.epub_provider import EpubProvider


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Validate EPUB parse quality and production index candidates for all "
            "active Reading books."
        )
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Maximum number of active EPUB books to inspect.",
    )
    parser.add_argument(
        "--format",
        choices=("json", "table"),
        default="json",
        help="Output format.",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Return non-zero when any production candidate violates a hard gate.",
    )
    return parser.parse_args(argv)


def _mapping(value: Any) -> dict[str, Any]:
    return dict(value) if isinstance(value, Mapping) else {}


def _integer(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _block_type(block: Any) -> str:
    value = (
        block.get("type") if isinstance(block, Mapping) else getattr(block, "type", "")
    )
    value = getattr(value, "value", value)
    return str(value or "").rsplit(".", 1)[-1].lower()


def _article_projection_metrics(articles: list[dict[str, Any]]) -> dict[str, Any]:
    profile_counts: Counter[str] = Counter()
    raw_image_count = 0
    image_block_count = 0
    for article in articles:
        profile = str(article.get("content_profile") or "unknown")
        profile_counts[profile] += 1
        raw_images = article.get("raw_images")
        if isinstance(raw_images, (list, tuple)):
            raw_image_count += len(raw_images)
        blocks = article.get("blocks")
        if isinstance(blocks, (list, tuple)):
            image_block_count += sum(_block_type(block) == "image" for block in blocks)
    return {
        "profile_counts": dict(sorted(profile_counts.items())),
        "raw_image_count": raw_image_count,
        "image_block_count": image_block_count,
    }


def _zero_index_candidate_error(candidate: EpubIndexCandidate) -> str | None:
    if candidate.article_count <= 0 or candidate.entries:
        return None
    metrics = _mapping(candidate.parse_report.get("metrics"))
    return (
        "EPUB produced zero indexable units: "
        f"articles={candidate.article_count} "
        f"quality={candidate.parse_quality_status or 'unknown'} "
        f"useful_units={_integer(metrics.get('useful_unit_count'))}"
    )


def hard_failure_reasons(summary: Mapping[str, Any]) -> list[str]:
    reasons: list[str] = []
    if summary.get("candidate_error"):
        reasons.append("candidate_error")
    if (
        _integer(summary.get("article_count")) > 0
        and _integer(summary.get("index_entry_count")) == 0
    ):
        reasons.append("parsed_articles_without_index_entries")
    if summary.get("status") == "failed":
        reasons.append("parse_quality_failed")
    return reasons


def strict_failure_count(summaries: Sequence[Mapping[str, Any]]) -> int:
    return sum(
        1
        for summary in summaries
        if summary.get("hard_failures") or hard_failure_reasons(summary)
    )


def summarize_parse_result(
    *,
    provider: EpubProvider,
    item: dict[str, Any],
    articles: list[dict[str, Any]],
    report: dict[str, Any],
    candidate: EpubIndexCandidate,
    candidate_error: str | None = None,
) -> dict[str, Any]:
    sentence_counts = [
        provider.get_block_sentence_count(article) for article in articles
    ]
    titles = [str(article.get("title") or "") for article in articles]
    warnings = report.get("warnings") if isinstance(report, dict) else []
    status = candidate.parse_quality_status or report.get("quality_status")
    metrics = _mapping(report.get("metrics"))
    semantic_counts = _mapping(report.get("semantic_counts"))
    projection = _article_projection_metrics(articles)
    summary = {
        "item_id": item.get("item_id"),
        "title": item.get("title"),
        "filename": item.get("filename"),
        "status": status or "unknown",
        "strategy": report.get("strategy") if isinstance(report, dict) else None,
        "source_item_id": candidate.source_item_id,
        "article_count": candidate.article_count,
        "unit_count": len(articles),
        "useful_unit_count": _integer(metrics.get("useful_unit_count")),
        "index_entry_count": len(candidate.entries),
        "image_event_count": _integer(semantic_counts.get("image")),
        "image_block_count": projection["image_block_count"],
        "raw_image_count": projection["raw_image_count"],
        "profile_counts": projection["profile_counts"],
        "candidate_error": candidate_error,
        "active_index": _mapping(item.get("active_index")),
        "persisted_candidate": _mapping(item.get("persisted_candidate")),
        "max_sentence_count": max(sentence_counts, default=0),
        "filename_title_count": sum(
            1 for title in titles if provider._is_filename_like_title(title)
        ),
        "generated_unit_count": sum(
            1
            for article in articles
            if provider._is_generated_title(str(article.get("title") or ""))
            or article.get("is_toc")
        ),
        "warnings": list(warnings or []),
        "first_titles": titles[:5],
        "last_titles": titles[-5:] if len(titles) > 5 else [],
    }
    summary["hard_failures"] = hard_failure_reasons(summary)
    return summary


def _failed_summary(
    item: Mapping[str, Any],
    *,
    error: str,
) -> dict[str, Any]:
    summary = {
        "item_id": item.get("item_id"),
        "title": item.get("title"),
        "filename": item.get("filename"),
        "status": "failed",
        "strategy": None,
        "source_item_id": None,
        "article_count": 0,
        "unit_count": 0,
        "useful_unit_count": 0,
        "index_entry_count": 0,
        "image_event_count": 0,
        "image_block_count": 0,
        "raw_image_count": 0,
        "profile_counts": {},
        "candidate_error": error,
        "active_index": _mapping(item.get("active_index")),
        "persisted_candidate": _mapping(item.get("persisted_candidate")),
        "max_sentence_count": 0,
        "filename_title_count": 0,
        "generated_unit_count": 0,
        "warnings": [error],
        "first_titles": [],
        "last_titles": [],
    }
    summary["hard_failures"] = hard_failure_reasons(summary)
    return summary


def _is_relevant_epub_item(item: SourceItem, filename: str | None) -> bool:
    detail = _mapping(item.detail_json)
    source_format = str(detail.get("source_format") or "").lower()
    if source_format == "pdf":
        return False
    if filename:
        return not filename.lower().endswith(".pdf")
    return source_format == "epub"


def _active_index_state(item: SourceItem, active_unit_count: int) -> dict[str, Any]:
    detail = _mapping(item.detail_json)
    status = detail.get("index_status")
    if not status:
        status = "indexed" if active_unit_count else "not_indexed"
    return {
        "status": status,
        "unit_count": active_unit_count,
        "artifact_key": item.active_epub_artifact_key,
        "error": detail.get("index_error"),
        "parse_quality_status": detail.get("epub_parse_quality_status"),
        "parse_warning_count": detail.get("epub_parse_warning_count"),
        "parse_report_id": detail.get("epub_parse_report_id"),
        "parse_report_resource": (
            "parse_report" if detail.get("storage_mode") == "managed" else None
        ),
    }


async def load_active_epub_items(limit: int | None = None) -> list[dict[str, Any]]:
    statement = (
        select(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_type == "reading")
        .where(ContentSource.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
        .order_by(SourceItem.updated_at.desc(), SourceItem.id.desc())
    )

    async with AsyncSessionLocal() as db:
        rows = await db.execute(statement)
        source_items = list(rows.scalars().all())
        item_ids = [item.id for item in source_items]
        active_counts: dict[int, int] = {}
        if item_ids:
            count_rows = await db.execute(
                select(SourceItemUnit.source_item_id, func.count(SourceItemUnit.id))
                .where(SourceItemUnit.source_item_id.in_(item_ids))
                .where(SourceItemUnit.status == "active")
                .group_by(SourceItemUnit.source_item_id)
            )
            active_counts = {
                int(source_item_id): int(count)
                for source_item_id, count in count_rows.all()
            }

        items: list[dict[str, Any]] = []
        max_items = max(limit, 0) if limit is not None else None
        for item in source_items:
            filename = _resolve_epub_filename(item)
            if not _is_relevant_epub_item(item, filename):
                continue
            detail = _mapping(item.detail_json)
            items.append(
                {
                    "item_id": item.item_id,
                    "title": item.title,
                    "filename": filename,
                    "active_index": _active_index_state(
                        item, active_counts.get(item.id, 0)
                    ),
                    "persisted_candidate": _mapping(
                        detail.get("epub_artifact_candidate")
                    ),
                }
            )
            if max_items is not None and len(items) >= max_items:
                break
        return items


# Compatibility for callers that imported the previous helper name.
load_indexed_epub_items = load_active_epub_items


async def collect_summaries(limit: int | None = None) -> list[dict[str, Any]]:
    provider = EpubProvider()
    summaries: list[dict[str, Any]] = []
    for item in await load_active_epub_items(limit):
        filename = item.get("filename")
        if not filename:
            summaries.append(_failed_summary(item, error="missing_filename"))
            continue
        try:
            candidate = build_epub_index_candidate(provider, str(filename))
            articles = provider.get_articles(str(filename))
            report = dict(candidate.parse_report)
            candidate_error = _zero_index_candidate_error(candidate)
            summaries.append(
                summarize_parse_result(
                    provider=provider,
                    item=item,
                    articles=articles,
                    report=report,
                    candidate=candidate,
                    candidate_error=candidate_error,
                )
            )
        except Exception as error:  # noqa: BLE001 - report every bad user EPUB
            summaries.append(
                _failed_summary(
                    item,
                    error=f"{type(error).__name__}: {str(error)[:1000]}",
                )
            )
    return summaries


def print_table(summaries: list[dict[str, Any]]) -> None:
    headers = [
        "status",
        "articles",
        "useful",
        "index_entries",
        "images",
        "active_index",
        "candidate",
        "title",
    ]
    print("\t".join(headers))
    for summary in summaries:
        active_index = _mapping(summary.get("active_index"))
        persisted_candidate = _mapping(summary.get("persisted_candidate"))
        print(
            "\t".join(
                [
                    str(summary.get("status") or ""),
                    str(summary.get("article_count") or 0),
                    str(summary.get("useful_unit_count") or 0),
                    str(summary.get("index_entry_count") or 0),
                    "/".join(
                        [
                            str(summary.get("image_event_count") or 0),
                            str(summary.get("image_block_count") or 0),
                            str(summary.get("raw_image_count") or 0),
                        ]
                    ),
                    f"{active_index.get('status') or 'unknown'}:"
                    f"{active_index.get('unit_count') or 0}",
                    str(persisted_candidate.get("status") or "none"),
                    str(summary.get("title") or ""),
                ]
            )
        )


async def run(args: argparse.Namespace) -> int:
    summaries = await collect_summaries(args.limit)
    failure_count = strict_failure_count(summaries)
    if args.format == "table":
        print_table(summaries)
    else:
        print(
            json.dumps(
                {
                    "schema_version": "2.0",
                    "total": len(summaries),
                    "strict_failure_count": failure_count,
                    "results": summaries,
                },
                ensure_ascii=False,
                indent=2,
                sort_keys=True,
            )
        )
    return 1 if args.strict and failure_count else 0


def main(argv: Sequence[str] | None = None) -> int:
    return asyncio.run(run(parse_args(argv)))


if __name__ == "__main__":
    raise SystemExit(main())
