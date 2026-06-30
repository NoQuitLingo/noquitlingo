from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]


def test_prepare_mobile_real_content_e2e_script_contract():
    script = (REPO_ROOT / "scripts" / "prepare_mobile_real_content_e2e.ps1").read_text(
        encoding="utf-8"
    )

    assert "$env:CONTENT_ROOT = $resolvedContentRoot" in script
    assert "scripts/seed_mobile_e2e_content.py" in script
    assert "--content-root" in script
    assert "scripts/rebuild_content_index.py" in script
    assert "--scope all" in script
    assert "Start or restart the backend with the same CONTENT_ROOT" in script


def test_maestro_readme_documents_prepare_script_content_root_contract():
    readme = (REPO_ROOT / "apps" / "mobile" / "maestro" / "README.md").read_text(
        encoding="utf-8"
    )

    assert "./scripts/prepare_mobile_real_content_e2e.ps1" in readme
    assert "rebuilds the shared content index" in readme
    assert "same `CONTENT_ROOT`" in readme
    assert "EPUB file" in readme
