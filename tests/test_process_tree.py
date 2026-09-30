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


def test_successful_signal_still_drains_live_members(monkeypatch):
    calls = []
    members = iter([True, True, False])
    monkeypatch.setattr(
        process_tree.os,
        "killpg",
        lambda pid, sig: calls.append((pid, sig)),
        raising=False,
    )
    monkeypatch.setattr(
        process_tree, "_group_has_live_members", lambda pid: next(members)
    )
    monkeypatch.setattr(process_tree.time, "sleep", lambda delay: calls.append(delay))
    posix_tree().stop()
    assert calls == [(7654321, signal.SIGKILL), 0.01, 0.01]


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
