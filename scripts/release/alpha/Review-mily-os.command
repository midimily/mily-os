#!/bin/bash
set -eu
umask 077
[[ -t 0 && -t 1 && $# -eq 0 && ! -L "$0" ]] || exit 64
cd -P -- "$(dirname "$0")/../../.."
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
echo 'mily-os 只读复核 · 仅在此输入 mily-os 服务器 SSH 密码。'
exec python3 -I -B scripts/release/alpha/field.py refresh
