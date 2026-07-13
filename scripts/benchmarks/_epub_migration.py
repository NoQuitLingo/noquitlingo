from __future__ import annotations

import argparse
import json
import posixpath
from collections import Counter
from pathlib import Path
from urllib.parse import unquote


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--old", type=Path, required=True)
    parser.add_argument("--new", type=Path, required=True)
    parser.add_argument("--output", type=Path)
    return parser.parse_args()


def read_books(path: Path) -> dict[str, dict]:
    books = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        row = json.loads(line)
        if row.get("kind") == "book" and row.get("status", "ok") == "ok":
            books[row["filename"]] = row
    return books


def norm_path(value: object) -> str:
    raw = unquote(str(value or "")).replace("\\", "/").split("#", 1)[0]
    if not raw:
        return ""
    normalized = posixpath.normpath(raw).lstrip("./")
    return "" if normalized == "." else normalized.casefold()


def detail(unit: dict) -> dict:
    return unit.get("detail_json") or unit


def path(unit: dict) -> str:
    payload = detail(unit)
    return norm_path(
        payload.get("document_path") or payload.get("href") or payload.get("toc_href")
    )


def bounds(unit: dict) -> tuple[int, int] | None:
    payload = detail(unit)
    try:
        start = int(payload.get("physical_sentence_start"))
        end = int(payload.get("physical_sentence_end"))
    except (TypeError, ValueError):
        return None
    return (start, end) if end > start else None


def title(unit: dict) -> str:
    return " ".join(str(unit.get("title") or "").casefold().split())


def build_migration_report(old_path: Path, new_path: Path) -> dict:
    old = read_books(old_path)
    new = read_books(new_path)
    totals: Counter[str] = Counter()
    uncovered: list[dict] = []

    for filename in sorted(old.keys() & new.keys()):
        old_units = (
            old[filename].get("index_entries")
            or old[filename].get("articles")
            or []
        )
        new_units = (
            new[filename].get("index_entries")
            or new[filename].get("articles")
            or []
        )
        new_titles = Counter(title(unit) for unit in new_units if title(unit))
        for old_index, old_unit in enumerate(old_units):
            totals["old_units"] += 1
            old_bounds = bounds(old_unit)
            old_path_value = path(old_unit)
            candidates = [
                unit
                for unit in new_units
                if old_path_value and path(unit) == old_path_value
            ]
            total = 0
            if old_bounds:
                start, end = old_bounds
                total = end - start
                totals["total_old_sentences"] += total
            if old_bounds and candidates:
                covered: set[int] = set()
                for candidate in candidates:
                    candidate_bounds = bounds(candidate)
                    if candidate_bounds is None:
                        continue
                    overlap_start = max(start, candidate_bounds[0])
                    overlap_end = min(end, candidate_bounds[1])
                    covered.update(range(overlap_start, overlap_end))
                totals["physically_covered_sentences"] += len(covered)
                if len(covered) == total:
                    totals["range_full_units"] += 1
                    continue
                if covered:
                    totals["range_partial_units"] += 1

            old_title = title(old_unit)
            exact_locator = [
                unit
                for unit in candidates
                if str(detail(unit).get("start_fragment") or "")
                == str(detail(old_unit).get("start_fragment") or "")
                and str(detail(unit).get("end_fragment") or "")
                == str(detail(old_unit).get("end_fragment") or "")
            ]
            if len(exact_locator) == 1:
                totals["locator_fallback_units"] += 1
                totals["fallback_mapped_sentences"] += total
            elif old_title and new_titles[old_title] == 1:
                totals["title_fallback_units"] += 1
                totals["fallback_mapped_sentences"] += total
            else:
                totals["unmapped_units"] += 1
                totals["unmapped_sentences"] += total
                if len(uncovered) < 30:
                    uncovered.append(
                        {
                            "filename": filename,
                            "index": old_index,
                            "title": old_unit.get("title"),
                            "path": old_path_value,
                            "bounds": old_bounds,
                            "candidate_count": len(candidates),
                        }
                    )

    return {"totals": dict(totals), "sample_unmapped": uncovered}


def main() -> int:
    args = parse_args()
    report = build_migration_report(args.old, args.new)
    result = json.dumps(report, ensure_ascii=False, indent=2)
    if args.output is not None:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(result + "\n", encoding="utf-8", newline="\n")
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
