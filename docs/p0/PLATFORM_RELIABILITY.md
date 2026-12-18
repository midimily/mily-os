# E033-B 平台自检、失联观察与恢复操作

新增的 [E033-C 值守与验证手册](E033C_OPERATIONS.md)补充真实分钟长跑、备用路由与恢复回执、完整平台冷恢复和原生趋势脚本。本页保留 E033-B 当时的验证范围。

2026-12-17 · 适用于 Mac 上的 E033-B 接收实验。部署在 VPS B 的 E031 不具备这些内部接口，不要在生产目录运行恢复命令。[本轮实测](../acceptance/P0_E033B_2026-12-17.md)与[平台交接计划](../plans/PLATFORM_BETA_HANDOFF.md)分别记录验证情况和正式要求。

## 1. 哪一层出了问题

| 层次 | 操作与判断 | 限制 |
| --- | --- | --- |
| 平台进程和接收库 | 本机实验的 `GET /v2/self-check` 由 reader 读取。服务监听后即写入一次心跳，每 30 秒再写。报告只核对本进程的最近提交、剩余空间、库页压力与进程 RSS | 90 秒未提交返回 unavailable。缺证、时钟异常或无法读取容量只能判 unknown。通知尚未配置，模型默认关闭 |
| 某个安装是否送达 | `GET /v2/reception` 核对当前角色所属安装的最近新批次、首报、过期、额度与撤权情况 | 首次上报可能仍处宽限期。重试回执不更新证据，收到旧数据也不能证明异常恢复 |
| 从平台外部观察 | 外部独立进程使用自己的 SQLite 文件、定时器与事件。可选检查固定 HTTPS 首页，验证证书、200、内容类型、页面标题、登录表单和脚本标识 | 只有从这个观察点看到的入口状态。无法区别目标主机、DNS、TLS 或中间网络故障。不能证明登录、写入、AI 或微搭AI正常 |
| 观察者自身 | 单独查询最近一次观察。90 秒无新结果为 stale，时钟倒退为 clock_skew | 观察端停机时须有另一位置或值守人查询其状态。当前没有独立外发通知 |
| 备份与恢复 | 记录最近备份、最近通过隔离恢复验证的副本以及两者是否匹配 | 尚未测试授权重建、完整应用切流、异地副本或整机灾备 |

自检压力提示按实验值设置。磁盘可用量低于 64 MiB、已用页达到 SQLite 上限 90% 或平台进程 RSS 达到 192 MiB 触发 degraded。低配容器另行读取实际 cgroup 限制和 OOM 数据。该 RSS 提示不能代替容器限额。平台、观察者、业务健康和维护状态分别记录。

## 2. 本机演练

在仓库根目录执行。单元检查不需公网。回环检查、演练及测试服务仅使用 127.0.0.1。

```bash
node --test tests/e033b-reliability.test.mjs
pnpm platform:check
pnpm platform:drill
pnpm platform:observer status
```

- `platform:drill` 约需 4 分钟。它在空白临时目录建立平台子进程，观察端单独持久化事件。初次通过后只停止自己的测试子进程，两次失败后重新启动同一测试库。预期依次为 reachable、suspect、unreachable、recovering、reachable。全程一条 opened 和一条同 ID 的 recovered。临时目录结束后清理。
- `platform:observer status` 仅查看本地入口状态，首次为 not_started 和 unknown。独立程序不读取平台库，事件与演练相互隔离。保留最近 64 条状态转换。
- 如需手工查看测试平台，按[接入手册的本机步骤](../integration/E033_EXCHANGE.md)建立 `origin`、`lab` 和 `lab_request`，执行 `lab_request reader /v2/self-check`。读状态不会刷新心跳。若 SQLite 本身无法访问，HTTP 也可能失败，不能将无响应解释为正常。

### 手动启用外部入口观察

仅在明确安排公网验证时，从 **B 以外** 的独立机器选择一次或持续观察。以下命令会访问 `https://mily.midimily.com:8447/`，不需要登录、不发消息、不写业务数据。当前没有部署常驻的公网观察点。

```bash
pnpm platform:observer once-public
# 或在单独终端前台运行，Ctrl+C 停止
pnpm platform:observer watch-public
```

默认每分钟一次，单次最多 8 秒，响应上限 16 KiB，不跟随跳转。间隔小于 30 秒拒绝重复计票，达到 90 秒即中断连续性。连续两次失败确认入口不可达，连续两次成功才确认恢复。未知观测不计连续成功或失败。故障打开后不同失败原因不重复建事件。标准输出和本机状态文件保留结果，`notification:not_sent` 表示尚未投递。不要把同一位置的探测失败直接称作整机停机。页面标题或资源入口升级时须先同步验证器。

Mac 休眠会形成观察空档。生产应将观察器部署在 B 以外的常开节点，独立保管本地状态并接入主备渠道。优先选择不与 A/B 共用故障域的节点。生产审批前不在 A 增加负载。独立观察节点无需接入第二个被监控项目。

## 3. 低配连续运行

```bash
pnpm platform:soak quick
# 已有专用虚拟机和本地镜像时使用
colima start --profile mily-os-p0 --activate=false
pnpm platform:linux accelerated
# 如另行安排真实 24 小时测试，可改用 pnpm platform:linux day
colima stop --profile mily-os-p0
```

只关闭本次自行启动的专用虚拟机。Linux 验证固定使用本地 node:24.19.0-bookworm-slim，禁下载、禁外网、只读根、非 root、32 PID、128 MiB 内存、无 Swap、0.25 CPU 和 96 MiB 临时文件系统。测试对象为接收器、授权查询、定时写入及恢复组件。未运行完整 workerd、反向代理、真实通知或业务进程。

quick 为 300 轮快速检查。accelerated 每 40 毫秒调度一个逻辑分钟，4,320 轮。day 为真实每分钟一轮，从第 0 分钟至第 1,440 分钟。测试心跳用真实时间。每 15 轮附加一个比例窗口，每 10 轮重试同一批次。第 150 轮在线备份，结束后核对原库完整性、最新证据、64 份回执、隔离副本水位和重开幂等。磁盘余量不足、心跳未推进、读回不符或恢复失败均中止。加速结果不代替 24 小时墙钟证据。

## 4. 备份和隔离恢复

以下命令仅适用于本轮 `pnpm --silent platform:lab` 启动的实验库。请使用本轮输出目录的末级名称。每轮新建目录，操作人保留副本名称和清单摘要。命令不接收外部数据库路径。

```bash
read -r -p '实验目录名 lab-xxxxxx > ' lab_id
pnpm --silent platform:recovery snapshot "$lab_id"
pnpm --silent platform:recovery status "$lab_id"
```

在输出中保存 `dir` 末级的 snapshot 名称与 `pin`。把 pin 存在副本目录以外的可信清单中。成功时只报告 backup 为 verified，restore 为 not_checked。校验清单可以发现改动，不能代替正式签名和异地保存。

```bash
read -r -p '快照目录名 snapshot-xxxxxx > ' snapshot
read -r -p '操作人留存的清单 SHA-256 > ' pin
pnpm --silent platform:recovery restore "$lab_id" "$snapshot" "$pin"
pnpm --silent platform:recovery status "$lab_id"
```

- 备份通过 SQLite 在线备份 API 分页复制。仅修改副本，清除凭据摘要、旧进程心跳并驳回未决提案。保留批准的计划、原证据时间、流序号回执和用量。保留的监控数据仍按私有资料管理。
- 恢复前核对目录、权限、独立清单摘要、文件长度及内容。新目录内重新校验 schema、quick_check、外键、零授权和无待审批记录。失败时不覆盖现库。成功为 verified_isolated、grants=0、service=not_started。
- status 分列 lastBackupAt 和 lastRestoreAt。新快照未演练、当前副本被篡改或校验失败时，latestRestoreVerified 不得为 true。每个实验目录最多 8 个快照与恢复副本合计，达限停止新增，不清除已有副本。目录在 `.local/e033b/backups/`，禁止提交。
- 恢复副本保持隔离。重新服务前仍需验证最新撤权清单、重新签发授权、核对快照后未确认数据和序号、切换唯一写入者及确认业务读回。本轮没有自动接管、上线或重新赋权。E031 历史滚动归档、alpha 全实例停写快照和本实验的接收库副本各有独立用途。
