import json
from pathlib import Path

import pytest

from app.db import local_recovery_install as install
from app.db.local_recovery_archive import RecoveryArchiveError


class SimulatedProcessExit(BaseException):
    pass


@pytest.fixture
def installation(tmp_path):
    root = tmp_path / "user-data"
    root.mkdir()
    original = {}
    for role, parts in install._TARGETS.items():
        path = root.joinpath(*parts)
        path.parent.mkdir(exist_ok=True)
        original[role] = f"original {role}".encode()
        path.write_bytes(original[role])
    (root / "browser-remote-accounts.json").write_bytes(b"retained remote accounts")
    (root / "content").mkdir()
    (root / "content/book.epub").write_bytes(b"retained original content")
    staging = tmp_path / "staging"
    staging.mkdir()
    replacements = {}
    for role in ("business", "profile", "settings"):
        replacements[role] = staging / role
        replacements[role].write_bytes(f"replacement {role}".encode())
    return root, replacements, original


def assert_originals(root, original):
    for role, parts in install._TARGETS.items():
        assert root.joinpath(*parts).read_bytes() == original[role]
    assert (
        root / "browser-remote-accounts.json"
    ).read_bytes() == b"retained remote accounts"
    assert (root / "content/book.epub").read_bytes() == b"retained original content"
    assert not (root / "local/recovery-pending.json").exists()


_STEPS = [
    "prepared",
    *[f"saved:{role}" for role in install._TARGETS],
    "installed:business",
    "installed:profile",
    "installed:settings",
]


@pytest.mark.parametrize("stop_after", _STEPS)
def test_every_partial_install_rolls_back_before_owners_open(installation, stop_after):
    root, replacements, original = installation

    def crash(step):
        if step == stop_after:
            raise SimulatedProcessExit()

    with pytest.raises(SimulatedProcessExit):
        install.install_closed_local_state(root, replacements, on_step=crash)
    assert (root / "local/recovery-pending.json").exists()
    result = install.recover_pending_install(root)
    assert result["state"] == "rolled_back"
    assert_originals(root, original)
    assert install.recover_pending_install(root) == {"state": "none"}


def test_complete_install_keeps_safety_copy_and_never_pairs_new_main_with_old_wal(
    installation,
):
    root, replacements, original = installation
    steps = []

    def observe(step):
        steps.append(step)
        if step.startswith("installed:"):
            for owner in ("business", "profile"):
                for suffix in ("-wal", "-shm", "-journal"):
                    assert not root.joinpath(*install._TARGETS[owner + suffix]).exists()

    result = install.install_closed_local_state(root, replacements, on_step=observe)
    assert result["state"] == "committed"
    assert steps.index("saved:profile-journal") < steps.index("installed:business")
    bank = root / "local/recovery-history" / result["recovery_id"]
    for role, content in original.items():
        assert (bank / "originals" / role).read_bytes() == content
    for role, source in replacements.items():
        assert (
            root.joinpath(*install._TARGETS[role]).read_bytes() == source.read_bytes()
        )
    assert (root / "content/book.epub").read_bytes() == b"retained original content"
    assert (
        root / "browser-remote-accounts.json"
    ).read_bytes() == b"retained remote accounts"
    assert install.recover_pending_install(root) == {"state": "none"}


def test_exit_after_commit_completes_instead_of_rolling_back(installation):
    root, replacements, _ = installation

    def crash(step):
        if step == "committed":
            raise SimulatedProcessExit()

    with pytest.raises(SimulatedProcessExit):
        install.install_closed_local_state(root, replacements, on_step=crash)
    assert install.recover_pending_install(root)["state"] == "committed"
    for role, source in replacements.items():
        assert (
            root.joinpath(*install._TARGETS[role]).read_bytes() == source.read_bytes()
        )


@pytest.mark.parametrize(
    "stop_after", [f"rollback:{role}" for role in install._TARGETS]
)
def test_rollback_itself_is_restartable(installation, stop_after):
    root, replacements, original = installation

    def crash_install(step):
        if step == "installed:settings":
            raise SimulatedProcessExit()

    with pytest.raises(SimulatedProcessExit):
        install.install_closed_local_state(root, replacements, on_step=crash_install)

    def crash_rollback(step):
        if step == stop_after:
            raise SimulatedProcessExit()

    with pytest.raises(SimulatedProcessExit):
        install.recover_pending_install(root, on_step=crash_rollback)
    install.recover_pending_install(root)
    assert_originals(root, original)


def test_unexpected_changed_files_block_without_overwriting_them(installation):
    root, replacements, original = installation

    def crash(step):
        if step == "installed:settings":
            raise SimulatedProcessExit()

    with pytest.raises(SimulatedProcessExit):
        install.install_closed_local_state(root, replacements, on_step=crash)
    business = root.joinpath(*install._TARGETS["business"])
    business.write_bytes(b"another owner wrote this")
    with pytest.raises(RecoveryArchiveError, match="destination_changed"):
        install.recover_pending_install(root)
    assert business.read_bytes() == b"another owner wrote this"
    assert (
        root.joinpath(*install._TARGETS["profile"]).read_bytes()
        == b"replacement profile"
    )
    pointer = json.loads((root / "local/recovery-pending.json").read_text())
    bank = root / "local/recovery-history" / pointer["id"]
    assert (bank / "originals/business").read_bytes() == original["business"]


def test_missing_initial_files_and_equal_replacements_are_supported(installation):
    root, replacements, original = installation
    root.joinpath(*install._TARGETS["business-wal"]).unlink()
    replacements["profile"].write_bytes(original["profile"])

    def crash(step):
        if step == "installed:settings":
            raise SimulatedProcessExit()

    with pytest.raises(SimulatedProcessExit):
        install.install_closed_local_state(root, replacements, on_step=crash)
    install.recover_pending_install(root)
    for role, parts in install._TARGETS.items():
        target = root.joinpath(*parts)
        if role == "business-wal":
            assert not target.exists()
        else:
            assert target.read_bytes() == original[role]


def test_journal_cannot_redirect_files_outside_owner_root(installation):
    root, _, original = installation
    (root / "local/recovery-pending.json").write_text(
        json.dumps({"id": "../../outside", "phase": "prepared"})
    )
    with pytest.raises(RecoveryArchiveError, match="invalid_journal"):
        install.recover_pending_install(root)
    for role, parts in install._TARGETS.items():
        assert root.joinpath(*parts).read_bytes() == original[role]


def test_ordinary_install_failure_uses_same_recovery_path(installation, monkeypatch):
    root, replacements, original = installation
    move = install._move

    def fail_new_profile(source: Path, destination: Path, **kwargs):
        if source.parent.name == "replacement" and source.name == "profile":
            raise OSError("simulated write failure")
        return move(source, destination, **kwargs)

    monkeypatch.setattr(install, "_move", fail_new_profile)
    with pytest.raises(OSError, match="simulated write failure"):
        install.install_closed_local_state(root, replacements)
    assert_originals(root, original)
