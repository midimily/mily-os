# E024 在 VPS 上改用 8448 端口

> 历史流程。已升级 E025 的主机请用 [E025 状态检查](VPS_E025_RUNBOOK.md#4-检查状态及首次登录)。复现旧版时，在每个 Mac 终端从仓库根目录执行 `export MILY_ROOT="$PWD"`，并用 `export VPS_B=已核对的主机地址` 指定目标。

2026-12-14 · Debian 12 amd64 · `0.1.0-alpha.1-test.e024` · `e024-a3973327e68936685c942f8c`

适用于[原安装手册](VPS_PREBUILT_RUNBOOK.md)第 4 步已成功、第 5 步刚查过端口，还没有生成配置或初始化实例的主机。继续使用已验签的 8 个文件和现有安装目录。无需重新上传、解包或安装，也无需用本页替换随包签名的手册。

保留占用 `127.0.0.1:8443` 的原服务。E024 对浏览器使用 `https://127.0.0.1:8448`，内部身份服务使用 `127.0.0.1:3011`。只转发 8448，两个端口都不需要对公网开放。当前测试业务为 `vite-ai / test`，未接入微搭AI生产数据。

| 窗口 | 位置 | 操作 |
| --- | --- | --- |
| 终端一 | 已登录 VPS B 的 root SSH 会话 | 配置、初始化、前台启动，运行时保持打开 |
| 终端二 | Mac 新终端，稍后通过 SSH 登录 VPS B | 同时转发 8448、检查状态和停止服务 |
| 终端三 | Mac 本地窗口 | 核对本地端口、公有证书和 HTTPS |

按顺序分段执行。任何一步报错或出现与预期不符的结果，先停在该步，保留输出，参照文末排查。

## 5.1 确认端口和安装位置

**终端一 · VPS**。带 `-H` 的 `ss` 不打印表头。命令成功且没有任何监听行，表示检查时这两个端口都没有 TCP 监听。

```bash
cd /root/mily-e024-input
cat /srv/mily-platform-e024/current/active.json
ss -H -ltnp '( sport = :8448 or sport = :3011 )'
```

确认 `releaseId` 为 `e024-a3973327e68936685c942f8c`。若 8448 或 3011 有监听，先识别占用进程，不停止原服务，也不开始初始化。

**终端三 · Mac 本地**。在本机检查转发所需的 8448。

```bash
lsof -nP -iTCP:8448 -sTCP:LISTEN
```

无监听行即可继续。若有监听，先确认是否为自己已有的 SSH 隧道。应用核对 Host 和 Origin，不能只把 Mac 一端随意改成其他端口。

## 5.2 创建站点配置和七天测试证书

**终端一 · VPS**。整段复制，包括结尾单独一行的 `PY` 和最后的右括号。脚本先检查已安装目录和已有文件，再以 `mily-platform` 生成配置。已有实例、配置、证书或账号材料时会停止，避免覆盖。

```bash
(
  set -euo pipefail
  cd /
  sudo -u mily-platform /usr/bin/python3 - <<'PY'
import json, os, pathlib, subprocess
os.umask(0o077)
base = pathlib.Path('/srv/mily-platform-e024')
p = base / 'input'
current = base / 'current'
if not (current / 'milyctl').is_file() or not p.is_dir():
    raise SystemExit('未找到已安装的 E024 或 input 目录')
if json.loads((current / 'active.json').read_text()).get('releaseId') != 'e024-a3973327e68936685c942f8c':
    raise SystemExit('当前版本与本手册不匹配')
paths = [current / 'instance', current / 'config/platform-runtime.json']
paths += [p / name for name in ('site.json', 'tls-key.pem', 'tls-cert.pem', 'enrollment.json')]
for path in paths:
    if path.exists() or path.is_symlink():
        raise SystemExit('已有文件或实例，请先核对，未覆盖：' + str(path))
site = {'origin': 'https://127.0.0.1:8448', 'listenHost': '127.0.0.1',
        'port': 8448, 'kernelPort': 3011}
with (p / 'site.json').open('x') as f:
    json.dump(site, f)
    f.write('\n')
subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', str(p / 'tls-key.pem'), '-out', str(p / 'tls-cert.pem'),
    '-days', '7', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1',
    '-addext', 'basicConstraints=critical,CA:TRUE'], check=True)
print('E024 site and TLS created')
PY
  cat /srv/mily-platform-e024/input/site.json
  openssl x509 -in /srv/mily-platform-e024/input/tls-cert.pem \
    -noout -dates -fingerprint -sha256
)
```

看到 `E024 site and TLS created` 后，核对 `origin` 没有尾部斜杠，`port` 为 8448，`kernelPort` 为 3011。记录证书 SHA256 指纹，后面与 Mac 比较。证书匹配 IP，不包含端口。OpenSSL 生成密钥时输出大量点和加号属正常现象。

## 5.3 创建内部账号

**终端一 · VPS**。在交互式终端直接运行，单独执行这一步。等密码提示出现后再输入，不把后续命令一起粘贴。

```bash
cd /root/mily-e024-input
python3 vps.py enrollment operator vite-ai test
```

按 `New internal password` 和 `Repeat password` 两次提示输入同一密码，每次按回车。至少 12 个字符，输入时不回显。保管好密码，浏览器登录时使用。应看到 `"enrollmentWritten":true` 和进程正常退出。此时仅生成了账号材料，还需要执行初始化。

## 5.4 初始化一次

**终端一 · VPS**。

```bash
cd /root/mily-e024-input
python3 vps.py init
```

确认有 `"initialized":true`、`Finished with result: success` 和退出码 0。随后核对实际实例保存的四个公开配置字段。

```bash
python3 - <<'PY'
import json, pathlib
p = pathlib.Path('/srv/mily-platform-e024/current/instance')
c = json.loads((p / 'config.json').read_text())
want = {'origin':'https://127.0.0.1:8448', 'listenHost':'127.0.0.1',
        'port':8448, 'kernelPort':3011}
actual = {k:c.get(k) for k in want}
print(actual)
if actual != want or not (p / 'state.json').is_file():
    raise SystemExit('实例配置或初始化状态异常，先核对，不启动')
print('PASS: E024 instance 8448 / 3011')
PY
```

初始化会把配置及证书写入实例。若已经执行过 init，仅修改 input 下的 site.json 不会更新现有实例。发生错误时保留现场，勿删除实例、强制覆盖或盲目重跑。

## 6.1 在 Mac 核对公有证书

**终端三 · Mac 本地**。先取回公有证书，避免占用试运行时间。目录中若已有同名文件，命令会停止。已有证书可单独运行最后的 openssl 命令比对，不要直接覆盖。

```bash
(
  set -euo pipefail
  umask 077
  cd "$MILY_ROOT"
  mkdir -p .local/e024-vps-public-8448
  cd .local/e024-vps-public-8448
  test ! -e tls-cert.pem
  test ! -L tls-cert.pem
  scp root@"${VPS_B:?请先设置已核对的 VPS_B 地址}":/srv/mily-platform-e024/input/tls-cert.pem ./tls-cert.pem
  openssl x509 -in ./tls-cert.pem -noout -dates -fingerprint -sha256
)
```

Mac 与 VPS 第 5.2 步的证书 SHA256 指纹必须完全一致。若不一致，暂停访问并核对主机与证书。这里只复制 `tls-cert.pem`，私钥和账号材料始终留在 VPS。

## 6.2 前台启动

**终端一 · VPS**。本次最长运行一小时，无自动重启、无开机自启。

```bash
cd /root/mily-e024-input
python3 vps.py start
```

保持窗口打开。观察同一行 JSON 中的 `"event":"ready"`、`"origin":"https://127.0.0.1:8448"`、`"identityAvailable":true` 和 `"identityFailure":null`。如为 false，保留这一行，继续查状态和日志，先不要反复登录。前台没有返回 shell 提示符是预期行为。Ctrl-C 或 SSH 断开可能结束试运行。

## 6.3 建立 SSH 隧道

**终端二 · 在 Mac 新窗口执行**。这里同时打开第二个 VPS 登录会话和隧道。

```bash
ssh -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:8448:127.0.0.1:8448 root@"${VPS_B:?请先设置已核对的 VPS_B 地址}"
```

成功后终端二进入 VPS 的 root 提示符。保持这个窗口打开，关闭它会断开 Mac 的转发。无需改 nginx、防火墙或安全组。

## 7.1 核对服务、资源和 VPS 本地 HTTPS

**终端二 · 此时已在 VPS**。

```bash
cd /root/mily-e024-input
python3 vps.py status
systemctl status mily-platform-e024-run.service --no-pager
ss -H -ltnp '( sport = :8448 or sport = :3011 )'
curl --noproxy '*' --connect-timeout 5 --max-time 15 -fsS \
  --cacert /srv/mily-platform-e024/input/tls-cert.pem \
  -o /dev/null -w 'VPS HTTPS status=%{http_code}\n' https://127.0.0.1:8448/
free -m
```

核对 `phase=run` 的 `ActiveState=active`、`limitsVerified=true`、两个回环监听及 `VPS HTTPS status=200`。install、enrollment、init 是一次性单元，结束后 inactive 或 not-found 属正常现象。`liveHealth:not_checked` 表示助手仅查进程与资源。查看 `currentBytes`、`peakBytes`、`swapBytes` 和 `events` 中的 `oom`、`oom_kill`。出现 OOM 或持续资源压力时看护可能提前停止。

## 7.2 核对 Mac 访问和浏览器登录

**终端三 · Mac 本地**。

```bash
curl --noproxy '*' --connect-timeout 5 --max-time 15 -fsS \
  --cacert "$MILY_ROOT"/.local/e024-vps-public-8448/tls-cert.pem \
  -o /dev/null -w 'Mac HTTPS status=%{http_code}\n' https://127.0.0.1:8448/
```

看到 `Mac HTTPS status=200` 后，在独立测试浏览器配置中信任已核对的公有证书，仅用于本轮测试。测试结束后移除该信任。无需全系统信任该证书，也不要禁用 TLS 校验。

1. 打开 **https://127.0.0.1:8448/**。使用这个 IP 和端口，避免使用 localhost、VPS 公网 IP 或 8443。
2. 使用 `operator` 和第 5.3 步设置的密码登录。核对“已连接监控会话”和 `vite-ai / test`。
3. 分别打开“查看主机采集”和“查看服务与任务”。尚未接入真实采集时，未知或没有样本是合理结果。
4. 记录试运行时长、登录体验、资源峰值和异常。若需核对重启后状态，在第 8 步正常停止后保持隧道，再从第 6.2 步启动，跳过已有的第 6.3 步隧道，复查第 7 节。无需重新创建账号和初始化。

## 8. 停止与故障排查

**终端二 · VPS**。正常结束时先停 E024，再检查状态。

```bash
cd /root/mily-e024-input
python3 vps.py stop
python3 vps.py status
ss -H -ltnp '( sport = :8448 or sport = :3011 )'
```

预期 `"dataRetained":true`，run 单元不再 active，两个端口不再由 E024 监听。终端一返回命令提示符。完成检查后在终端二输入 `exit` 关闭转发。也可以在终端一按 Ctrl-C，随后到终端二确认停止。

**若某一步失败**，在任一空闲 VPS root 窗口查看最近记录。即使尚未建立 SSH 隧道，也可以登录 VPS 排查。

```bash
cd /root/mily-e024-input
python3 vps.py status
free -m
ls -lt /var/log/mily-platform-e024/
journalctl -u mily-platform-e024-enrollment.service -u mily-platform-e024-init.service \
  -u mily-platform-e024-run.service -n 60 --no-pager
python3 - <<'PY'
from pathlib import Path
from collections import deque
logs = Path('/var/log/mily-platform-e024')
for phase in ('enrollment', 'init', 'run'):
    latest = max(logs.glob('*-' + phase + '-*.jsonl'), key=lambda p:p.stat().st_mtime_ns, default=None)
    if latest:
        print(latest.name)
        with latest.open() as stream:
            print(''.join(deque(stream, maxlen=4)))
PY
```

| 看到的现象 | 下一步 |
| --- | --- |
| 已有配置、enrollment 或 instance | 暂停新建，先确认已成功到哪一步。只核对 site.json 或 5.4 的公开字段，不输出登录材料 |
| `Address already in use` | 在报错的那台机器重新检查监听。保留已有服务，不强行停止 |
| 终端一没有 ready 或身份不可用 | 记录首个错误和 identityFailure。应用日志主要在终端一，journal 可能只有 systemd 记录 |
| VPS 返回 200，Mac 连接失败 | 确认终端二未退出、Mac 的 8448 属于本次 ssh，客户端没有使用代理 |
| HTTP 421 或证书错误 | 核对 5.4 实例配置、地址、两端证书指纹和有效期，勿用 curl -k 跳过校验 |
| 资源拒绝、OOM 或服务提前退出 | 保存报告中的退出原因、峰值和 OOM 计数，先排查再决定是否重试 |

回传时只需脱敏的成功或错误行、ready 行、run 状态、两端 HTTP 状态、登录结果、内存和停止情况。不要发送密码、TLS 私钥、enrollment.json、Cookie、令牌或数据库文件。
