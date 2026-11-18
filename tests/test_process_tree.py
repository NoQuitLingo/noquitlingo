"""Terminal Darwin groups are harmless; actual tree-stop denial must stay fatal."""

import os
import signal
import subprocess
import sys
import time
from types import SimpleNamespace

import psutil
import pytest

from app.services.core import process_tree


@pytest.fixture(autouse=True)
def posix_signal(monkeypatch):
    if not hasattr(signal, "SIGKILL"):
        monkeypatch.setattr(signal, "SIGKILL", 9, raising=False)


def posix_tree(pid=7654321):
    # Test the POSIX adapter on any host without constructing a Windows Job.
    tree = process_tree.ProcessTree.__new__(process_tree.ProcessTree)
    tree.pid = pid
    tree._job = None
    return tree


@pytest.mark.parametrize(
    "platform,zombie,live,accepted",
    [
        ("darwin", True, False, True),
        ("darwin", True, True, False),
        ("darwin", False, False, False),
        ("darwin", False, True, False),
        ("linux", True, False, False),
    ],
)
def test_permission_error_is_ignored_only_for_proven_dead_darwin_tree(
    monkeypatch, platform, zombie, live, accepted
):
    denial = PermissionError("injected signal denial")

    def denied(pid, sig):
        assert pid == 7654321 and sig == signal.SIGKILL
        raise denial

    monkeypatch.setattr(process_tree, "sys", SimpleNamespace(platform=platform))
    monkeypatch.setattr(process_tree.os, "killpg", denied, raising=False)
    monkeypatch.setattr(process_tree, "_group_members", lambda pid: {})
    monkeypatch.setattr(process_tree, "_root_is_zombie", lambda pid: zombie)
    monkeypatch.setattr(process_tree, "_group_has_live_members", lambda pid: live)
    if accepted:
        posix_tree().stop()
    else:
        with pytest.raises(PermissionError) as caught:
            posix_tree().stop()
        assert caught.value is denial


@pytest.mark.parametrize(
    "failure", [psutil.NoSuchProcess(7654321), psutil.AccessDenied(7654321)]
)
def test_unknown_root_cannot_prove_terminal_group(monkeypatch, failure):
    def unknown(pid):
        raise failure

    monkeypatch.setattr(psutil, "Process", unknown)
    assert not process_tree._root_is_zombie(7654321)


@pytest.mark.parametrize(
    "failure",
    [PermissionError("group inspection denied"), psutil.AccessDenied(7654321)],
)
def test_unknown_group_membership_cannot_prove_tree_drained(monkeypatch, failure):
    candidate = SimpleNamespace(pid=7654321, info={"status": psutil.STATUS_RUNNING})
    monkeypatch.setattr(psutil, "process_iter", lambda attrs: iter([candidate]))

    def denied(pid):
        raise failure

    monkeypatch.setattr(process_tree.os, "getpgid", denied, raising=False)
    with pytest.raises(type(failure)) as caught:
        process_tree._group_has_live_members(7654321)
    assert caught.value is failure


@pytest.fixture
def darwin_exit_proof(monkeypatch):
    proof = SimpleNamespace(
        observations=[],
        reads=0,
        now=0.0,
        sleeps=[],
        sleep_overrun=0.0,
        group_checks=0,
        live=False,
        group_error=None,
        denial=PermissionError(1, "injected signal denial"),
    )

    def observe(pid):
        assert pid == 7654321
        observation = proof.observations[min(proof.reads, len(proof.observations) - 1)]
        proof.reads += 1
        if isinstance(observation, Exception):
            raise observation
        status, created = (
            observation if isinstance(observation, tuple) else (observation, 1234.5)
        )
        # Each call returns a fresh object whose status never changes. Reusing
        # the first Process rather than observing again cannot pass these tests.
        return SimpleNamespace(create_time=lambda: created, status=lambda: status)

    def sleep(delay):
        proof.sleeps.append(delay)
        proof.now = round(proof.now + delay + proof.sleep_overrun, 10)

    def group(pid):
        assert pid == 7654321
        proof.group_checks += 1
        if proof.group_error is not None:
            raise proof.group_error
        return proof.live

    def denied(pid, sig):
        assert pid == 7654321 and sig == signal.SIGKILL
        raise proof.denial

    monkeypatch.setattr(process_tree, "sys", SimpleNamespace(platform="darwin"))
    monkeypatch.setattr(
        process_tree, "time", SimpleNamespace(monotonic=lambda: proof.now, sleep=sleep)
    )
    monkeypatch.setattr(psutil, "Process", observe)
    monkeypatch.setattr(process_tree, "_group_members", lambda pid: {})
    monkeypatch.setattr(process_tree, "_group_has_live_members", group)
    monkeypatch.setattr(process_tree.os, "killpg", denied, raising=False)
    return proof


def test_idle_root_must_become_same_identity_zombie_before_group_proof(
    darwin_exit_proof,
):
    proof = darwin_exit_proof
    proof.observations = [psutil.STATUS_IDLE, psutil.STATUS_IDLE, psutil.STATUS_ZOMBIE]
    posix_tree().stop()
    assert proof.reads == 3
    assert proof.sleeps == [0.01, 0.01]
    assert proof.group_checks == 1


def test_persistent_idle_root_rejects_denial_at_bounded_deadline(darwin_exit_proof):
    proof = darwin_exit_proof
    proof.observations = [psutil.STATUS_IDLE]
    with pytest.raises(PermissionError) as caught:
        posix_tree().stop()
    assert caught.value is proof.denial
    assert proof.now == 1.0
    assert proof.reads == len(proof.sleeps) == 100
    assert proof.sleeps == [0.01] * 100
    assert proof.group_checks == 0


def test_zombie_after_idle_deadline_cannot_accept_denial(darwin_exit_proof):
    proof = darwin_exit_proof
    proof.observations = [psutil.STATUS_IDLE, psutil.STATUS_ZOMBIE]
    proof.sleep_overrun = 1.0
    with pytest.raises(PermissionError) as caught:
        posix_tree().stop()
    assert caught.value is proof.denial
    assert proof.reads == 1
    assert proof.sleeps == [0.01]
    assert proof.group_checks == 0


@pytest.mark.parametrize(
    "observation",
    [
        psutil.STATUS_RUNNING,
        psutil.STATUS_SLEEPING,
        psutil.STATUS_STOPPED,
        "unknown",
        psutil.NoSuchProcess(7654321),
        psutil.AccessDenied(7654321),
    ],
)
@pytest.mark.parametrize("initial_idle", [False, True])
def test_live_unknown_or_changed_root_cannot_prove_terminal_group(
    darwin_exit_proof, observation, initial_idle
):
    proof = darwin_exit_proof
    proof.observations = ([psutil.STATUS_IDLE] if initial_idle else []) + [observation]
    with pytest.raises(PermissionError) as caught:
        posix_tree().stop()
    assert caught.value is proof.denial
    assert proof.reads == len(proof.observations)
    assert proof.sleeps == [0.01] * (len(proof.observations) - 1)
    assert proof.group_checks == 0


def test_idle_root_creation_identity_change_cannot_accept_zombie(darwin_exit_proof):
    proof = darwin_exit_proof
    proof.observations = [
        (psutil.STATUS_IDLE, 1234.5),
        (psutil.STATUS_ZOMBIE, 1235.5),
    ]
    with pytest.raises(PermissionError) as caught:
        posix_tree().stop()
    assert caught.value is proof.denial
    assert proof.reads == 2
    assert proof.sleeps == [0.01]
    assert proof.group_checks == 0


@pytest.mark.parametrize(
    "group_result",
    [True, PermissionError("group denied"), psutil.AccessDenied(7654321)],
)
def test_idle_to_zombie_still_rejects_live_or_unknown_group(
    darwin_exit_proof, group_result
):
    proof = darwin_exit_proof
    proof.observations = [psutil.STATUS_IDLE, psutil.STATUS_ZOMBIE]
    proof.live = group_result is True
    if isinstance(group_result, Exception):
        proof.group_error = group_result
    expected = proof.group_error or proof.denial
    with pytest.raises(type(expected)) as caught:
        posix_tree().stop()
    assert caught.value is expected
    assert proof.reads == 2
    assert proof.sleeps == [0.01]
    assert proof.group_checks == 1


def test_successful_signal_still_drains_live_members(posix_member_drain):
    state = posix_member_drain
    state.group_visible_after_kill = True
    posix_tree().stop()
    assert state.signals == [(state.root, signal.SIGKILL)]
    assert state.sleeps == [0.01, 0.01]


@pytest.fixture
def posix_member_drain(monkeypatch):
    root, child = 7654321, 7654322
    state = SimpleNamespace(
        root=root,
        child=child,
        signalled=False,
        kill_error=None,
        now=0.0,
        sleeps=[],
        signals=[],
        terminal="zombie",
        observations=[],
        group_visible_after_kill=False,
        omit_after_kill=False,
        late_child=None,
        second_member_before_kill=False,
        live_status=psutil.STATUS_IDLE,
        denied_field=None,
        denied_after_kill=True,
        denial=psutil.AccessDenied(child),
    )

    def observe(pid):
        assert pid in (child, state.late_child)
        denied = (
            state.denied_field is not None
            and state.signalled == state.denied_after_kill
        )
        if denied and state.denied_field == "Process":
            raise state.denial
        created = 1234.5 if pid == child else 1234.6
        status = state.live_status if state.signalled else psutil.STATUS_RUNNING
        if state.now >= (0.02 if pid == child else 0.03):
            if state.terminal == "absent":
                raise psutil.NoSuchProcess(pid)
            if state.terminal == "reused":
                created += 1
                status = psutil.STATUS_RUNNING
            else:
                status = psutil.STATUS_ZOMBIE
        state.observations.append((state.signalled, state.now, created, status))

        def read(field, value):
            if denied and state.denied_field == field:
                raise state.denial
            return value

        # Cached objects never transition. Only fresh observations see exit.
        return SimpleNamespace(
            pid=pid,
            create_time=lambda: read("create_time", created),
            status=lambda: read("status", status),
        )

    def group(pid):
        assert pid in (child, state.late_child)
        if pid == state.late_child and state.now < 0.01:
            return root
        if state.signalled and not state.group_visible_after_kill:
            raise ProcessLookupError(3, "group no longer queryable")
        return root

    def kill_group(pid, sig):
        assert pid == root and sig == signal.SIGKILL
        state.signals.append((pid, sig))
        state.signalled = True
        if state.kill_error is not None:
            raise state.kill_error

    def sleep(delay):
        assert state.signalled
        state.sleeps.append(delay)
        state.now = round(state.now + delay, 10)
        assert state.now <= 0.1, "cleanup failed to observe terminal identity"

    def candidates(attrs):
        pids = [] if state.signalled and state.omit_after_kill else [child]
        if (
            state.late_child is not None
            and (state.signalled or state.second_member_before_kill)
            and state.now < 0.01
        ):
            pids.append(state.late_child)
        # Deliberately stale terminal status: fresh Process observations govern.
        return iter(
            SimpleNamespace(pid=pid, info={"status": psutil.STATUS_ZOMBIE})
            for pid in pids
        )

    def kill_pid(*args):
        pytest.fail("POSIX cleanup may signal only the reserved process group")

    monkeypatch.setattr(psutil, "Process", observe)
    monkeypatch.setattr(psutil, "process_iter", candidates)
    monkeypatch.setattr(process_tree.os, "kill", kill_pid)
    monkeypatch.setattr(process_tree.os, "getpgid", group, raising=False)
    monkeypatch.setattr(process_tree.os, "killpg", kill_group, raising=False)
    monkeypatch.setattr(
        process_tree, "time", SimpleNamespace(monotonic=lambda: state.now, sleep=sleep)
    )
    return state


@pytest.mark.parametrize("kill_gone", [False, True], ids=["kill-ok", "kill-esrch"])
@pytest.mark.parametrize("terminal", ["zombie", "absent"])
@pytest.mark.parametrize("omit_after_kill", [False, True], ids=["listed", "unlisted"])
def test_known_idle_member_survives_group_esrch_until_terminal_identity(
    posix_member_drain, kill_gone, terminal, omit_after_kill
):
    state = posix_member_drain
    state.terminal = terminal
    state.omit_after_kill = omit_after_kill
    if kill_gone:
        state.kill_error = ProcessLookupError(3, "group already gone")
    posix_tree().stop()
    assert state.now == 0.02, "cleanup returned while the owned identity was still idle"
    assert state.sleeps == [0.01, 0.01]
    assert any(not signalled for signalled, *_ in state.observations)
    assert state.signals == [(state.root, signal.SIGKILL)]


@pytest.mark.parametrize("kill_gone", [False, True], ids=["kill-ok", "kill-esrch"])
def test_reused_member_pid_is_not_signalled_or_awaited(posix_member_drain, kill_gone):
    state = posix_member_drain
    state.terminal = "reused"
    if kill_gone:
        state.kill_error = ProcessLookupError(3, "group already gone")
    posix_tree().stop()
    assert state.now == 0.02
    assert state.observations[-1][2:] == (1235.5, psutil.STATUS_RUNNING)
    assert state.signals == [(state.root, signal.SIGKILL)]


def test_recycled_iterator_pid_outside_reserved_group_is_not_owned(
    posix_member_drain, monkeypatch
):
    state = posix_member_drain

    def group(pid):
        # Reuse between the initial group lookup and fresh identity capture.
        return state.root if not state.observations else state.root + 10

    monkeypatch.setattr(process_tree.os, "getpgid", group)
    posix_tree().stop()
    assert state.now == 0
    assert state.signals == [(state.root, signal.SIGKILL)]


@pytest.mark.parametrize("before_kill", [False, True], ids=["late", "pre-kill"])
def test_every_group_member_remains_owned_after_group_and_iterator_disappear(
    posix_member_drain, before_kill
):
    state = posix_member_drain
    state.late_child = state.child + 1
    state.second_member_before_kill = before_kill
    posix_tree().stop()
    assert state.now == 0.03, "late descendant was dropped with group visibility"
    assert state.sleeps == [0.01, 0.01, 0.01]
    assert state.signals == [(state.root, signal.SIGKILL)]


@pytest.mark.parametrize("field", ["Process", "create_time", "status"])
@pytest.mark.parametrize("kill_gone", [False, True], ids=["kill-ok", "kill-esrch"])
def test_retained_member_access_denied_fails_closed(
    posix_member_drain, field, kill_gone
):
    state = posix_member_drain
    state.denied_field = field
    if kill_gone:
        state.kill_error = ProcessLookupError(3, "group already gone")
    with pytest.raises(psutil.AccessDenied) as caught:
        posix_tree().stop()
    assert caught.value is state.denial
    assert state.now == 0
    assert state.signals == [(state.root, signal.SIGKILL)]


@pytest.mark.parametrize("field", ["Process", "create_time"])
def test_unknown_pre_kill_member_identity_fails_closed(posix_member_drain, field):
    state = posix_member_drain
    state.denied_field = field
    state.denied_after_kill = False
    with pytest.raises(psutil.AccessDenied) as caught:
        posix_tree().stop()
    assert caught.value is state.denial
    assert state.signals == []


@pytest.mark.parametrize(
    "status", [psutil.STATUS_SLEEPING, psutil.STATUS_STOPPED, "unknown", None]
)
def test_non_zombie_member_status_cannot_prove_terminal_identity(
    posix_member_drain, status
):
    state = posix_member_drain
    state.live_status = status
    posix_tree().stop()
    assert state.now == 0.02


@pytest.mark.parametrize("denied_field", [None, "create_time", "status"])
def test_darwin_root_zombie_cannot_mask_retained_idle_or_unknown_descendant(
    posix_member_drain, monkeypatch, denied_field
):
    state = posix_member_drain
    state.kill_error = PermissionError(1, "injected signal denial")
    state.denied_field = denied_field
    monkeypatch.setattr(process_tree, "sys", SimpleNamespace(platform="darwin"))
    monkeypatch.setattr(process_tree, "_root_is_zombie", lambda pid: True)
    expected = state.denial if denied_field else state.kill_error
    with pytest.raises(type(expected)) as caught:
        posix_tree().stop()
    assert caught.value is expected
    assert state.now == 0


@pytest.mark.skipif(
    os.name == "nt", reason="Real POSIX process groups; Windows uses Job objects"
)
def test_unreaped_exited_root_can_be_stopped_without_masking_live_tree():
    # Do not poll/wait/reap the root before ProcessTree.stop: Darwin keeps the
    # zombie PID while getpgid returns ESRCH and killpg returns EPERM.
    child = subprocess.Popen(
        [sys.executable, "-c", "import os; print(os.getpid(), flush=True)"],
        stdout=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    try:
        assert int(child.stdout.readline()) == child.pid
        deadline = time.monotonic() + 5
        while psutil.Process(child.pid).status() != psutil.STATUS_ZOMBIE:
            assert time.monotonic() < deadline, "synthetic child did not finish"
            time.sleep(0.005)
        assert process_tree._root_is_zombie(child.pid)
        process_tree.ProcessTree(child.pid).stop()
        assert child.wait(timeout=5) == 0
    finally:
        child.kill()
        child.wait(timeout=5)
        child.stdout.close()
