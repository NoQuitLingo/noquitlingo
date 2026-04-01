from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import re


REPO_ROOT = Path(__file__).resolve().parents[2]

SCAN_ROOTS = [
    REPO_ROOT / "apps" / "web" / "src",
    REPO_ROOT / "apps" / "mobile" / "src",
]

ALLOWED_FILES = {
    REPO_ROOT / "apps" / "web" / "src" / "utils" / "backendEndpoint.ts",
}

PATTERNS = {
    "window.location.host": re.compile(r"window\.location\.host"),
    "window.location.origin": re.compile(r"window\.location\.origin"),
    "new WebSocket('/...')": re.compile(r"new\s+WebSocket\(\s*['\"`]\/"),
    "fetch('/api...')": re.compile(r"fetch\(\s*['\"`]\/api"),
}


@dataclass
class Violation:
    file_path: Path
    line: int
    pattern: str


def _line_number(source: str, idx: int) -> int:
    return source[:idx].count("\n") + 1


def run_audit() -> list[Violation]:
    violations: list[Violation] = []
    for root in SCAN_ROOTS:
        if not root.exists():
            continue
        for path in root.rglob("*"):
            if path.suffix not in {".ts", ".tsx", ".js", ".jsx"}:
                continue
            if path in ALLOWED_FILES:
                continue

            source = path.read_text(encoding="utf-8")
            for label, pattern in PATTERNS.items():
                for match in pattern.finditer(source):
                    violations.append(
                        Violation(
                            file_path=path,
                            line=_line_number(source, match.start()),
                            pattern=label,
                        )
                    )
    return violations


def main() -> int:
    violations = run_audit()
    if not violations:
        print("[frontend-endpoint-audit] PASS")
        return 0

    print(f"[frontend-endpoint-audit] FAIL ({len(violations)} violations)")
    for item in violations:
        rel = item.file_path.relative_to(REPO_ROOT)
        print(f"- {rel}:{item.line} -> {item.pattern}")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
