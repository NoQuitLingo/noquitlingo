import json
from pathlib import Path
import subprocess
import sys
import tarfile

import pytest

from scripts import deploy_prod
from scripts import deploy_website as website

SHA = "a" * 40


@pytest.fixture
def config(tmp_path):
    app = {"host": "operator@jp.example", "remote_dir": "/srv/app", "use_sudo": True}
    path = tmp_path / "deployment.json"
    path.write_text(
        json.dumps(
            {
                "default_target": "jp",
                "targets": {
                    "jp": app,
                    "direct": {**app, "use_sudo": False},
                    "dedicated": {**app, "website_host": "site@jp.example"},
                },
                "aliases": {"east": "jp"},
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


def test_no_args_previews_even_with_a_default_target(config, transport, monkeypatch):
    monkeypatch.setattr(website, "preview", lambda: 7)
    assert website.main([], default_config=config) == 7
    assert not transport


@pytest.mark.parametrize(
    ("name", "expected_host", "via_sudo"),
    [
        ("jp", "operator@jp.example", True),
        ("east", "operator@jp.example", True),
        ("dedicated", "site@jp.example", False),
    ],
)
def test_rollback_selects_login_and_sudo(
    config, transport, name, expected_host, via_sudo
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
    assert f"set -- {website.REMOTE_ROOT} {SHA} 8443\n" in transport[-1][-1]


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
    [("direct", 0), ("direct", 17), ("jp", 0), ("jp", 17)],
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
    files = {
        "index.html": b"<p>Landing</p>\n",
        "terms/index.html": b"<p>Terms of Use</p>\n",
        "privacy/index.html": b"<p>Privacy Policy</p>\n",
    }
    steps = []
    prompts = []
    password = "synthetic-password"
    via_sudo = target_name == "jp"

    def getpass(prompt):
        prompts.append(prompt)
        return password

    monkeypatch.setattr(deploy_prod.sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(deploy_prod.getpass, "getpass", getpass)

    def run(argv, **kwargs):
        if argv[0] == "git":
            assert kwargs["cwd"] == site.resolve()
            assert "GIT_INDEX_FILE" not in kwargs["env"]
            steps.append(argv[1])
            stdout = "" if argv[1] == "status" else SHA + "\n"
            return subprocess.CompletedProcess(argv, 0, stdout=stdout)
        if argv == [sys.executable, "build.py"]:
            steps.append("build")
            for name, body in files.items():
                output = site / "dist" / name
                output.parent.mkdir(parents=True, exist_ok=True)
                output.write_bytes(body)
        elif argv == [sys.executable, "build.py", "--check"]:
            steps.append("check")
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
            elif f"set -- {website.REMOTE_ROOT} {SHA} 443\n" in command:
                steps.append("activate and verify")
            elif "cp -R" in command:
                steps.append("install")
                assert f"releases/{SHA}" in command and payload is not None
            else:
                assert "rm -rf -- /tmp/lumoralingo-website." in command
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
        ["--target", "jp", "--rollback", "short"],
        ["--origin-port", "8443"],
        ["--target", "jp", "--origin-port", "65536"],
    ],
)
def test_rejects_positional_syntax_and_incomplete_rollback(config, transport, args):
    with pytest.raises(SystemExit) as exc:
        website.main(args, default_config=config)
    assert exc.value.code == 2
    assert not transport
