import json
import os
import platform
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch


SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))

import local_probe


@unittest.skipUnless(sys.platform in ("win32", "linux"), "Windows and Linux only")
class LocalProbeTests(unittest.TestCase):
    def test_self_identity_and_cli(self):
        pid = os.getpid()
        expected_token = local_probe.token(pid)
        self.assertEqual(local_probe.token(pid), expected_token)
        self.assertEqual(local_probe.probe(pid, expected_token), "RUNNING")
        self.assertEqual(local_probe.probe(pid, expected_token + "different"), "MISMATCH")
        self.assertEqual(local_probe.probe(pid, ""), "UNKNOWN")
        output = subprocess.check_output(
            [sys.executable, "-B", str(SCRIPTS / "local_probe.py"), str(pid)],
            text=True,
            timeout=10,
        )
        self.assertEqual(
            json.loads(output),
            {"pid": pid, "token": expected_token, "host": platform.node()},
        )

    def test_child_transitions_from_running_to_exited(self):
        child = subprocess.Popen(
            [sys.executable, "-B", "-c", "import sys; sys.stdin.buffer.read(1)"],
            stdin=subprocess.PIPE,
        )
        try:
            expected_token = local_probe.token(child.pid)
            self.assertEqual(local_probe.probe(child.pid, expected_token), "RUNNING")
            self.assertEqual(local_probe.probe(child.pid, local_probe.token(os.getpid())), "MISMATCH")
        finally:
            child.stdin.close()
            self.assertEqual(child.wait(timeout=10), 0)

        # On Windows keep the child handle open to pin its PID until this
        # assertion. On Linux a recycled PID is correctly a mismatch.
        state = local_probe.probe(child.pid, expected_token)
        if sys.platform == "win32":
            self.assertEqual(state, "EXITED")
            return

        pidfd_open = getattr(os, "pidfd_open", None)
        if pidfd_open is not None:
            try:
                fd = pidfd_open(os.getpid())
            except OSError:
                pass
            else:
                os.close(fd)
                self.assertIn(state, ("EXITED", "MISMATCH"))
                return
        self.assertIn(state, ("UNKNOWN", "MISMATCH"))

    def test_permission_denied_is_unknown(self):
        with patch.object(local_probe, "token", side_effect=PermissionError):
            self.assertEqual(local_probe.probe(os.getpid(), "recorded-token"), "UNKNOWN")


class LinuxStatTests(unittest.TestCase):
    def test_field_order_and_process_names(self):
        payload = b"123 (name ) \n \xff) S " + b"0 " * 18 + b"42"
        self.assertEqual(local_probe._linux_stat(payload, 123), 42)

    def test_zombie_and_unknown_states(self):
        for state in (b"Z", b"X", b"x", b"?"):
            payload = b"123 (name) " + state + b" " + b"0 " * 19
            expected_error = ValueError if state == b"?" else ProcessLookupError
            with self.subTest(state=state), self.assertRaises(expected_error):
                local_probe._linux_stat(payload, 123)


if __name__ == "__main__":
    unittest.main()
