from __future__ import annotations

import argparse
import json
from pathlib import Path

from noquitlingo_dictionary.artifacts.payload_audit import (
    DEFAULT_WARN_PAYLOAD_BYTES,
    audit_artifact_payloads,
)


DEFAULT_OUTPUT = Path("tmp/dictionary-payload-audit.json")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Audit compiled dictionary artifact payload sizes"
    )
    parser.add_argument(
        "--artifact-dir", type=Path, default=Path("dictionary-artifacts")
    )
    parser.add_argument("--source", default="all")
    parser.add_argument("--word", action="append", default=None)
    parser.add_argument("--top", type=int, default=10)
    parser.add_argument(
        "--warn-payload-bytes",
        type=int,
        default=DEFAULT_WARN_PAYLOAD_BYTES,
        help="Mark individual entries above this size as payload warnings.",
    )
    parser.add_argument(
        "--max-payload-bytes",
        type=int,
        default=None,
        help="Optional release policy threshold for maximum materialized payload.",
    )
    parser.add_argument(
        "--fail-on-max-payload-size",
        action="store_true",
        help="Exit non-zero when max payload size exceeds --max-payload-bytes.",
    )
    parser.add_argument("--output-json", type=Path, default=DEFAULT_OUTPUT)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    report = audit_artifact_payloads(
        artifact_dir=args.artifact_dir,
        source=args.source,
        words=args.word,
        top=args.top,
        warn_payload_bytes=args.warn_payload_bytes,
        max_payload_bytes=args.max_payload_bytes,
    )
    args.output_json.parent.mkdir(parents=True, exist_ok=True)
    args.output_json.write_text(
        json.dumps(report, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"Wrote dictionary payload audit to {args.output_json}")
    for source_id, source_report in report["sources"].items():
        if source_report.get("skipped"):
            print(f"[{source_id}] skipped: {source_report['reason']}")
            continue
        summary = source_report["payload_summary"]
        print(
            f"[{source_id}] entries={summary['materialized_entry_count']} "
            f"max={summary['max_payload_size_bytes']}B "
            f"largest={summary['largest_word']} "
            f"warn_count={summary['warning_payload_count']}"
        )

    if report["payload_size_failed"]:
        print(
            "Payload size policy failed: "
            + ", ".join(
                f"{item['source_id']} max={item['max_payload_size_bytes']}B"
                for item in report["payload_size_failures"]
            )
        )
        if args.fail_on_max_payload_size:
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
