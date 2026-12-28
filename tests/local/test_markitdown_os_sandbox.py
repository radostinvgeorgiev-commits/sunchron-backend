"""Actual local Linux kernel sandbox acceptance, not a Cloud Run capability check."""
import ctypes
import hashlib
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from test_markitdown_offline import docx, xlsx, pptx, pdf, with_part, FORMATS

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "tools/markitdown-offline/sandbox.py"
LAUNCHER = runpy.run_path(str(SCRIPT))


class KernelSandboxTests(unittest.TestCase):
    def call(self, fmt, data):
        result = subprocess.run(
            [sys.executable, "-I", str(SCRIPT), "--format", fmt, "--mime", FORMATS[fmt][0]],
            input=data, capture_output=True, timeout=40, check=False,
        )
        self.assertEqual(result.stderr, b"")
        receipt = json.loads(result.stdout)
        self.assertEqual(result.returncode, 0 if receipt["ok"] else 1)
        return receipt

    def test_kernel_probe_without_python_audit_hook(self):
        with tempfile.NamedTemporaryFile(prefix="novarium-sandbox-proof-", dir="/tmp") as marker:
            marker.write(b"synthetic host marker not real secret")
            marker.flush()
            # Real host IPC_PRIVATE object, synthetic content only; remove
            # even if namespace preparation or probe fails.
            libc = ctypes.CDLL(None, use_errno=True)
            libc.shmat.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_int]
            libc.shmat.restype = ctypes.c_void_p
            libc.shmdt.argtypes = [ctypes.c_void_p]
            shmid = libc.shmget(0, 32, 0o1600)
            self.assertGreaterEqual(shmid, 0)
            try:
                address = libc.shmat(shmid, None, 0)
                self.assertNotEqual(address, ctypes.c_void_p(-1).value)
                try:
                    ctypes.memmove(address, b"synthetic IPC marker", 20)
                    evidence = LAUNCHER["_launch"](str(shmid).encode(), "pdf", "application/pdf",
                                                    probe_marker=Path(marker.name))
                    self.assertEqual(ctypes.string_at(address, 20), b"synthetic IPC marker")
                finally:
                    self.assertEqual(libc.shmdt(address), 0)
            finally:
                self.assertEqual(libc.shmctl(shmid, 0, None), 0)
        self.assertEqual(evidence, {
            "ok": True, "pidNamespace": True, "caps": "none",
            "noNewPrivileges": True, "kernelSocketsDenied": 3,
            "ipcNamespaceVerified": True, "kernelSysvIpcDenied": 5, "hostIpcMarkerUnavailable": True,
            "namespaceCreationDenied": True, "chrootDenied": True,
            "hostPathsHidden": True, "runtimeReadOnly": True,
            "privateTempWritable": True,
        })

    def test_four_real_formats_inside_kernel_sandbox(self):
        for fmt, data, expected in [
            ("docx", docx("Synthetic isolated owner Alpha 47.31 EUR"), "Synthetic isolated owner Alpha"),
            ("xlsx", xlsx(), "Fixture cash"),
            ("pptx", pptx(), "Fixture slide"),
            ("pdf", pdf(), "Synthetic PDF text 47.31 EUR"),
        ]:
            with self.subTest(fmt=fmt):
                receipt = self.call(fmt, data)
                self.assertTrue(receipt["ok"], receipt)
                self.assertEqual(receipt["executionIsolation"], "local-linux-namespaces-seccomp")
                self.assertEqual(receipt["inputSha256"], hashlib.sha256(data).hexdigest())
                self.assertEqual(receipt["markdownSha256"], hashlib.sha256(receipt["markdown"].encode()).hexdigest())
                self.assertIn(expected, receipt["markdown"])

    def test_fresh_namespace_has_no_previous_document_and_denials_stay_denials(self):
        a = self.call("docx", docx("Synthetic isolated Alpha"))
        b = self.call("docx", docx("Synthetic isolated Beta"))
        self.assertIn("Alpha", a["markdown"])
        self.assertIn("Beta", b["markdown"])
        self.assertNotIn("Alpha", b["markdown"])
        self.assertEqual(self.call("pdf", pdf(image_only=True)), {"ok": False, "error": "NO_EXTRACTABLE_TEXT"})
        malicious = with_part(docx(), "word/_rels/document.xml.rels",
            b'<Relationships><Relationship TargetMode="External" Target="https://example.invalid"/></Relationships>')
        self.assertEqual(self.call("docx", malicious), {"ok": False, "error": "EXTERNAL_RELATIONSHIP"})

    def test_namespace_setup_failure_never_falls_back(self):
        with patch.object(LAUNCHER["subprocess"], "run",
                          return_value=subprocess.CompletedProcess(["unshare"], 1)) as mocked:
            with self.assertRaisesRegex(LAUNCHER["SandboxError"], "^SANDBOX_UNAVAILABLE$"):
                LAUNCHER["_launch"](pdf(), "pdf", "application/pdf")
            self.assertEqual(mocked.call_count, 1)
            self.assertEqual(mocked.call_args.args[0][0], "/usr/bin/unshare")

    def test_namespace_timeout_fails_closed(self):
        with patch.object(LAUNCHER["subprocess"], "run",
                          side_effect=subprocess.TimeoutExpired("unshare", 35)) as mocked:
            with self.assertRaisesRegex(LAUNCHER["SandboxError"], "^SANDBOX_TIMEOUT$"):
                LAUNCHER["_launch"](pdf(), "pdf", "application/pdf")
            self.assertEqual(mocked.call_count, 1)
            self.assertIn("--kill-child", mocked.call_args.args[0])
            self.assertIn("--pid", mocked.call_args.args[0])
            self.assertIn("--ipc", mocked.call_args.args[0])


if __name__ == "__main__":
    unittest.main()
