#!/bin/bash
# macOS Terminal launcher. SSH, MySQL and all approvals stay in the operator's TTY.
set -eu
umask 077
[[ -t 0 && -t 1 && $# -eq 0 && ! -L "$0" ]] || exit 64
cd -P -- "$(dirname "$0")/../../.."
[[ -f scripts/release/alpha/wechat.mjs && -f artifacts/e047-platform/field.py ]] || exit 66
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
echo '公众号队列恢复交接（不重复签发） · 已有数据库账号，无需 MySQL 密码。请只在此终端按系统提示输入 SSH 密码。'
echo '119.29.100.138 为 vite-ai，64.176.43.239 为 mily-os。操作编号留在本机。'
if [[ -x /opt/homebrew/bin/fnm ]]; then
  exec /opt/homebrew/bin/fnm exec --using 22.22.3 -- pnpm --silent platform:steady resume
fi
[[ "$(node -v)" == v22.22.3 ]] || exit 69
exec pnpm --silent platform:steady resume
