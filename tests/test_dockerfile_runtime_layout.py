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


def test_dockerfile_has_optional_content_ocr_cpu_build_arg() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")

    assert "ARG INSTALL_CONTENT_OCR_LOCAL_CPU=false" in dockerfile
    assert "--extra content-ocr-local-cpu" in dockerfile


def test_runtime_image_excludes_offline_dictionary_import_toolchain() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")
    deploy_script = Path("deploy/scripts/deploy.sh").read_text(encoding="utf-8")

    for forbidden in (
        "INSTALL_DICTIONARY_TOOLCHAIN",
        "--extra dictionary-build",
        "python-lzo",
        "readmdict",
    ):
        assert forbidden not in dockerfile
    assert "--with-dict" not in deploy_script


def test_compose_passes_content_ocr_runtime_environment() -> None:
    compose = Path("deploy/docker-compose.yml").read_text(encoding="utf-8")

    assert "CONTENT_OCR_PROVIDER: ${CONTENT_OCR_PROVIDER:-disabled}" in compose
    assert "BAIDU_AISTUDIO_ACCESS_TOKEN: ${BAIDU_AISTUDIO_ACCESS_TOKEN:-}" in compose


def test_compose_mounts_dictionary_artifacts_for_dictionary_service() -> None:
    compose = Path("deploy/docker-compose.yml").read_text(encoding="utf-8")

    assert (
        "DICTIONARY_ARTIFACTS_DIR: "
        "${DICTIONARY_ARTIFACTS_DIR:-/app/dictionary-artifacts}"
    ) in compose
    assert "../dictionary-artifacts:/app/dictionary-artifacts:ro" in compose


def test_compose_has_content_ocr_cpu_override() -> None:
    compose = Path("deploy/docker-compose.ocr-cpu.yml").read_text(encoding="utf-8")

    assert 'INSTALL_CONTENT_OCR_LOCAL_CPU: "true"' in compose
    assert "CONTENT_OCR_PROVIDER: local" in compose


def test_deploy_script_can_build_content_ocr_cpu_image() -> None:
    deploy_script = Path("deploy/scripts/deploy.sh").read_text(encoding="utf-8")

    assert "--with-ocr-cpu" in deploy_script
    assert "INSTALL_CONTENT_OCR_LOCAL_CPU=$OCR_CPU_BUILD_ARG_VALUE" in deploy_script
