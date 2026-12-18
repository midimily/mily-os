#!/bin/bash
# Mac only. No upload, service action or release lock. Pin the same B as E028.
set -euo pipefail
unset CDPATH
[[ $# == 0 ]] || exit 2
root=$(cd "$(dirname "$0")/../../.." && pwd -P)
target=$(python3 -I -B "$root/scripts/release/e025/target.py" "$root/.local/e025-ssh/target")
read -r ip pin <<< "$target"
[[ "$ip" == 64.176.43.239 ]] || { echo 'Unexpected VPS B address' >&2; exit 1; }
known=$(ssh-keygen -F "$ip" -f "$HOME/.ssh/known_hosts" | awk '$2=="ssh-ed25519"')
actual=$(printf '%s\n' "$known" | ssh-keygen -l -E sha256 -f - | awk '{print $2}')
[[ "$actual" == "$pin" ]] || { echo 'Check the E025 SSH host key' >&2; exit 1; }
exec ssh -F /dev/null -T -o StrictHostKeyChecking=yes -o UpdateHostKeys=no \
    -o HostKeyAlgorithms=ssh-ed25519 -o ClearAllForwardings=yes -o ForwardAgent=no \
    -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=2 \
    "root@$ip" /usr/bin/python3 -I -B - < "$root/scripts/release/e034/diagnose.py"
