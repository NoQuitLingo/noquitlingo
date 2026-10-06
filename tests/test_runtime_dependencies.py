from pathlib import Path
import tomllib


def test_pillow_is_declared_as_runtime_dependency():
    pyproject = Path(__file__).resolve().parents[1] / "pyproject.toml"
    data = tomllib.loads(pyproject.read_text(encoding="utf-8"))

    dependencies = data["project"]["dependencies"]
    dev_dependencies = data["dependency-groups"]["dev"]

    assert any(dep.startswith("Pillow") for dep in dependencies)
    assert not any(dep.startswith("Pillow") for dep in dev_dependencies)


def test_epub_reader_uses_no_ebooklib_runtime_dependency():
    pyproject = Path(__file__).resolve().parents[1] / "pyproject.toml"
    data = tomllib.loads(pyproject.read_text(encoding="utf-8"))

    assert not any(
        dependency.lower().startswith("ebooklib")
        for dependency in data["project"]["dependencies"]
    )


def test_transcription_extras_can_be_installed_per_engine():
    pyproject = Path(__file__).resolve().parents[1] / "pyproject.toml"
    data = tomllib.loads(pyproject.read_text(encoding="utf-8"))
    extras = data["project"]["optional-dependencies"]

    assert extras["local-asr-faster-whisper"] == ["faster-whisper>=1.2.1"]
    assert not any(
        dependency.lower().startswith("funasr")
        for dependency in extras["local-asr-faster-whisper"]
    )
    assert any(
        dependency.lower().startswith("funasr")
        for dependency in extras["local-asr-sensevoice"]
    )


def test_aligned_asr_dependencies_are_isolated_from_sensevoice():
    pyproject = Path(__file__).resolve().parents[1] / "pyproject.toml"
    data = tomllib.loads(pyproject.read_text(encoding="utf-8"))
    extras = data["project"]["optional-dependencies"]

    assert extras["local-asr-aligned"] == [
        "accelerate>=1.10,<2",
        "huggingface-hub>=1.3,<2",
        "librosa>=0.11,<1",
        "protobuf>=6,<7",
        "sentencepiece>=0.2,<1",
        "torch>=2.10",
        "transformers>=5.13,<6",
    ]
    assert not any(
        dependency.lower().startswith(("accelerate", "transformers"))
        for dependency in data["project"]["dependencies"]
    )

    conflict_pairs = {
        frozenset(item["extra"] for item in conflict)
        for conflict in data["tool"]["uv"]["conflicts"]
    }
    assert frozenset({"local-asr-aligned", "local-asr-sensevoice"}) in conflict_pairs
    assert frozenset({"local-asr-aligned", "local-asr"}) in conflict_pairs


def test_aligned_asr_uses_cuda_torch_on_windows():
    repo_root = Path(__file__).resolve().parents[1]
    project_data = tomllib.loads(
        (repo_root / "pyproject.toml").read_text(encoding="utf-8")
    )
    torch_sources = project_data["tool"]["uv"]["sources"]["torch"]
    assert torch_sources == [
        {
            "index": "pytorch-cu130",
            "marker": "sys_platform == 'win32'",
        }
    ]
    assert {
        "name": "pytorch-cu130",
        "url": "https://download.pytorch.org/whl/cu130",
        "explicit": True,
    } in project_data["tool"]["uv"]["index"]

    lock_data = tomllib.loads((repo_root / "uv.lock").read_text(encoding="utf-8"))
    cuda_torch = [
        package
        for package in lock_data["package"]
        if package["name"] == "torch"
        and package["source"]["registry"].endswith("/whl/cu130")
    ]
    assert len(cuda_torch) == 1
    assert cuda_torch[0]["version"].endswith("+cu130")
    windows_markers = cuda_torch[0]["resolution-markers"]
    assert windows_markers
    assert all("sys_platform == 'win32'" in marker for marker in windows_markers)


def test_mdict_import_dependencies_are_offline_only():
    repo_root = Path(__file__).resolve().parents[1]
    root_data = tomllib.loads(
        (repo_root / "pyproject.toml").read_text(encoding="utf-8")
    )
    package_data = tomllib.loads(
        (repo_root / "packages/python/lumoralingo_dictionary/pyproject.toml").read_text(
            encoding="utf-8"
        )
    )

    assert root_data["project"]["optional-dependencies"]["dictionary-build"] == [
        "lumoralingo-dictionary[mdict-import,parquet-import]"
    ]
    assert package_data["project"]["optional-dependencies"]["mdict-import"] == [
        "lzokay>=2.1.0,<3",
        "mdict-py==0.1a4",
    ]
    assert package_data["project"]["optional-dependencies"]["parquet-import"] == [
        "pyarrow>=21,<24"
    ]
    for dependencies in (
        root_data["project"]["dependencies"],
        package_data["project"]["dependencies"],
    ):
        assert not any(
            dependency.lower().startswith(
                ("mdict-py", "lzokay", "python-lzo", "readmdict", "pyarrow")
            )
            for dependency in dependencies
        )
