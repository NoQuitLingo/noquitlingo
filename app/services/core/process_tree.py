"""Blocking lifetime of one fresh worker's native descendants, not a sandbox.

The child establishes a POSIX session before acknowledging readiness. On Windows
its parent assigns a non-inherited kill-on-close Job while the child waits at the
start gate. User work must not run until the parent owns the tree. This captures
later children too, unlike a one-time psutil descendant snapshot.
"""

from __future__ import annotations

import os
import signal
import sys
import time


def enter_worker_session() -> None:
    if os.name != "nt":
        os.setsid()


class ProcessTree:
    def __init__(self, pid: int):
        self.pid = pid
        self._job = _WindowsJob(pid) if os.name == "nt" else None

    def stop(self) -> None:
        if self._job is not None:
            self._job.stop()
            return
        # Supplement group ownership with identities observed immediately before
        # signalling: loss of group lookup is not proof that a member is terminal.
        members = _group_members(self.pid)
        try:
            os.killpg(self.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass  # Group absence does not prove the observed identities exited.
        except PermissionError:
            # Darwin can return EPERM while the unreaped root transitions from
            # SIDL/idle to zombie. Allow only that bounded transition; suppress
            # only a proven zombie/empty group, never a live or unknown tree.
            if sys.platform != "darwin" or not _root_is_zombie(self.pid):
                raise
            if _group_has_live_members(self.pid) or _members_are_live(members):
                raise
            return
        # Keep the multiprocessing root unreaped until its group is drained, so
        # its PID/group identity cannot be reused during cleanup. Zombies hold no
        # files; their eventual OS reaping is not a workspace lease.
        while True:
            # The pre-kill snapshot is not the owner: retain late group members
            # too, even after getpgid can no longer find them.
            members.update(_group_has_live_members(self.pid))
            if not _members_are_live(members):
                return
            time.sleep(0.01)


def _root_is_zombie(pid: int) -> bool:
    """Prove terminal identity, allowing only Darwin's brief idle exit phase.

    The tree owner keeps the root unreaped throughout this rare EPERM proof.
    Fresh observations must retain its creation time; idle alone is not death.
    """
    import psutil

    try:
        process = psutil.Process(pid)
        created = process.create_time()
        deadline = time.monotonic() + 1.0
        while True:
            status = process.status()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return False
            if status == psutil.STATUS_ZOMBIE:
                return True
            if status != psutil.STATUS_IDLE:
                return False
            time.sleep(min(0.01, remaining))
            if time.monotonic() >= deadline:
                return False
            process = psutil.Process(pid)
            if process.create_time() != created:
                return False
    except (psutil.NoSuchProcess, psutil.AccessDenied):
        return False  # Absence/unknown identity is not proof of this terminal case.


def _group_members(pid: int) -> dict[int, float]:
    import psutil

    members = {}
    for candidate in psutil.process_iter(["pid"]):
        try:
            if os.getpgid(candidate.pid) != pid:
                continue
            # process_iter may cache Process objects and their creation times.
            process = psutil.Process(candidate.pid)
            created = process.create_time()
            # Bind membership to this fresh identity, not a recycled iterator PID.
            if os.getpgid(candidate.pid) == pid:
                members[candidate.pid] = created
        except (ProcessLookupError, psutil.NoSuchProcess):
            continue
        # Permission denial is not evidence that a member has exited. Propagate
        # it rather than declaring an unknown group drained.
    return members


def _members_are_live(members: dict[int, float]) -> bool:
    """Discard only absent/reused identities or positively observed zombies."""
    import psutil

    for pid, created in list(members.items()):
        try:
            process = psutil.Process(pid)
            if (
                process.create_time() == created
                and process.status() != psutil.STATUS_ZOMBIE
            ):
                continue
        except psutil.NoSuchProcess:
            pass
        del members[pid]
    return bool(members)


def _group_has_live_members(pid: int) -> dict[int, float]:
    """Return live identities, truthy while the group still has live members."""
    members = _group_members(pid)
    _members_are_live(members)
    return members


class _WindowsJob:
    def __init__(self, pid: int):
        import ctypes
        from ctypes import wintypes

        class BasicLimits(ctypes.Structure):
            _fields_ = [
                ("process_time", ctypes.c_longlong),
                ("job_time", ctypes.c_longlong),
                ("flags", wintypes.DWORD),
                ("working_min", ctypes.c_size_t),
                ("working_max", ctypes.c_size_t),
                ("active_limit", wintypes.DWORD),
                ("affinity", ctypes.c_size_t),
                ("priority", wintypes.DWORD),
                ("scheduling", wintypes.DWORD),
            ]

        class IoCounters(ctypes.Structure):
            _fields_ = [
                (name, ctypes.c_ulonglong)
                for name in (
                    "read_ops",
                    "write_ops",
                    "other_ops",
                    "read_bytes",
                    "write_bytes",
                    "other_bytes",
                )
            ]

        class ExtendedLimits(ctypes.Structure):
            _fields_ = [
                ("basic", BasicLimits),
                ("io", IoCounters),
                ("process_memory", ctypes.c_size_t),
                ("job_memory", ctypes.c_size_t),
                ("peak_process_memory", ctypes.c_size_t),
                ("peak_job_memory", ctypes.c_size_t),
            ]

        class Accounting(ctypes.Structure):
            _fields_ = [
                ("user_time", ctypes.c_longlong),
                ("kernel_time", ctypes.c_longlong),
                ("period_user_time", ctypes.c_longlong),
                ("period_kernel_time", ctypes.c_longlong),
                ("page_faults", wintypes.DWORD),
                ("total_processes", wintypes.DWORD),
                ("active_processes", wintypes.DWORD),
                ("terminated_processes", wintypes.DWORD),
            ]

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        for name, args, result in (
            ("CreateJobObjectW", [ctypes.c_void_p, wintypes.LPCWSTR], wintypes.HANDLE),
            (
                "SetInformationJobObject",
                [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD],
                wintypes.BOOL,
            ),
            (
                "QueryInformationJobObject",
                [
                    wintypes.HANDLE,
                    ctypes.c_int,
                    ctypes.c_void_p,
                    wintypes.DWORD,
                    ctypes.c_void_p,
                ],
                wintypes.BOOL,
            ),
            (
                "OpenProcess",
                [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD],
                wintypes.HANDLE,
            ),
            (
                "AssignProcessToJobObject",
                [wintypes.HANDLE, wintypes.HANDLE],
                wintypes.BOOL,
            ),
            ("TerminateJobObject", [wintypes.HANDLE, wintypes.UINT], wintypes.BOOL),
            ("CloseHandle", [wintypes.HANDLE], wintypes.BOOL),
            ("WaitForSingleObject", [wintypes.HANDLE, wintypes.DWORD], wintypes.DWORD),
        ):
            function = getattr(kernel, name)
            function.argtypes, function.restype = args, result
        self._kernel, self._accounting = kernel, Accounting
        self._handle = kernel.CreateJobObjectW(None, None)
        if not self._handle:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            limits = ExtendedLimits()
            limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if not kernel.SetInformationJobObject(
                self._handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)
            ):
                raise ctypes.WinError(ctypes.get_last_error())
            process = kernel.OpenProcess(0x0101, False, pid)  # SET_QUOTA | TERMINATE
            if not process:
                raise ctypes.WinError(ctypes.get_last_error())
            try:
                if not kernel.AssignProcessToJobObject(self._handle, process):
                    raise ctypes.WinError(ctypes.get_last_error())
            finally:
                kernel.CloseHandle(process)
        except BaseException:
            kernel.CloseHandle(self._handle)
            self._handle = None
            raise

    def _process_handles(self):
        """Supplement Job-wide kill with waits for already executing native work.

        Job accounting can reach zero while Windows still finishes a terminating
        process. Retaining synchronization handles closes that teardown race;
        the Job, not this snapshot, still owns later descendants and their kill.
        """
        import ctypes
        import struct

        capacity = 16
        while True:
            data = ctypes.create_string_buffer(
                8 + capacity * ctypes.sizeof(ctypes.c_size_t)
            )
            if self._kernel.QueryInformationJobObject(
                self._handle, 3, data, len(data), None
            ):
                break
            error = ctypes.get_last_error()
            if error != 234:  # ERROR_MORE_DATA
                raise ctypes.WinError(error)
            capacity = max(capacity * 2, struct.unpack_from("<I", data)[0])
        count = struct.unpack_from("<I", data, 4)[0]
        ids = (ctypes.c_size_t * count).from_buffer(data, 8)
        handles = []
        try:
            for pid in ids:
                handle = self._kernel.OpenProcess(0x100000, False, pid)  # SYNCHRONIZE
                if not handle:
                    error = ctypes.get_last_error()
                    if error == 87:  # exited between listing and opening
                        continue
                    raise ctypes.WinError(error)
                handles.append(handle)
            return handles
        except BaseException:
            for handle in handles:
                self._kernel.CloseHandle(handle)
            raise

    def stop(self):
        import ctypes

        if self._handle is None:
            return
        kernel, handle = self._kernel, self._handle
        processes = []
        try:
            processes = self._process_handles()
            if not kernel.TerminateJobObject(handle, 1):
                raise ctypes.WinError(ctypes.get_last_error())
            # Termination is asynchronous. Do not release file/workspace leases
            # until all native descendants have actually exited.
            while True:
                accounting = self._accounting()
                if not kernel.QueryInformationJobObject(
                    handle, 1, ctypes.byref(accounting), ctypes.sizeof(accounting), None
                ):
                    raise ctypes.WinError(ctypes.get_last_error())
                if accounting.active_processes == 0:
                    break
                time.sleep(0.01)
            for process in processes:
                if kernel.WaitForSingleObject(process, 0xFFFFFFFF) != 0:
                    raise ctypes.WinError(ctypes.get_last_error())
        finally:
            for process in processes:
                kernel.CloseHandle(process)
            kernel.CloseHandle(handle)
            self._handle = None
