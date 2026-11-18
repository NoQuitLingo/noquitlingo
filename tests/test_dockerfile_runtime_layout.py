import json
from pathlib import Path
import re


def test_build_context_excludes_operator_environment_files() -> None:
    rules = set(Path(".dockerignore").read_text(encoding="utf-8").splitlines())
    for name in (".env", ".env.*", ".dev.vars", ".dev.vars.*"):
        assert name in rules
        assert f"**/{name}" in rules
    assert not any(
        rule.startswith("!") and (".env" in rule or ".dev.vars" in rule)
        for rule in rules
    )


def test_web_image_copies_workspace_dependencies_before_frozen_install() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")
    install_layer = dockerfile.split("pnpm install --frozen-lockfile", 1)[0]
    copied_manifests = set(
        re.findall(r"^COPY ((?:apps|packages)/\S+/package\.json) ", install_layer, re.M)
    )
    assert "apps/web/package.json" in copied_manifests
    workspace_manifests = {
        json.loads(path.read_text(encoding="utf-8"))["name"]: path.as_posix()
        for pattern in ("apps/*/package.json", "packages/*/package.json")
        for path in Path(".").glob(pattern)
    }
    for manifest_path in copied_manifests:
        manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
        for section in ("dependencies", "devDependencies", "optionalDependencies"):
            for name, version in manifest.get(section, {}).items():
                if version.startswith("workspace:"):
                    required = workspace_manifests[name]
                    assert required in copied_manifests, (
                        f"{manifest_path} requires {required} before frozen install"
                    )


def test_web_image_copies_root_typescript_config_before_build() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")
    web_build_layers = dockerfile.split("turbo build --filter=@lumoralingo/web", 1)[0]
    assert re.search(r"^COPY [^\n]*\btsconfig\.json \.\/$", web_build_layers, re.M), (
        "Workspace tsconfigs extend the root config; the Web image must copy it"
    )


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
