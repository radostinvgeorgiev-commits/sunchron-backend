#!/usr/bin/env python3
"""Optional LOCAL Linux kernel-isolated MarkItDown preview launcher.

Fails closed if namespace, mount, chroot, cap-drop, seccomp, or vetted
Python runtime is unavailable. No fallback to the unisolated converter.
Not a Cloud Run worker or a security boundary independently audited for
untrusted public uploads.
"""
import argparse
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile

TOOL = Path(__file__).resolve().parent
CORE = runpy.run_path(str(TOOL / "convert.py"))
FORMATS = CORE["FORMATS"]
WALL_SECONDS = 35
ERRORS = frozenset({"SANDBOX_UNAVAILABLE", "SANDBOX_TIMEOUT", "INVALID_ARGUMENT"}) | CORE["ERROR_CODES"]


class SandboxError(Exception):
    pass


def fail(code):
    raise SandboxError(code)


def build_seccomp(path):
    # Fixed x86_64 filter through the installed system libseccomp; no pip
    # package or downloaded runner. Default ALLOW + specific dangerous
    # syscall denials; not a comprehensive sandbox against kernel bugs.
    lib = ctypes.CDLL("libseccomp.so.2", use_errno=True)
    lib.seccomp_init.argtypes = [ctypes.c_uint32]
    lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_release.argtypes = [ctypes.c_void_p]
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    lib.seccomp_syscall_resolve_name.restype = ctypes.c_int
    class Cmp(ctypes.Structure):
        _fields_ = [("arg", ctypes.c_uint), ("op", ctypes.c_int),
                    ("datum_a", ctypes.c_uint64), ("datum_b", ctypes.c_uint64)]
    lib.seccomp_rule_add_array.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int,
                                           ctypes.c_uint, ctypes.POINTER(Cmp)]
    lib.seccomp_rule_add_array.restype = ctypes.c_int
    lib.seccomp_export_bpf.argtypes = [ctypes.c_void_p, ctypes.c_int]
    lib.seccomp_export_bpf.restype = ctypes.c_int
    ctx = lib.seccomp_init(0x7fff0000)  # SCMP_ACT_ALLOW
    if not ctx:
        fail("SANDBOX_UNAVAILABLE")
    def add(name, error=errno.EPERM, cmp=None):
        nr = lib.seccomp_syscall_resolve_name(name.encode())
        if nr < 0 or lib.seccomp_rule_add_array(ctx, 0x00050000 | error, nr,
            1 if cmp else 0, ctypes.byref(cmp) if cmp else None):
            fail("SANDBOX_UNAVAILABLE")
    try:
        for name in (
            "socket socketpair unshare setns mount umount2 pivot_root chroot "
            "shmget shmat shmdt shmctl msgget msgsnd msgrcv msgctl semget semop semtimedop semctl "
            "open_tree move_mount fsopen fsconfig fsmount mount_setattr bpf "
            "ptrace process_vm_readv process_vm_writev kexec_load kexec_file_load "
            "init_module finit_module delete_module keyctl add_key request_key "
            "perf_event_open userfaultfd io_uring_setup io_uring_enter io_uring_register"
        ).split():
            add(name)
        # Prevent creating a nested namespace after chroot. clone3 hides flags
        # behind a pointer, so ENOSYS allows ordinary glibc thread/fork fallback.
        add("clone3", errno.ENOSYS)
        for flag in (0x00020000, 0x02000000, 0x04000000, 0x08000000,
                     0x10000000, 0x20000000, 0x40000000):
            add("clone", cmp=Cmp(0, 7, flag, flag))  # SCMP_CMP_MASKED_EQ
        with path.open("wb") as file:
            if lib.seccomp_export_bpf(ctx, file.fileno()):
                fail("SANDBOX_UNAVAILABLE")
    finally:
        lib.seccomp_release(ctx)


def prerequisites():
    # A user namespace maps the ordinary local uid to namespace root for
    # setup only. Never invoke this launcher as host root, add sudo, or
    # weaken the platform to enable it. Only tested Linux x86_64/Python3.12.
    if (sys.platform != "linux" or os.uname().machine != "x86_64" or
        sys.version_info[:2] != (3, 12) or os.geteuid() == 0 or sys.prefix == sys.base_prefix):
        fail("SANDBOX_UNAVAILABLE")
    venv, base = Path(sys.prefix).resolve(), Path(sys.base_prefix).resolve()
    # Only the actual trusted running venv and interpreter are selected,
    # never a path from the uploaded bytes or CLI input.
    if not venv.is_absolute() or not base.is_absolute() or venv == base:
        fail("SANDBOX_UNAVAILABLE")
    for path in (venv / "pyvenv.cfg", venv / "lib/python3.12/site-packages",
                 base / "bin/python3.12", base / "lib/python3.12/site-packages",
                 Path("/usr/bin/unshare"), Path("/usr/bin/setpriv"), Path("/usr/sbin/chroot"),
                 Path("/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2")):
        if not path.exists():
            fail("SANDBOX_UNAVAILABLE")
    return venv, base


def _launch(data, fmt, mime, *, probe_marker=None):
    venv, base = prerequisites()
    if probe_marker is not None:
        # Internal fixed test mode only; no arbitrary script or command input.
        if (not probe_marker.is_absolute() or probe_marker.parent != Path("/tmp") or
            not probe_marker.name.startswith("novarium-sandbox-proof-") or not probe_marker.is_file()):
            fail("INVALID_ARGUMENT")
        mode = "probe"
    else:
        mode = "convert"
        try:
            CORE["validate_input"](data, fmt, mime)
        except CORE["Rejected"] as error:
            fail(str(error))
    with tempfile.TemporaryDirectory(prefix="novarium-local-os-sandbox-") as directory:
        work = Path(directory)
        root = work / "root"
        root.mkdir()
        filter_path = work / "seccomp.bpf"
        try:
            build_seccomp(filter_path)
            # Stdout is a regular temporary file, read back with fixed cap.
            # --kill-child and PID namespace teardown kill descendants when
            # the launcher terminates; close host FDs other than stdin/out/err.
            with tempfile.TemporaryFile(dir=work) as output:
                try:
                    result = subprocess.run(
                        ["/usr/bin/unshare", "--user", "--map-root-user", "--net",
                         "--mount", "--pid", "--ipc", "--fork", "--kill-child", "/bin/sh",
                         str(TOOL / "_linux_namespace.sh"), str(root), str(venv), str(base),
                         str(TOOL), str(filter_path), mode, fmt, mime,
                         str(probe_marker or ""), str(os.stat("/proc/self/ns/ipc").st_ino)],
                        input=data, stdout=output, stderr=subprocess.DEVNULL,
                        env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C.UTF-8"},
                        close_fds=True, timeout=WALL_SECONDS, check=False,
                    )
                except subprocess.TimeoutExpired:
                    fail("SANDBOX_TIMEOUT")
                output.seek(0)
                raw = output.read(CORE["MAX_RECEIPT"] + 1)
            if len(raw) > CORE["MAX_RECEIPT"]:
                fail("SANDBOX_UNAVAILABLE")
            value = json.loads(raw)
        except SandboxError:
            raise
        except Exception:
            fail("SANDBOX_UNAVAILABLE")
        if not isinstance(value, dict):
            fail("SANDBOX_UNAVAILABLE")
        if result.returncode:
            code = value.get("error")
            if code in CORE["ERROR_CODES"] and value == {"ok": False, "error": code}:
                fail(code)
            fail("SANDBOX_UNAVAILABLE")
        if value.get("ok") is not True:
            fail("SANDBOX_UNAVAILABLE")
        if mode == "convert":
            markdown = value.get("markdown")
            if (set(value) != {"ok", "format", "converter", "version", "inputBytes", "inputSha256",
                               "markdownSha256", "markdown", "status", "limitations"} or
                value.get("limitations") != CORE["LIMITATIONS"][fmt] or
                value.get("status") != "preview_only" or value.get("format") != fmt or
                value.get("converter") != "markitdown" or value.get("version") != CORE["VERSION"] or
                value.get("inputBytes") != len(data) or value.get("inputSha256") != hashlib.sha256(data).hexdigest() or
                not isinstance(markdown, str) or not markdown.strip() or
                len(markdown.encode("utf-8")) > CORE["MAX_OUTPUT"] or
                value.get("markdownSha256") != hashlib.sha256(markdown.encode("utf-8")).hexdigest()):
                fail("SANDBOX_UNAVAILABLE")
            value["executionIsolation"] = "local-linux-namespaces-seccomp"
        return value


def main():
    class QuietParser(argparse.ArgumentParser):
        def error(self, _message):
            print(json.dumps({"ok": False, "error": "INVALID_ARGUMENT"}))
            raise SystemExit(2)
    parser = QuietParser(description="Local isolated MarkItDown preview; stdin only", allow_abbrev=False)
    parser.add_argument("--format", required=True, choices=FORMATS)
    parser.add_argument("--mime", required=True)
    args = parser.parse_args()
    try:
        data = sys.stdin.buffer.read(CORE["MAX_INPUT"] + 1)
        result = _launch(data, args.format, args.mime)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except SandboxError as error:
        code = str(error) if str(error) in ERRORS else "SANDBOX_UNAVAILABLE"
    except Exception:
        code = "SANDBOX_UNAVAILABLE"
    print(json.dumps({"ok": False, "error": code}))
    return 1


if __name__ == "__main__":
    sys.exit(main())
