#!/bin/bash
# Manual operator recovery; does not install or start any service.
[ "$(id -u)" -eq 0 ] || { echo "Run this recovery wrapper as root; the build runs as mily-build." >&2; exit 2; }
set -euo pipefail
umask 077
MILY_INPUT=/root/mily-e022-memory-fix-input
cd "$MILY_INPUT"

# 先用宿主 OpenSSL 和已经信任的公钥验证输入。
test -f /etc/mily-os/sdk-public.pem
openssl pkeyutl -verify -pubin -inkey /etc/mily-os/sdk-public.pem -rawin \
  -in SHA256SUMS -sigfile SHA256SUMS.sig
sha256sum -c SHA256SUMS
openssl pkeyutl -verify -pubin -inkey /etc/mily-os/sdk-public.pem -rawin \
  -in mily-os-source_e022.tar.gz -sigfile mily-os-source_e022.tar.gz.sig

id mily-build
test -d /var/lib/mily-build
test ! -L /var/lib/mily-build
test -d /var/lib/mily-build/source-e022
test ! -L /var/lib/mily-build/source-e022
test ! -L /var/lib/mily-build/output-e022
if test -e /var/lib/mily-build/output-e022; then
  test -d /var/lib/mily-build/output-e022
fi

MILY_RETRY_DIR=$(sudo -u mily-build mktemp -d /var/lib/mily-build/e022-memory-retry.XXXXXX)
printf '本轮现场目录：%s\n' "$MILY_RETRY_DIR"

# 归档已验签，先从其中只读取得安全解包工具；不执行未验签程序。
install -m 0600 -o mily-build -g mily-build \
  mily-os-source_e022.tar.gz "$MILY_RETRY_DIR/source.tar.gz"
tar -xOf mily-os-source_e022.tar.gz mily-os-source/deploy/source/sdk.py \
  > "$MILY_RETRY_DIR/unpack-source.py"
chown mily-build:mily-build "$MILY_RETRY_DIR/unpack-source.py"
chmod 0600 "$MILY_RETRY_DIR/unpack-source.py"
sudo -u mily-build mkdir -m 0700 "$MILY_RETRY_DIR/unpack" "$MILY_RETRY_DIR/previous"
sudo -u mily-build python3 "$MILY_RETRY_DIR/unpack-source.py" unpack-input \
  "$MILY_RETRY_DIR/source.tar.gz" "$MILY_RETRY_DIR/unpack"
sudo -u mily-build test -f "$MILY_RETRY_DIR/unpack/mily-os-source/SOURCE.json"

# 只有新归档成功解包后，才把旧源码和旧输出移至新建的备份目录。
sudo -u mily-build mv /var/lib/mily-build/source-e022 "$MILY_RETRY_DIR/previous/source-e022"
if test -d /var/lib/mily-build/output-e022; then
  sudo -u mily-build mv /var/lib/mily-build/output-e022 "$MILY_RETRY_DIR/previous/output-e022"
fi
test ! -e /var/lib/mily-build/source-e022
test ! -L /var/lib/mily-build/source-e022
sudo -u mily-build mv "$MILY_RETRY_DIR/unpack/mily-os-source" /var/lib/mily-build/source-e022

# 首次只读预检：SDK 验签后执行共享资源规则，失败时不构建。
sudo -u mily-build /var/lib/mily-build/source-e022/deploy/source/preflight.sh \
  /opt/mily-sdk/e022-1 /etc/mily-os/sdk-public.pem \
  2>&1 | tee "$MILY_RETRY_DIR/preflight.log"

# 包装脚本在 SOURCE.json 管理的源码树之外，避免改变快照清单。
cat > "$MILY_RETRY_DIR/build-in-scope.sh" <<'SH'
#!/bin/bash
set -euo pipefail
MILY_DIAGNOSTICS=$1
MILY_UNIT=$2
cd /var/lib/mily-build/source-e022

MILY_GROUP=$(systemctl show "$MILY_UNIT" --property=ControlGroup --value)
case "$MILY_GROUP" in
  /system.slice/mily-e022-memory-*.scope) ;;
  *) echo '未取得预期 scope cgroup，停止，不退回无限制构建。' >&2; exit 2;;
esac
MILY_SELF_GROUP=$(sed -n 's/^0:://p' /proc/self/cgroup)
if test "$MILY_SELF_GROUP" != "$MILY_GROUP"; then
  echo '账号切换后未留在指定 scope，停止，不进行无限制构建。' >&2
  exit 2
fi
MILY_CGROUP=/sys/fs/cgroup$MILY_GROUP
for MILY_FILE in memory.max memory.swap.max memory.current memory.peak memory.events memory.stat; do
  test -r "$MILY_CGROUP/$MILY_FILE"
  cat "$MILY_CGROUP/$MILY_FILE" > "$MILY_DIAGNOSTICS/$MILY_FILE.before"
done
test "$(cat "$MILY_CGROUP/memory.max")" = 536870912
test "$(cat "$MILY_CGROUP/memory.swap.max")" = 0
systemctl show "$MILY_UNIT" --property=ControlGroup --property=MemoryMax \
  --property=MemorySwapMax --property=CPUQuotaPerSecUSec \
  > "$MILY_DIAGNOSTICS/scope-properties.txt"

finish() {
  MILY_BUILD_RC=$?
  trap - EXIT
  set +e
  for MILY_FILE in memory.max memory.swap.max memory.current memory.peak memory.events memory.stat; do
    if test -r "$MILY_CGROUP/$MILY_FILE"; then
      cat "$MILY_CGROUP/$MILY_FILE" > "$MILY_DIAGNOSTICS/$MILY_FILE.after"
    else
      printf 'unavailable\n' > "$MILY_DIAGNOSTICS/$MILY_FILE.after"
    fi
  done
  printf '%s\n' "$MILY_BUILD_RC" > "$MILY_DIAGNOSTICS/build-exit-code.txt"
  exit "$MILY_BUILD_RC"
}
trap finish EXIT
./deploy/source/build.sh /opt/mily-sdk/e022-1 /etc/mily-os/sdk-public.pem \
  /var/lib/mily-build/output-e022
SH
chown mily-build:mily-build "$MILY_RETRY_DIR/build-in-scope.sh"
chmod 0700 "$MILY_RETRY_DIR/build-in-scope.sh"

MILY_SCOPE=mily-e022-memory-$(basename "$MILY_RETRY_DIR").scope
printf '%s\n' "$MILY_SCOPE" > "$MILY_RETRY_DIR/scope-name.txt"
set +e
systemd-run --scope --unit="$MILY_SCOPE" \
  --property=MemoryAccounting=yes \
  --property=MemoryMax=512M \
  --property=MemorySwapMax=0 \
  --property=CPUQuota=100% \
  sudo -u mily-build bash "$MILY_RETRY_DIR/build-in-scope.sh" "$MILY_RETRY_DIR" "$MILY_SCOPE" \
  2>&1 | tee "$MILY_RETRY_DIR/build.log"
MILY_PIPE_RC=("${PIPESTATUS[@]}")
MILY_SCOPE_RC=${MILY_PIPE_RC[0]}
MILY_LOG_RC=${MILY_PIPE_RC[1]}
printf '%s\n' "$MILY_SCOPE_RC" > "$MILY_RETRY_DIR/scope-exit-code.txt"
printf '%s\n' "$MILY_LOG_RC" > "$MILY_RETRY_DIR/log-exit-code.txt"
journalctl -b -u "$MILY_SCOPE" --no-pager > "$MILY_RETRY_DIR/scope-journal.log" 2>&1
journalctl -b -k --since '-15 minutes' --no-pager > "$MILY_RETRY_DIR/kernel-recent.log" 2>&1
set -e
printf '本轮结果和失败现场：%s\n' "$MILY_RETRY_DIR"
# 缺记录、非数字、退出失败或 OOM 计数变化都不能判为成功。
python3 - "$MILY_RETRY_DIR" <<'PY'
import pathlib
import re
import sys

root = pathlib.Path(sys.argv[1])

def number(name):
    text = (root / name).read_text(encoding="ascii")
    if re.fullmatch(r"[0-9]+\n?", text) is None:
        raise ValueError(f"{name}: missing or invalid numeric result")
    return int(text)

def events(name):
    result = {}
    for line in (root / name).read_text(encoding="ascii").splitlines():
        fields = line.split()
        if len(fields) != 2 or fields[0] in result or re.fullmatch(r"[0-9]+", fields[1]) is None:
            raise ValueError(f"{name}: invalid memory.events record")
        result[fields[0]] = int(fields[1])
    for key in ("oom", "oom_kill"):
        if key not in result:
            raise ValueError(f"{name}: missing {key}")
    return result

try:
    for name in ("scope-exit-code.txt", "log-exit-code.txt", "build-exit-code.txt"):
        if number(name) != 0:
            raise ValueError(f"{name}: command failed")
    before = events("memory.events.before")
    after = events("memory.events.after")
    for key in ("oom", "oom_kill"):
        if after[key] != before[key]:
            raise ValueError(f"{key}: counter changed from {before[key]} to {after[key]}")
    peak = number("memory.peak.after")
except (OSError, UnicodeError, ValueError) as error:
    print(f"FAIL: result verification: {error}", file=sys.stderr)
    raise SystemExit(2)
print(f"PASS: all three exit codes are zero; OOM counters unchanged; scope memory.peak={peak} bytes")
PY
test -f /var/lib/mily-build/output-e022/mily-os-platform/kit.json
test -f /var/lib/mily-build/output-e022/mily-os-platform/tools/collector-config.mjs
printf '构建命令已成功结束；仍须按下一节核对结果。\n'
