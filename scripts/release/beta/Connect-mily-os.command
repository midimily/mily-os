#!/bin/bash
# Local human maintenance session only. Never distributed with the developer kit.
set -euo pipefail
umask 077
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
[[ $# -eq 0 && -t 0 && -t 1 && ! -L "$0" ]] || exit 64
cd -P -- "$(dirname "$0")/../../.."
endpoint=$(python3 -I -B scripts/release/e025/target.py "$PWD/.local/e025-ssh/target")
read -r ip pin <<< "$endpoint"
cd .local/e025-ssh
[[ ! -e beta-session && ! -L beta-session ]] || { echo '已有会话，请先核对。'; exit 1; }
record=$(mktemp ./beta-host.XXXXXX)
trap 'unlink "$record"' EXIT
ssh-keygen -F "$ip" -f "$HOME/.ssh/known_hosts" | awk '$2=="ssh-ed25519"' > "$record"
[[ $(ssh-keygen -l -E sha256 -f "$record" | awk '{print $2}') == "$pin" ]] || { echo 'mily-os 主机指纹不匹配'; exit 1; }
echo '仅在下方 SSH 提示输入 mily-os 密码。此窗口允许当前 Mac 账号复用临时管理员会话，供已授权的 mily-os 平台维护使用。'
echo '登录后请保持窗口打开并告知助手。按 Ctrl+C 断开，最长 30 分钟。'
ssh -F /dev/null -o StrictHostKeyChecking=yes -o HostKeyAlgorithms=ssh-ed25519 \
  -o UserKnownHostsFile="$record" -o GlobalKnownHostsFile=/dev/null -o UpdateHostKeys=no \
  -o ClearAllForwardings=yes -o ForwardAgent=no -o NumberOfPasswordPrompts=1 \
  -o ServerAliveInterval=25 -o ServerAliveCountMax=3 -o ConnectTimeout=12 \
  -o ControlPersist=no -M -S "$PWD/beta-session" -T "root@$ip" \
  'echo "mily-os 已连接，可返回对话。"; exec sleep 1800'
