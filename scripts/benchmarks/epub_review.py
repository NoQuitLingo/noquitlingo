"""Build a private, read-only EPUB benchmark/repair review bundle from saved JSON.

Never imports the application, opens an EPUB, reparses content, or dispatches jobs.
All corpus names, revisions, paths and repair explanations come from a local profile.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import re
import secrets
import subprocess
import threading
import webbrowser
from collections import Counter
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

MAX_JSON_BYTES = 32 * 1024 * 1024  # Viewer admission, NOT a benchmark limit.
WEB = Path(__file__).with_name("epub_review_web")
SHA = re.compile(r"^[0-9a-f]{64}$")
ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,95}$")
STATUSES = {"pass": 0, "incomplete": 1, "fail": 2, "not_completed": 3}


def digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def encoded(value: Any) -> bytes:
    return (
        json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n"
    ).encode()


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as stream:
        stream.write(encoded(value))


class Inputs:
    """Explicit JSON references only; no directory discovery or original-book access."""

    def __init__(self, base: Path):
        self.base = base
        self.cache: dict[Path, Any] = {}
        self.pins: dict[str, dict[str, Any]] = {}

    def path(self, ref: dict[str, Any]) -> Path:
        path = Path(ref["path"])
        path = (path if path.is_absolute() else self.base / path).resolve(strict=True)
        if not path.is_file() or not path.name.endswith((".json", ".json.gz")):
            raise ValueError("Review inputs must be explicitly named JSON files")
        return path

    def read(self, ref: dict[str, Any]) -> Any:
        path = self.path(ref)
        if path.stat().st_size > MAX_JSON_BYTES:
            raise ValueError(
                f"Viewer input exceeds {MAX_JSON_BYTES} bytes: {path.name}"
            )
        raw = path.read_bytes()
        pin = {"bytes": len(raw), "sha256": digest(raw)}
        if ref.get("sha256") and pin["sha256"] != ref["sha256"]:
            raise ValueError(f"Input digest mismatch: {path.name}")
        if str(path) in self.pins and self.pins[str(path)] != pin:
            raise ValueError(f"Input changed during review build: {path.name}")
        self.pins[str(path)] = pin
        if path not in self.cache:
            if path.name.endswith(".gz"):
                with gzip.GzipFile(fileobj=io.BytesIO(raw), mode="rb") as stream:
                    payload = stream.read(MAX_JSON_BYTES + 1)
                if len(payload) > MAX_JSON_BYTES:
                    raise ValueError(
                        "Viewer decompression limit exceeded; benchmark unchanged"
                    )
            else:
                payload = raw
            self.cache[path] = json.loads(payload)
        value = self.cache[path]
        for key in ref.get("select", []):
            value = value[int(key)] if isinstance(value, list) else value[str(key)]
        return value

    def provenance(self, ref: dict[str, Any]) -> dict[str, Any]:
        path = self.path(ref)
        return {
            "path": str(path),
            **self.pins[str(path)],
            "select": ref.get("select", []),
        }


def valid_id(value: str) -> str:
    if not ID.fullmatch(value):
        raise ValueError(f"Invalid review ID: {value!r}")
    return value


def book_sha(value: str) -> str:
    if not SHA.fullmatch(value):
        raise ValueError("Expected a lowercase full source SHA-256")
    return value


def worst_status(outcomes: list[dict[str, Any]]) -> str:
    # The first historical report calls refused/unrun fidelity work `not_run`.
    # Normalize only that documented vocabulary; unknown states still fail closed.
    states = [
        "not_completed" if value == "not_run" else value
        for row in outcomes
        for value in [row.get("fidelity_status", row.get("fidelity"))]
    ]
    if not states:
        return "not_completed"
    if any(state not in STATUSES for state in states):
        raise ValueError("Unknown historical fidelity status; do not guess a pass")
    return max(states, key=STATUSES.__getitem__)


def document_blocks(value: Any) -> list[dict[str, Any]]:
    """A display projection only. Raw selected JSON is saved separately unchanged."""
    if isinstance(value, dict):
        if "complete_document" in value:
            return document_blocks(value["complete_document"])
        blocks = value.get("blocks", [])
    elif isinstance(value, list):
        blocks = value
    else:
        blocks = []
    return [block for block in blocks if isinstance(block, dict) and "text" in block]


def display_blocks(value: Any) -> list[dict[str, Any]]:
    result = []
    for index, block in enumerate(document_blocks(value)):
        text = str(block.get("text") or "")
        sentences = []
        for span in block.get("sentence_spans", []):
            start, end = span["start"], span["end"]
            if (
                type(start) is not int
                or type(end) is not int
                or not 0 <= start <= end <= len(text)
            ):
                raise ValueError("Invalid stored sentence coordinates")
            sentences.append({"start": start, "end": end, "text": text[start:end]})
        result.append(
            {
                "index": index,
                "kind": block.get("kind", "block"),
                "text": text,
                "source_path": block.get("source_path"),
                "source_range": block.get("source_range"),
                "inline_spans": block.get("inline_spans", []),
                "sentences": sentences,
            }
        )
    return result


def build_case(case: dict[str, Any], inputs: Inputs, output: Path) -> dict[str, Any]:
    case_id = valid_id(case["id"])
    result = {
        key: case[key]
        for key in ("id", "title", "scope", "note", "book_sha256")
        if key in case
    }
    if "book_sha256" in result:
        book_sha(result["book_sha256"])
    raw_values = {}
    for side in ("before", "after"):
        ref = case.get(side)
        if ref is None:
            result[side] = {
                "available": False,
                "reason": case.get(
                    f"{side}_missing", "No retained parsed output enrolled"
                ),
            }
            continue
        value = inputs.read(ref)
        raw_values[side] = value
        raw_path = f"raw/{case_id}-{side}.json"
        write_json(output / raw_path, value)
        result[side] = {
            "available": True,
            "label": ref.get("label", side.title()),
            "identity": ref.get("identity", "See retained provenance"),
            "provenance": inputs.provenance(ref),
            "raw_url": raw_path,
            "value_sha256": digest(encoded(value)),
            "blocks": display_blocks(value),
        }
        if not result[side]["blocks"]:
            result[side]["observation"] = value
    result["paired"] = len(raw_values) == 2
    if result["paired"]:
        result["equal"] = raw_values["before"] == raw_values["after"]
        a, b = (
            document_blocks(raw_values["before"]),
            document_blocks(raw_values["after"]),
        )
        result["changed_blocks"] = [
            i
            for i in range(max(len(a), len(b)))
            if (a[i] if i < len(a) else None) != (b[i] if i < len(b) else None)
        ]
    if case.get("metrics"):
        result["metrics"] = inputs.read(case["metrics"])
    return result


def build(profile_path: Path, output: Path) -> dict[str, Any]:
    if output.exists() or output.is_symlink():
        raise ValueError(
            "Use a fresh output directory; existing review evidence is preserved"
        )
    profile = json.loads(profile_path.read_bytes())
    if profile.get("schema") != "epub-repair-review-profile-v1":
        raise ValueError("Unsupported review profile")
    inputs = Inputs(profile_path.resolve().parent)
    books: dict[str, dict[str, Any]] = {}
    for cohort in profile["cohorts"]:
        selection = inputs.read(cohort["membership"])
        for row in selection["books"]:
            sha = book_sha(row["sha256"])
            if sha in books:
                raise ValueError("Duplicate original source across cohorts")
            aliases = list(
                dict.fromkeys(row.get("aliases", []) + [row.get("relative_path", sha)])
            )
            books[sha] = {
                "sha256": sha,
                "title": Path(aliases[0]).name,
                "aliases": aliases,
                "bytes": row.get("bytes"),
                "cohort": cohort["id"],
                "versions": cohort.get("versions"),
                "baseline": {
                    "status": "missing",
                    "scope": "Historical benchmark; not current candidate",
                },
                "candidate": {
                    "status": "not_run",
                    "scope": "Latest candidate replay has not been enrolled",
                },
                "cases": [],
            }
        if cohort.get("baseline"):
            report = inputs.read(cohort["baseline"])
            for row in report["books"]:
                sha = book_sha(row["sha256"])
                if sha not in books or books[sha]["cohort"] != cohort["id"]:
                    raise ValueError("Historical result outside its declared cohort")
                if books[sha]["baseline"]["status"] != "missing":
                    raise ValueError("Duplicate historical book record")
                outcomes = row.get("outcomes", row.get("assignments", []))
                books[sha]["baseline"] = {
                    "status": worst_status(outcomes),
                    "scope": "Historical benchmark; versions differ by cohort",
                    "outcomes": outcomes,
                    "provenance": inputs.provenance(cohort["baseline"]),
                    "preview_available": False,
                    "preview_note": "Full historical parsed text has not been enrolled in this bundle. Targeted retained previews are listed separately.",
                }
    source_set = digest("".join(sha + "\n" for sha in sorted(books)).encode())
    if (
        len(books) != profile["expected_sources"]
        or source_set != profile["expected_source_set_sha256"]
    ):
        raise ValueError("Original benchmark membership/count does not match profile")
    counts = dict(Counter(book["baseline"]["status"] for book in books.values()))
    if profile.get("expected_historical_counts") != counts:
        raise ValueError("Historical per-book counts disagree with frozen report")
    for item in profile.get("candidate_results", []):
        value = inputs.read(item["ref"])
        sha = book_sha(value["input_sha256"])
        if sha not in books or books[sha]["candidate"]["status"] != "not_run":
            raise ValueError("Unknown or duplicate candidate source")
        accepted = value.get("candidate_accepted_within_original_limits") is True
        # An accepted receipt alone is not a visual before/after pair.
        books[sha]["candidate"] = {
            "status": "accepted_no_preview" if accepted else "failed",
            "scope": "Current bounded import qualification, not full corpus replay",
            "provenance": inputs.provenance(item["ref"]),
            "observation": value,
            "preview_available": False,
        }
    output.mkdir(parents=True)
    fixes = []
    seen_cases = set()
    seen_fixes = set()
    repo = Path(profile["repo"]).resolve() if profile.get("repo") else None
    all_commits = set()
    for fix in profile["fixes"]:
        fix_id = valid_id(fix["id"])
        if fix_id in seen_fixes:
            raise ValueError("Fix IDs must be unique")
        seen_fixes.add(fix_id)
        record = {
            key: fix[key]
            for key in (
                "id",
                "title",
                "why",
                "how",
                "review_for",
                "kind",
                "scope",
                "commits",
            )
        }
        record["cases"] = []
        for case in fix.get("cases", []):
            if case["id"] in seen_cases:
                raise ValueError("Case IDs must be globally unique")
            seen_cases.add(case["id"])
            detail = build_case(case, inputs, output)
            write_json(output / f"cases/{case['id']}.json", detail)
            record["cases"].append(
                {
                    key: detail[key]
                    for key in ("id", "title", "scope", "paired", "book_sha256")
                    if key in detail
                }
            )
            if detail.get("book_sha256"):
                if detail["book_sha256"] not in books:
                    raise ValueError("Repair example is outside the original benchmark")
                books[detail["book_sha256"]]["cases"].append(
                    {
                        "fix": fix_id,
                        "case": case["id"],
                        "title": case["title"],
                        "scope": case["scope"],
                    }
                )
        record["evidence"] = []
        for index, ref in enumerate(fix.get("evidence", [])):
            value = inputs.read(ref)
            path = f"evidence/{fix_id}-{index}.json"
            write_json(output / path, value)
            record["evidence"].append(
                {
                    "label": ref.get("label", "Retained evidence"),
                    "url": path,
                    "provenance": inputs.provenance(ref),
                }
            )
        record["patches"] = []
        for commit in fix["commits"]:
            if not re.fullmatch(r"[0-9a-f]{40}", commit):
                raise ValueError("Full commit identity required")
            all_commits.add(commit)
            if repo is not None:
                patch = subprocess.run(
                    ["git", "show", "--format=fuller", "--no-ext-diff", commit, "--"],
                    cwd=repo,
                    check=True,
                    capture_output=True,
                    timeout=30,
                ).stdout
                path = f"patches/{commit}.txt"
                target = output / path
                target.parent.mkdir(exist_ok=True)
                if not target.exists():
                    target.write_bytes(patch)
                record["patches"].append({"commit": commit, "url": path})
        fixes.append(record)
    summaries = []
    for sha, book in books.items():
        write_json(output / f"books/{sha}.json", book)
        summaries.append(
            {
                key: book[key]
                for key in ("sha256", "title", "cohort", "bytes", "versions", "cases")
            }
            | {
                "baseline_status": book["baseline"]["status"],
                "candidate_status": book["candidate"]["status"],
            }
        )
    assets = {
        name: (WEB / name).read_bytes()
        for name in ("index.html", "review.js", "review.css")
    }
    manifest = {
        "schema": "epub-repair-review-bundle-v1",
        "viewer_assets": {
            name: {"bytes": len(raw), "sha256": digest(raw)}
            for name, raw in assets.items()
        },
        "title": profile["title"],
        "candidate": profile["candidate"],
        "scope_notes": profile["scope_notes"],
        "source_count": len(books),
        "source_set_sha256": source_set,
        "historical_counts": counts,
        "candidate_counts": dict(
            Counter(book["candidate"]["status"] for book in books.values())
        ),
        "full_current_parsed_pairs": 0,
        "commit_count": len(all_commits),
        "fixes": fixes,
        "books": summaries,
        "inputs": inputs.pins,
    }
    manifest["bundle_id"] = digest(encoded(manifest))
    write_json(output / "manifest.json", manifest)
    for name, raw in assets.items():
        with (output / name).open("xb") as stream:
            stream.write(raw)
    return {
        "bundle_id": manifest["bundle_id"],
        "books": len(books),
        "fixes": len(fixes),
        "commits": len(all_commits),
        "cases": len(seen_cases),
        "historical_counts": counts,
        "candidate_counts": manifest["candidate_counts"],
    }


def review_server(bundle: Path, port: int = 0) -> tuple[ThreadingHTTPServer, str]:
    bundle = bundle.resolve(strict=True)
    manifest = json.loads((bundle / "manifest.json").read_bytes())
    if manifest.get("schema") != "epub-repair-review-bundle-v1":
        raise ValueError("Not a generated review bundle")
    token = secrets.token_urlsafe(32)

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args: Any, **kwargs: Any):
            super().__init__(*args, directory=str(bundle), **kwargs)

        def log_message(self, *_args: Any) -> None:
            pass  # In particular, do not log the private bootstrap token.

        def end_headers(self) -> None:
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
            )
            super().end_headers()

        def do_GET(self) -> None:
            host = self.headers.get("Host", "")
            allowed = {
                f"127.0.0.1:{self.server.server_port}",
                f"localhost:{self.server.server_port}",
            }
            if host not in allowed:
                self.send_error(403)
                return
            parts = urlsplit(self.path)
            supplied = parse_qs(parts.query).get("token", [""])[0]
            if parts.path == "/" and secrets.compare_digest(supplied, token):
                self.send_response(303)
                self.send_header(
                    "Set-Cookie",
                    f"epub_review={token}; HttpOnly; SameSite=Strict; Path=/",
                )
                self.send_header("Location", "/")
                self.end_headers()
                return
            cookie = SimpleCookie()
            try:
                cookie.load(self.headers.get("Cookie", ""))
                authorized = cookie.get(
                    "epub_review"
                ) is not None and secrets.compare_digest(
                    cookie["epub_review"].value, token
                )
            except Exception:
                authorized = False
            if not authorized:
                self.send_error(
                    403, "Open the private launch URL printed by the server"
                )
                return
            # Admit the one intended directory landing page without enabling listings.
            if parts.path == "/":
                self.path = "/index.html"
            translated = Path(self.translate_path(self.path)).resolve()
            if not translated.is_relative_to(bundle) or not translated.is_file():
                self.send_error(404)
                return
            if self.command == "HEAD":
                super().do_HEAD()
            else:
                super().do_GET()

        do_HEAD = do_GET

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    return server, f"http://127.0.0.1:{server.server_port}/?token={token}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    create = commands.add_parser(
        "build", help="Assemble saved metadata/output only, never run parsers"
    )
    create.add_argument("--profile", type=Path, required=True)
    create.add_argument("--output", type=Path, required=True)
    serve = commands.add_parser(
        "serve", help="Read-only loopback UI; feedback stays in your browser"
    )
    serve.add_argument("--bundle", type=Path, required=True)
    serve.add_argument("--port", type=int, default=8766)
    serve.add_argument("--open", action="store_true")
    args = parser.parse_args()
    if args.command == "build":
        print(json.dumps(build(args.profile, args.output), indent=2))
    else:
        server, url = review_server(args.bundle, args.port)
        print(url, flush=True)
        if args.open:
            threading.Timer(0.2, webbrowser.open, args=(url,)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()


if __name__ == "__main__":
    main()
