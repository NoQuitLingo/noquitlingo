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


def test_web_image_installs_pruned_dependencies_before_copying_source() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")
    builder = dockerfile.split(" AS web-builder\n", 1)[1].split("\nFROM ", 1)[0]
    assert (
        builder.index("COPY --from=web-pruner /app/out/json/ ./")
        < builder.index("pnpm install --frozen-lockfile")
        < builder.index("COPY --parents apps/web ")
    )


def test_web_image_copies_only_required_workspace_source() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")
    source_copy = re.search(r"^COPY --parents (apps/web .+) \./$", dockerfile, re.M)
    assert source_copy is not None

    workspace_manifests = {
        json.loads(path.read_text(encoding="utf-8"))["name"]: path
        for pattern in ("apps/*/package.json", "packages/*/package.json")
        for path in Path(".").glob(pattern)
    }
    # The auth heading imports this root asset outside the workspace packages.
    required_sources = {"assets/brand/noquitlingo-app-icon-dark.svg"}
    pending = ["@noquitlingo/web"]
    while pending:
        manifest_path = workspace_manifests[pending.pop()]
        source = manifest_path.parent.as_posix()
        if source in required_sources:
            continue
        required_sources.add(source)

        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        for section in ("dependencies", "devDependencies", "optionalDependencies"):
            pending.extend(
                name
                for name, version in manifest.get(section, {}).items()
                if version.startswith("workspace:")
            )

    assert set(source_copy[1].split()) == required_sources


def test_web_image_copies_root_typescript_config_before_build() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")
    web_build_layers = dockerfile.split("turbo build --filter=@noquitlingo/web", 1)[0]
    assert re.search(r"^COPY [^\n]*\btsconfig\.json \.\/$", web_build_layers, re.M), (
        "Workspace tsconfigs extend the root config; the Web image must copy it"
    )


def test_dockerfile_copies_shared_dictionary_package_before_uv_sync() -> None:
    dockerfile = Path("Dockerfile").read_text(encoding="utf-8")

    copy_line = "COPY packages/python/noquitlingo_dictionary ./packages/python/noquitlingo_dictionary"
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
