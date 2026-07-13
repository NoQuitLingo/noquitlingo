from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path
from typing import Any


CONTENT_FIELDS = (
    "record_count",
    "total_key_bytes",
    "total_value_bytes",
    "key_order_sha256",
    "value_order_sha256",
    "record_order_sha256",
    "first_samples",
    "last_samples",
)


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--baseline-mdx", type=Path, required=True)
    parser.add_argument("--baseline-mdd", type=Path, required=True)
    parser.add_argument("--candidate-mdx", type=Path, required=True)
    parser.add_argument("--candidate-mdd", type=Path, required=True)
    parser.add_argument("--reference-mdx", type=Path)
    parser.add_argument("--reference-mdd", type=Path)
    parser.add_argument("--baseline-label", default="baseline")
    parser.add_argument("--candidate-label", default="candidate")
    parser.add_argument("--reference-label", default="reference")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--markdown", type=Path, required=True)
    return parser.parse_args()


def _read_rows(path: Path) -> list[dict[str, Any]]:
    return [
        json.loads(line)
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]


def _identity(row: dict[str, Any]) -> tuple[str, int, int | None]:
    return (
        str(row.get("suffix") or "").lower(),
        int(row.get("size") or 0),
        int(row["mtime_ns"]) if row.get("mtime_ns") is not None else None,
    )


def _dedupe(
    rows: list[dict[str, Any]],
    expected_keys: set[tuple[str, int, int | None]],
) -> dict[tuple[str, int, int | None], dict[str, Any]]:
    result: dict[tuple[str, int, int | None], dict[str, Any]] = {}
    for row in rows:
        key = _identity(row)
        if key not in expected_keys:
            matching = [known for known in expected_keys if known[:2] == key[:2]]
            if len(matching) == 1:
                key = matching[0]
        result[key] = row
    return result


def build_report(
    *,
    manifest_path: Path,
    baseline_paths: dict[str, Path],
    candidate_paths: dict[str, Path],
    reference_paths: dict[str, Path] | None,
    baseline_label: str,
    candidate_label: str,
    reference_label: str,
) -> dict[str, Any]:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest_by_key = {
        (
            str(row["suffix"]).lower(),
            int(row["size"]),
            int(row["mtime_ns"]),
        ): row
        for row in manifest["files"]
    }
    report: dict[str, Any] = {
        "input_manifest": {
            "file_count": manifest["file_count"],
            "total_bytes": manifest["total_bytes"],
            "fingerprint": manifest.get("fingerprint"),
            "all_sha256_present": all(
                row.get("sha256") for row in manifest["files"]
            ),
        },
        "labels": {
            "baseline": baseline_label,
            "candidate": candidate_label,
            "reference": reference_label if reference_paths else baseline_label,
        },
        "formats": {},
    }

    for kind in ("mdx", "mdd"):
        expected_keys = {key for key in manifest_by_key if key[0] == f".{kind}"}
        baseline = _dedupe(_read_rows(baseline_paths[kind]), expected_keys)
        candidate = _dedupe(_read_rows(candidate_paths[kind]), expected_keys)
        reference = (
            _dedupe(_read_rows(reference_paths[kind]), expected_keys)
            if reference_paths
            else baseline
        )
        mismatches: list[dict[str, Any]] = []
        exact = 0
        for key in sorted(expected_keys):
            expected = reference.get(key)
            actual = candidate.get(key)
            changed_fields = [
                field
                for field in CONTENT_FIELDS
                if expected is None
                or actual is None
                or expected.get(field) != actual.get(field)
            ]
            if (
                not changed_fields
                and expected
                and actual
                and expected.get("status") == actual.get("status") == "ok"
            ):
                exact += 1
            else:
                mismatches.append(
                    {
                        "file": manifest_by_key[key]["relative_path"],
                        "reference_status": (
                            expected.get("status") if expected else "missing"
                        ),
                        "candidate_status": (
                            actual.get("status") if actual else "missing"
                        ),
                        "changed_fields": changed_fields,
                    }
                )

        baseline_failures: list[dict[str, Any]] = []
        speedups: list[dict[str, Any]] = []
        for key in sorted(expected_keys):
            before = baseline.get(key)
            after = candidate.get(key)
            if before is None or before.get("status") != "ok":
                baseline_failures.append(
                    {
                        "file": manifest_by_key[key]["relative_path"],
                        "status": before.get("status") if before else "missing",
                        "error_type": before.get("error_type") if before else None,
                        "error": before.get("error") if before else None,
                    }
                )
            if (
                before
                and after
                and before.get("status") == after.get("status") == "ok"
                and float(after.get("total_seconds") or 0) > 0
            ):
                speedups.append(
                    {
                        "file": manifest_by_key[key]["relative_path"],
                        "baseline_seconds": before["total_seconds"],
                        "candidate_seconds": after["total_seconds"],
                        "speedup": float(before["total_seconds"])
                        / float(after["total_seconds"]),
                    }
                )
        speedups.sort(key=lambda row: row["speedup"], reverse=True)

        status_counts = lambda rows: dict(  # noqa: E731
            Counter(
                rows[key].get("status") for key in expected_keys if key in rows
            )
        )
        report["formats"][kind] = {
            "input_count": len(expected_keys),
            "reference_status_counts": status_counts(reference),
            "baseline_status_counts": status_counts(baseline),
            "candidate_status_counts": status_counts(candidate),
            "candidate_exact_content_matches": exact,
            "candidate_mismatches": mismatches,
            "baseline_failures": baseline_failures,
            "largest_measured_speedups": speedups[:8],
        }
    return report


def _markdown(report: dict[str, Any]) -> str:
    labels = report["labels"]
    lines = [
        f"# MDict {labels['baseline']} vs {labels['candidate']} A/B",
        "",
        f"- Reference: {labels['reference']}",
        f"- Inputs: {report['input_manifest']['file_count']}",
        f"- Input bytes: {report['input_manifest']['total_bytes']}",
        "",
    ]
    for kind, payload in report["formats"].items():
        lines.extend(
            [
                f"## {kind.upper()}",
                "",
                f"- Inputs: {payload['input_count']}",
                f"- Exact candidate/reference matches: {payload['candidate_exact_content_matches']}",
                f"- Candidate mismatches: {len(payload['candidate_mismatches'])}",
                f"- Baseline failures: {len(payload['baseline_failures'])}",
                "",
            ]
        )
    return "\n".join(lines)


def main() -> int:
    args = _parse_args()
    reference_paths = None
    if args.reference_mdx or args.reference_mdd:
        if not args.reference_mdx or not args.reference_mdd:
            raise ValueError("Both reference MDX and MDD inputs are required")
        reference_paths = {"mdx": args.reference_mdx, "mdd": args.reference_mdd}
    report = build_report(
        manifest_path=args.manifest,
        baseline_paths={"mdx": args.baseline_mdx, "mdd": args.baseline_mdd},
        candidate_paths={"mdx": args.candidate_mdx, "mdd": args.candidate_mdd},
        reference_paths=reference_paths,
        baseline_label=args.baseline_label,
        candidate_label=args.candidate_label,
        reference_label=args.reference_label,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    args.markdown.write_text(_markdown(report), encoding="utf-8", newline="\n")
    print(json.dumps(report["formats"], ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
