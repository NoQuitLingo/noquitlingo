from __future__ import annotations

import ast
from dataclasses import dataclass
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[2]
ROUTERS_ROOT = REPO_ROOT / "app" / "api" / "routers"

SENSITIVE_PREFIXES = [
    "/api/voice-lab",
    "/api/aui",
    "/api/context",
    "/api/voice-practice",
]

EXPLICIT_PUBLIC_EXCEPTIONS = {
    "/api/voice-lab/deepgram/streaming-tts",
    "/api/voice-lab/deepgram/voice-agent",
    "/api/voice-lab/deepgram/unified-voice-agent",
}

AUTH_DEP_MARKERS = (
    "Depends(require_current_user)",
    "Depends(get_current_user_id)",
    "Depends(get_current_user_id_with_access_or_refresh)",
)


@dataclass
class Violation:
    file_path: Path
    line: int
    route: str
    reason: str


def _extract_string_arg(call: ast.Call) -> str:
    if not call.args:
        return ""
    first_arg = call.args[0]
    if isinstance(first_arg, ast.Constant) and isinstance(first_arg.value, str):
        return first_arg.value
    return ""


def _dependencies_have_auth_markers(call: ast.Call) -> bool:
    for keyword in call.keywords:
        if keyword.arg != "dependencies":
            continue
        segment = ast.unparse(keyword.value)
        if "require_current_user" in segment or "get_current_user_id" in segment:
            return True
    return False


def analyze_source(source: str, file_path: Path) -> list[Violation]:
    tree = ast.parse(source)

    router_prefixes: dict[str, str] = {}
    router_requires_auth: dict[str, bool] = {}

    for node in tree.body:
        if not isinstance(node, ast.Assign) or not isinstance(node.value, ast.Call):
            continue
        call = node.value
        if not isinstance(call.func, ast.Name) or call.func.id != "APIRouter":
            continue

        router_name = None
        for target in node.targets:
            if isinstance(target, ast.Name):
                router_name = target.id
                break
        if not router_name:
            continue

        prefix = ""
        for keyword in call.keywords:
            if (
                keyword.arg == "prefix"
                and isinstance(keyword.value, ast.Constant)
                and isinstance(keyword.value.value, str)
            ):
                prefix = keyword.value.value
                break

        router_prefixes[router_name] = prefix
        router_requires_auth[router_name] = _dependencies_have_auth_markers(call)

    violations: list[Violation] = []
    route_methods = {"get", "post", "put", "delete", "patch", "websocket"}

    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue

        function_source = ast.get_source_segment(source, node) or ""

        for decorator in node.decorator_list:
            if not isinstance(decorator, ast.Call):
                continue
            if not isinstance(decorator.func, ast.Attribute):
                continue
            if not isinstance(decorator.func.value, ast.Name):
                continue

            router_name = decorator.func.value.id
            method = decorator.func.attr
            if method not in route_methods:
                continue

            prefix = router_prefixes.get(router_name, "")
            route_path = _extract_string_arg(decorator)
            full_route = f"{prefix}{route_path}"
            if not any(full_route.startswith(p) for p in SENSITIVE_PREFIXES):
                continue
            if full_route in EXPLICIT_PUBLIC_EXCEPTIONS:
                continue

            has_auth = router_requires_auth.get(router_name, False)
            if not has_auth:
                if method == "websocket":
                    has_auth = "require_websocket_auth(" in function_source
                else:
                    has_auth = any(
                        marker in function_source for marker in AUTH_DEP_MARKERS
                    )

            if not has_auth:
                violations.append(
                    Violation(
                        file_path=file_path,
                        line=node.lineno,
                        route=full_route,
                        reason="missing auth dependency/guard",
                    )
                )

    return violations


def run_audit() -> list[Violation]:
    violations: list[Violation] = []
    for path in sorted(ROUTERS_ROOT.rglob("*.py")):
        source = path.read_text(encoding="utf-8")
        violations.extend(analyze_source(source, path))
    return violations


def main() -> int:
    violations = run_audit()
    if not violations:
        print("[route-auth-audit] PASS")
        return 0

    print(f"[route-auth-audit] FAIL ({len(violations)} violations)")
    for item in violations:
        rel = item.file_path.relative_to(REPO_ROOT)
        print(f"- {rel}:{item.line} {item.route} -> {item.reason}")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
