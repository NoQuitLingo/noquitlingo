"""One import-policy owner; comments and private symbol names are not policy."""

import ast
from importlib.util import resolve_name
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _imports(source: str, package: str) -> set[str]:
    modules = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            modules.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            name = "." * node.level + (node.module or "")
            module = resolve_name(name, package) if node.level else name
            modules.add(module)
            modules.update(f"{module}.{alias.name}" for alias in node.names)
    return modules


def _has_import(modules: set[str], prefix: str) -> bool:
    return any(name == prefix or name.startswith(prefix + ".") for name in modules)


def _file_imports(path: Path) -> set[str]:
    package = ".".join(path.relative_to(ROOT).parent.parts)
    return _imports(path.read_text(encoding="utf-8"), package)


def test_services_do_not_import_router_modules():
    offenders = [
        path.relative_to(ROOT).as_posix()
        for path in (ROOT / "app/services").rglob("*.py")
        if _has_import(_file_imports(path), "app.api.routers")
    ]
    assert not offenders, f"Services must not import API routers: {offenders}"


def test_learning_write_commands_use_cache_invalidation_boundary():
    for name in ["review_command_service", "sentence_study_recording_service"]:
        path = ROOT / "app/services/learning" / f"{name}.py"
        assert not _has_import(
            _file_imports(path), "app.services.core.cache_service"
        ), f"{name} must use the cache-invalidation boundary, not the cache singleton"


def test_contextual_follow_up_orchestration_has_no_storage_dependency():
    modules = _file_imports(ROOT / "app/services/learning/contextual_lookup_service.py")
    for dependency in [
        "app.models.orm",
        "app.database",
        "app.core.db",
        "sqlalchemy",
        "app.services.core.cache_service",
    ]:
        assert not _has_import(modules, dependency), dependency


def test_import_policy_handles_aliases_parent_imports_and_relative_imports():
    for source in [
        "import app.api.routers.content as routes",
        "from app.api import routers as routes",
        "from ...api.routers import content",
    ]:
        assert _has_import(_imports(source, "app.services.learning"), "app.api.routers")
    assert not _has_import(
        _imports(
            '# app.api.routers is forbidden\nlabel = "AsyncSession"',
            "app.services.learning",
        ),
        "app.api.routers",
    )
