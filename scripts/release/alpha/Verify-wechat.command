#!/bin/bash
# macOS Terminal launcher. SSH, MySQL and all approvals stay in the operator's TTY.
set -eu
umask 077
[[ -t 0 && -t 1 && $# -eq 0 && ! -L "$0" ]] || exit 64
cd -P -- "$(dirname "$0")/../../.."
[[ -f scripts/release/alpha/wechat.mjs && -f artifacts/e047-platform/field.py ]] || exit 66
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
echo '生产入库核对 · 只读。先输入 mily-os 服务器密码，再输入 vite-ai 服务器密码。'
if [[ -x /opt/homebrew/bin/fnm ]]; then
  exec /opt/homebrew/bin/fnm exec --using 22.22.3 -- pnpm --silent platform:steady verify
fi
[[ "$(node -v)" == v22.22.3 ]] || exit 69
exec pnpm --silent platform:steady verify
