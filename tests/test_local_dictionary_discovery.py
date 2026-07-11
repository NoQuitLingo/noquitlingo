from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

from lumoralingo_dictionary.compilers.local_discovery import (
    build_import_plan_report,
    discover_local_dictionary_sources,
    find_mdd_paths_for_mdx,
    find_sidecar_resource_paths,
    make_local_source_id,
)
from lumoralingo_dictionary.schemas.artifact import validate_source_id


def _touch(path: Path, payload: bytes = b"x") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)


def test_local_dictionary_discovery_pairs_prefixed_mdds_and_sidecars(tmp_path: Path):
    source_dir = tmp_path / "The little dict"
    mdx = source_dir / "TLD.mdx"
    _touch(mdx)
    _touch(source_dir / "TLD.mdd")
    _touch(source_dir / "TLD.1.mdd")
    _touch(source_dir / "TLD.2.mdd")
    _touch(source_dir / "Other.mdd")
    _touch(source_dir / "p.css")
    _touch(source_dir / "fy.js")
    _touch(source_dir / "cover.png")
    _touch(source_dir / "notes.txt")

    plans = discover_local_dictionary_sources([tmp_path])
    plan = plans[0]

    assert len(plans) == 1
    assert [path.name for path in find_mdd_paths_for_mdx(mdx)] == [
        "TLD.1.mdd",
        "TLD.2.mdd",
        "TLD.mdd",
    ]
    assert [path.name for path in plan.mdd_paths] == [
        "TLD.1.mdd",
        "TLD.2.mdd",
        "TLD.mdd",
    ]
    assert [path.name for path in find_sidecar_resource_paths(mdx)] == [
        "cover.png",
        "fy.js",
        "p.css",
    ]
    assert [path.name for path in plan.sidecar_paths] == [
        "cover.png",
        "fy.js",
        "p.css",
    ]
    assert plan.warnings == ("multiple_mdd_resources",)
    assert validate_source_id(plan.source_id) == plan.source_id


def test_local_dictionary_discovery_generates_path_safe_non_ascii_source_id(
    tmp_path: Path,
):
    mdx = tmp_path / "新牛津" / "新牛津.mdx"
    _touch(mdx)

    source_id = make_local_source_id(mdx, root=tmp_path)

    assert source_id.startswith("local_dict_")
    assert validate_source_id(source_id) == source_id
    assert source_id == make_local_source_id(mdx, root=tmp_path)


def test_dictionary_import_plan_report_is_json_ready(tmp_path: Path):
    _touch(tmp_path / "Collins V2.30" / "Collins.mdx")
    _touch(tmp_path / "Collins V2.30" / "Collins.mdd")
    _touch(tmp_path / "新牛津" / "新牛津.mdx")

    report = build_import_plan_report([tmp_path])
    encoded = json.dumps(report, ensure_ascii=False)

    assert "sources" in report
    assert report["summary"]["source_count"] == 2
    assert report["summary"]["source_without_mdd_count"] == 1
    assert report["validation"]["passed"] is True
    assert report["validation"]["issue_count"] == 0
    assert report["validation"]["warning_counts"] == {"no_mdd_resources": 1}
    assert "Collins.mdx" in encoded
    assert any(
        source["warnings"] == ["no_mdd_resources"]
        for source in report["sources"]
    )


def test_dictionary_import_plan_report_flags_missing_roots(tmp_path: Path):
    missing_root = tmp_path / "missing"
    report = build_import_plan_report([missing_root])

    assert report["root_statuses"] == [
        {
            "root": str(missing_root.resolve()),
            "exists": False,
            "is_dir": False,
            "source_count": 0,
        }
    ]
    assert report["summary"]["source_count"] == 0
    assert report["validation"]["passed"] is False
    assert report["validation"]["issues"] == [
        {"type": "root_missing", "root": str(missing_root.resolve())},
        {"type": "no_dictionary_sources_discovered"},
    ]


def test_dictionary_import_plan_report_flags_non_directory_root(tmp_path: Path):
    file_root = tmp_path / "not-a-dir"
    _touch(file_root)

    report = build_import_plan_report([file_root])

    assert report["root_statuses"][0]["exists"] is True
    assert report["root_statuses"][0]["is_dir"] is False
    assert report["validation"]["issues"] == [
        {"type": "root_not_directory", "root": str(file_root.resolve())},
        {"type": "no_dictionary_sources_discovered"},
    ]


def test_compile_mdx_script_can_resolve_source_from_import_plan(tmp_path: Path):
    from scripts.compile_mdx_html_artifact import _resolve_compile_config

    mdx = tmp_path / "Collins" / "Collins.mdx"
    mdd = tmp_path / "Collins" / "Collins.mdd"
    css = tmp_path / "Collins" / "style.css"
    _touch(mdx)
    _touch(mdd)
    _touch(css)
    report = build_import_plan_report([tmp_path])
    plan_path = tmp_path / "plan.json"
    plan_path.write_text(json.dumps(report), encoding="utf-8")
    source_id = report["sources"][0]["source_id"]

    config = _resolve_compile_config(
        SimpleNamespace(
            plan_json=plan_path,
            plan_source_id=source_id,
            source_id=None,
            display_name=None,
            mdx=None,
            mdd=None,
            sidecar=None,
        )
    )

    assert config["mdx_path"] == mdx.resolve()
    assert config["mdd_paths"] == [mdd.resolve()]
    assert config["sidecar_paths"] == [css.resolve()]
    assert config["source_id"] == source_id
    assert config["display_name"] == "Collins"


def test_compile_import_plan_resource_policies():
    from lumoralingo_dictionary.compilers.import_plan import choose_resource_paths

    source = {
        "mdd_paths": ["a.mdd", "a.1.mdd"],
        "sidecar_paths": ["style.css"],
        "mdd_size_bytes": 100,
        "sidecar_size_bytes": 10,
    }

    assert choose_resource_paths(
        source, resource_policy="skip", max_mdd_bytes=50
    ) == {
        "policy": "skip",
        "mdd_paths": [],
        "sidecar_paths": [],
        "planned_mdd_size_bytes": 100,
        "planned_sidecar_size_bytes": 10,
        "skipped_reasons": ["resource_policy_skip"],
    }
    assert choose_resource_paths(
        source, resource_policy="sidecar", max_mdd_bytes=50
    )["sidecar_paths"] == ["style.css"]
    under_limit = choose_resource_paths(
        source, resource_policy="mdd-under-limit", max_mdd_bytes=100
    )
    over_limit = choose_resource_paths(
        source, resource_policy="mdd-under-limit", max_mdd_bytes=99
    )
    assert under_limit["mdd_paths"] == ["a.mdd", "a.1.mdd"]
    assert over_limit["mdd_paths"] == []
    assert over_limit["skipped_reasons"] == ["mdd_size_exceeds_limit:100>99"]
    assert choose_resource_paths(
        source, resource_policy="all", max_mdd_bytes=0
    )["mdd_paths"] == ["a.mdd", "a.1.mdd"]


def test_compile_import_plan_selects_sources_and_writes_registry(tmp_path: Path):
    from lumoralingo_dictionary.compilers.import_plan import (
        select_plan_sources,
        write_registry,
    )

    plan = {
        "sources": [
            {"source_id": "local_a", "display_name": "A"},
            {"source_id": "local_b", "display_name": "B"},
        ]
    }

    selected = select_plan_sources(plan, source_ids=["local_b"], max_sources=None)
    registry_path = write_registry(
        tmp_path,
        [
            {"source_id": "local_b", "manifest_path": "ignored"},
            {"source_id": "local_c", "manifest_path": "ignored"},
        ],
    )
    registry = json.loads(registry_path.read_text(encoding="utf-8"))

    assert [source["source_id"] for source in selected] == ["local_b"]
    assert registry["sources"] == [
        {"source_id": "local_b", "manifest_path": "local_b/manifest.json"},
        {"source_id": "local_c", "manifest_path": "local_c/manifest.json"},
    ]


def test_compile_import_plan_can_merge_registry(tmp_path: Path):
    from lumoralingo_dictionary.compilers.import_plan import write_registry

    (tmp_path / "registry.json").write_text(
        json.dumps(
            {
                "sources": [
                    {
                        "source_id": "free_ecdict",
                        "manifest_path": "free_ecdict/manifest.json",
                    },
                    {
                        "source_id": "local_old",
                        "manifest_path": "local_old/manifest.json",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )

    write_registry(
        tmp_path,
        [{"source_id": "local_new", "manifest_path": "ignored"}],
        merge_existing=True,
    )
    registry = json.loads((tmp_path / "registry.json").read_text(encoding="utf-8"))

    assert registry["sources"] == [
        {"source_id": "free_ecdict", "manifest_path": "free_ecdict/manifest.json"},
        {"source_id": "local_new", "manifest_path": "local_new/manifest.json"},
        {"source_id": "local_old", "manifest_path": "local_old/manifest.json"},
    ]


def test_compile_import_plan_merge_preserves_string_registry_entries(tmp_path: Path):
    from lumoralingo_dictionary.compilers.import_plan import write_registry

    (tmp_path / "registry.json").write_text(
        json.dumps({"sources": ["free_ecdict/manifest.json"]}),
        encoding="utf-8",
    )

    write_registry(
        tmp_path,
        [{"source_id": "local_new", "manifest_path": "ignored"}],
        merge_existing=True,
    )
    registry = json.loads((tmp_path / "registry.json").read_text(encoding="utf-8"))

    assert registry["sources"] == [
        {"source_id": "free_ecdict", "manifest_path": "free_ecdict/manifest.json"},
        {"source_id": "local_new", "manifest_path": "local_new/manifest.json"},
    ]


def test_compile_import_plan_runs_with_fake_compiler(tmp_path: Path, monkeypatch):
    from lumoralingo_dictionary.compilers import import_plan as importer

    plan = {
        "sources": [
            {
                "source_id": "local_fixture",
                "display_name": "Fixture",
                "mdx_path": str(tmp_path / "fixture.mdx"),
                "mdd_paths": [str(tmp_path / "fixture.mdd")],
                "sidecar_paths": [str(tmp_path / "style.css")],
                "mdd_size_bytes": 1,
                "sidecar_size_bytes": 1,
            }
        ]
    }
    plan_path = tmp_path / "plan.json"
    plan_path.write_text(json.dumps(plan), encoding="utf-8")

    class _Compiler:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        def compile(self, **_kwargs):
            source_id = self.kwargs["source_id"]
            source_dir = self.kwargs["output_root"] / source_id
            source_dir.mkdir(parents=True)
            (source_dir / "manifest.json").write_text("{}", encoding="utf-8")
            return SimpleNamespace(
                source_id=source_id,
                output_dir=source_dir,
                db_path=source_dir / "dictionary.db",
                manifest_path=source_dir / "manifest.json",
                entry_count=2,
                resource_count=1,
                import_error_count=0,
                elapsed_seconds=0.1,
                entries_per_second=20.0,
            )

    monkeypatch.setattr(importer, "MDXHtmlArtifactCompiler", _Compiler)

    report = importer.run_import_plan(
        SimpleNamespace(
            plan_json=plan_path,
            output_root=tmp_path / "artifacts",
            source_id=["local_fixture"],
            word=["run"],
            limit=None,
            max_sources=None,
            progress_every=None,
            resource_policy="mdd-under-limit",
            max_mdd_bytes=10,
            write_registry=True,
        )
    )

    assert report["summary"]["compiled_source_count"] == 1
    assert report["summary"]["entry_count"] == 2
    assert report["summary"]["resource_count"] == 1
    assert (tmp_path / "artifacts" / "registry.json").exists()
    assert report["compiled_sources"][0]["resource_selection"]["mdd_paths"] == [
        str(tmp_path / "fixture.mdd")
    ]


def test_compile_import_plan_empty_plan_is_not_successful(tmp_path: Path):
    from lumoralingo_dictionary.compilers import import_plan as importer

    plan_path = tmp_path / "plan.json"
    plan_path.write_text(json.dumps({"sources": []}), encoding="utf-8")

    report = importer.run_import_plan(
        SimpleNamespace(
            plan_json=plan_path,
            output_root=tmp_path / "artifacts",
            source_id=None,
            word=None,
            limit=None,
            max_sources=None,
            progress_every=None,
            resource_policy="skip",
            max_mdd_bytes=10,
            write_registry=False,
        )
    )

    assert report["summary"]["selected_source_count"] == 0
    assert report["summary"]["has_selected_sources"] is False
