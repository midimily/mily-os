#!/bin/bash
# macOS Terminal launcher. SSH, MySQL and all approvals stay in the operator's TTY.
set -eu
umask 077
[[ -t 0 && -t 1 && $# -eq 0 && ! -L "$0" ]] || exit 64
cd -P -- "$(dirname "$0")/../../.."
[[ -f scripts/release/alpha/wechat.mjs && -f artifacts/e047-platform/field.py ]] || exit 66
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
printf '%s\n' 'mily-os · Alpha E047 · vite-ai/production 公众号执行队列' \
  '先只读识别现网，已有安装自动跳过。请只在本机终端输入密码。' \
  '平台发布时会短暂停写。正式签发、交接及启用需按提示确认，按回车可跳过未批准的操作。'
if [[ -x /opt/homebrew/bin/fnm ]]; then
  exec /opt/homebrew/bin/fnm exec --using 22.22.3 -- pnpm --silent platform:wechat run
fi
[[ "$(node -v)" == v22.22.3 ]] || exit 69
exec pnpm --silent platform:wechat run
