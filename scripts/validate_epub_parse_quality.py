# ruff: noqa: E402
import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Any, Sequence

from sqlalchemy import select

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.core.db import AsyncSessionLocal
from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.reading.reading_content_indexer import _resolve_epub_filename
from app.services.content_providers.epub_provider import EpubProvider


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Validate EPUB parser quality against indexed Reading books."
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Maximum number of indexed EPUB books to inspect.",
    )
    parser.add_argument(
        "--format",
        choices=("json", "table"),
        default="json",
        help="Output format.",
    )
    return parser.parse_args(argv)


def summarize_parse_result(
    *,
    provider: EpubProvider,
    item: dict[str, Any],
    articles: list[dict[str, Any]],
    report: dict[str, Any],
) -> dict[str, Any]:
    sentence_counts = [
        provider.get_block_sentence_count(article) for article in articles
    ]
    titles = [str(article.get("title") or "") for article in articles]
    warnings = report.get("warnings") if isinstance(report, dict) else []
    status = report.get("quality_status") if isinstance(report, dict) else None
    return {
        "item_id": item.get("item_id"),
        "title": item.get("title"),
        "filename": item.get("filename"),
        "status": status or "unknown",
        "strategy": report.get("strategy") if isinstance(report, dict) else None,
        "unit_count": len(articles),
        "max_sentence_count": max(sentence_counts, default=0),
        "filename_title_count": sum(
            1 for title in titles if provider._is_filename_like_title(title)
        ),
        "generated_unit_count": sum(
            1
            for article in articles
            if provider._is_generated_title(str(article.get("title") or ""))
            or provider._is_front_matter_unit(article)
        ),
        "warnings": list(warnings or []),
        "first_titles": titles[:5],
        "last_titles": titles[-5:] if len(titles) > 5 else [],
    }


async def load_indexed_epub_items(limit: int | None = None) -> list[dict[str, Any]]:
    active_unit_exists = (
        select(SourceItemUnit.id)
        .where(SourceItemUnit.source_item_id == SourceItem.id)
        .where(SourceItemUnit.status == "active")
        .exists()
    )
    statement = (
        select(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_type == "reading")
        .where(ContentSource.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
        .where(active_unit_exists)
        .order_by(SourceItem.updated_at.desc(), SourceItem.id.desc())
    )
    if limit is not None:
        statement = statement.limit(max(limit, 0))

    async with AsyncSessionLocal() as db:
        rows = await db.execute(statement)
        items = []
        for item in rows.scalars().all():
            items.append(
                {
                    "item_id": item.item_id,
                    "title": item.title,
                    "filename": _resolve_epub_filename(item),
                }
            )
        return items


async def collect_summaries(limit: int | None = None) -> list[dict[str, Any]]:
    provider = EpubProvider()
    summaries: list[dict[str, Any]] = []
    for item in await load_indexed_epub_items(limit):
        filename = item.get("filename")
        if not filename:
            summaries.append(
                {
                    **item,
                    "status": "failed",
                    "strategy": None,
                    "unit_count": 0,
                    "max_sentence_count": 0,
                    "filename_title_count": 0,
                    "generated_unit_count": 0,
                    "warnings": ["missing_filename"],
                    "first_titles": [],
                    "last_titles": [],
                }
            )
            continue
        articles = provider.get_articles(str(filename))
        report = provider.get_parse_report(str(filename))
        summaries.append(
            summarize_parse_result(
                provider=provider,
                item=item,
                articles=articles,
                report=report,
            )
        )
    return summaries


def print_table(summaries: list[dict[str, Any]]) -> None:
    headers = [
        "status",
        "units",
        "max_sent",
        "filename_titles",
        "generated_units",
        "title",
    ]
    print("\t".join(headers))
    for summary in summaries:
        print(
            "\t".join(
                [
                    str(summary.get("status") or ""),
                    str(summary.get("unit_count") or 0),
                    str(summary.get("max_sentence_count") or 0),
                    str(summary.get("filename_title_count") or 0),
                    str(summary.get("generated_unit_count") or 0),
                    str(summary.get("title") or ""),
                ]
            )
        )


async def run(args: argparse.Namespace) -> int:
    summaries = await collect_summaries(args.limit)
    if args.format == "table":
        print_table(summaries)
    else:
        print(
            json.dumps(
                {
                    "schema_version": "1.0",
                    "total": len(summaries),
                    "results": summaries,
                },
                ensure_ascii=False,
                indent=2,
                sort_keys=True,
            )
        )
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    return asyncio.run(run(parse_args(argv)))


if __name__ == "__main__":
    raise SystemExit(main())
