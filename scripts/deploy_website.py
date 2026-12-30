# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""Preview, publish, or prepare the Gateway for the public website."""

import argparse
import os
import re
import shlex
import subprocess
import sys
import tarfile
import tempfile
import webbrowser
from dataclasses import replace
from pathlib import Path
from typing import BinaryIO
from uuid import uuid4

APP_ROOT = Path(__file__).resolve().parents[1]
# Direct file invocation needs the app root to import the shared deploy helper.
if __name__ == "__main__" and not __package__:
    sys.path.insert(0, str(APP_ROOT))

from scripts.deploy_app import (  # noqa: E402
    DeployError,
    DeploymentTarget,
    SSH_OPTIONS,
    _authorize_sudo,
    _sudo_command,
    load_deployment_target,
)

REMOTE_ROOT = "/opt/noquitlingo/shared/landing"
ACTIVATE_SCRIPT = APP_ROOT / "deploy/landing/activate.sh"
COMMIT_SHA = re.compile(r"[0-9a-f]{40}")
CREATE_NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0


def _website_checkout() -> Path:
    site = Path(
        os.environ.get("WEBSITE_REPO") or APP_ROOT.parent / "noquitlingo-website"
    ).resolve()
    if not (site / "build.py").is_file() or not (site / "src/languages.json").is_file():
        raise DeployError("Website checkout not found. Set WEBSITE_REPO to its path.")
    return site


def preview() -> int:
    site = _website_checkout()
    subprocess.run(
        [sys.executable, "build.py"],
        cwd=site,
        check=True,
        creationflags=CREATE_NO_WINDOW,
    )
    page = site / "dist/index.html"
    if not webbrowser.open(page.as_uri()):
        raise DeployError(f"No browser opened. Open {page} to preview the built site.")
    return 0


def _render_gateway(domain: str, destination: Path) -> None:
    subprocess.run(
        [
            sys.executable,
            "build.py",
            "--domain",
            domain,
            "--render-gateway",
            str(destination.resolve()),
        ],
        cwd=_website_checkout(),
        check=True,
        capture_output=True,
        creationflags=CREATE_NO_WINDOW,
    )
    print("Wrote Gateway configuration for the selected website.")


def _ssh(
    target: DeploymentTarget,
    script: str,
    *,
    archive: BinaryIO | None = None,
    privileged: bool = False,
    capture_output: bool = False,
    timeout: int | None = None,
) -> None:
    command = f"set -eu\n{script}"
    password_input = None
    if privileged and target.use_sudo:
        if archive is not None:
            raise DeployError("The website archive must be uploaded without sudo.")
        command, password_input = _sudo_command(
            shlex.join(["sh", "-c", command]), target.sudo_password
        )
    stdin = archive if archive is not None else subprocess.DEVNULL
    subprocess.run(
        [
            "ssh",
            *SSH_OPTIONS,
            "-o",
            "StrictHostKeyChecking=yes",
            "-T",
            target.host,
            command,
        ],
        stdin=stdin if password_input is None else None,
        input=password_input,
        capture_output=capture_output,
        stdout=None if capture_output else subprocess.DEVNULL,
        stderr=None if capture_output else subprocess.DEVNULL,
        timeout=timeout,
        check=True,
        creationflags=CREATE_NO_WINDOW,
    )


def _authorize_website_target(target: DeploymentTarget) -> DeploymentTarget:
    if target.website_host is not None:
        return replace(target, host=target.website_host, use_sudo=False)
    return _authorize_sudo(
        target,
        lambda candidate: _ssh(
            candidate, "true", privileged=True, capture_output=True, timeout=30
        ),
    )


def _site_member(member: tarfile.TarInfo) -> tarfile.TarInfo:
    if not (member.isfile() or member.isdir()):
        raise DeployError(f"Website build contains a non-regular path: {member.name}")
    member.mode = 0o755 if member.isdir() else 0o644
    return member


def _stage_release(target: DeploymentTarget, *, domain: str) -> str:
    site = _website_checkout()
    if site == APP_ROOT or not (site / ".git").exists():
        raise DeployError("Expected the root of the standalone website Git checkout.")

    # Git hooks can export variables pointing Git at the app checkout instead.
    env = os.environ.copy()
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"):
        env.pop(name, None)

    def git(*args: str) -> str:
        return subprocess.run(
            ["git", *args],
            cwd=site,
            env=env,
            capture_output=True,
            creationflags=CREATE_NO_WINDOW,
            encoding="utf-8",
            errors="replace",
            check=True,
        ).stdout.strip()

    if git("status", "--porcelain", "--untracked-files=all"):
        raise DeployError("Commit your website changes before publishing.")
    revision = git("rev-parse", "--verify", "HEAD^{commit}")
    if COMMIT_SHA.fullmatch(revision) is None:
        raise DeployError("Unable to resolve an exact website commit.")

    # Isolate this target's artifact from local previews and other publishes.
    with (
        tempfile.TemporaryDirectory(prefix="noquitlingo-website-build-") as directory,
        tempfile.TemporaryFile() as archive,
    ):
        output = Path(directory) / "dist"
        build = [
            sys.executable,
            "build.py",
            "--domain",
            domain,
            "--output-dir",
            str(output),
        ]
        for command in (build, [*build, "--check"]):
            subprocess.run(
                command,
                cwd=site,
                env=env,
                check=True,
                capture_output=True,
                creationflags=CREATE_NO_WINDOW,
            )

        # Finish the archive before SSH and pass it as binary stdin on every OS.
        with tarfile.open(fileobj=archive, mode="w:gz") as bundle:
            bundle.add(output, arcname=".", filter=_site_member)
        archive.seek(0)
        _stage_on_host(target, revision, archive)
    return revision


def _stage_on_host(target: DeploymentTarget, revision: str, archive: BinaryIO) -> None:
    landing = shlex.quote(REMOTE_ROOT)
    source = None
    extract = "tar --no-same-owner --no-same-permissions --no-overwrite-dir -xzf - -C"
    copy_files = f'{extract} "$staging"'
    if target.use_sudo:
        # Extract as the SSH login. A different session uses sudo to install the
        # static files, so the password is never mixed with binary stdin.
        source = f"/tmp/noquitlingo-website.{uuid4().hex}"
        _ssh(
            target,
            f"""
umask 077
mkdir -- {source}
trap 'rm -rf -- {source}' EXIT
umask 022
{extract} {source}
trap - EXIT
""",
            archive=archive,
        )
        copy_files = f'cp -R --no-dereference -- {source}/. "$staging/"'
    try:
        _ssh(
            target,
            f"""
umask 022
if ! test -d {landing} || test -L {landing}; then
  echo 'Set up the landing directory on the selected host. See deploy/landing/README.md.' >&2
  exit 1
fi
cd -- {landing}
test ! -L releases
mkdir -p -- releases
staging=$(mktemp -d releases/.upload.XXXXXXXX)
trap 'rm -rf -- "$staging"' EXIT
{copy_files}
test -s "$staging/index.html"
chmod 755 "$staging"
test ! -L releases/{revision}
if test -d releases/{revision}; then
  diff -qr --no-dereference "$staging" releases/{revision}
else
  mv -T -- "$staging" releases/{revision}
fi
""",
            archive=archive if source is None else None,
            privileged=True,
        )
    finally:
        if source is not None:
            try:
                _ssh(target, f"rm -rf -- {source}", timeout=30)
            except (OSError, subprocess.SubprocessError):
                print("Could not clean the temporary website upload.", file=sys.stderr)


def _activate_release(
    target: DeploymentTarget, revision: str, *, domain: str, origin_port: int
) -> None:
    args = [REMOTE_ROOT, revision, str(origin_port), domain]
    # Keep the program in the command, leaving stdin free for sudo authentication.
    script = ACTIVATE_SCRIPT.read_text(encoding="utf-8")
    _ssh(target, f"set -- {shlex.join(args)}\n{script}", privileged=True)


def main(argv: list[str] | None = None, *, default_config: Path | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument(
        "--target", metavar="NAME", help="select an explicit deployment target or alias"
    )
    parser.add_argument(
        "--confirm-production",
        action="store_true",
        help="Confirm approval for this explicit production or unclassified target",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--rollback",
        metavar="SHA",
        help="restore a retained website commit on --target instead of publishing",
    )
    mode.add_argument(
        "--render-gateway",
        metavar="FILE",
        type=Path,
        help="write the selected target's website virtual hosts to a local file",
    )
    parser.add_argument(
        "--config",
        type=Path,
        metavar="FILE",
        help="operator deployment target JSON (override the launcher's local config)",
    )
    parser.add_argument(
        "--origin-port",
        type=int,
        metavar="PORT",
        help="host loopback HTTPS port for verification (default: 443)",
    )
    args = parser.parse_args(argv)

    if args.target is None and (
        args.rollback is not None
        or args.render_gateway is not None
        or args.config is not None
        or args.confirm_production
        or args.origin_port is not None
    ):
        parser.error("these options require an explicit --target")
    if args.render_gateway is not None and args.origin_port is not None:
        parser.error("--origin-port is for publishing and rollback")
    if args.rollback is not None and COMMIT_SHA.fullmatch(args.rollback) is None:
        parser.error(
            "--rollback requires a full 40-character lowercase website commit SHA"
        )
    if args.origin_port is not None and not 1 <= args.origin_port <= 65535:
        parser.error("--origin-port must be an integer from 1 to 65535")

    try:
        if args.target is None:
            return preview()
        config = args.config or default_config
        if config is None:
            parser.error("provide --config FILE when selecting a target")
        target = load_deployment_target(
            config, args.target, confirm_production=args.confirm_production
        )
        domain = target.website_domain
        if domain is None:
            raise DeployError("Set website_domain for the selected website target.")
        if args.render_gateway is not None:
            _render_gateway(domain, args.render_gateway)
            return 0
        target = _authorize_website_target(target)
        print(f"Website environment: {target.environment_label}", flush=True)
        revision = args.rollback or _stage_release(target, domain=domain)
        _activate_release(
            target, revision, domain=domain, origin_port=args.origin_port or 443
        )
    except subprocess.CalledProcessError as exc:
        print(f"Website command failed (exit {exc.returncode}).", file=sys.stderr)
        return exc.returncode
    except subprocess.TimeoutExpired:
        print(
            "Website command timed out. Verify the target state before retrying.",
            file=sys.stderr,
        )
        return 1
    except (OSError, tarfile.TarError) as exc:
        print(f"Website operation failed ({type(exc).__name__}).", file=sys.stderr)
        return 1
    except DeployError as exc:
        print(exc, file=sys.stderr)
        return 1

    print(f"Verified website {revision} at the selected HTTPS origin.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
