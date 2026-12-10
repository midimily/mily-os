#!/bin/sh
# Run only inside the dedicated mily-os-p0 VM. Never grant the application the Docker socket.
set -eu
operation=$1
name=$2
case "$name" in mily-p0-cg-????????????????????????) ;; *) exit 64;; esac
suffix=${name#mily-p0-cg-}
case "$suffix" in *[!0-9a-f]*) exit 64;; esac
base=/sys/fs/cgroup/$name
if [ "$operation" = create ]; then
  test "$(stat -f -c %T /sys/fs/cgroup)" = cgroup2fs
  mkdir "$base"
  printf '+cpu +memory +pids' > "$base/cgroup.subtree_control"
  printf 2147483648 > "$base/memory.max"
  printf 0 > "$base/memory.swap.max"
  printf 256 > "$base/pids.max"
  printf '200000 100000' > "$base/cpu.max"
  # Migration requires write access to the common ancestor's cgroup.procs, not its resource limits.
  chown 1000:1000 "$base/cgroup.procs"
  mkdir "$base/tasks"
  printf 402653184 > "$base/tasks/memory.max"
  printf 0 > "$base/tasks/memory.swap.max"
  printf 64 > "$base/tasks/pids.max"
  printf '100000 100000' > "$base/tasks/cpu.max"
  printf 4 > "$base/tasks/cgroup.max.descendants"
  printf 1 > "$base/tasks/cgroup.max.depth"
  printf '+memory +pids' > "$base/tasks/cgroup.subtree_control"
  chown 1000:1000 "$base/tasks" "$base/tasks/cgroup.procs" "$base/tasks/cgroup.threads" "$base/tasks/cgroup.subtree_control"
  printf '%s\n' "$base"
elif [ "$operation" = remove ]; then
  test -d "$base" || exit 0
  printf 1 > "$base/cgroup.kill"
  # Remove cgroup directories only; never recursively delete arbitrary VM files.
  n=0
  while [ "$n" -lt 50 ]; do
    if find "$base" -depth -type d -exec rmdir '{}' + 2>/dev/null; then exit 0; fi
    sleep 0.1
    n=$((n+1))
  done
  exit 1
else exit 64
fi
