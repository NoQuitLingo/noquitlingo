"""Run the Alembic gate inside the candidate image, with only its packaged code."""

from __future__ import annotations

from io import StringIO
from pathlib import Path
import sys

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from alembic.script.revision import RangeNotAncestorError, ResolutionError


def validate_path(from_revision: str, to_revision: str) -> None:
    scripts = ScriptDirectory.from_config(Config(str(Path("alembic.ini").resolve())))
    try:
        scripts.get_revision(from_revision)
        scripts.get_revision(to_revision)
        revisions = list(scripts.iterate_revisions(to_revision, from_revision))
    except (ResolutionError, RangeNotAncestorError) as exc:
        raise RuntimeError(
            f"{from_revision} is not an ancestor of {to_revision}"
        ) from exc
    if not revisions:
        raise RuntimeError("Migration gate requires at least one new revision")
    for revision in revisions:
        if not callable(getattr(revision.module, "downgrade", None)):
            raise RuntimeError(f"Migration {revision.revision} has no downgrade()")


def assert_revision(config: Config, expected: str) -> None:
    output = StringIO()
    config.stdout = output
    command.current(config)
    observed = [
        line.split()[0] for line in output.getvalue().splitlines() if line.strip()
    ]
    if observed != [expected]:
        raise RuntimeError(f"Alembic revision mismatch: {observed} != {[expected]}")


def rehearse(from_revision: str, to_revision: str) -> None:
    config = Config("alembic.ini")
    for migrate, revision in (
        (command.upgrade, from_revision),
        (command.upgrade, to_revision),
        (command.downgrade, from_revision),
        (command.upgrade, to_revision),
    ):
        migrate(config, revision)
        assert_revision(config, revision)


if __name__ == "__main__":
    previous, candidate, *options = sys.argv[1:]
    validate_path(previous, candidate)
    if options != ["--check-only"]:
        rehearse(previous, candidate)
