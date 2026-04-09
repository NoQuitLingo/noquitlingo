from pathlib import Path


def test_services_do_not_import_router_modules():
    root = Path(__file__).resolve().parents[1]
    services_dir = root / "app" / "services"

    offenders = []
    for service_file in services_dir.rglob("*.py"):
        content = service_file.read_text(encoding="utf-8")
        if "app.api.routers" in content:
            offenders.append(service_file.relative_to(root).as_posix())

    assert offenders == [], (
        "Service modules must not import router modules: " + ", ".join(offenders)
    )
