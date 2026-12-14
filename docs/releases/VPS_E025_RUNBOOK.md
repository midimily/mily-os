# E025 · 用独立域名直连监控平台

目标为 VPS B，Debian 12 amd64，沿用 E024 上的账号、业务范围、撤权记录和监控数据。访问地址为 [https://mily.midimily.com:8447/](https://mily.midimily.com:8447/)，必须带端口。Mily OS 自己处理 TLS，不依赖 nginx 或浏览器 SSH 隧道。内部 workerd 只绑定 `127.0.0.1:3011`。本轮不操作 VPS A。

本次签名版本为 `0.1.0-alpha.1-test.e025`，发布编号 `e025-ac9e0953c7ba72ed77d31533`。它是低配常驻测试版，实际发布状态见[验收记录](../acceptance/P0_E025_2026-12-14.md)。本机跨架构 QEMU 的 900 MiB 功能回归已通过，512 MiB 启动曾触发 OOM。原生 VPS 的实际占用还需观察。仅适用于从 `e024-a3973327e68936685c942f8c` 的 `127.0.0.1:8448` 实例升级。保留原有 8443 服务。E024 即使已到一小时期限，也无须先启动或重新初始化。

> 用户已反馈 E025 在 VPS B 跑通。已运行的实例直接看[第 4 节](#4-检查状态及首次登录)。以下签发与安装流程供首次升级或排障时使用。

## 1. 在 Mac 发布

Mac 端的目标配置位于仓库根目录下的 `.local/e025-ssh/target`。当前开发机已从原发布脚本迁入，无需重填。新开发机应从受信任的运维记录核实 VPS B 的公网 IPv4 与 ED25519 主机公钥指纹，在该文件写一行 `<IPv4> SHA256:<43 个字符的公钥指纹>`，用一个空格分隔。文件归当前用户所有、权限 0600，不用软链接。另须核对本机 `known_hosts`，不能只依据网络扫描结果信任新主机。

构建和发布共用此配置。构建时仅把 IPv4 写入待签名的检查程序，发布时仍逐项核对 SSH 主机指纹。已签名包的目标固定，修改本机配置不会改写旧包。E026 整理后重新构建会记录新的来源摘要和发布编号，原 E025 制品保持原样。

先确认允许的访问范围。平台会绑定全部 IPv4 接口的 8447。若云防火墙和主机防火墙都允许任意来源，登录页和受认证的接收端会对全网可达。试用期间建议仅允许管理员出口 IPv4 的 TCP 8447，接入采集端时再按需增加其出口。无需开放 3011、8448 或调整 443。脚本不改防火墙、代理、DNS 或其他网站。

打开 **Mac 本地终端**，保留已有的远程 shell，执行整个命令块。密码仅在本机 SSH 提示时输入一次，不写入脚本或聊天。

```bash
# 在 mily-os 仓库根目录执行
bash scripts/release/e025/publish.sh
```

- 若已有项目专用 `.local/e025-ssh/control` 连接，脚本会复用它。普通登录窗口没有可复用的套接字时，脚本新建一条临时 SSH 连接，结束时关闭自己创建的连接。`--batch` 仅适合已授权非交互登录或已连接的复用通道。
- Mac 使用 Python 3、OpenSSH 和 OpenSSL 3，先校验发布公钥指纹、清单与归档签名，再核对本机已知的 VPS SSH 主机密钥。遇到指纹变化就停止，通过 VPS 控制台独立核对，勿关闭校验。
- 自动从 `artifacts/e025-direct/` 上传六个文件到终端输出的 `/root/mily-e025-input.<随机串>/`，其中包括 `mily-os-platform_0.1.0-alpha.1-test.e025_linux_amd64.tar.gz`、对应 `.sig`、`test-signing-public.pem`、`release-index.json`、`SHA256SUMS` 和 `SHA256SUMS.sig`。不要上传展开目录、签名私钥、Mac 凭据或旧实例。
- VPS 核对六个文件、Ed25519 签名、发布编号、归档路径和权限，再解包检查内部清单。随后检查目标主机、DNS、内存、磁盘、证书和既有安装。失败时要看具体步骤。SSH 认证失败时尚未上传，缺证书时尚未停止 E024。
- 成功要同时看到远端 `identityReady:true`、`https:200`、`installed:true`、`autostart:true` 和 Mac 的 `Mac verified HTTPS certificate and HTTP 200`。同版已安装时重跑只复核现状。公网检查失败时远端可能已经启动，先做第 4 节检查。

VPS 端仅需 Debian 自带的 systemd、cgroup v2、Python 3.11、OpenSSL 3、系统 CA、curl、iproute2、util-linux、运行库及 E024 的 `mily-platform` 服务账号。不在 VPS 上编译，不需要 SDK、pnpm 或 GitHub 访问。

## 2. 如果 VPS 还没有可信证书

可先在已有的 **VPS root 终端** 做只读核对。仅列出证书有效期和 DNS 名称，不输出私钥。

```bash
getent ahostsv4 mily.midimily.com
ss -H -ltnp '( sport = :8447 or sport = :8448 or sport = :3011 )'
command -v certbot acmetool
for cert in /etc/mily-os/tls/mily.midimily.com/fullchain.pem /etc/letsencrypt/live/mily.midimily.com/fullchain.pem /var/lib/acme/live/mily.midimily.com/fullchain /var/lib/acme/live/mily.midimily.com/fullchain.pem
do
  if test -f "$cert"
  then
    printf '%s\n' "$cert"
    openssl x509 -in "$cert" -noout -dates -ext subjectAltName
  fi
done
```

A 记录应直指 VPS B 的 IPv4。只支持 IPv4，此版检查拒绝其他地址或 AAAA 记录。域名如经 CDN，须确保实际方案符合直连条件。公网 8447 已有监听时先辨认归属。不要停止不相关的站点或替换其他域名的证书。

证书按下表从上往下选。首先发现的来源不完整或无效会停止，不会悄悄改用其他来源。

| 来源 | VPS 目录 | 证书和私钥 |
| --- | --- | --- |
| 人工交付 | `/etc/mily-os/tls/mily.midimily.com/` | `fullchain.pem` 和 `privkey.pem` |
| Certbot | `/etc/letsencrypt/live/mily.midimily.com/` | `fullchain.pem` 和 `privkey.pem` |
| acmetool | `/var/lib/acme/live/mily.midimily.com/` | `fullchain` 和 `privkey`，也接受两者都带 `.pem` |

证书须有 `mily.midimily.com` 或 `*.midimily.com` 的 DNS SAN，当前有效，提供叶证书和完整中间链，匹配未加密的 PEM 私钥，通过 Debian 系统 CA 的服务器用途验证。E024 的回环自签证书不可复用。人工目录须为 root 所有、0700，私钥 0600。不要放一份过期的人工副本挡住已有的托管证书。

**首选沿用现有 ACME 客户端和自动续期机制。** 如果不方便使用 80／443，可选 DNS-01。通过 DNS 提供商的自动化插件或受限权限的验证记录完成，避免将域名全局管理密钥交给应用。原理见 [Let's Encrypt 验证方式](https://letsencrypt.org/zh-cn/docs/challenge-types/)。

### 2.1 已由 acmetool 使用 80 端口的 VPS

当前 VPS 的 443 正由 nginx 提供给既有站点，80 由 acmetool 监听。保留这两个进程和邮件域名。在 VPS root 的 Bash 里先确认监听方式、续期身份和目标目录。`acmetool.timer` 未激活时，另查既有 cron 等续期调度，80 上有进程不代表已配置自动续期。

```bash
ps -C acmetool -o args=
stat -c '%U:%G %a %n' /var/lib/acme /var/lib/acme/desired
systemctl show acmetool.service -p LoadState -p User
systemctl is-active acmetool.timer
ls -1 /var/lib/acme/desired/
```

适用条件为 80 上的命令含 `redirector`，HTTP-01 的公网 80 可达，既有状态目录为 `/var/lib/acme`，由 root 管理，且使用已有账户与内建 HTTP 验证。系统服务的 `User=` 为空表示默认 root，还要结合目录属主及实际续期任务判断。若现有客户端依赖自定义验证钩子、其他用户或其他状态目录，先按该站点现有机制核实。已有多个涉及本域名的证书目标时，先核对目标归属。不要运行 quickstart 或停掉现有服务。

首次签发使用下段。它会把监控域名加入持久的证书目标，并为本次命令指定临时空钩子目录，避免执行现有服务的重载脚本。只请求更新匹配的独立目标。共享状态下 acmetool 仍会维护 live 链接，日后原定时任务仍依原钩子运行。操作依据为 [Debian 12 acmetool 手册](https://manpages.debian.org/bookworm/acmetool/acmetool.8.en.html) 和 [acmetool 证书与钩子指南](https://hlandau.github.io/acmetool/userguide)。

```bash
(
  set -euo pipefail
  domain=mily.midimily.com
  hooks=$(mktemp -d /run/mily-e025-hooks.XXXXXXXX)
  trap 'rmdir "$hooks"' EXIT
  unset ACME_HOOKS_DIR
  acme=(/usr/bin/acmetool --batch --state=/var/lib/acme --hooks="$hooks")
  "${acme[@]}" want --no-reconcile "$domain"
  shopt -s nullglob
  targets=(/var/lib/acme/desired/"$domain"-*)
  if (( ${#targets[@]} != 1 )) || [[ ! -f "${targets[0]}" || -L "${targets[0]}" ]]; then
    echo '未找到唯一的独立证书目标，请停止并核对 desired 目录'
    exit 1
  fi
  "${acme[@]}" status | grep -F "Target($domain;"
  "${acme[@]}" reconcile "${targets[0]}"
  openssl x509 -in "/var/lib/acme/live/$domain/fullchain" -noout -dates -ext subjectAltName
)
```

目标文件名带随机后缀，不能把域名当作目标文件名传给 `reconcile`。若目标不唯一、申请失败或没有看到域名及有效期，先检查错误，不要循环向 CA 重试。首次申请失败也可能已经保存了目标。只展示错误摘要，不复制账户文件或私钥。不要把邮件证书链接到监控域名。证书就绪后跳至第 2.3 节。

### 2.2 没有现成的 ACME 配置

若没有既有签发配置，且可以操作 DNS，可用以下手动方案完成第一次试用。仅在选择 Certbot 且尚未安装时执行安装，不变更 nginx。申请时在 VPS 上自行确认 CA 账户及条款。

```bash
command -v certbot || (apt-get update && apt-get install -y certbot)
certbot certonly --manual --preferred-challenges dns --cert-name mily.midimily.com -d mily.midimily.com
```

按终端提示添加 TXT 到 `_acme-challenge.mily.midimily.com`，保留其他验证记录。在 Mac 用 `dig +short TXT _acme-challenge.mily.midimily.com` 确认该值已经能查到，再在 VPS 回车。签发后仅清理本次新增的 TXT。无自动验证钩子的手动模式每次续期都需要人工操作，见 [Certbot 手册](https://eff-certbot.readthedocs.io/en/stable/using.html#manual)。长期使用前请配置自动验证和续期。

### 2.3 在已验签的目录继续

若已看到 `Verified E025 package e025-ac9e0953c7ba72ed77d31533` 且仅因缺证书停止，直接复用同一已验签目录，避免再上传 91 MiB。请使用当次终端显示的完整目录，不能通配选择较旧的包。已上传的目录不存在时，可重跑第 1 节。

```bash
(
  set -eu
  read -r -p '粘贴当次 /root/mily-e025-input. 后接随机串的完整目录路径 > ' stage
  [[ "$stage" =~ ^/root/mily-e025-input[.][0-9a-f]{24}$ ]]
  cd "$stage/E025"
  /usr/bin/python3 -I -B ./certificates.py check
  /usr/bin/python3 -I -B ./deploy.py apply
)
```

## 3. 自动切换会做什么

1. 现场准入保留物理内存至少 900 MiB，MemAvailable 和剩余 Swap 各至少 256 MiB，内存与 I/O PSI full avg10 均低于 20，`/srv` 和 `/opt` 各检查至少 1 GiB 可用。资源门槛不代表长期容量验收。
2. 安装到只读程序目录 `/opt/mily-os/e025`，同步可信证书到 `/etc/mily-os/e025-tls/current`。准备 systemd 单元，拒绝覆盖其他构建或陌生服务。不改已签名 E024 程序。
3. 只在匹配先前受控试运行单元时停止 E024，短时中断。以 `mily-platform` 持有离线锁，检查数据库版本和完整性，在 `/srv/mily-platform-e025/instance` 创建新实例。保留原 `/srv/mily-platform-e024/current/instance`，迁移账号、授权、撤权、密钥、接收与监控数据，旧网页会话和票据全部失效。
4. 启动 `mily-platform-e025.service`，按当前 systemd invocation 核对 buildId、域名与身份就绪，确认双端口绑定并用系统 CA 校验本机 HTTPS 200。成功后启用开机自启及证书同步定时器。新服务无一小时限制，故障后等待 15 秒再启动，5 分钟最多启动 3 次。应用 cgroup 的 MemoryHigh、MemoryMax、MemorySwapMax 各 512 MiB，CPUQuota 100%，TasksMax 256。
5. 启动或本机校验失败时，脚本尝试停用新服务、回写最新兼容数据，并在原服务此前运行时尝试恢复原限时看护。若数据锁、日志文件或一致性检查失败，会停下保留现场。Mac 最后的公网验证在切换完成后执行，失败不会自动回滚。

## 4. 检查状态及首次登录

在 **VPS root 终端** 执行。无需重新初始化账号。

```bash
python3 -I -B /opt/mily-os/e025/deploy.py status
systemctl is-enabled mily-platform-e025.service mily-platform-e025-tls.timer
systemctl status mily-platform-e025.service --no-pager
systemctl list-timers --all mily-platform-e025-tls.timer
journalctl -u mily-platform-e025.service -b -n 35 --no-pager
ss -H -ltnp '( sport = :8447 or sport = :3011 )'
curl -q --noproxy '*' --resolve mily.midimily.com:8447:127.0.0.1 --connect-timeout 5 --max-time 15 -fsS -o /dev/null -w 'VPS HTTPS=%{http_code}\n' https://mily.midimily.com:8447/
free -m
cat /sys/fs/cgroup/system.slice/mily-platform-e025.service/memory.events
```

预期为 `0.0.0.0:8447`、`127.0.0.1:3011`，两个单元均为 enabled，运行服务 active，身份就绪为 true，HTTPS 200。若内核退出后记录 `identity_unavailable`，即使网页还返回 200，也按身份降级处理。若日志已轮换无法确认 ready，状态检查也不能算通过。

在 **Mac 本地终端** 直接检查域名，不使用 SSH 转发，不使用 `-k`。

```bash
curl -q --noproxy '*' --connect-timeout 5 --max-time 20 -fsS -o /dev/null -w 'Mac HTTPS=%{http_code}\n' https://mily.midimily.com:8447/
```

用浏览器打开 [监控首页](https://mily.midimily.com:8447/)，使用原内部账号登录，核对授权范围和退出。若沿用 E024 手册示例，账号为 `operator`，范围为 `vite-ai/test`。不要发送密码、Cookie、installation token 或私钥。零样本、未接入和过期不能当作业务健康。单客户端每分钟最多 5 次登录，应用另有限制。实例内 `https-audit.jsonl` 保存有限的登录和证书更新记录，当前及轮换文件各最多 512 KiB。

本机 200、Mac 超时，核对主机和云平台对 TCP 8447 的来源限制及 DNS。421 先核对域名和端口，403 检查同源请求，429 暂停重复登录。证书错误必须检查域名、有效期和中间链。

## 5. 续期、停机及回退

现有证书签发程序负责续期。E025 的 systemd 定时器每天四次校验证书来源并原子同步，服务每分钟检查一次，错误配对保留上次有效上下文。旧证书过期时拒绝继续使用。续期后可以手动触发同步，约一分钟后再次从 Mac 验证。

```bash
systemctl start mily-platform-e025-tls.service
journalctl -u mily-platform-e025-tls.service -n 15 --no-pager
python3 -I -B /opt/mily-os/e025/certificates.py check
```

临时停止用 `systemctl stop mily-platform-e025.service`，恢复用 `systemctl start mily-platform-e025.service`。若需要禁止重启后自启，使用 `systemctl disable --now mily-platform-e025.service mily-platform-e025-tls.timer`。排查启动频率限制后可执行 `systemctl reset-failed mily-platform-e025.service` 并按需恢复启用。

**只有决定回退时才执行下段。** 它会停止 8447，将最新 E025 状态写回一份新 E024 实例，同时保留先前的 E024 和 E025 数据。仅确认看到 `restored` 为 `E024` 后才单独启动旧试运行。不要直接启动旧数据副本，以免恢复已经撤销的权限。

```bash
python3 -I -B /opt/mily-os/e025/deploy.py rollback
```

```bash
cd /root/mily-e024-input &&
python3 vps.py start
```

此时恢复 E024 原有的 8448 回环、原证书和最长一小时看护，旧命令需保留前台，访问见[原 8448 手册](VPS_PREBUILT_8448.md)。准备再次升级时，先核对 `/opt/mily-os/e025-transition.json` 与服务状态。已回退为 `rolled_back` 时，可在 VPS 执行 `python3 -I -B /opt/mily-os/e025/deploy.py rearm` 归档停用实例，再按第 1 节发布。异常中断在 `switching` 且尚无 E025 实例时，核实原实例完好、所有 E025 单元均停用后也可用 `rearm`。若已有实例且两边未同时运行，先核实迁移阶段，按 `rollback` 保留最新数据。遇到非空 WAL、journal、数据库校验异常或版本不符时，保留两边实例和所有旁文件，停止写入，先在隔离副本恢复和核验，切勿删除日志、覆盖数据或手改状态标志。
