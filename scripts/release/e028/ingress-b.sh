#!/bin/bash
# Mac operator command. No installation, firewall updates, credentials or HTTP body.
set -euo pipefail
unset CDPATH
root=$(cd "$(dirname "$0")/../../.." && pwd -P)
mode=status
if [[ $# == 1 && $1 == --syn ]]; then
  mode=syn
elif [[ $# != 0 ]]; then
  echo 'Usage: bash scripts/release/e028/ingress-b.sh [--syn]' >&2
  exit 1
fi
target=$(python3 -I -B "$root/scripts/release/e025/target.py" "$root/.local/e025-ssh/target")
read -r ip pin <<< "$target"
known=$(ssh-keygen -F "$ip" -f "$HOME/.ssh/known_hosts" | awk '$2=="ssh-ed25519"')
actual=$(printf '%s\n' "$known" | ssh-keygen -l -E sha256 -f - | awk '{print $2}')
[[ "$actual" == "$pin" ]] || { echo 'STOP: verify E025 SSH host key' >&2; exit 1; }
host=mily.midimily.com
# No remote output is used as a command, an address or an option.
ssh -F /dev/null -T -o StrictHostKeyChecking=yes -o UpdateHostKeys=no \
    -o HostKeyAlgorithms=ssh-ed25519 -o ClearAllForwardings=yes -o ForwardAgent=no \
    -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=2 \
    "root@$ip" /usr/bin/python3 -I -B - "$mode" < "$root/scripts/release/e028/ingress_b.py" |
{
  sent=no
  while IFS= read -r line; do
    if [[ "$line" == E028_SYN_READY && "$mode" == syn && "$sent" == no ]]; then
      sent=yes
      rc=0
      /usr/bin/curl -q --noproxy '*' -4 --resolve "$host:8447:$ip" \
        --connect-timeout 5 --max-time 8 -sS -o /dev/null \
        -w 'Mac http=%{http_code} tcpSec=%{time_connect} tlsSec=%{time_appconnect}\n' \
        "https://$host:8447/" || rc=$?
      printf 'Mac curl=%s\n' "$rc"
    else
      printf '%s\n' "$line"
    fi
  done
}
