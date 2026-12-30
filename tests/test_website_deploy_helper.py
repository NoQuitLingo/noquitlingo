import json
from pathlib import Path
import subprocess
import sys
import tarfile

import pytest

from scripts import deploy_app
from scripts import deploy_website as website

SHA = "a" * 40


@pytest.fixture
def config(tmp_path):
    app = {
        "host": "operator@preview.example",
        "remote_dir": "/srv/app",
        "use_sudo": True,
        "environment": "staging",
    }
    landing = {**app, "website_domain": "landing.example"}
    path = tmp_path / "deployment.json"
    path.write_text(
        json.dumps(
            {
                "default_target": "preview",
                "targets": {
                    "preview": landing,
                    "direct": {
                        **landing,
                        "use_sudo": False,
                        "website_domain": "direct.example",
                    },
                    "dedicated": {**landing, "website_host": "site@preview.example"},
                    "app-only": app,
                },
                "aliases": {"east": "preview"},
            }
        ),
        encoding="utf-8",
    )
    return path


@pytest.fixture
def transport(monkeypatch):
    calls = []

    def record(argv, **kwargs):
        assert argv[0] == "ssh", "Rollback must run SSH directly, without local Bash"
        calls.append(argv)
        return subprocess.CompletedProcess(argv, 0)

    monkeypatch.setattr(website.subprocess, "run", record)
    return calls


def test_standalone_entrypoint_imports_shared_deployer(tmp_path):
    result = subprocess.run(
        [sys.executable, "-I", str(Path(website.__file__).resolve()), "--help"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=True,
    )
    assert "--target" in result.stdout


def test_website_checkout_defaults_to_product_sibling(tmp_path, monkeypatch):
    monkeypatch.delenv("WEBSITE_REPO", raising=False)
    monkeypatch.setattr(website, "APP_ROOT", tmp_path / "noquitlingo")
    site = tmp_path / "noquitlingo-website"
    (site / "src").mkdir(parents=True)
    (site / "src/languages.json").write_text("[]", encoding="utf-8")
    (site / "build.py").touch()

    assert website._website_checkout() == site.resolve()


def test_no_args_previews_even_with_a_default_target(config, transport, monkeypatch):
    monkeypatch.setattr(website, "preview", lambda: 7)
    assert website.main([], default_config=config) == 7
    assert not transport


@pytest.mark.parametrize(
    ("name", "expected_host", "expected_domain", "via_sudo"),
    [
        ("east", "operator@preview.example", "landing.example", True),
        ("direct", "operator@preview.example", "direct.example", False),
        ("dedicated", "site@preview.example", "landing.example", False),
    ],
)
def test_rollback_selects_login_and_website_domain(
    config, transport, name, expected_host, expected_domain, via_sudo
):
    args = [
        "--config",
        str(config),
        "--target",
        name,
        "--rollback",
        SHA,
        "--origin-port",
        "8443",
    ]
    assert website.main(args, default_config=Path("unused.json")) == 0
    assert len(transport) == (2 if via_sudo else 1)
    assert all(argv[-2] == expected_host for argv in transport)
    assert all(argv[-1].startswith("sudo ") == via_sudo for argv in transport)
    assert (
        f"set -- {website.REMOTE_ROOT} {SHA} 8443 {expected_domain}\n"
        in transport[-1][-1]
    )


def test_remote_website_requires_configured_domain(config, transport, capsys):
    assert website.main(["--target", "app-only"], default_config=config) == 1
    assert (
        "Set website_domain for the selected website target" in capsys.readouterr().err
    )
    assert not transport


@pytest.mark.parametrize(
    ("target", "domain"),
    [("east", "landing.example"), ("direct", "direct.example")],
)
def test_render_gateway_uses_configured_domain_locally(
    config, tmp_path, monkeypatch, target, domain
):
    site = tmp_path / "website"
    (site / "src").mkdir(parents=True)
    (site / "src/languages.json").touch()
    (site / "build.py").touch()
    monkeypatch.setenv("WEBSITE_REPO", str(site))
    monkeypatch.chdir(tmp_path)

    def render(argv, *, cwd, check, **kwargs):
        assert argv == [
            sys.executable,
            "build.py",
            "--domain",
            domain,
            "--render-gateway",
            str((tmp_path / "landing.conf").resolve()),
        ]
        assert cwd == site.resolve() and check
        Path(argv[-1]).write_text(f"server_name {domain};", encoding="utf-8")
        return subprocess.CompletedProcess(argv, 0)

    monkeypatch.setattr(website.subprocess, "run", render)
    args = ["--target", target, "--render-gateway", "landing.conf"]
    assert website.main(args, default_config=config) == 0
    assert (tmp_path / "landing.conf").read_text() == f"server_name {domain};"


def test_failed_activation_does_not_report_verified_origin(config, monkeypatch, capsys):
    def fail(argv, **kwargs):
        raise subprocess.CalledProcessError(1, argv)

    monkeypatch.setattr(website.subprocess, "run", fail)
    assert (
        website.main(["--target", "direct", "--rollback", SHA], default_config=config)
        == 1
    )
    assert "Verified website" not in capsys.readouterr().out


@pytest.mark.parametrize(
    ("target_name", "upload_status"),
    [("direct", 0), ("direct", 17), ("preview", 0), ("preview", 17)],
)
def test_publish_builds_and_uploads_before_activation(
    config, tmp_path, monkeypatch, target_name, upload_status
):
    site = tmp_path / "website checkout"
    (site / ".git").mkdir(parents=True)
    (site / "src").mkdir()
    (site / "src/languages.json").write_text("[]", encoding="utf-8")
    (site / "build.py").touch()
    monkeypatch.setenv("WEBSITE_REPO", str(site))
    monkeypatch.setenv("GIT_INDEX_FILE", "other-checkout-index")
    (site / "dist").mkdir()
    (site / "dist" / "index.html").write_bytes(b"Unrelated local preview")
    files = {
        "index.html": b"<p>Landing</p>\n",
        "terms/index.html": b"<p>Terms of Use</p>\n",
        "privacy/index.html": b"<p>Privacy Policy</p>\n",
    }
    steps = []
    prompts = []
    password = "synthetic-password"
    via_sudo = target_name == "preview"
    domain = "landing.example" if via_sudo else "direct.example"

    def getpass(prompt):
        prompts.append(prompt)
        return password

    monkeypatch.setattr(deploy_app.sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(deploy_app.getpass, "getpass", getpass)

    def run(argv, **kwargs):
        if argv[0] == "git":
            assert kwargs["cwd"] == site.resolve()
            assert "GIT_INDEX_FILE" not in kwargs["env"]
            steps.append(argv[1])
            stdout = "" if argv[1] == "status" else SHA + "\n"
            return subprocess.CompletedProcess(argv, 0, stdout=stdout)
        if argv[:2] == [sys.executable, "build.py"]:
            assert argv[2:5] == ["--domain", domain, "--output-dir"]
            output = Path(argv[5])
            if argv[6:] == ["--check"]:
                steps.append("check")
                assert (output / "index.html").read_bytes() == files["index.html"]
            else:
                assert not argv[6:]
                assert not output.exists()
                steps.append("build")
                for name, body in files.items():
                    path = output / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(body)
        else:
            assert argv[0] == "ssh", "Publish must not invoke local Bash or tar"
            command, payload, stdin = argv[-1], kwargs["input"], kwargs["stdin"]
            assert "StrictHostKeyChecking=yes" in argv
            assert all(password not in part for part in argv)
            if command.startswith("sudo -n --"):
                steps.append("sudo-probe")
                raise subprocess.CalledProcessError(1, argv)
            if command.startswith("sudo -S"):
                assert (
                    via_sudo and payload == f"{password}\n".encode() and stdin is None
                )
            else:
                assert payload is None
            if kwargs["capture_output"]:
                steps.append("authorize")
            elif stdin not in (None, subprocess.DEVNULL):
                assert not command.startswith("sudo ")
                steps.append("upload")
                with tarfile.open(fileobj=stdin, mode="r:gz") as bundle:
                    uploaded = {
                        entry.name.removeprefix("./"): bundle.extractfile(entry).read()
                        for entry in bundle
                        if entry.isfile()
                    }
                    assert uploaded == files
                if upload_status:
                    raise subprocess.CalledProcessError(upload_status, argv)
            elif f"set -- {website.REMOTE_ROOT} {SHA} 443 {domain}\n" in command:
                steps.append("activate and verify")
            elif "cp -R" in command:
                steps.append("install")
                assert f"releases/{SHA}" in command and payload is not None
            else:
                assert "rm -rf -- /tmp/noquitlingo-website." in command
                steps.append("cleanup")
        return subprocess.CompletedProcess(argv, 0)

    monkeypatch.setattr(website.subprocess, "run", run)
    assert (
        website.main(["--target", target_name], default_config=config) == upload_status
    )
    expected = (["sudo-probe", "authorize"] if via_sudo else []) + [
        "status",
        "rev-parse",
        "build",
        "check",
        "upload",
    ]
    if not upload_status:
        if via_sudo:
            expected += ["install", "cleanup"]
        expected.append("activate and verify")
    assert steps == expected
    assert len(prompts) == int(via_sudo)


@pytest.mark.parametrize(
    "args",
    [
        ["publish", "website-staging"],
        ["--rollback", SHA],
        ["--target", "preview", "--rollback", "short"],
        ["--origin-port", "8443"],
        ["--render-gateway", "landing.conf"],
        ["--target", "preview", "--render-gateway", "landing.conf", "--rollback", SHA],
        ["--target", "preview", "--origin-port", "65536"],
    ],
)
def test_rejects_positional_syntax_and_incomplete_rollback(config, transport, args):
    with pytest.raises(SystemExit) as exc:
        website.main(args, default_config=config)
    assert exc.value.code == 2
    assert not transport
