from pathlib import Path


def test_dockerfile_copies_shared_dictionary_package_before_uv_sync() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")

    copy_line = "COPY packages/python/lumoralingo_dictionary ./packages/python/lumoralingo_dictionary"
    sync_line = "if uv sync $sync_args; then \\"

    assert copy_line in dockerfile
    assert dockerfile.index(copy_line) < dockerfile.index(sync_line)


def test_dockerfile_copies_dictionary_service_runtime_code() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")

    copy_line = (
        "COPY apps/services/dictionary-service ./apps/services/dictionary-service"
    )

    assert copy_line in dockerfile


def test_deploy_script_refreshes_nginx_after_no_build_app_recreate() -> None:
    deploy_script = Path("deploy/scripts/deploy.sh").read_text(encoding="utf-8")

    assert "compose restart nginx" in deploy_script
