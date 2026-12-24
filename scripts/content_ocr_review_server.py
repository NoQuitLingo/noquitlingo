#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse


REVIEW_ID = "2026-06-08-english-comics-provider-review"
DEFAULT_REVIEW_DIR = Path("docs/evals/content-ocr/review") / REVIEW_ID
ARTIFACTS_DIR = Path("docs/evals/content-ocr/artifacts")
MAX_SAVE_BYTES = 2_000_000

SCORE_DIMENSIONS = [
    {
        "key": "alignment",
        "label": "Geometry alignment",
        "description": "Boxes visually sit on the original English text.",
    },
    {
        "key": "coverage",
        "label": "Text coverage",
        "description": "Important English words/lines are detected.",
    },
    {
        "key": "recognition",
        "label": "Recognition quality",
        "description": "Recognized text is good enough for dictionary lookup context.",
    },
    {
        "key": "density",
        "label": "Overlay density",
        "description": "Targets are not too fragmented or noisy for interaction.",
    },
    {
        "key": "chooser_fit",
        "label": "Token chooser fit",
        "description": "Line/region grouping works for a tap-then-choose-token flow.",
    },
]

VERDICT_OPTIONS = [
    "candidate",
    "fallback",
    "reference_only",
    "reject",
    "needs_more_samples",
]

DEFAULT_SAMPLES = [
    {
        "sample_id": "15-00-36-END__p0000",
        "scenario": "CBZ comic/control page with non-English graphic text",
        "priority": "control",
        "source_kind": "cbz",
        "member_index": 0,
    },
    {
        "sample_id": "15-00-36-END__p6042",
        "scenario": "CBZ comic/control page with sparse or low-readable text",
        "priority": "control",
        "source_kind": "cbz",
        "member_index": 6042,
    },
    {
        "sample_id": "bobby_make_believe__p0000",
        "scenario": "Clean English public-domain comic page, dense panels",
        "priority": "primary",
        "source_kind": "zip",
        "member_index": 0,
    },
    {
        "sample_id": "bobby_make_believe__p0003",
        "scenario": "Clean English public-domain comic page, alternate dense page",
        "priority": "primary",
        "source_kind": "zip",
        "member_index": 3,
    },
    {
        "sample_id": "Tokyo_Ghost_-Color-01_The_Atomic_Garden__p0000",
        "scenario": "Modern English image comic cover from EPUB artifact",
        "priority": "cover_control",
        "source_kind": "epub",
        "member_index": 0,
    },
    {
        "sample_id": "Tokyo_Ghost_-Color-01_The_Atomic_Garden__p0140",
        "scenario": "Modern English image comic page from EPUB artifact",
        "priority": "secondary",
        "source_kind": "epub",
        "member_index": 140,
    },
    {
        "sample_id": "Tokyo_Ghost_-Color-02_Come_Join_Us__p0000",
        "scenario": "Modern English image comic cover from EPUB artifact",
        "priority": "cover_control",
        "source_kind": "epub",
        "member_index": 0,
    },
    {
        "sample_id": "Tokyo_Ghost_-Color-02_Come_Join_Us__p0132",
        "scenario": "Modern English image comic page from EPUB artifact",
        "priority": "secondary",
        "source_kind": "epub",
        "member_index": 132,
    },
]


@dataclass(frozen=True)
class ProviderRun:
    provider: str
    label: str
    artifact_dir: str
    manifest_provider_key: str
    integration_role: str
    license_boundary: str
    notes: str
    priority: int


PROVIDER_RUNS = [
    ProviderRun(
        provider="paddleocr",
        label="PP-OCR 2.x CPU",
        artifact_dir="2026-06-07-ppocr-2x-cpu",
        manifest_provider_key="paddleocr",
        integration_role="candidate",
        license_boundary="Permissive production candidate after dependency/model review.",
        notes="Fastest local CPU baseline with line polygons; Windows uses pinned PaddleOCR 2.7.3 stack.",
        priority=10,
    ),
    ProviderRun(
        provider="easyocr",
        label="EasyOCR English CPU",
        artifact_dir="2026-06-07-easyocr-en-cpu",
        manifest_provider_key="easyocr",
        integration_role="fallback_candidate",
        license_boundary="Candidate only after dependency/model review.",
        notes="Direct polygon output, but early artifacts show many small fragments on clean comics.",
        priority=20,
    ),
    ProviderRun(
        provider="paddleocr-vl-v1-cpu",
        label="PaddleOCR-VL v1 CPU",
        artifact_dir="2026-06-07-paddleocr-vl-v1-cpu",
        manifest_provider_key="paddleocr-vl",
        integration_role="reference_candidate",
        license_boundary="Reference/candidate only after model, dependency, and packaging review.",
        notes="Default/v1 PaddleOCR-VL CPU comparison; useful as a quality regression baseline for VL behavior.",
        priority=30,
    ),
    ProviderRun(
        provider="paddleocr-vl-1-6-cpu",
        label="PaddleOCR-VL 1.6 CPU",
        artifact_dir="2026-06-07-paddleocr-vl-1-6-cpu",
        manifest_provider_key="paddleocr-vl-1-6",
        integration_role="cpu_reference_candidate",
        license_boundary="Reference/candidate only after CPU runtime, model, and packaging review.",
        notes="Local PaddleOCR-VL 1.6 CPU path; substantially better text than v1 but very slow in spike artifacts.",
        priority=40,
    ),
    ProviderRun(
        provider="example-test-token-6a3b41e99473",
        label="PaddleOCR-VL 1.6 GPU",
        artifact_dir="2026-06-07-example-test-token-6a3b41e99473",
        manifest_provider_key="example-test-token-6a3b41e99473",  # gitleaks:allow -- manifest ID
        integration_role="gpu_candidate",
        license_boundary="Candidate only after GPU runtime, model, and packaging review.",
        notes="Better text quality on some English comic pages, but layout geometry must be visually trusted first.",
        priority=50,
    ),
    ProviderRun(
        provider="example-test-token-d866a5fef538",
        label="PaddleOCR-VL 1.6 Official API",
        artifact_dir="2026-06-07-example-test-token-6a3b41e99473-official-api",
        manifest_provider_key="example-test-token-d866a5fef538",  # gitleaks:allow -- manifest ID
        integration_role="remote_api_candidate",
        license_boundary="Reference/candidate only after service, privacy, and availability review.",
        notes="Official API artifact with formatBlockContent; useful for quality comparison and remote-provider feasibility.",
        priority=60,
    ),
    ProviderRun(
        provider="paddleocr-vl-1-6-official-web",
        label="PaddleOCR-VL 1.6 Official Web",
        artifact_dir="2026-06-07-example-test-token-6a3b41e99473-offcial-web",
        manifest_provider_key="example-test-token-6a3b41e99473-official-api",
        integration_role="remote_web_reference",
        license_boundary="Reference/candidate only after service, privacy, availability, and terms review.",
        notes="Official web artifact with direct layoutParsingResults raw JSON; directory name is kept as captured, including the offcial typo.",
        priority=70,
    ),
    ProviderRun(
        provider="manga-image-translator-gpl-private",
        label="manga-image-translator GPL private",
        artifact_dir="2026-06-07-manga-image-translator-gpl-private",
        manifest_provider_key="manga-image-translator-gpl-private",
        integration_role="reference_only",
        license_boundary="GPL private benchmark only; do not import, vendor, or ship with NoQuitLingo.",
        notes="Comic-specific detection plus OCR reference ceiling; not a product dependency.",
        priority=80,
    ),
    ProviderRun(
        provider="ballonstranslator-gpl-private",
        label="BallonsTranslator GPL private",
        artifact_dir="2026-06-07-ballonstranslator-gpl-private",
        manifest_provider_key="ballonstranslator-gpl-private",
        integration_role="reference_only",
        license_boundary="GPL private benchmark only; do not import, vendor, or ship with NoQuitLingo.",
        notes="Strong comic-specific end-to-end artifact; app/Qt-project oriented and reference-only.",
        priority=90,
    ),
    ProviderRun(
        provider="comic-text-detector-gpl-private",
        label="ComicTextDetector GPL private",
        artifact_dir="2026-06-07-comic-text-detector-gpl-private",
        manifest_provider_key="comic-text-detector-gpl-private",
        integration_role="reference_only_detection",
        license_boundary="GPL private benchmark only; detection-only output is not OCR text.",
        notes="Useful geometry reference only; normalized text is placeholder-only.",
        priority=100,
    ),
]


def utc_now() -> str:
    return (
        datetime.now(timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def read_json(path: Path) -> dict[str, Any] | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def repo_relative(path: Path, repo_root: Path) -> str:
    resolved = path.resolve()
    try:
        return resolved.relative_to(repo_root).as_posix()
    except ValueError:
        return resolved.as_posix()


def resolve_artifact_path(
    artifact_dir: Path,
    raw_path: str | None,
    repo_root: Path,
) -> str | None:
    if not raw_path:
        return None
    candidate = Path(raw_path)
    if not candidate.is_absolute():
        candidate = artifact_dir / candidate
    if not candidate.exists():
        return None
    return repo_relative(candidate, repo_root)


def find_sample_image(artifact_dir: Path, sample_id: str) -> str | None:
    samples_dir = artifact_dir / "samples"
    for extension in (".jpg", ".jpeg", ".png", ".webp"):
        candidate = samples_dir / f"{sample_id}{extension}"
        if candidate.exists():
            return f"samples/{candidate.name}"
    return None


def extract_paddle_layout_pruned(raw: dict[str, Any]) -> dict[str, Any] | None:
    result = raw
    records = raw.get("jsonl_records")
    if isinstance(records, list) and records:
        result = records[0].get("result") or {}

    layout_results = result.get("layoutParsingResults")
    if not isinstance(layout_results, list) or not layout_results:
        return None
    pruned = layout_results[0].get("prunedResult")
    return pruned if isinstance(pruned, dict) else None


def count_non_empty_lines(text: str) -> int:
    return sum(1 for line in text.replace("\r", "\n").split("\n") if line.strip())


def build_raw_paddle_web_manifest(
    repo_root: Path,
    provider_run: ProviderRun,
) -> dict[str, Any]:
    artifact_dir = repo_root / ARTIFACTS_DIR / provider_run.artifact_dir
    raw_dir = artifact_dir / "raw" / provider_run.manifest_provider_key
    sample_defs = {sample["sample_id"]: sample for sample in DEFAULT_SAMPLES}
    samples = []

    for raw_path in sorted(raw_dir.glob("*.json")):
        sample_id = raw_path.stem
        sample_def = sample_defs.get(sample_id, {})
        raw = read_json(raw_path) or {}
        pruned = extract_paddle_layout_pruned(raw) or {}
        blocks = [
            block
            for block in pruned.get("parsing_res_list", [])
            if isinstance(block, dict)
        ]
        text_values = [str(block.get("block_content") or "") for block in blocks]
        text = "\n".join(value for value in text_values if value.strip())
        image_path = find_sample_image(artifact_dir, sample_id)

        samples.append(
            {
                "sample_id": sample_id,
                "source_kind": sample_def.get("source_kind"),
                "member_index": sample_def.get("member_index"),
                "image_path": image_path,
                "width": pruned.get("width"),
                "height": pruned.get("height"),
                "providers": {
                    provider_run.manifest_provider_key: {
                        "status": "ready" if text.strip() else "no_text",
                        "text_length": len(text),
                        "line_count": sum(
                            count_non_empty_lines(value) for value in text_values
                        ),
                        "region_count": len(blocks),
                        "latency_ms": None,
                        "raw_json": f"raw/{provider_run.manifest_provider_key}/{raw_path.name}",
                        "normalized_json": None,
                        "overlay": None,
                        "mask": None,
                    }
                },
            }
        )

    return {
        "created_at": utc_now(),
        "samples": samples,
        "providers": [provider_run.manifest_provider_key],
        "source_format": "paddleocr-vl-official-web-raw",
    }


def load_artifact_manifest(
    repo_root: Path, provider_run: ProviderRun
) -> dict[str, Any]:
    path = repo_root / ARTIFACTS_DIR / provider_run.artifact_dir / "manifest.json"
    data = read_json(path)
    if data is None:
        if provider_run.provider == "paddleocr-vl-1-6-official-web":
            return build_raw_paddle_web_manifest(repo_root, provider_run)
        raise FileNotFoundError(f"Missing or invalid artifact manifest: {path}")
    return data


def build_review_manifest(repo_root: Path, review_dir: Path) -> dict[str, Any]:
    artifact_root = repo_root / ARTIFACTS_DIR
    sample_defs = {sample["sample_id"]: sample for sample in DEFAULT_SAMPLES}
    sample_order = {
        sample["sample_id"]: index for index, sample in enumerate(DEFAULT_SAMPLES)
    }
    samples: dict[str, dict[str, Any]] = {}
    items: list[dict[str, Any]] = []

    for provider_run in PROVIDER_RUNS:
        artifact_dir = artifact_root / provider_run.artifact_dir
        manifest = load_artifact_manifest(repo_root, provider_run)
        artifact_samples = {
            sample.get("sample_id"): sample for sample in manifest.get("samples", [])
        }

        for sample_id, sample_def in sample_defs.items():
            sample = artifact_samples.get(sample_id)
            if not sample:
                continue
            provider_payload = sample.get("providers", {}).get(
                provider_run.manifest_provider_key
            )
            if not provider_payload:
                continue

            image_path = resolve_artifact_path(
                artifact_dir,
                sample.get("image_path"),
                repo_root,
            )
            samples.setdefault(
                sample_id,
                {
                    "sample_id": sample_id,
                    "scenario": sample_def["scenario"],
                    "priority": sample_def["priority"],
                    "source_kind": sample.get("source_kind")
                    or sample_def.get("source_kind"),
                    "member_index": sample.get("member_index")
                    if sample.get("member_index") is not None
                    else sample_def.get("member_index"),
                    "width": sample.get("width"),
                    "height": sample.get("height"),
                    "image_path": image_path,
                },
            )

            raw_json = resolve_artifact_path(
                artifact_dir,
                provider_payload.get("raw_json"),
                repo_root,
            )
            normalized_json = resolve_artifact_path(
                artifact_dir,
                provider_payload.get("normalized_json"),
                repo_root,
            )
            overlay = resolve_artifact_path(
                artifact_dir,
                provider_payload.get("overlay"),
                repo_root,
            )
            mask = resolve_artifact_path(
                artifact_dir,
                provider_payload.get("mask"),
                repo_root,
            )

            items.append(
                {
                    "sample_id": sample_id,
                    "scenario": sample_def["scenario"],
                    "provider": provider_run.provider,
                    "provider_label": provider_run.label,
                    "provider_priority": provider_run.priority,
                    "integration_role": provider_run.integration_role,
                    "license_boundary": provider_run.license_boundary,
                    "provider_notes": provider_run.notes,
                    "artifact_run": provider_run.artifact_dir,
                    "artifact_paths": {
                        "image_path": image_path,
                        "overlay_path": overlay,
                        "raw_json_path": raw_json,
                        "normalized_json_path": normalized_json,
                        "mask_path": mask,
                    },
                    "metrics": {
                        "status": provider_payload.get("status"),
                        "text_length": provider_payload.get("text_length"),
                        "region_count": provider_payload.get("region_count"),
                        "line_count": provider_payload.get("line_count"),
                        "latency_ms": provider_payload.get("latency_ms"),
                    },
                }
            )

    items.sort(
        key=lambda item: (
            sample_order.get(item["sample_id"], 999),
            item["provider_priority"],
        )
    )

    return {
        "schema_version": "content-ocr-review-pack-v1",
        "review_id": REVIEW_ID,
        "scope": "english_comics",
        "created_for": "Human overlay review whose machine-readable output is review-results.json.",
        "artifact_root": repo_relative(artifact_root, repo_root),
        "review_dir": repo_relative(review_dir, repo_root),
        "score_dimensions": SCORE_DIMENSIONS,
        "verdict_options": VERDICT_OPTIONS,
        "samples": [
            samples[sample["sample_id"]]
            for sample in DEFAULT_SAMPLES
            if sample["sample_id"] in samples
        ],
        "providers": [
            {
                "provider": provider.provider,
                "label": provider.label,
                "artifact_run": provider.artifact_dir,
                "integration_role": provider.integration_role,
                "license_boundary": provider.license_boundary,
                "notes": provider.notes,
            }
            for provider in PROVIDER_RUNS
        ],
        "items": items,
        "generated_at": utc_now(),
    }


def blank_scores() -> dict[str, int | None]:
    return {dimension["key"]: None for dimension in SCORE_DIMENSIONS}


def merge_review_results(
    manifest: dict[str, Any],
    existing: dict[str, Any] | None,
) -> dict[str, Any]:
    existing_entries = {}
    if existing:
        for entry in existing.get("entries", []):
            key = (entry.get("sample_id"), entry.get("provider"))
            existing_entries[key] = entry

    entries = []
    for item in manifest["items"]:
        key = (item["sample_id"], item["provider"])
        previous = existing_entries.get(key, {})
        scores = blank_scores()
        if isinstance(previous.get("scores"), dict):
            for score_key in scores:
                scores[score_key] = previous["scores"].get(score_key)
        entries.append(
            {
                "sample_id": item["sample_id"],
                "scenario": item["scenario"],
                "provider": item["provider"],
                "provider_label": item["provider_label"],
                "integration_role": item["integration_role"],
                "license_boundary": item["license_boundary"],
                "artifact_run": item["artifact_run"],
                "artifact_paths": item["artifact_paths"],
                "metrics": item["metrics"],
                "scores": scores,
                "verdict": previous.get("verdict"),
                "notes": previous.get("notes", ""),
                "reviewed": bool(previous.get("reviewed", False)),
            }
        )

    decision = {
        "outcome": None,
        "recommended_provider": None,
        "recommended_role": None,
        "next_action": None,
        "notes": "",
    }
    if existing and isinstance(existing.get("decision"), dict):
        decision.update(existing["decision"])

    return {
        "schema_version": "content-ocr-human-review-v1",
        "review_id": manifest["review_id"],
        "scope": manifest["scope"],
        "status": existing.get("status", "in_progress") if existing else "in_progress",
        "score_scale": {
            "min": 1,
            "max": 5,
            "empty": None,
            "meaning": {
                "1": "poor / unusable",
                "2": "weak / high friction",
                "3": "usable with caveats",
                "4": "good",
                "5": "excellent",
            },
        },
        "score_dimensions": manifest["score_dimensions"],
        "verdict_options": manifest["verdict_options"],
        "entries": entries,
        "decision": decision,
        "updated_at": existing.get("updated_at") if existing else None,
    }


def score_average(scores: dict[str, Any]) -> float | None:
    values = [value for value in scores.values() if isinstance(value, int)]
    if not values:
        return None
    return round(sum(values) / len(values), 2)


def provider_rollups(results: dict[str, Any]) -> list[dict[str, Any]]:
    rollups: dict[str, dict[str, Any]] = {}
    for entry in results.get("entries", []):
        provider = entry["provider"]
        rollup = rollups.setdefault(
            provider,
            {
                "provider": provider,
                "provider_label": entry["provider_label"],
                "integration_role": entry["integration_role"],
                "reviewed": 0,
                "total": 0,
                "score_values": [],
                "verdicts": {},
            },
        )
        rollup["total"] += 1
        if entry.get("reviewed"):
            rollup["reviewed"] += 1
        average = score_average(entry.get("scores", {}))
        if average is not None:
            rollup["score_values"].append(average)
        verdict = entry.get("verdict") or "unreviewed"
        rollup["verdicts"][verdict] = rollup["verdicts"].get(verdict, 0) + 1

    rows = []
    for rollup in rollups.values():
        values = rollup.pop("score_values")
        rollup["average_score"] = (
            round(sum(values) / len(values), 2) if values else None
        )
        rows.append(rollup)
    rows.sort(key=lambda row: row["provider_label"])
    return rows


def write_summary(
    review_dir: Path, manifest: dict[str, Any], results: dict[str, Any]
) -> None:
    decision = results.get("decision", {})
    lines = [
        "# English Comics OCR Provider Review",
        "",
        "## Source Of Truth",
        "",
        "- Machine-readable human review: `review-results.json`",
        "- Review UI: `index.html` served by `scripts/content_ocr_review_server.py`",
        "- Artifact source: `docs/evals/content-ocr/artifacts/`",
        "",
        "## Review Status",
        "",
        f"- Review ID: `{results['review_id']}`",
        f"- Scope: `{results['scope']}`",
        f"- Status: `{results.get('status', 'in_progress')}`",
        f"- Updated at: `{results.get('updated_at') or 'not yet saved by reviewer'}`",
        "",
        "## Decision",
        "",
        f"- Outcome: `{decision.get('outcome') or 'pending'}`",
        f"- Recommended provider: `{decision.get('recommended_provider') or 'pending'}`",
        f"- Recommended role: `{decision.get('recommended_role') or 'pending'}`",
        f"- Next action: {decision.get('next_action') or 'pending'}",
        f"- Notes: {decision.get('notes') or 'pending'}",
        "",
        "## Provider Rollup",
        "",
        "| Provider | Role | Reviewed | Avg Score | Verdict Counts |",
        "| --- | --- | ---: | ---: | --- |",
    ]
    for row in provider_rollups(results):
        verdict_counts = ", ".join(
            f"{key}: {value}" for key, value in sorted(row["verdicts"].items())
        )
        average = (
            row["average_score"] if row["average_score"] is not None else "pending"
        )
        lines.append(
            f"| `{row['provider']}` | `{row['integration_role']}` | "
            f"{row['reviewed']}/{row['total']} | {average} | {verdict_counts} |"
        )

    lines.extend(
        [
            "",
            "## Samples",
            "",
            "| Sample | Scenario | Priority |",
            "| --- | --- | --- |",
        ]
    )
    for sample in manifest.get("samples", []):
        lines.append(
            f"| `{sample['sample_id']}` | {sample['scenario']} | `{sample['priority']}` |"
        )

    lines.extend(
        [
            "",
            "## Reviewer Notes By Entry",
            "",
            "| Sample | Provider | Scores | Verdict | Notes |",
            "| --- | --- | --- | --- | --- |",
        ]
    )
    for entry in results.get("entries", []):
        scores = ", ".join(
            f"{key}: {value if value is not None else '-'}"
            for key, value in entry.get("scores", {}).items()
        )
        notes = (entry.get("notes") or "").replace("|", "\\|") or "-"
        lines.append(
            f"| `{entry['sample_id']}` | `{entry['provider']}` | {scores} | "
            f"`{entry.get('verdict') or 'pending'}` | {notes} |"
        )

    lines.extend(
        [
            "",
            "## How Agents Consume This",
            "",
            "Read `review-results.json`; do not infer human decisions from browser state, screenshots, or this Markdown summary alone.",
            "",
        ]
    )
    (review_dir / "review-summary.md").write_text("\n".join(lines), encoding="utf-8")


def build_index_html(review_dir_relative: str) -> str:
    return f"""<!doctype html>
<html lang=\"en\">
<head>
  <meta charset=\"utf-8\" />
  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />
  <title>Content OCR English Comics Review</title>
  <style>
    :root {{ color-scheme: dark; --bg: #101217; --panel: #181d27; --muted: #9aa3b2; --text: #eef2f8; --accent: #7dd3fc; --border: #2d3647; --warn: #fbbf24; }}
    * {{ box-sizing: border-box; }}
    body {{ margin: 0; background: var(--bg); color: var(--text); font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif; }}
    header {{ position: sticky; top: 0; z-index: 5; border-bottom: 1px solid var(--border); background: rgba(16, 18, 23, 0.94); backdrop-filter: blur(14px); padding: 18px 24px; }}
    h1 {{ margin: 0; font-size: 22px; }}
    h2 {{ margin: 32px 0 12px; font-size: 20px; }}
    h3 {{ margin: 0 0 8px; font-size: 16px; }}
    p {{ color: var(--muted); }}
    a {{ color: var(--accent); }}
    button {{ border: 1px solid var(--border); border-radius: 999px; background: #243044; color: var(--text); padding: 9px 14px; cursor: pointer; font-weight: 700; }}
    button.primary {{ background: var(--accent); color: #071019; border-color: var(--accent); }}
    select, textarea, input {{ width: 100%; border: 1px solid var(--border); border-radius: 10px; background: #0d1119; color: var(--text); padding: 8px; }}
    textarea {{ min-height: 72px; resize: vertical; }}
    .shell {{ padding: 20px 24px 48px; }}
    .status {{ margin-top: 10px; color: var(--muted); font-size: 13px; }}
    .decision {{ display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; border: 1px solid var(--border); border-radius: 18px; background: var(--panel); padding: 14px; }}
    .decision label, .score label {{ display: grid; gap: 6px; color: var(--muted); font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; }}
    .decision .wide {{ grid-column: 1 / -1; }}
    .sample {{ margin-top: 28px; border: 1px solid var(--border); border-radius: 22px; background: rgba(24, 29, 39, 0.78); padding: 16px; }}
    .sample-head {{ display: flex; justify-content: space-between; gap: 16px; align-items: start; margin-bottom: 14px; }}
    .sample-meta {{ color: var(--muted); font-size: 13px; }}
    .cards {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 14px; }}
    .card {{ border: 1px solid var(--border); border-radius: 18px; background: #111722; overflow: hidden; }}
    .card-head {{ padding: 12px; border-bottom: 1px solid var(--border); }}
    .role {{ display: inline-flex; margin-top: 6px; border-radius: 999px; border: 1px solid var(--border); padding: 3px 8px; color: var(--muted); font-size: 12px; }}
    .license {{ color: var(--warn); font-size: 12px; margin-top: 8px; }}
    .image-wrap {{ background: #05070b; padding: 8px; }}
    .image-wrap img {{ display: block; width: 100%; height: auto; border-radius: 10px; }}
    .image-button {{ display: block; width: 100%; border: 0; border-radius: 12px; background: transparent; padding: 0; cursor: zoom-in; }}
    .image-button:focus-visible {{ outline: 2px solid var(--accent); outline-offset: 3px; }}
    .view-controls {{ display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 12px 0; }}
    .view-controls button {{ padding: 6px 10px; font-size: 12px; }}
    .view-controls button.active {{ border-color: var(--accent); background: var(--accent); color: #071019; }}
    .view-controls .review-large {{ margin-left: auto; border-color: var(--accent); }}
    .ocr-view[hidden] {{ display: none; }}
    .interactive-shell {{ position: relative; overflow: hidden; border-radius: 10px; background: #05070b; cursor: zoom-in; }}
    .interactive-shell img {{ display: block; width: 100%; }}
    .box-layer {{ position: absolute; inset: 0; }}
    .ocr-box {{ position: absolute; border: 2px solid rgba(248, 113, 113, 0.95); border-radius: 4px; background: rgba(248, 113, 113, 0.08); padding: 0; cursor: pointer; }}
    .ocr-box:hover, .ocr-box:focus-visible, .ocr-box.active {{ z-index: 2; background: rgba(125, 211, 252, 0.16); border-color: var(--accent); outline: none; }}
    .ocr-box::after {{ content: attr(data-order); position: absolute; left: -2px; top: -18px; border-radius: 4px 4px 0 0; background: rgba(3, 7, 18, 0.82); color: var(--text); padding: 1px 4px; font-size: 10px; line-height: 1.2; }}
    .interactive-caption {{ min-height: 52px; border-top: 1px solid var(--border); background: #0d1119; color: var(--text); padding: 10px 12px; font-size: 13px; }}
    .interactive-caption span {{ color: var(--muted); }}
    .links {{ display: flex; flex-wrap: wrap; gap: 8px; padding: 0 12px 12px; font-size: 12px; }}
    .score-grid {{ display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; padding: 12px; }}
    .review-fields {{ display: grid; grid-template-columns: 160px 1fr; gap: 10px; padding: 0 12px 12px; }}
    .metrics {{ color: var(--muted); font-size: 12px; padding: 8px 12px 0; }}
    .dirty {{ color: var(--warn); }}
    .modal {{ position: fixed; inset: 0; z-index: 20; display: grid; grid-template-rows: auto 1fr; background: rgba(3, 7, 18, 0.88); }}
    .modal[hidden] {{ display: none; }}
    .modal-toolbar {{ display: flex; align-items: center; justify-content: space-between; gap: 12px; border-bottom: 1px solid var(--border); background: rgba(16, 18, 23, 0.96); padding: 12px 16px; }}
    .modal-title {{ min-width: 0; }}
    .modal-title strong {{ display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
    .modal-title span {{ display: block; color: var(--muted); font-size: 12px; }}
    .modal-actions {{ display: flex; flex-wrap: wrap; justify-content: end; gap: 8px; }}
    .modal-actions button.active {{ border-color: var(--accent); background: var(--accent); color: #071019; }}
    .modal-actions a {{ border: 1px solid var(--border); border-radius: 999px; background: #243044; color: var(--text); padding: 9px 14px; font-weight: 700; text-decoration: none; }}
    .modal-stage {{ min-height: 0; overflow: auto; padding: 18px; }}
    .modal-content {{ width: max-content; min-width: min(100%, 720px); margin: 0 auto; }}
    .modal-image {{ display: block; max-width: none; margin: 0 auto; border-radius: 10px; background: #05070b; box-shadow: 0 20px 80px rgba(0, 0, 0, 0.55); }}
    .modal-review .interactive-shell {{ width: max-content; max-width: none; margin: 0 auto; box-shadow: 0 20px 80px rgba(0, 0, 0, 0.55); }}
    .modal-review .interactive-shell img {{ width: auto; max-width: none; }}
    .modal-review .interactive-caption {{ max-width: min(1280px, calc(100vw - 48px)); margin: 10px auto 0; border: 1px solid var(--border); border-radius: 12px; }}
    .modal-message {{ width: min(720px, calc(100vw - 48px)); border: 1px solid var(--border); border-radius: 14px; background: var(--panel); color: var(--muted); padding: 18px; }}
    body.modal-open {{ overflow: hidden; }}
    @media (max-width: 900px) {{ .decision, .score-grid, .review-fields {{ grid-template-columns: 1fr; }} .cards {{ grid-template-columns: 1fr; }} }}
  </style>
</head>
<body>
  <header>
    <h1>Content OCR English Comics Review</h1>
    <div class=\"status\">Source of truth: <code>{review_dir_relative}/review-results.json</code>. Browser state is not used.</div>
    <div class=\"status\" id=\"status\">Loading...</div>
  </header>
  <main class=\"shell\">
    <section>
      <h2>Decision</h2>
      <div class=\"decision\" id=\"decision\"></div>
      <p><button class=\"primary\" id=\"save\" type=\"button\">Save review-results.json</button></p>
    </section>
    <section id=\"samples\"></section>
  </main>
  <div class=\"modal\" id=\"image-modal\" hidden>
    <div class=\"modal-toolbar\">
      <div class=\"modal-title\">
        <strong id=\"modal-title\">OCR overlay</strong>
        <span id=\"modal-mode\">Overlay</span>
      </div>
      <div class=\"modal-actions\">
        <button type=\"button\" data-modal-view=\"interactive\">Interactive</button>
        <button type=\"button\" data-modal-view=\"png\">PNG</button>
        <button type=\"button\" data-modal-view=\"original\">Original</button>
        <a id=\"modal-open-new\" href=\"#\" target=\"_blank\" rel=\"noreferrer\">Open image</a>
        <button type=\"button\" data-close-zoom>Close</button>
      </div>
    </div>
    <div class=\"modal-stage\" id=\"modal-stage\" data-close-zoom>
      <div class=\"modal-content\" id=\"modal-content\"></div>
    </div>
  </div>
  <script>
    const REVIEW_DIR = {json.dumps(review_dir_relative)};
    let payload = null;
    let dirty = false;

    const scoreOptions = () => ['<option value=\"\">-</option>', 1, 2, 3, 4, 5].map((value) => {{
      if (typeof value === 'string') return value;
      return `<option value=\"${{value}}\">${{value}}</option>`;
    }}).join('');
    const fileUrl = (path) => path ? '/' + path.replaceAll('\\\\', '/') : '';
    const escapeHtml = (value) => String(value ?? '').replace(/[&<>\"]/g, (char) => ({{ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;' }}[char]));
    const sampleOriginalPath = (sampleId) => payload?.manifest.samples.find((sample) => sample.sample_id === sampleId)?.image_path || '';
    const modalState = {{ overlayPath: '', originalPath: '', normalizedJsonPath: '', rawJsonPath: '', title: '', view: 'interactive' }};

    function setStatus(message) {{
      document.getElementById('status').textContent = message;
      document.getElementById('status').className = dirty ? 'status dirty' : 'status';
    }}

    async function loadReview() {{
      const response = await fetch(`/api/review?review_dir=${{encodeURIComponent(REVIEW_DIR)}}`);
      if (!response.ok) throw new Error(await response.text());
      payload = await response.json();
      renderDecision();
      renderSamples();
      dirty = false;
      setStatus('Loaded. Edit scores, verdicts, notes, then save.');
    }}

    function markDirty() {{
      dirty = true;
      setStatus('Unsaved changes. Click Save to write review-results.json.');
    }}

    function renderDecision() {{
      const decision = payload.results.decision || {{}};
      const providers = payload.manifest.providers.map((provider) => provider.provider);
      document.getElementById('decision').innerHTML = `
        <label>Outcome
          <select data-decision=\"outcome\">
            ${{['', 'proceed', 'iterate', 'stop'].map((value) => `<option value=\"${{value}}\" ${{decision.outcome === value ? 'selected' : ''}}>${{value || '-'}}</option>`).join('')}}
          </select>
        </label>
        <label>Recommended Provider
          <select data-decision=\"recommended_provider\">
            ${{['', ...providers].map((value) => `<option value=\"${{value}}\" ${{decision.recommended_provider === value ? 'selected' : ''}}>${{value || '-'}}</option>`).join('')}}
          </select>
        </label>
        <label>Recommended Role
          <input data-decision=\"recommended_role\" value=\"${{escapeHtml(decision.recommended_role || '')}}\" placeholder=\"candidate / fallback / reference\" />
        </label>
        <label>Next Action
          <input data-decision=\"next_action\" value=\"${{escapeHtml(decision.next_action || '')}}\" placeholder=\"Prototype PP-OCR worker...\" />
        </label>
        <label class=\"wide\">Decision Notes
          <textarea data-decision=\"notes\">${{escapeHtml(decision.notes || '')}}</textarea>
        </label>
      `;
    }}

    function renderSamples() {{
      const bySample = new Map();
      for (const entry of payload.results.entries) {{
        if (!bySample.has(entry.sample_id)) bySample.set(entry.sample_id, []);
        bySample.get(entry.sample_id).push(entry);
      }}
      const sampleMeta = new Map(payload.manifest.samples.map((sample) => [sample.sample_id, sample]));
      document.getElementById('samples').innerHTML = Array.from(bySample.entries()).map(([sampleId, entries]) => {{
        const sample = sampleMeta.get(sampleId) || {{}};
        const original = entries.find((entry) => entry.artifact_paths.image_path)?.artifact_paths.image_path;
        return `
          <article class=\"sample\">
            <div class=\"sample-head\">
              <div>
                <h2>${{escapeHtml(sampleId)}}</h2>
                <div class=\"sample-meta\">${{escapeHtml(sample.scenario || entries[0].scenario)}} · ${{escapeHtml(sample.priority || '')}}</div>
              </div>
              ${{original ? `<a href=\"${{fileUrl(original)}}\" target=\"_blank\">Open original</a>` : ''}}
            </div>
            <div class=\"cards\">${{entries.map(renderEntry).join('')}}</div>
          </article>
        `;
      }}).join('');
      syncSelectValues();
      hydrateInteractiveOverlays();
    }}

    function renderEntry(entry) {{
      const originalPath = entry.artifact_paths.image_path || sampleOriginalPath(entry.sample_id);
      const scoreControls = payload.results.score_dimensions.map((dimension) => `
        <label class=\"score\">${{escapeHtml(dimension.key)}}
          <select data-sample=\"${{escapeHtml(entry.sample_id)}}\" data-provider=\"${{escapeHtml(entry.provider)}}\" data-score=\"${{escapeHtml(dimension.key)}}\">
            ${{scoreOptions()}}
          </select>
        </label>
      `).join('');
      const verdictOptions = ['', ...payload.results.verdict_options].map((value) => `<option value=\"${{value}}\">${{value || '-'}}</option>`).join('');
      const paths = entry.artifact_paths;
      const metrics = entry.metrics || {{}};
      const hasInteractive = Boolean(originalPath && (paths.normalized_json_path || paths.raw_json_path));
      const defaultView = hasInteractive ? 'interactive' : (paths.overlay_path ? 'png' : 'original');
      return `
        <div class=\"card\" data-card data-title=\"${{escapeHtml(entry.sample_id + ' · ' + entry.provider_label)}}\" data-original=\"${{escapeHtml(originalPath || '')}}\" data-overlay=\"${{escapeHtml(paths.overlay_path || '')}}\" data-normalized-json=\"${{escapeHtml(paths.normalized_json_path || '')}}\" data-raw-json=\"${{escapeHtml(paths.raw_json_path || '')}}\">
          <div class=\"card-head\">
            <h3>${{escapeHtml(entry.provider_label)}}</h3>
            <span class=\"role\">${{escapeHtml(entry.integration_role)}}</span>
            <div class=\"license\">${{escapeHtml(entry.license_boundary)}}</div>
          </div>
          <div class=\"metrics\">status=${{escapeHtml(metrics.status)}} · lines=${{metrics.line_count ?? '-'}} · regions=${{metrics.region_count ?? '-'}} · chars=${{metrics.text_length ?? '-'}} · latency=${{metrics.latency_ms ?? '-'}}ms</div>
          <div class=\"view-controls\" data-view-controls>
            ${{hasInteractive ? `<button type=\"button\" class=\"${{defaultView === 'interactive' ? 'active' : ''}}\" data-view-action=\"interactive\">Interactive</button>` : ''}}
            ${{paths.overlay_path ? `<button type=\"button\" class=\"${{defaultView === 'png' ? 'active' : ''}}\" data-view-action=\"png\">PNG</button>` : ''}}
            ${{originalPath ? `<button type=\"button\" class=\"${{defaultView === 'original' ? 'active' : ''}}\" data-view-action=\"original\">Original</button>` : ''}}
            <button type=\"button\" class=\"review-large\" data-open-review=\"active\">Review large</button>
          </div>
          <div class=\"image-wrap\" data-view-root>
            ${{hasInteractive ? `<div class=\"ocr-view\" data-view=\"interactive\" ${{defaultView === 'interactive' ? '' : 'hidden'}}><div class=\"interactive-shell\" data-open-review=\"interactive\" data-interactive-overlay data-normalized-json=\"${{escapeHtml(paths.normalized_json_path || '')}}\" data-raw-json=\"${{escapeHtml(paths.raw_json_path || '')}}\" data-original=\"${{escapeHtml(originalPath)}}\" data-title=\"${{escapeHtml(entry.sample_id + ' · ' + entry.provider_label)}}\"><img src=\"${{fileUrl(originalPath)}}\" loading=\"lazy\" /><div class=\"box-layer\"></div></div><div class=\"interactive-caption\"><span>Interactive overlay: labels are hidden. Hover or click a box to read OCR text. Click image background or Review large for full-size review.</span></div></div>` : ''}}
            ${{paths.overlay_path ? `<div class=\"ocr-view\" data-view=\"png\" ${{defaultView === 'png' ? '' : 'hidden'}}><button type=\"button\" class=\"image-button\" data-open-review=\"png\" aria-label=\"Expand ${{escapeHtml(entry.provider_label)}} overlay PNG\"><img src=\"${{fileUrl(paths.overlay_path)}}\" loading=\"lazy\" /></button></div>` : ''}}
            ${{originalPath ? `<div class=\"ocr-view\" data-view=\"original\" ${{defaultView === 'original' ? '' : 'hidden'}}><button type=\"button\" class=\"image-button\" data-open-review=\"original\" aria-label=\"Expand original image\"><img src=\"${{fileUrl(originalPath)}}\" loading=\"lazy\" /></button></div>` : ''}}
          </div>
          <div class=\"links\">
            ${{originalPath ? `<a href=\"${{fileUrl(originalPath)}}\" target=\"_blank\">original</a>` : ''}}
            ${{paths.overlay_path ? `<a href=\"${{fileUrl(paths.overlay_path)}}\" target=\"_blank\">overlay</a>` : ''}}
            ${{paths.normalized_json_path ? `<a href=\"${{fileUrl(paths.normalized_json_path)}}\" target=\"_blank\">normalized</a>` : ''}}
            ${{paths.raw_json_path ? `<a href=\"${{fileUrl(paths.raw_json_path)}}\" target=\"_blank\">raw</a>` : ''}}
            ${{paths.mask_path ? `<a href=\"${{fileUrl(paths.mask_path)}}\" target=\"_blank\">mask</a>` : ''}}
          </div>
          <div class=\"score-grid\">${{scoreControls}}</div>
          <div class=\"review-fields\">
            <label>Verdict
              <select data-sample=\"${{escapeHtml(entry.sample_id)}}\" data-provider=\"${{escapeHtml(entry.provider)}}\" data-verdict>${{verdictOptions}}</select>
            </label>
            <label>Notes
              <textarea data-sample=\"${{escapeHtml(entry.sample_id)}}\" data-provider=\"${{escapeHtml(entry.provider)}}\" data-notes>${{escapeHtml(entry.notes || '')}}</textarea>
            </label>
          </div>
        </div>
      `;
    }}

    function syncSelectValues() {{
      for (const entry of payload.results.entries) {{
        for (const [dimension, value] of Object.entries(entry.scores || {{}})) {{
          const element = document.querySelector(`[data-sample=\"${{CSS.escape(entry.sample_id)}}\"][data-provider=\"${{CSS.escape(entry.provider)}}\"][data-score=\"${{CSS.escape(dimension)}}\"]`);
          if (element) element.value = value ?? '';
        }}
        const verdict = document.querySelector(`[data-sample=\"${{CSS.escape(entry.sample_id)}}\"][data-provider=\"${{CSS.escape(entry.provider)}}\"][data-verdict]`);
        if (verdict) verdict.value = entry.verdict || '';
      }}
    }}

    function findEntry(sampleId, provider) {{
      return payload.results.entries.find((entry) => entry.sample_id === sampleId && entry.provider === provider);
    }}

    function extractPaddlePrunedResult(payload) {{
      const result = Array.isArray(payload.jsonl_records) && payload.jsonl_records.length
        ? payload.jsonl_records[0]?.result
        : payload;
      const layoutResults = result?.layoutParsingResults;
      if (!Array.isArray(layoutResults) || !layoutResults.length) return null;
      return layoutResults[0]?.prunedResult || null;
    }}

    function bboxFromArray(value) {{
      if (!Array.isArray(value) || value.length < 4) return null;
      const x1 = Number(value[0]);
      const y1 = Number(value[1]);
      const x2 = Number(value[2]);
      const y2 = Number(value[3]);
      if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
      return {{ x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }};
    }}

    function getImageSize(payload) {{
      const pruned = extractPaddlePrunedResult(payload);
      const image = payload.image || {{}};
      return {{
        width: Number(image.width || payload.image_width || pruned?.width || 0),
        height: Number(image.height || payload.image_height || pruned?.height || 0),
      }};
    }}

    function getBboxTargetEntries(payload) {{
      const pruned = extractPaddlePrunedResult(payload);
      if (pruned) {{
        const blocks = Array.isArray(pruned.parsing_res_list) ? pruned.parsing_res_list : [];
        return blocks.map((block, index) => ({{
          id: block.block_id ?? index,
          text: block.block_content || '',
          order: block.block_order ?? block.block_id ?? index,
          confidence: block.score ?? null,
          bbox: bboxFromArray(block.block_bbox),
          level: block.block_label || 'block',
        }}));
      }}

      const regions = Array.isArray(payload.regions) ? payload.regions : [];
      const lineEntries = regions.flatMap((region) => (Array.isArray(region.lines) ? region.lines : []).map((line) => ({{
        id: line.id || region.id,
        text: line.text || region.text || '',
        order: line.order ?? region.order ?? 0,
        confidence: line.confidence ?? region.confidence ?? null,
        bbox: line.bbox,
        level: 'line',
      }})));
      const regionEntries = regions.map((region) => ({{
        id: region.id,
        text: region.text || '',
        order: region.order ?? 0,
        confidence: region.confidence ?? null,
        bbox: region.bbox,
        level: 'region',
      }}));
      const usableRegions = regionEntries.filter((entry) => entry.bbox);
      const usableLines = lineEntries.filter((entry) => entry.bbox);
      if (usableRegions.length <= 1 && usableLines.length > 1) return usableLines;
      return usableRegions.length ? usableRegions : usableLines;
    }}

    function renderInteractiveBoxes(shell, payload) {{
      const layer = shell.querySelector('.box-layer');
      const caption = shell.parentElement.querySelector('.interactive-caption');
      const {{ width, height }} = getImageSize(payload);
      const targets = getBboxTargetEntries(payload).filter((target) => {{
        const bbox = target.bbox || {{}};
        return width > 0 && height > 0 && bbox.width > 0 && bbox.height > 0;
      }});
      if (!targets.length) {{
        caption.innerHTML = '<span>No usable bbox targets in OCR JSON.</span>';
        return;
      }}
      layer.innerHTML = targets.map((target, index) => {{
        const bbox = target.bbox;
        const left = Math.max(0, Math.min(100, (bbox.x / width) * 100));
        const top = Math.max(0, Math.min(100, (bbox.y / height) * 100));
        const boxWidth = Math.max(0.4, Math.min(100 - left, (bbox.width / width) * 100));
        const boxHeight = Math.max(0.4, Math.min(100 - top, (bbox.height / height) * 100));
        const label = `${{target.level}} ${{target.order ?? index}}: ${{target.text || '(empty text)'}}`;
        return `<button type=\"button\" class=\"ocr-box\" data-order=\"${{escapeHtml(String(index + 1))}}\" data-ocr-text=\"${{escapeHtml(label)}}\" style=\"left:${{left}}%;top:${{top}}%;width:${{boxWidth}}%;height:${{boxHeight}}%\" aria-label=\"${{escapeHtml(label)}}\"></button>`;
      }}).join('');
      caption.innerHTML = `<span>${{targets.length}} ${{targets[0]?.level || 'bbox'}} boxes. Hover, focus, or click a box to inspect text without label overlap.</span>`;
    }}

    async function hydrateInteractiveOverlays(root = document) {{
      const shells = Array.from(root.querySelectorAll('[data-interactive-overlay]'));
      await Promise.all(shells.map(async (shell) => {{
        if (shell.dataset.loaded === 'true') return;
        shell.dataset.loaded = 'true';
        const caption = shell.parentElement.querySelector('.interactive-caption');
        const jsonPath = shell.dataset.normalizedJson || shell.dataset.rawJson;
        if (!jsonPath) {{
          caption.innerHTML = '<span>No normalized or raw OCR JSON path for this artifact.</span>';
          return;
        }}
        try {{
          const response = await fetch(fileUrl(jsonPath));
          if (!response.ok) throw new Error(`HTTP ${{response.status}}`);
          const ocrPayload = await response.json();
          renderInteractiveBoxes(shell, ocrPayload);
        }} catch (error) {{
          caption.innerHTML = `<span>Failed to load OCR JSON: ${{escapeHtml(error.message || String(error))}}</span>`;
        }}
      }}));
    }}

    function setInteractiveCaption(box) {{
      const view = box.closest('[data-view=\"interactive\"], .modal-review');
      const caption = view?.querySelector('.interactive-caption');
      if (!caption) return;
      view.querySelectorAll('.ocr-box.active').forEach((active) => active.classList.remove('active'));
      box.classList.add('active');
      caption.textContent = box.dataset.ocrText || '';
    }}

    function switchCardView(button) {{
      const card = button.closest('.card');
      const view = button.dataset.viewAction;
      card.querySelectorAll('[data-view-action]').forEach((candidate) => candidate.classList.toggle('active', candidate === button));
      card.querySelectorAll('.ocr-view').forEach((candidate) => {{
        candidate.hidden = candidate.dataset.view !== view;
      }});
    }}

    function activeCardView(card) {{
      return card.querySelector('[data-view-action].active')?.dataset.viewAction || 'interactive';
    }}

    function modalViewAvailable(view) {{
      if (view === 'interactive') return Boolean(modalState.originalPath && (modalState.normalizedJsonPath || modalState.rawJsonPath));
      if (view === 'png') return Boolean(modalState.overlayPath);
      if (view === 'original') return Boolean(modalState.originalPath);
      return false;
    }}

    function chooseModalView(preferred) {{
      if (modalViewAvailable(preferred)) return preferred;
      if (modalViewAvailable('interactive')) return 'interactive';
      if (modalViewAvailable('png')) return 'png';
      if (modalViewAvailable('original')) return 'original';
      return 'png';
    }}

    function renderModalView() {{
      modalState.view = chooseModalView(modalState.view);
      document.getElementById('modal-title').textContent = modalState.title;
      document.getElementById('modal-mode').textContent = modalState.view === 'interactive'
        ? 'Interactive full-size OCR boxes'
        : modalState.view === 'png'
          ? 'Overlay PNG at review size'
          : 'Original image at review size';

      document.querySelectorAll('[data-modal-view]').forEach((button) => {{
        const available = modalViewAvailable(button.dataset.modalView);
        button.hidden = !available;
        button.classList.toggle('active', button.dataset.modalView === modalState.view);
      }});

      const content = document.getElementById('modal-content');
      let imagePath = '';
      if (modalState.view === 'interactive') {{
        imagePath = modalState.originalPath;
        content.innerHTML = `
          <div class=\"modal-review\">
            <div class=\"interactive-shell\" data-interactive-overlay data-normalized-json=\"${{escapeHtml(modalState.normalizedJsonPath)}}\" data-raw-json=\"${{escapeHtml(modalState.rawJsonPath)}}\" data-original=\"${{escapeHtml(modalState.originalPath)}}\" data-title=\"${{escapeHtml(modalState.title)}}\">
              <img src=\"${{fileUrl(modalState.originalPath)}}\" alt=\"${{escapeHtml(modalState.title)}}\" />
              <div class=\"box-layer\"></div>
            </div>
            <div class=\"interactive-caption\"><span>Full-size interactive review. Hover, focus, or click a box to inspect OCR text.</span></div>
          </div>
        `;
        hydrateInteractiveOverlays(content);
      }} else {{
        imagePath = modalState.view === 'original' ? modalState.originalPath : modalState.overlayPath;
        content.innerHTML = imagePath
          ? `<img class=\"modal-image\" src=\"${{fileUrl(imagePath)}}\" alt=\"${{escapeHtml(modalState.title)}}\" />`
          : `<div class=\"modal-message\">No image available for this view.</div>`;
      }}

      const openNew = document.getElementById('modal-open-new');
      openNew.href = imagePath ? fileUrl(imagePath) : '#';
      openNew.hidden = !imagePath;
    }}

    function openReviewModal(trigger) {{
      const card = trigger.closest('.card');
      if (!card) return;
      const requested = trigger.dataset.openReview === 'active' ? activeCardView(card) : trigger.dataset.openReview;
      modalState.overlayPath = card.dataset.overlay || '';
      modalState.originalPath = card.dataset.original || '';
      modalState.normalizedJsonPath = card.dataset.normalizedJson || '';
      modalState.rawJsonPath = card.dataset.rawJson || '';
      modalState.title = card.dataset.title || 'OCR review';
      modalState.view = chooseModalView(requested || 'interactive');
      renderModalView();
      document.body.classList.add('modal-open');
      document.getElementById('image-modal').hidden = false;
    }}

    function closeImageModal() {{
      document.getElementById('image-modal').hidden = true;
      document.getElementById('modal-content').innerHTML = '';
      document.body.classList.remove('modal-open');
    }}

    document.addEventListener('input', (event) => {{
      const target = event.target;
      if (target.dataset.decision) {{
        payload.results.decision[target.dataset.decision] = target.value || null;
        markDirty();
        return;
      }}
      const sampleId = target.dataset.sample;
      const provider = target.dataset.provider;
      if (!sampleId || !provider) return;
      const entry = findEntry(sampleId, provider);
      if (!entry) return;
      entry.reviewed = true;
      if (target.dataset.score) {{
        entry.scores[target.dataset.score] = target.value ? Number(target.value) : null;
      }} else if ('verdict' in target.dataset) {{
        entry.verdict = target.value || null;
      }} else if ('notes' in target.dataset) {{
        entry.notes = target.value;
      }}
      markDirty();
    }});

    document.addEventListener('click', (event) => {{
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const modalViewButton = target.closest('[data-modal-view]');
      if (modalViewButton) {{
        event.preventDefault();
        modalState.view = modalViewButton.dataset.modalView;
        renderModalView();
        return;
      }}
      const viewButton = target.closest('[data-view-action]');
      if (viewButton) {{
        event.preventDefault();
        switchCardView(viewButton);
        return;
      }}
      const ocrBox = target.closest('.ocr-box');
      if (ocrBox) {{
        event.preventDefault();
        setInteractiveCaption(ocrBox);
        return;
      }}
      const reviewTrigger = target.closest('[data-open-review]');
      if (reviewTrigger) {{
        event.preventDefault();
        openReviewModal(reviewTrigger);
        return;
      }}
      const closeTarget = target.closest('[data-close-zoom]');
      if (closeTarget) {{
        if (closeTarget.id === 'modal-stage' && target !== closeTarget) return;
        closeImageModal();
      }}
    }});

    document.addEventListener('pointerover', (event) => {{
      const target = event.target instanceof Element ? event.target.closest('.ocr-box') : null;
      if (target) setInteractiveCaption(target);
    }});

    document.addEventListener('focusin', (event) => {{
      const target = event.target instanceof Element ? event.target.closest('.ocr-box') : null;
      if (target) setInteractiveCaption(target);
    }});

    document.addEventListener('keydown', (event) => {{
      if (event.key === 'Escape' && !document.getElementById('image-modal').hidden) {{
        closeImageModal();
      }}
    }});

    document.getElementById('save').addEventListener('click', async () => {{
      setStatus('Saving review-results.json...');
      const response = await fetch(`/api/review?review_dir=${{encodeURIComponent(REVIEW_DIR)}}`, {{
        method: 'POST',
        headers: {{ 'Content-Type': 'application/json' }},
        body: JSON.stringify(payload.results),
      }});
      if (!response.ok) {{
        setStatus('Save failed: ' + await response.text());
        return;
      }}
      payload = await response.json();
      dirty = false;
      renderDecision();
      renderSamples();
      setStatus('Saved to review-results.json and review-summary.md.');
    }});

    loadReview().catch((error) => setStatus('Failed to load review pack. Start the server with: uv run python scripts/content_ocr_review_server.py. ' + error.message));
  </script>
</body>
</html>
"""


def write_index(review_dir: Path, repo_root: Path) -> None:
    review_dir_relative = repo_relative(review_dir, repo_root)
    (review_dir / "index.html").write_text(
        build_index_html(review_dir_relative),
        encoding="utf-8",
    )


def normalize_review_dir(repo_root: Path, raw_review_dir: str | Path) -> Path:
    review_dir = Path(raw_review_dir)
    if not review_dir.is_absolute():
        review_dir = repo_root / review_dir
    review_dir = review_dir.resolve()
    if not review_dir.is_relative_to(repo_root):
        raise ValueError(f"Review directory must stay inside repo root: {review_dir}")
    return review_dir


def validate_results(results: dict[str, Any]) -> None:
    if results.get("schema_version") != "content-ocr-human-review-v1":
        raise ValueError("Unexpected review result schema_version")
    valid_score_keys = {dimension["key"] for dimension in SCORE_DIMENSIONS}
    valid_verdicts = set(VERDICT_OPTIONS)
    for entry in results.get("entries", []):
        scores = entry.get("scores")
        if not isinstance(scores, dict):
            raise ValueError("Each review entry must include scores")
        for key, value in scores.items():
            if key not in valid_score_keys:
                raise ValueError(f"Unknown score key: {key}")
            if value is not None and (
                not isinstance(value, int) or value < 1 or value > 5
            ):
                raise ValueError(f"Invalid score for {key}: {value}")
        verdict = entry.get("verdict")
        if verdict is not None and verdict not in valid_verdicts:
            raise ValueError(f"Invalid verdict: {verdict}")


def initialize_review_pack(repo_root: Path, review_dir: Path) -> dict[str, Any]:
    review_dir.mkdir(parents=True, exist_ok=True)
    manifest = build_review_manifest(repo_root, review_dir)
    existing = read_json(review_dir / "review-results.json")
    results = merge_review_results(manifest, existing)

    write_json(review_dir / "manifest.json", manifest)
    write_json(review_dir / "review-results.json", results)
    write_summary(review_dir, manifest, results)
    write_index(review_dir, repo_root)
    return {"manifest": manifest, "results": results}


class ReviewRequestHandler(SimpleHTTPRequestHandler):
    repo_root: Path

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(self.repo_root), **kwargs)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/review":
            self.handle_get_review(parsed.query)
            return
        super().do_GET()

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/review":
            self.handle_post_review(parsed.query)
            return
        self.send_json({"error": "not found"}, HTTPStatus.NOT_FOUND)

    def handle_get_review(self, query: str) -> None:
        try:
            review_dir = self.review_dir_from_query(query)
            payload = initialize_review_pack(self.repo_root, review_dir)
            self.send_json(payload)
        except Exception as exc:  # pragma: no cover - interactive server guard
            self.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

    def handle_post_review(self, query: str) -> None:
        try:
            review_dir = self.review_dir_from_query(query)
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > MAX_SAVE_BYTES:
                raise ValueError("Invalid review payload size")
            raw_body = self.rfile.read(content_length)
            results = json.loads(raw_body.decode("utf-8"))
            validate_results(results)
            results["updated_at"] = utc_now()

            manifest = build_review_manifest(self.repo_root, review_dir)
            results = merge_review_results(manifest, results)
            results["updated_at"] = utc_now()
            validate_results(results)

            write_json(review_dir / "manifest.json", manifest)
            write_json(review_dir / "review-results.json", results)
            write_summary(review_dir, manifest, results)
            write_index(review_dir, self.repo_root)
            self.send_json({"manifest": manifest, "results": results})
        except Exception as exc:  # pragma: no cover - interactive server guard
            self.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

    def review_dir_from_query(self, query: str) -> Path:
        params = parse_qs(query)
        raw_review_dir = params.get("review_dir", [DEFAULT_REVIEW_DIR.as_posix()])[0]
        return normalize_review_dir(self.repo_root, raw_review_dir)

    def send_json(
        self, payload: dict[str, Any], status: HTTPStatus = HTTPStatus.OK
    ) -> None:
        data = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def make_handler(repo_root: Path) -> type[ReviewRequestHandler]:
    class Handler(ReviewRequestHandler):
        pass

    Handler.repo_root = repo_root
    return Handler


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Initialize and serve a writable Content OCR human review pack.",
    )
    parser.add_argument(
        "--repo-root",
        default=".",
        help="Repository root. Defaults to the current working directory.",
    )
    parser.add_argument(
        "--review-dir",
        default=DEFAULT_REVIEW_DIR.as_posix(),
        help="Review pack directory relative to repo root.",
    )
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument(
        "--init-only",
        action="store_true",
        help="Write/refresh review pack files without starting the HTTP server.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    repo_root = Path(args.repo_root).resolve()
    review_dir = normalize_review_dir(repo_root, args.review_dir)
    initialize_review_pack(repo_root, review_dir)
    review_url_path = "/" + repo_relative(review_dir / "index.html", repo_root)
    url = f"http://{args.host}:{args.port}{review_url_path}"

    if args.init_only:
        print(f"Initialized review pack: {repo_relative(review_dir, repo_root)}")
        print(f"Run server and open: {url}")
        return 0

    handler = make_handler(repo_root)
    with ThreadingHTTPServer((args.host, args.port), handler) as server:
        print(f"Serving Content OCR review pack: {url}")
        print("Saved review data writes to review-results.json and review-summary.md")
        server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
