# E028 · 微搭AI接入前的双机只读检查

2026-12-15，适用范围为 VPS A（微搭AI，Debian 13 amd64）与 VPS B（米立AI E025，Debian 12 amd64）。对应[产品计划](../plans/VITE_AI_PRODUCT_ONBOARDING.md)。**先检查 B，后检查 A。只做诊断，不安装服务、不登记或授权产品、不发送样本。**

若主机视图显示 `0/5`，先看接入状态和每项原因。“未接入”表示该业务和环境缺少采集器登记。“已登记”时再区分缺少样本和样本过期。见[E025 五种状态对照](../acceptance/P0_E028_2026-12-16.md#e025-离线对照)。

Mac 交付目录 `artifacts/e028-inspect/`。两台机器用同一份包，各自只运行对应入口。无需 Git、pnpm、SDK 或新的常驻服务。A 用现有 `/usr/bin/node`（本机按 Node 22.22.3 验证），B 用 Debian 12 自带 Python 3.11 和 SQLite。验签用 OpenSSL 3。没有相应运行时先停止并记录，勿改动线上应用的运行环境。

## 按主机执行的顺序

Mac Studio 的 `.local/e028/field/` 内提供了按角色和 IP 命名的两份现场手册及同名 Bash 脚本。带 IP 的文件只在本机保存。使用现场脚本时，在 Mac 逐步调用对应脚本即可，不用再执行下方的手工上传和验签。也可以直接使用本页的通用手工流程。两台主机虽然使用相同的目录名，但文件和 SSH 会话彼此独立。

| 顺序 | 操作位置 | 现场脚本参数 | 使用通用手工流程时的操作 | 继续条件 |
| --- | --- | --- | --- | --- |
| B1 | Mac → 米立AI平台 B | `upload` | 第 1 节只填 B，B 登录后执行第 2 节 | Debian 12 amd64，已有 `/opt/mily-os/e025/release-index.json`。之前已传完整包的主机跳过上传 |
| B2 | B | `check operator` | 第 3 节，用实际米立AI内部账号名替换示例 | 保存 B 结果。仅有 `test_only` 时可以独立盘点 A，保留 B 实例 |
| A1 | Mac → 微搭AI业务 A | `upload` | 回到 Mac，重复第 1 节只填 A，A 登录后执行第 2 节 | Debian 13 amd64，核实业务目录 `/opt/viteai-product`。不可沿用 B 解包目录 |
| A2 | A | `inventory` | 第 4 节默认检查 | 先保存 A 结果。仅在服务运行且确认唯一回环端口后继续 A3 |
| A3 | A | `product` | 第 4 节单端口检查 | 检查服务归属、live、ready。端口有歧义时停止，不逐个试探 |
| A4、A5 | A | `summary`、`egress` | 第 4 节可选检查 | 分别确认允许读取摘要和发起到 B 的 TLS 握手。可以独立跳过 |

现场脚本以 `root` 连接，使用 Mac 已信任的 SSH 主机密钥。若现有登录方式或安装路径不符，先核对运维配置，勿为诊断启用新的 root 登录或创建空目录冒充业务安装。每次执行诊断均重新验签。结束后按第 5 节分别保存结果。

## 1. 在 Mac 上传

在已获准进行现场核对时执行。每次只选一台。使用已核实 SSH 主机密钥的管理连接，按提示输入 SSH 主机名或已有 SSH 别名。仅复制下面四个文件，不上传源码仓库、私钥、令牌或数据库。新建的输入目录若存在就停止，已上传后可直接从第 2 节复核。

```bash
(
  set -euo pipefail
  cd artifacts/e028-inspect
  read -r -p '目标 VPS 的 SSH 主机名或别名 > ' target
  [[ "$target" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]]
  ssh -o StrictHostKeyChecking=yes "root@$target" 'umask 077; mkdir /root/mily-e028-input'
  scp -o StrictHostKeyChecking=yes mily-os-e028-inspect.tar.gz \
    mily-os-e028-inspect.tar.gz.sig test-signing-public.pem SHA256SUMS \
    "root@$target:/root/mily-e028-input/"
)
```

## 2. 在目标 VPS 验签与解包

以下各节用 **Bash**。每台主机在自己的 root 终端执行此块，后续保留同一终端。目录由 `mktemp` 新建，里面只有经过核对的工具源码。验签失败时不继续。输入目录中的 SHA256SUMS 供对照，核验使用下方独立给出的固定摘要和测试签名公钥指纹。

```bash
unset E028_DIR
E028_DIR=$(
  set -euo pipefail
  umask 022
  cd /root/mily-e028-input || exit 1
  archive=mily-os-e028-inspect.tar.gz
  expected=b7d65d144714783735a0dbede7c98b9de057c78c8d4b87e5099ab82145738d22
  pin=37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160
  printf '%s  %s\n' "$expected" "$archive" | sha256sum -c - >&2 || exit 1
  actual=$(openssl pkey -pubin -in test-signing-public.pem -outform DER | sha256sum | awk '{print $1}') || exit 1
  test "$actual" = "$pin" || exit 1
  openssl pkeyutl -verify -rawin -pubin -inkey test-signing-public.pem \
    -in "$archive" -sigfile "$archive.sig" >&2 || exit 1
  d=$(mktemp -d /var/tmp/mily-e028.XXXXXXXX) || exit 1
  tar --no-same-owner -xzf "$archive" -C "$d" || exit 1
  test -f "$d/E028/deploy/e028/inspect_b.py" || exit 1
  test -f "$d/E028/deploy/e028/inspect-a.mjs" || exit 1
  printf '%s\n' "$d/E028"
) && printf 'Verified E028 directory = %s\n' "$E028_DIR"
```

必须看到 `Verified E028 directory`。切换终端后重新验签即可。诊断程序自身仅输出 JSON，不落地原始业务日志或凭据。上传及解包会占用少量临时磁盘。

## 3. 仅在 VPS B 执行

用 E025 已有的内部管理账号名。如果不是原示例账号，请在下面替换 `operator`。无需密码、Cookie 或令牌。检查在运行中的实例上执行，无需停机或重跑 init。它默认在本机用合法域名与系统 CA 验证 `127.0.0.1:8447`，不经代理，不做外部请求。

```bash
(
  : "${E028_DIR:?请先按第 2 节验签}"
  /usr/bin/python3 -I -B "$E028_DIR/deploy/e028/inspect_b.py" --account operator
  printf 'B diagnostic exit=%s\n' "$?"
)
```

| 字段或结果 | 解释与处理 |
| --- | --- |
| `release.state=matched` | 发布索引摘要对应 `e025-ac9e0953c7ba72ed77d31533`，迁移状态 active 且数据指针一致。只核对发布身份，完整包验签另见 [E025 手册](VPS_E025_RUNBOOK.md) |
| `identityEvent=reported_ready`、`localHttps=verified_200` | 当前 systemd 启动批次最近 40 条日志中有对应版本的就绪证据，监听符合预期，本机 TLS 与首页通过。日志轮换会造成 `not_observed`，登录和公网可达仍需单独核对 |
| `scope.state=test_only` | 当前只发现微搭AI测试范围，保留原数据，等待 E029 增量登记生产范围 |
| `production_missing`、`account_missing`、`grant_missing`、`account_disabled`、`revocation_pending` | 分别核实是否缺生产范围、账号、授权、账号已停用或撤权未完成。此时不读取接收配置和计数 |
| `grant_present` | 当前指定账号在库内有生产授权记录。二次核对丢失或授权版本变化时丢弃接收结果。无浏览器登录验证 |
| `receiver.state=not_installed` 或 `plan_missing` | 下一步登记安装或补计划。E028 不自动修改 |
| `matched`、`plan_conflict`、`hostTtlMatches=false` | 既有安装需复用或核对差异，禁止重复登记。比较的是 E027 候选策略，实际阈值仍需确认 |
| `revoked_slot_occupied`、`duplicate_installation`、`duplicate_plan` | 保留撤销和冲突记录，停止自动接入，需受审计的轮换或修复 |
| `busy`、`wal_not_live`、`unsafe_file`、`unsupported_schema` | 不创建缺少的库或辅助文件，不擅自迁移。核对运行状态、文件属主和版本后再查 |
| `capacity`、`storage` | 显示本安装两路剩余行数、按页限额估算的可复用空间、所在卷可用空间。每路 5,000 条，60 秒间隔不足七天。该上限等待 E031 处理，不能据此批准长期运行 |

固定读取 E025 目录下的当前发布指针、身份 v5 和接收 v2 元数据。SQLite 使用 `mode=ro`、`query_only` 和短只读事务，使用已有 WAL 读取最新提交，遇忙或不完整的辅助文件返回缺口。不会输出账号、安装 ID、凭据摘要、业务样本正文、完整计划或日志。

### 3.1 B 本机 200，Mac 连接超时

保留现有 E025 和 E028 输入。无需重新上传、安装、初始化或重启。以下两项独立核对。当前实例只有 `test_only` 时，尚未查到生产范围，诊断会在核对账号和接收计划前返回。此时更换账号重试无法补齐生产范围。

**Mac 本地终端**在仓库根目录运行。使用原 E025 的 `.local/e025-ssh/target`，只取目标 IPv4，不登录 SSH。工具检查本机域名解析，分别按正常解析与固定 IPv4 请求首页一次，均保留域名、TLS 校验和 8447 端口，不使用代理、不跟随跳转、不发送凭据。只输出一行摘要。

```bash
python3 -I -B scripts/release/e028/public_b.py
```

| 结果 | 进一步核对 |
| --- | --- |
| `resolver=target_only`，两路均为 `curl=0`、`http=200`、`peer=target` | 本次 Mac → B 首页通过。单独验证登录，不能据此判断 A 到 B 的网络 |
| `resolver=unexpected_addresses` 或普通路径失败而 `fixedIPv4` 成功 | 核对 Mac 实际解析、A／AAAA 记录、代理和 VPN。E025 预期仅有 B 的一个 IPv4。两次请求发生在不同时间，偶发超时也可能造成差异 |
| 两路均 `curl=28`、`http=000`、`tcpSec=0` | 未观测到 TCP 建连完成。核对当前 Mac 出口到 B 的 TCP 8447、Vultr 上实例关联的入站策略及 B 主机防火墙的来源限制。可在另一条已获准的网络对比。SSH 可用只说明 SSH 路径通过 |
| `tcpSec>0`、`tlsSec=0` | 连接后尚未确认 TLS 完成。若 `curl=60` 核对证书链、域名、系统时间和受信任的 CA。不要跳过 TLS 校验 |
| `http` 有非 200 响应 | 已得到 HTTP 响应，按实际状态码处理。不要把 `000` 当作服务器返回码 |

时间字段为从请求开始到对应阶段完成的累计秒数。退出 2 表示至少一项未确认。没有证据时不要直接改 DNS、停防火墙、开放全部来源或公开 3011。

**VPS B 的 root 终端**在 `identityEvent=not_observed` 时执行已安装的状态命令。该命令核验安装文件，查看当前启动批次仍保留的日志，并复查监听和本机 HTTPS。E028 的近期窗口只有 40 条。

```bash
/usr/bin/python3 -I -B /opt/mily-os/e025/deploy.py status
```

看到 `identityReady=true`、`https=200` 时保留为额外证据，登录仍待验证。若报 `Service or identity did not become ready`，保持待核对。原日志缺失、身份降级等都可能造成检查不通过。状态命令的错误前缀 `E025 stopped` 表示命令退出，`status` 分支不会停服。只回传状态摘要和错误短句，无需完整 journal。

### 3.2 Mac 两路均未建立 TCP 连接

在 Mac 仓库根目录执行下列两种方式之一。沿用 E025 的目标 IPv4、SSH 主机密钥指纹和本机已信任记录，直接 SSH 登录 B。脚本通过标准输入发送固定的[只读检查程序](../../scripts/release/e028/ingress_b.py)，不重传安装包。仅在已获准管理 B 的终端运行。遇到密钥或版本不匹配先停下核实。

只查 B 当前状态时执行以下命令。它包含上节的 E025 `status`，额外独立检查监听、回环 HTTPS 和防火墙摘要。不会发起 Mac 到 8447 的请求。

```bash
bash scripts/release/e028/ingress-b.sh
```

若允许在 B 短时观察本次 SSH 对端和 B 本机 8447 的 TCP 握手，可直接用下面这一条代替。B 已有 tcpdump 和 timeout 时，最多观察 10 秒、24 条匹配报文，Mac 在观察就绪后只发一次固定 IPv4 的 HTTPS 首页请求。只输出计数，不保存报文，不输出来源、规则全文或业务内容。不会安装软件、改规则或重启服务。

```bash
bash scripts/release/e028/ingress-b.sh --syn
```

先看 `listener8447=expected`、`localHttps=200` 和独立的 `identity=reported_ready`。若身份未确认，保留 `unconfirmed`，不等同于身份故障。若监听或本机检查失败，先处理 B 端服务。防火墙字段为默认策略和部分规则提示，单条 ALLOW、默认 DROP 或工具缺失均不足以判定最终访问权限。云侧规则需在 B 的云控制台单独核对。

在 `observation=ssh_peer_only` 且本轮 Mac 请求仍未建立 TCP 连接时结合以下结果判断。计数包含重传。先核实 SSH 和 HTTPS 使用相同出口、目标接口及无跳板转发，否则可能漏计。脚本退出只表示检查结束，不能代替公网验收。

| 观察结果 | 下一步 |
| --- | --- |
| `synIn=0`，`synAckOut=0` | 此窗口未见匹配请求。核对 Mac 出口、VPN 分流、路由和 Vultr 实例实际关联的防火墙组是否允许管理员出口 IPv4 到 TCP 8447。不能仅据此判定云防火墙拦截 |
| `synIn>0`，`synAckOut=0` | 匹配的请求已到 B，未见相应握手回复。重点核对 B 本机入站策略、监听、返回路径 |
| 两项均大于零 | B 侧观察到双向握手信号，仍不能证明 Mac 收到回复。结合本次 curl 结果检查返回路径和客户端网络 |
| `tool_missing`、`no_ipv4_session`、`listener_unconfirmed`、`unavailable` | 缺少握手证据，保留状态摘要即可。不要自动安装工具或扩大观察范围 |

仅回传 JSON 及两行 `Mac` 结果。若本次 HTTPS 已返回 200，再按第 3.1 节复核常规解析路径。A 的独立盘点无需等待 B 的公网访问恢复。

### 3.3 B 已观察到 SYN，UFW 默认拒绝入站

适用条件为 B 的监听符合预期、本机 HTTPS 200、`synIn>0`、`synAckOut=0`。首先核对 B 主机入站规则。计数可能含重传，`ufw8447Actions` 仅提取部分显式规则，不能证明是哪一条规则拦截。Mac 上的两个诊断命令均使用 [curl 的 --noproxy](https://curl.se/docs/manpage.html#--noproxy) 绕过应用代理。若浏览器经过代理，它可能使用另一出口。不要为了浏览器放行未知代理节点。

**以下属于管理员可选的网络变更，E028 诊断不会执行。** 仅当该管理出口已获准访问 B，且来源稳定、可信时采用。用 Mac 直连 B 的 root SSH，保留该窗口。避免使用跳板、公共代理或共享出口。按 [OpenSSH 的 SSH_CONNECTION 定义](https://manpages.debian.org/bookworm/openssh-client/ssh.1.en.html#SSH_CONNECTION) 读取当前连接的两端。先在 **B 的 Bash** 核对地址和现有规则，不回传 IP 或完整规则表。

```bash
read -r ADMIN_IP ADMIN_PORT B_IP SSH_PORT <<< "${SSH_CONNECTION:-}"
printf '管理来源 %s → B %s TCP 8447\n' "$ADMIN_IP" "$B_IP"
ufw status numbered
```

确认目标地址就是所管理的 B，来源为本次 Mac 直连出口。检查是否已有等价规则或更早的拒绝规则。若已有冲突请先核对归属，不要直接插入到规则首位。若来源、目标或授权不明确，停在上一步。

若确定要增加这条持久规则，在 **B 同一窗口** 执行。按 [Debian 12 UFW 手册](https://manpages.debian.org/bookworm/ufw/ufw.8.en.html) 先做语法预演，输入 `ALLOW` 后才追加一条限定单个 IPv4 来源、B 的 IPv4 目标、TCP 8447 的入站规则。此规则无自动到期时间，不改默认策略，不调整 SSH、3011、VPS A 或云防火墙。

```bash
(
  set -eu
  test -f /opt/mily-os/e025/release-index.json
  read -r src sport dst dport <<< "${SSH_CONNECTION:-}"
  [[ "$src" = "${ADMIN_IP:?请先核对管理来源}" && "$dst" = "${B_IP:?请先核对目标}" ]]
  /usr/bin/python3 -I -B -c 'from ipaddress import IPv4Address; import sys; sys.exit(0 if all(IPv4Address(v).is_global and not IPv4Address(v).is_multicast for v in sys.argv[1:]) else 1)' "$src" "$dst"
  LC_ALL=C ufw status | grep -Fx 'Status: active'
  rule=(allow in proto tcp from "$src" to "$dst" port 8447 comment mily-e028-mac)
  ufw --dry-run "${rule[@]}" >/dev/null
  printf '即将允许 %s → %s TCP 8447\n' "$src" "$dst"
  read -r -p '确认仅新增上述规则请输入 ALLOW，其他输入取消 > ' confirm
  [[ "$confirm" = ALLOW ]] || exit 0
  ufw "${rule[@]}"
  ufw status numbered | grep -F 'mily-e028-mac'
)
```

**Mac 另开本地终端**，回到项目根目录运行 `python3 -I -B scripts/release/e028/public_b.py`。正常域名与固定 IPv4 均应得到 `curl=0`、`http=200`、`peer=target`。随后用浏览器核对登录和退出。若只有浏览器失败，检查该域名是否走代理。若仍超时，保留原 SSH 会话，复查第 3.2 节和 B 上更早的过滤规则，不扩大放行范围。

**需要回退时**，仅在确认本次确实新增了规则后，重新执行 `ufw status numbered`，核对注释 `mily-e028-mac`、原来源、原目标和端口。用 `ufw delete 编号` 将“编号”替换为本次查到的整数，核对提示再确认，最后重查规则。若出口发生变化，也应清理失效的旧授权。不要删除原有规则。

## 4. 仅在 VPS A 执行

在 A 的 root 终端先做默认检查。它只读主机资源、固定的微搭AI发行清单和三个源文件摘要，以及 `viteai-product.service` 的限定 systemd 字段。默认不请求 HTTP，不访问任务文件，也不连接 B。

```bash
(
  : "${E028_DIR:?请先按第 2 节验签}"
  /usr/bin/env -i PATH=/usr/bin:/bin LANG=C.UTF-8 \
    /usr/bin/node "$E028_DIR/deploy/e028/inspect-a.mjs"
  printf 'A inventory exit=%s\n' "$?"
)
```

如已确认允许检查 Product 回环端口，输入这台主机的实际端口。现场脚本的 `inventory` 会额外从本机监听表中匹配 `viteai-product.service` 的 MainPID，只有一个符合范围的 IPv4 回环端口时才显示 `Product loopback candidate`。手工执行默认 Node 命令只输出诊断 JSON，端口由业务维护人确认。部署模板的 3002、默认配置的 3001 与旧示例的 3000 都不能直接当成现场事实。脚本只核对给定的一个端口，要求唯一绑定在 127.0.0.1，进程归属与该服务 MainPID 相符。验证失败不发 HTTP。核对成功后只 GET 固定 live，确认 Product 特征后再 GET ready，不登录、不跟随重定向。两次请求后复查进程及绑定。

```bash
(
  : "${E028_DIR:?请先按第 2 节验签}"
  read -r -p '已确认的 Product 回环端口 > ' product_port
  /usr/bin/env -i PATH=/usr/bin:/bin LANG=C.UTF-8 \
    /usr/bin/node "$E028_DIR/deploy/e028/inspect-a.mjs" --port "$product_port"
  printf 'A product exit=%s\n' "$?"
)
```

按已确认范围在最后一条 Node 命令末尾附加下列选项。可以组合。无需为验收打开任务或创建模拟摘要。

| 选项 | 额外检查 |
| --- | --- |
| `--task enabled` 或 `--task disabled` | 记录维护人已确认的审批提醒开关。未指定显示 unknown。人工声明和真实心跳独立，关闭但有新鲜摘要时提示冲突 |
| `--summary` | 只检查 `/var/lib/viteai-monitor/approval-notice.json` 的固定格式、时间、字段可用性。缺失、错任务、过期、时钟异常和缺成功记录分别报告。当前业务生产者尚未交付 |
| `--egress` | 仅在已获准进行出口验证时使用。向 `mily.midimily.com:8447` 建立一次 IPv4 TLS 连接，校验证书后断开。不发 HTTP、账号或样本。只证明当前执行环境的出站条件 |

Mac 现场脚本的 A5 `egress` 单独传入 `--egress`。看本次 JSON 的 `tls` 字段，`verified` 表示握手及证书校验通过，`failed` 或 `timeout` 需要排查。此时没有传端口，`port=null`、`binding/live/ready=not_checked` 和退出 2 符合预期。保留独立的 [A3 检查记录](../acceptance/P0_E028_2026-12-16.md#a3-主服务回环检查)。

若 A 已存在专用账号 `mily-collector`，且上述摘要路径已获准核对，可额外用该账号运行一次。只授权读取这份已验签程序，不扩大业务目录权限。若不存在该账号，保留权限待核对，不在本轮创建用户。

```bash
(
  set -eu
  : "${E028_DIR:?请先按第 2 节验签}"
  id mily-collector >/dev/null
  d=$(dirname "$E028_DIR")
  [[ "$d" =~ ^/var/tmp/mily-e028\.[a-zA-Z0-9]{8}$ ]]
  chgrp "$(id -gn mily-collector)" "$d"
  chmod 0750 "$d"
  rc=0
  runuser -u mily-collector -- /usr/bin/env -i PATH=/usr/bin:/bin LANG=C.UTF-8 \
    /usr/bin/node "$E028_DIR/deploy/e028/inspect-a.mjs" --summary || rc=$?
  printf 'A collector exit=%s\n' "$rc"
)
```

- `source.state=source_match` 只代表固定清单及三个关键源码文件吻合。支持核对微信发布修复版及其直接前置版。运行中的 JS 构建是否与其一致须由业务维护人核实。来源不明时不要通过提供环境文件或业务数据库补证。
- `binding=wrong_process`、`owner_unknown`、`not_exclusive_loopback`、`not_listening` 时核实指定端口和权限。不要轮询候选端口。应用重启导致 `unstable` 时，旧响应已丢弃。
- `asCollector=false` 时只证明当前执行者的访问能力。专用用户看不到服务进程属主时，仍需管理员完成上面的端口核对。

## 5. 回传与停止

每次仅回传工具生成的 JSON 和退出码。退出 0 表示本次核对的项目未发现阻断，2 表示诊断已完成、仍有缺口，1 表示参数或运行环境错误。A 默认检查未提供端口和任务证据，返回 2 符合预期。B 仅有 test 时也会返回 2。结果中的 `productionHealth` 一律为 unknown，生产版本、产品授权、真实登录、采集闭环及通知仍需分别验收。

命令执行完自动退出，无常驻进程，无需重启或卸载。现场可按本机临时文件策略处置本次上传与解包目录。若后续产品版本、摘要路径或应用计划改变，先更新候选清单和兼容验证，再制作新包。
