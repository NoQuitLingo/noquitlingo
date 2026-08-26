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


def test_dockerfile_has_optional_content_ocr_cpu_build_arg() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")

    assert "ARG INSTALL_CONTENT_OCR_LOCAL_CPU=false" in dockerfile
    assert "--extra content-ocr-local-cpu" in dockerfile


def test_runtime_image_excludes_offline_dictionary_import_toolchain() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")

    for forbidden in (
        "INSTALL_DICTIONARY_TOOLCHAIN",
        "--extra dictionary-build",
        "python-lzo",
        "readmdict",
    ):
        assert forbidden not in dockerfile


def test_self_host_environment_exposes_official_content_ocr_settings() -> None:
    environment = Path("deploy/self-host/.env.example").read_text(encoding="utf-8")

    assert "CONTENT_OCR_PROVIDER=disabled" in environment
    assert "BAIDU_AISTUDIO_ACCESS_TOKEN=" in environment


def test_self_host_environment_defaults_speech_synthesis_to_edge() -> None:
    environment = Path("deploy/self-host/.env.example").read_text(encoding="utf-8")
    active_provider_settings = [
        line
        for line in environment.splitlines()
        if line.startswith("SPEECH_SYNTHESIS_PROVIDER=")
    ]

    assert active_provider_settings == []
    assert "uses Edge by default" in environment


def test_compose_mounts_dictionary_artifacts_for_dictionary_service() -> None:
    compose = Path("deploy/self-host/compose.yml").read_text(encoding="utf-8")

    assert "DICTIONARY_ARTIFACTS_DIR: /app/dictionary-artifacts" in compose
    assert ":/app/dictionary-artifacts:ro" in compose


def test_formal_self_host_builder_excludes_local_cpu_ocr() -> None:
    builder = Path("scripts/build-self-host-release.ps1").read_text(encoding="utf-8")

    assert "INSTALL_CONTENT_OCR_LOCAL_CPU=false" in builder


def test_runtime_image_installs_and_smoke_checks_calibre_mobi_dependencies() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")

    for package in ("libxkbcommon0", "libgl1"):
        assert package in dockerfile

    prune_marker = "/opt/calibre/share/espeak-ng-data"
    smoke_import = "from calibre.ebooks.mobi.reader.mobi6 import MobiReader"
    assert smoke_import in dockerfile
    assert dockerfile.index(smoke_import) > dockerfile.index(prune_marker)
