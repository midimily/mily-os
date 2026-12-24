#!/bin/bash
# Only the maintenance Mac. No registration, no persistent SSH control socket.
set -euo pipefail
umask 077
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
[[ -t 0 && -t 1 && $# -eq 0 && ! -L "$0" ]] || exit 64
cd -P -- "$(dirname "$0")/../../.."
state="$PWD/.local/beta-invite"
cert="$state/tls-cert.pem"
origin=https://localhost:18447/
pin=$(openssl x509 -in "$cert" -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | openssl base64 -A)
[[ -n $pin ]]
expected=$(shasum -a 256 "$state/stage/app/index.html" | awk '{print $1}')
connected() {
  local actual
  actual=$(curl --noproxy '*' -4fsS --max-time 6 --cacert "$cert" "$origin" 2>/dev/null | shasum -a 256 | awk '{print $1}') || return 1
  [[ $actual == "$expected" ]]
}
show_beta() {
  open -na "Google Chrome" --args --user-data-dir="$state/browser" --no-first-run \
    --no-default-browser-check --disable-sync --ignore-certificate-errors-spki-list="$pin" --app="$origin"
}
if connected; then
  show_beta
  echo '已使用当前安全连接。连接关闭后请重新打开本脚本。'
  exit 0
fi
endpoint=$(python3 -I -B scripts/release/e025/target.py "$PWD/.local/e025-ssh/target")
read -r ip hostpin <<< "$endpoint"
record=$(mktemp "$state/known_hosts.XXXXXX")
trap 'unlink "$record"' EXIT
ssh-keygen -F "$ip" -f "$HOME/.ssh/known_hosts" | awk '$2=="ssh-ed25519"' > "$record"
[[ $(ssh-keygen -l -E sha256 -f "$record" | awk '{print $2}') == "$hostpin" ]] || { echo 'mily-os 主机指纹不匹配'; exit 1; }
echo '在 SSH 提示处输入 mily-os 服务器密码，连接成功后自动打开独立的 Chrome 窗口。'
echo '浏览期间保留此终端。先在网页退出账号，再在本窗口按 Ctrl+C 断开。'
ssh -F /dev/null -N -T -o StrictHostKeyChecking=yes -o HostKeyAlgorithms=ssh-ed25519 \
  -o UserKnownHostsFile="$record" -o GlobalKnownHostsFile=/dev/null -o UpdateHostKeys=no \
  -o ForwardAgent=no -o NumberOfPasswordPrompts=1 -o ServerAliveInterval=25 \
  -o ServerAliveCountMax=3 -o ConnectTimeout=12 -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:18447:127.0.0.1:18447 "root@$ip" &
connection=$!
trap 'kill "$connection" 2>/dev/null || true; unlink "$record"' EXIT
trap 'exit 130' INT HUP TERM
for i in {1..120}; do
  kill -0 "$connection" 2>/dev/null || { echo 'SSH 未连接'; exit 1; }
  if connected; then
    show_beta
    echo '已核对服务证书和版本。请在网页使用独立的 Beta 账号登录。'
    wait "$connection"
    exit 0
  fi
  sleep 1
done
echo '未核对到邀请 Beta，请确认连接及版本。'
exit 1
