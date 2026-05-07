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


def test_learning_write_commands_use_cache_invalidation_boundary():
    root = Path(__file__).resolve().parents[1]
    targets = [
        root / "app" / "services" / "learning" / "review_command_service.py",
        root
        / "app"
        / "services"
        / "learning"
        / "sentence_study_recording_service.py",
    ]

    offenders = []
    for target in targets:
        content = target.read_text(encoding="utf-8")
        if (
            "from app.services.core.cache_service import cache_service" in content
            or "cache_service.bump_version" in content
        ):
            offenders.append(target.relative_to(root).as_posix())

    assert offenders == [], (
        "Learning write commands must use cache_invalidation helpers: "
        + ", ".join(offenders)
    )
