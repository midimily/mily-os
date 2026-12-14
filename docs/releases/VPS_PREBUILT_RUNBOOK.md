# E024 · Debian 12 amd64 预编译平台包操作手册

> 历史流程。已升级 E025 的主机请用 [E025 状态检查](VPS_E025_RUNBOOK.md#4-检查状态及首次登录)。复现旧版时，在每个 Mac 终端从仓库根目录执行 `export MILY_ROOT="$PWD"`，并用 `export VPS_B=已核对的主机地址` 指定目标。

日期：2026-12-11（Asia/Hong_Kong）。版本 `0.1.0-alpha.1-test.e024`，目标 `0.1.0-alpha.1`。此包按用户要求临时放宽运行限制，用于现有 954 MiB VPS 生产宿主的一次原生安装／运行实测；不是完整 alpha 正式版。源码构建全部在开发环境完成；VPS 不需要 SDK、pnpm、esbuild 或 Node 22。

本页只操作 mily-os-platform 的 VPS B。vite-ai.com 所在 VPS A 的服务、nginx、邮件和代理保持现状。本轮先验证平台本身，不接真实生产采集。原 `/var/lib/mily-build/output-e022`、SDK 和诊断目录保留。

## 1. 交付内容和限制

交付目录 `artifacts/e024-prebuilt/` 包含运行包、归档签名、公钥、签名摘要清单、release-index.json、vps.py 和本手册。最终实际文件名／摘要以该目录为准。GitHub Release 尚未发布，当前采用 SCP 传输；上传 GitHub 时应上传同一组不可变签名附件，不能用下载源码替代。

包内包含应用、Linux amd64 Node 24.19.0、workerd 2026-11-23、管理工具和许可证，不含账号、口令、TLS 私钥或采集令牌。签名私钥不交付。

| 检查或限额 | 本轮值 |
| --- | --- |
| 宿主 | Debian 12、x86_64、systemd、cgroup v2 |
| 启动准入 | 总内存至少 900 MiB、MemAvailable 至少 256 MiB、SwapFree 至少 256 MiB |
| 运行资源 | MemoryHigh 512 MiB、MemoryMax 512 MiB、MemorySwapMax 512 MiB、CPU 100%、TasksMax 256 |
| 时间／重启 | 每次最长 3600 秒（1 小时），无自动重启、无开机自启 |
| 网络 | 仅 127.0.0.1，通过 SSH 转发访问 |

助手还会在每个非 root 工作负载启动前禁用该进程的透明大页，并核对设置成功；随后直接替换为应用进程，Python 不额外常驻。此设置由子进程继承，不改整机 THP 或其他服务。请使用本手册的 vps.py 入口，勿绕过看护直接启动。

限额不是内存预分配，也不意味着本机已证明能稳定运行。外部看护每 2 秒检查目标单元及宿主；真实 OOM、指标缺失、持续低余量或严重压力会结束本轮。单独的 Swap 分配失败计数只记录诊断，不再直接终止；进程 active 和这类计数都不能代替业务健康判断。看护本身也消耗少量内存。准入和看护均不能保证其他服务完全不受共享资源影响。

## 2. 从 Mac 上传

在 Mac 执行以下命令。只上传最终交付文件，不上传整个项目、构建 SDK 或 `.local/`。

```bash
ssh root@"${VPS_B:?请先设置已核对的 VPS_B 地址}" 'install -d -m 0700 /root/mily-e024-input'
cd "$MILY_ROOT"/artifacts/e024-prebuilt
scp mily-os-platform_0.1.0-alpha.1-test.e024_linux_amd64.tar.gz \
  mily-os-platform_0.1.0-alpha.1-test.e024_linux_amd64.tar.gz.sig \
  test-signing-public.pem SHA256SUMS SHA256SUMS.sig \
  release-index.json vps.py VPS_PREBUILT_RUNBOOK.md \
  root@"${VPS_B:?请先设置已核对的 VPS_B 地址}":/root/mily-e024-input/
```

以后各节在 **VPS B 的 root SSH 终端** 执行，除非明确标为 Mac。已有 `mily-platform` 账号可复用，助手会核对它不是 root；不会改动该账号已有的 E022 目录。

## 3. 先验签，再运行脚本

使用下面的完整子 shell，任一步失败即停止。

```bash
(
  set -euo pipefail
  cd /root/mily-e024-input
  EXPECTED=37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160
  ACTUAL=$(openssl pkey -pubin -in test-signing-public.pem -outform DER | sha256sum | cut -d' ' -f1)
  test "$ACTUAL" = "$EXPECTED"
  openssl pkeyutl -verify -pubin -inkey test-signing-public.pem \
    -rawin -in SHA256SUMS -sigfile SHA256SUMS.sig
  sha256sum --strict -c SHA256SUMS
  openssl pkeyutl -verify -pubin -inkey test-signing-public.pem -rawin \
    -in mily-os-platform_0.1.0-alpha.1-test.e024_linux_amd64.tar.gz \
    -sigfile mily-os-platform_0.1.0-alpha.1-test.e024_linux_amd64.tar.gz.sig
)
```

上述指纹须与开发交付记录独立核对；不只相信同一传输目录里的公钥说明。所有校验通过后才执行 vps.py。若文件已有同名旧版，先核对版本，不混用不同轮次附件。

## 4. 宿主检查与安装

```bash
cat /etc/os-release
uname -m
free -m
cat /proc/1/comm
stat -fc %T /sys/fs/cgroup
df -h /srv
command -v python3 openssl systemd-run systemctl sha256sum tar sudo curl ss
```

预期 Debian 12、x86_64、systemd、cgroup2fs，目标目录至少 1 GiB 可用空间。已有约 2.4 GiB Swap，无需再创建 Swap。若基础工具缺少，按需安装 `python3 openssl ca-certificates libstdc++6 sudo curl iproute2`；不要执行整机升级或停现有服务。

```bash
cd /root/mily-e024-input
python3 vps.py prepare
```

助手使用独立目录 `/srv/mily-platform-e024`。接着由 root 在新的专属暂存目录解压；暂存内容只有已验签的公开运行包和公钥。向服务目录复制时使用 `mily-platform` 身份，不由 root 向该用户可改动的目录写文件或递归改属主：

```bash
(
  set -euo pipefail
  cd /root/mily-e024-input
  test ! -e /srv/mily-platform-e024/current
  test ! -L /srv/mily-platform-e024/current
  MILY_STAGE=$(mktemp -d /var/tmp/mily-e024-stage.XXXXXX)
  trap 'rm -rf -- "$MILY_STAGE"' EXIT
  chmod 0755 "$MILY_STAGE"
  tar --no-same-owner -xzf mily-os-platform_0.1.0-alpha.1-test.e024_linux_amd64.tar.gz -C "$MILY_STAGE"
  PACKAGE=mily-os-platform_0.1.0-alpha.1-test.e024_linux_amd64
  chmod -R a+rX,go-w "$MILY_STAGE/$PACKAGE"
  install -m 0644 test-signing-public.pem "$MILY_STAGE/test-signing-public.pem"
  sudo -u mily-platform python3 - "$MILY_STAGE" "$PACKAGE" <<'PY'
import os, pathlib, shutil, sys
os.umask(0o077)
stage, package = pathlib.Path(sys.argv[1]), sys.argv[2]
destination = pathlib.Path('/srv/mily-platform-e024/input')
target, public = destination / package, destination / 'test-signing-public.pem'
for path in (target, public):
    if path.exists() or path.is_symlink():
        raise SystemExit('目标已存在，停止并保留现场：' + str(path))
shutil.copytree(stage / package, target)  # 默认拒绝已有目标，不合并目录。
with (stage / 'test-signing-public.pem').open('rb') as source, public.open('xb') as output:
    shutil.copyfileobj(source, output)
PY
  python3 vps.py install "/srv/mily-platform-e024/input/$PACKAGE" \
    /srv/mily-platform-e024/input/test-signing-public.pem
)
```

成功结果含 `installed:true`。安装前缀固定 `/srv/mily-platform-e024/current`；若已存在，助手拒绝覆盖。子 shell 结束只清理本次 root 拥有的公开暂存目录，服务目录与诊断保留。失败先保留现场，不反复执行整段复制命令，也不要手改已签名文件。

## 5. 配置测试入口、证书与账号

本轮 HTTPS 使用 8443、内部身份入口 3011；先确认未占用：

```bash
ss -ltn '( sport = :8443 or sport = :3011 )'
```

若已有监听，不结束原服务；改用两个空闲的非特权端口，并同步修改下面配置、证书访问和 SSH 转发。仅 `127.0.0.1` 受本配置支持。

```bash
sudo -u mily-platform python3 - <<'PY'
import json, os, pathlib, subprocess
os.umask(0o077)
p = pathlib.Path('/srv/mily-platform-e024/input')
for name in ('site.json', 'tls-key.pem', 'tls-cert.pem'):
    if (p / name).exists() or (p / name).is_symlink():
        raise SystemExit('已有配置，停止并核对，不覆盖：' + name)
with (p / 'site.json').open('x') as f:
    json.dump({'origin':'https://127.0.0.1:8443','listenHost':'127.0.0.1','port':8443,'kernelPort':3011}, f)
subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes',
    '-keyout',str(p/'tls-key.pem'),'-out',str(p/'tls-cert.pem'),'-days','7',
    '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1',
    '-addext','basicConstraints=critical,CA:TRUE'], check=True)
PY
cd /root/mily-e024-input
python3 vps.py enrollment operator vite-ai test
```

在交互提示中输入两次至少 12 字符密码。密码不放命令行、环境变量或聊天里。`enrollment.json` 包含敏感登录材料，同 TLS 私钥一样保密，不随诊断上传。

```bash
python3 vps.py init
```

初始化成功应含 `initialized:true`。它会在实际内存限额内创建账号、授权、持久状态和身份内核。失败的安装前缀保留诊断，不直接重复 init；先根据错误确认是否存在部分初始化状态。

## 6. 启动与访问

在 VPS 终端一执行：

```bash
cd /root/mily-e024-input
python3 vps.py start
```

保持此终端打开；助手在前台看护，最多运行 1 小时。按 Ctrl-C 停止本轮服务；正常终止或 SSH 断连信号也会清理本轮单元。若看护被 SIGKILL 等强制结束，不能保证立即清理，systemd 的 3600 秒上限仍作兜底。它不设置开机自启，不修改防火墙、nginx、DNS 或其他服务。

在 Mac 另开终端建立转发：

```bash
ssh -N -o ExitOnForwardFailure=yes -L 8443:127.0.0.1:8443 root@"${VPS_B:?请先设置已核对的 VPS_B 地址}"
```

证书为本次测试自签名证书。先在 VPS 终端二记录**公有证书**的 SHA256 指纹：

```bash
openssl x509 -in /srv/mily-platform-e024/input/tls-cert.pem -noout -fingerprint -sha256
```

在 Mac 第三个终端只取回公有证书，避免覆盖已有文件：

```bash
(
  set -euo pipefail
  umask 077
  cd "$MILY_ROOT"
  mkdir -p .local/e024-vps-public
  test ! -e .local/e024-vps-public/tls-cert.pem
  test ! -L .local/e024-vps-public/tls-cert.pem
  scp root@"${VPS_B:?请先设置已核对的 VPS_B 地址}":/srv/mily-platform-e024/input/tls-cert.pem \
    .local/e024-vps-public/tls-cert.pem
  openssl x509 -in .local/e024-vps-public/tls-cert.pem -noout -fingerprint -sha256
)
```

两端输出的 SHA256 指纹必须完全一致。这个传输命令只指定 `tls-cert.pem`，不复制 `tls-key.pem`、`enrollment.json` 或实例目录。核对后可在 Mac 通过已有 SSH 转发验证：

```bash
curl --fail --show-error --silent \
  --cacert "$MILY_ROOT"/.local/e024-vps-public/tls-cert.pem \
  -o /dev/null -w 'HTTPS status=%{http_code}\n' https://127.0.0.1:8443/
```

将已核对的公有证书导入测试浏览器／测试用户证书库，并仅为本轮测试建立信任，再访问 `https://127.0.0.1:8443/`，使用刚创建的 operator 账号。不要关闭 TLS 校验；证书过期或重新签发后需重新取回并核对。首轮也可先使用上述 `curl --cacert` 验证入口，再完成浏览器登录。

## 7. 检查状态与判断成功

在 VPS 终端二执行：

```bash
cd /root/mily-e024-input
python3 vps.py status
systemctl status mily-platform-e024-run.service --no-pager
journalctl -u mily-platform-e024-run.service -n 80 --no-pager
curl --fail --show-error --silent \
  --cacert /srv/mily-platform-e024/input/tls-cert.pem \
  -o /dev/null -w 'HTTPS status=%{http_code}\n' https://127.0.0.1:8443/
free -m
```

判断分四层：

1. 安装／初始化成功，版本为 E024，真实 cgroup 限额与上表一致。
2. 服务进程 active、HTTPS 返回 200。它们只证明进程／入口可用，不能证明登录内核或业务健康。
3. 启动终端输出出现 `event:ready` 且 `identityAvailable:true`，浏览器完成登录、读取自己授权的 `vite-ai/test` 范围。`identityAvailable:false` 是降级，不算成功。应用输出通过 `--pipe` 送到启动终端，journal 可能只有 systemd 生命周期信息，不能只在 journal 中寻找 ready。
4. 观察 OOM 计数增量、内存／Swap／压力与响应延迟，正常停止后重新启动，已有会话／状态仍可用。没有接真实采集时，页面未知／零样本是正确结果，不能显示业务正常。

只见 `liveHealth:not_checked`、页面可打开或进程 active 都不能单独算通过。1 小时结束也不自动代表所有功能验收通过；人工记录版本、结果和异常。后续长期运行与开机自启须另行验证，不执行旧 E021 手册的 `enable --now`。

## 8. 停止、重试与回传

```bash
cd /root/mily-e024-input
python3 vps.py stop
python3 vps.py status
```

stop 仅作用于 E024 助手拥有的单元，不删除数据。正常已初始化实例可再次执行 start；异常初始化、OOM 或持续压力须先查看记录，避免重复启动。看护的私有 JSONL 日志位于 `/var/log/mily-platform-e024/`，包含采样与退出原因；用 `ls -lt /var/log/mily-platform-e024/` 选择本轮文件，再 `tail -n 10 /var/log/mily-platform-e024/实际文件名.jsonl` 查看，不把不存在的指标当成零。

回传可包含：安装／初始化最后的成功或错误行、status JSON、ready 行、`free -m`、退出原因、CPU／内存峰值与 Swap／OOM 结果。先脱敏，不回传 enrollment.json、TLS 私钥、Cookie、会话凭据或整个实例数据库。

若得到内存拒绝，核对 MemAvailable、SwapFree 与实际单元控制；若真实 OOM，记录发生阶段，不能通过跳过检查或增大限额来冒充成功。`Address already in use` 表示端口冲突，证书不匹配或过期需修正证书；均不停止其他服务。

## 9. 验证范围与后续

本包按用户要求优先交付用于 VPS 实测，基础检查、来源校验和签名结果随交付验收记录提供；不以完整 QEMU 应用验收作为本次交付前置条件。原生 954 MiB VPS 的安装／初始化／运行、systemd 全流程及长期容量，只有现场执行后才能记通过。放宽版复用上一候选已编译的应用及运行时，只更新部署配置和运维工具，不宣称应用重新编译或原生容量已验证。当前仍缺事件／主备通知、独立失联检测、生产任务摘要及完整 alpha 门槛。机制依据 [systemd-run](https://manpages.debian.org/bookworm/systemd/systemd-run.1.en.html)和 [systemd 资源控制](https://manpages.debian.org/bookworm/systemd/systemd.resource-control.5.en.html)。
