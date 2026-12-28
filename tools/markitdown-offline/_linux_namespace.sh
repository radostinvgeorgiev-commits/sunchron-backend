#!/bin/sh
# INTERNAL. Executed only by the local launcher in fresh Linux namespaces.
# No input document bytes are interpreted by this script.
set -eu
root="$1"; venv="$2"; base="$3"; tool="$4"; filter="$5"; mode="$6"; fmt="$7"; mime="$8"; marker="$9"; host_ipc_inode="${10}"
# Refuse to start if the actual kernel IPC namespace is still the parent's.
[ "$(stat -Lc %i /proc/self/ns/ipc)" != "$host_ipc_inode" ]
mount --make-rprivate /
mount -t tmpfs -o size=32m,nosuid,nodev,noexec tmpfs "$root"
mkdir -p "$root/usr/lib/x86_64-linux-gnu" "$root/usr/bin" "$root/usr/lib64" \
  "$root/dev" "$root/venv/bin" "$root/venv/lib/python3.12/site-packages" "$root/app" "$root/tmp" \
  "$root$base/lib/python3.12" "$root$base/bin" "$root/proc" "$root/empty"
ln -s usr/lib "$root/lib"
ln -s usr/lib64 "$root/lib64"
bind_dir() { mount --bind "$1" "$2"; mount -o remount,bind,ro,nosuid,nodev "$2"; }
bind_file() { : >"$2"; mount --bind "$1" "$2"; mount -o remount,bind,ro,nosuid,nodev "$2"; }
bind_dir /usr/lib/x86_64-linux-gnu "$root/usr/lib/x86_64-linux-gnu"
ln -s ../lib/x86_64-linux-gnu/ld-linux-x86-64.so.2 "$root/usr/lib64/ld-linux-x86-64.so.2"
bind_file /usr/bin/setpriv "$root/usr/bin/setpriv"
bind_file "$base/bin/python3.12" "$root$base/bin/python3.12"
ln -s python3.12 "$root$base/bin/python"
ln -s python3.12 "$root$base/bin/python3"
bind_dir "$base/lib/python3.12" "$root$base/lib/python3.12"
# Only the pinned dedicated venv packages are visible. Mask unrelated base
# packages; never mount the entire repo, HOME, venv root, or host /proc.
mount --bind "$root/empty" "$root$base/lib/python3.12/site-packages"
mount -o remount,bind,ro,nosuid,nodev "$root$base/lib/python3.12/site-packages"
if [ -d "$base/lib/python3.12/dist-packages" ]; then
  mount --bind "$root/empty" "$root$base/lib/python3.12/dist-packages"
  mount -o remount,bind,ro,nosuid,nodev "$root$base/lib/python3.12/dist-packages"
fi
bind_dir "$venv/lib/python3.12/site-packages" "$root/venv/lib/python3.12/site-packages"
bind_file "$venv/pyvenv.cfg" "$root/venv/pyvenv.cfg"
ln -s "$base/bin/python3.12" "$root/venv/bin/python"
bind_file "$tool/convert.py" "$root/app/convert.py"
bind_file "$tool/_isolation_probe.py" "$root/app/probe.py"
bind_file "$filter" "$root/app/seccomp.bpf"
# Only these two character devices are mounted, no /dev host namespace.
: >"$root/dev/null"; mount --bind /dev/null "$root/dev/null"
: >"$root/dev/urandom"; mount --bind /dev/urandom "$root/dev/urandom"
mount -t tmpfs -o size=32m,nosuid,nodev,noexec tmpfs "$root/tmp"
# Per-mount readonly flags avoid changing the underlying host mount.
mount -o remount,bind,ro,nosuid,nodev,noexec "$root"
cd "$root"
# PID namespace's first process is the converter; its exit kills descendants.
# No caps, privilege escalation, socket/namespace/mount syscalls. The
# converter's own timeout, file/CPU/RAM limits still apply.
case "$mode" in
  convert)
    exec env -i HOME=/tmp TMPDIR=/tmp LANG=C.UTF-8 /usr/sbin/chroot "$root" \
      /usr/bin/setpriv --bounding-set=-all --inh-caps=-all --ambient-caps=-all --no-new-privs \
      --seccomp-filter /app/seccomp.bpf /venv/bin/python -I /app/convert.py --format "$fmt" --mime "$mime"
    ;;
  probe)
    exec env -i HOME=/tmp TMPDIR=/tmp LANG=C.UTF-8 /usr/sbin/chroot "$root" \
      /usr/bin/setpriv --bounding-set=-all --inh-caps=-all --ambient-caps=-all --no-new-privs \
      --seccomp-filter /app/seccomp.bpf /venv/bin/python -I /app/probe.py "$marker"
    ;;
  *) exit 99 ;;
esac
