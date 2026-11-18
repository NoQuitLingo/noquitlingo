"""Extract reusable, nested complete-headword samples from fixed original inputs."""

from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import time
from pathlib import Path

FOCUS = [
    "bank",
    "apple",
    "run",
    "a",
    "basic research",
    "3d",
    "beautiful",
    "Boston",
    "humanities",
    "karezza",
    "give up",
    "subject to",
    "close",
    "close_1",
    "take off",
    "well-being",
    "can't",
    "go",
    "went",
    "colour",
    "color",
    "ice cream",
    "lead",
    "read",
    "record",
    "set",
    "get",
    "do",
    "New York",
    "Apple",
    "the",
    "information",
    "fish",
    "child",
    "mouse",
    "axes",
    "data",
    "in",
    "with",
    "under",
    "book",
    "water",
    "money",
    "cat",
    "dog",
    "zebra",
    "éclair",
    "café",
    "naïve",
    "computer",
]


def write_scope(root: Path, available: list[str], maximum: int):
    found_focus = [word for word in FOCUS if word in set(available)]
    ordered = list(dict.fromkeys([*found_focus, *available]))
    reports = {}
    for stage, limit in [("a", 50), ("b", 1000), ("c", 10000), ("d", 50000)]:
        if limit > maximum:
            continue
        selected = ordered[:limit]
        content = "\n".join(selected) + "\n"
        (root / f"stage-{stage}.txt").write_text(content, encoding="utf-8")
        reports[stage] = {
            "words": len(selected),
            "sha256": hashlib.sha256(content.encode()).hexdigest(),
        }
    return {
        "stages": reports,
        "focus_found": found_focus,
        "focus_absent": [w for w in FOCUS if w not in found_focus],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", choices=["ecdict", "wiktextract"], required=True)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--maximum", type=int, default=50000)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    started = time.perf_counter()
    words = []
    if args.source == "ecdict":
        with sqlite3.connect(f"file:{args.input.as_posix()}?mode=ro", uri=True) as conn:
            words = [
                r[0]
                for r in conn.execute(
                    "SELECT word FROM stardict ORDER BY id LIMIT ?", (args.maximum,)
                )
            ]
            placeholders = ",".join("?" for _ in FOCUS)
            words.extend(
                r[0]
                for r in conn.execute(
                    f"SELECT word FROM stardict WHERE word IN ({placeholders}) ORDER BY id",
                    FOCUS,
                )
            )
        report = write_scope(args.output, words, args.maximum)
    else:
        current = None
        selected = False
        scanned, english, stored = 0, 0, 0
        focus = set(FOCUS)
        # Parsing every row preserves actual language/headword grouping. The
        # extracted JSONL remains an upstream input, never a merged sample DB.
        with (
            args.input.open("r", encoding="utf-8") as source,
            (args.output / "sample.jsonl").open("w", encoding="utf-8") as output,
        ):
            for line in source:
                scanned += 1
                item = json.loads(line)
                if item.get("lang_code") != "en":
                    continue
                english += 1
                word = item.get("word")
                if not word:
                    continue
                if word != current:
                    current = word
                    selected = len(words) < args.maximum or word in focus
                    if selected:
                        words.append(word)
                if selected:
                    output.write(line)
                    stored += 1
                if scanned % 1000000 == 0:
                    print(
                        json.dumps(
                            {
                                "scanned_records": scanned,
                                "stored_records": stored,
                                "elapsed_seconds": time.perf_counter() - started,
                            }
                        ),
                        flush=True,
                    )
        report = {
            **write_scope(args.output, words, args.maximum),
            "scanned_records": scanned,
            "english_records": english,
            "stored_records": stored,
        }
    report.update(
        source=args.source,
        original_input=str(args.input),
        elapsed_seconds=time.perf_counter() - started,
    )
    (args.output / "extraction.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    main()
