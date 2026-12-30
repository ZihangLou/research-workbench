"""Read-only local process identity probes for Windows and Linux."""

import argparse
import json
import os
import platform
import sys
from functools import lru_cache
from pathlib import Path
from uuid import UUID


def _linux_stat(data: bytes, pid: int) -> int:
    # comm can contain whitespace and closing parentheses. The fields after it
    # cannot, so start at the last closing parenthesis.
    prefix, closing, fields = data.rpartition(b")")
    parts = fields.split()
    if not closing or not prefix.startswith(f"{pid} (".encode()) or len(parts) < 20:
        raise ValueError("Unexpected /proc stat layout")
    state = parts[0]
    if state in (b"Z", b"X", b"x"):
        raise ProcessLookupError(f"Process {pid} has exited")
    if state not in (b"R", b"S", b"D", b"T", b"t", b"W", b"K", b"P", b"I"):
        raise ValueError("Unrecognized /proc process state")
    # Field 22 is starttime. parts begins with field 3 (state).
    start_ticks = int(parts[19])
    if start_ticks < 0:
        raise ValueError("Invalid /proc start time")
    return start_ticks


def _linux_token(pid: int) -> str:
    try:
        data = Path(f"/proc/{pid}/stat").read_bytes()
    except FileNotFoundError as exc:
        # hidepid can make a live PID look missing in /proc. pidfd_open
        # resolves a PID without reading its data or sending it a signal.
        pidfd_open = getattr(os, "pidfd_open", None)
        if pidfd_open is None:
            raise OSError(f"Cannot establish whether process {pid} exists") from exc
        fd = pidfd_open(pid)
        os.close(fd)
        raise OSError(f"Cannot read process {pid} identity") from exc

    start_ticks = _linux_stat(data, pid)
    boot_id = UUID(Path("/proc/sys/kernel/random/boot_id").read_text(encoding="ascii").strip())
    return f"linux:{pid}:{boot_id.hex}:{start_ticks}"


@lru_cache(maxsize=1)
def _windows_kernel():
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel.CloseHandle.restype = wintypes.BOOL
    kernel.GetProcessId.argtypes = (wintypes.HANDLE,)
    kernel.GetProcessId.restype = wintypes.DWORD
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    filetime_pointer = ctypes.POINTER(wintypes.FILETIME)
    kernel.GetProcessTimes.argtypes = (wintypes.HANDLE,) + (filetime_pointer,) * 4
    kernel.GetProcessTimes.restype = wintypes.BOOL
    return kernel


def _windows_token(pid: int) -> str:
    import ctypes
    from ctypes import wintypes

    kernel = _windows_kernel()
    process_query_limited_information = 0x1000
    synchronize = 0x00100000
    handle = kernel.OpenProcess(process_query_limited_information | synchronize, False, pid)
    if not handle:
        error = ctypes.get_last_error()
        if error == 87:  # ERROR_INVALID_PARAMETER for a missing positive PID
            raise ProcessLookupError(f"Process {pid} does not exist")
        raise ctypes.WinError(error)

    try:
        actual_pid = kernel.GetProcessId(handle)
        if not actual_pid:
            raise ctypes.WinError(ctypes.get_last_error())
        if actual_pid != pid:
            raise ValueError("Windows returned a different process ID")
        created = wintypes.FILETIME()
        exited = wintypes.FILETIME()
        kernel_time = wintypes.FILETIME()
        user_time = wintypes.FILETIME()
        if not kernel.GetProcessTimes(
            handle,
            ctypes.byref(created),
            ctypes.byref(exited),
            ctypes.byref(kernel_time),
            ctypes.byref(user_time),
        ):
            raise ctypes.WinError(ctypes.get_last_error())

        # The handle ties both operations to the same process object, even
        # if the PID is reused after the process exits.
        wait_result = kernel.WaitForSingleObject(handle, 0)
        if wait_result == 0:  # WAIT_OBJECT_0
            raise ProcessLookupError(f"Process {pid} has exited")
        if wait_result == 0xFFFFFFFF:  # WAIT_FAILED
            raise ctypes.WinError(ctypes.get_last_error())
        if wait_result != 258:  # WAIT_TIMEOUT: the process has not exited
            raise OSError(f"Unexpected process wait status {wait_result}")

        creation_time = (created.dwHighDateTime << 32) | created.dwLowDateTime
        if creation_time == 0:
            raise ValueError("Windows did not report a process creation time")
        return f"windows:{pid}:{creation_time}"
    finally:
        kernel.CloseHandle(handle)


def token(pid: int) -> str:
    """Return the local identity of a running process or raise on uncertainty."""
    if type(pid) is not int or pid <= 0:
        raise ValueError("PID must be a positive integer")
    if sys.platform == "win32" and pid <= 0xFFFFFFFF:
        return _windows_token(pid)
    if sys.platform == "linux" and pid <= 0x7FFFFFFF:
        return _linux_token(pid)
    raise ValueError("Unsupported platform or PID out of range")


def probe(pid: int, expected_token: str) -> str:
    """Compare a PID with its recorded process identity without side effects."""
    if not isinstance(expected_token, str) or not expected_token.strip():
        return "UNKNOWN"
    try:
        observed_token = token(pid)
    except ProcessLookupError:
        return "EXITED"
    except (OSError, ValueError):
        return "UNKNOWN"
    if observed_token == expected_token:
        return "RUNNING"
    return "MISMATCH"


def main() -> None:
    parser = argparse.ArgumentParser(description="Capture the identity of a local process.")
    parser.add_argument("pid", type=int)
    args = parser.parse_args()
    try:
        identity = token(args.pid)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    print(json.dumps({"pid": args.pid, "token": identity, "host": platform.node()}))


if __name__ == "__main__":
    main()
