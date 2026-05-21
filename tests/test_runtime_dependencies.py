from pathlib import Path
import tomllib


def test_pillow_is_declared_as_runtime_dependency():
    pyproject = Path(__file__).resolve().parents[1] / "pyproject.toml"
    data = tomllib.loads(pyproject.read_text(encoding="utf-8"))

    dependencies = data["project"]["dependencies"]
    dev_dependencies = data["dependency-groups"]["dev"]

    assert any(dep.startswith("Pillow") for dep in dependencies)
    assert not any(dep.startswith("Pillow") for dep in dev_dependencies)
