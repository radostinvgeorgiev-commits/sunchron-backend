"""Fixed synthetic kernel probe: never processes user data or executes commands."""
import ctypes
import errno
import json
import os
import socket
import sys

libc = ctypes.CDLL(None, use_errno=True)
class Header(ctypes.Structure):
    _fields_ = [("version", ctypes.c_uint32), ("pid", ctypes.c_int)]
class Data(ctypes.Structure):
    _fields_ = [("effective", ctypes.c_uint32), ("permitted", ctypes.c_uint32), ("inheritable", ctypes.c_uint32)]
header = Header(0x20080522, 0)
data = (Data * 2)()
assert libc.capget(ctypes.byref(header), ctypes.byref(data)) == 0
assert all(not (d.effective or d.permitted or d.inheritable) for d in data)
assert all(libc.prctl(23, i, 0, 0, 0) != 1 for i in range(41))
assert libc.prctl(39, 0, 0, 0, 0) == 1
assert os.getpid() == 1
assert set(os.environ) <= {"HOME", "TMPDIR", "LANG", "LC_CTYPE"}
# Kernel denial: do NOT import the Python audit guard. The socket syscall
# itself is refused, independent of address/user-provided input.
for family in (socket.AF_INET, socket.AF_INET6, socket.AF_UNIX):
    try:
        sock = socket.socket(family, socket.SOCK_STREAM)
    except OSError as error:
        assert error.errno == errno.EPERM
    else:
        sock.close()
        raise AssertionError("kernel socket unexpectedly available")
# Host synthetic SysV shared-memory marker is supplied through stdin, not
# a user-facing argument. Direct libc calls exercise kernel seccomp without
# the Python audit hook (the launcher separately verifies IPC namespace ID).
shmid = int(sys.stdin.buffer.read(32))
libc.shmat.restype = ctypes.c_void_p
assert libc.shmat(shmid, None, 0o10000) == ctypes.c_void_p(-1).value
assert ctypes.get_errno() == errno.EPERM
assert libc.shmctl(shmid, 0x2, ctypes.create_string_buffer(512)) == -1
assert ctypes.get_errno() == errno.EPERM
for name, args in (
    ("shmget", (0, 32, 0o1600)), ("msgget", (0, 0o1600)),
    ("semget", (0, 1, 0o1600)),
):
    assert getattr(libc, name)(*args) == -1 and ctypes.get_errno() == errno.EPERM
# Fresh namespace plus no caps prevents reconnecting to host network/mounts.
assert libc.unshare(0x10000000) == -1 and ctypes.get_errno() == errno.EPERM
try:
    os.chroot("/tmp")
except PermissionError:
    pass
else:
    raise AssertionError("chroot syscall unexpectedly available")
for path in (sys.argv[1], "/home", "/workspace", "/proc/self/status", "/run", "/etc"):
    assert not os.path.exists(path), "host path visible"
for path in ("/app/probe.py", "/venv/pyvenv.cfg", "/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2"):
    try:
        with open(path, "ab") as _:
            raise AssertionError("read-only bind unexpectedly writable")
    except OSError as error:
        assert error.errno in (errno.EROFS, errno.EPERM, errno.EACCES)
# Per-run tmpfs is writable but the host marker is hidden.
with open("/tmp/synthetic-probe.txt", "w") as file:
    file.write("synthetic")
os.unlink("/tmp/synthetic-probe.txt")
print(json.dumps({"ok": True, "pidNamespace": True, "caps": "none",
                  "noNewPrivileges": True, "kernelSocketsDenied": 3, "ipcNamespaceVerified": True,
                  "kernelSysvIpcDenied": 5, "hostIpcMarkerUnavailable": True,
                  "namespaceCreationDenied": True, "chrootDenied": True,
                  "hostPathsHidden": True, "runtimeReadOnly": True,
                  "privateTempWritable": True}))
