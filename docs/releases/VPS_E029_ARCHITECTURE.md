# 米立AI · 微搭AI监控架构与发布手册

## 01　两台 VPS 如何协作

**A 在业务主机本地采样，主动把结果送到 B。** B 持续运行，负责接收、存储和授权查询。浏览器只访问 B。Mac 用于发布、交接凭据和触发一次采集，样本直接从 A 发往 B。

![部署架构。A 的专用采集器将本机数据排队并经 HTTPS 发给 B。B 为浏览器和上报提供同一入口，内部使用 workerd 和 SQLite。](e029/01-topology.svg)

| 位置 | 当前运行的软件 | 网络和运行方式 |
| --- | --- | --- |
| A · 微搭AI | Debian 13 amd64，E021 采集程序与自带的 Node.js。使用专用账号 `mily-collector` | 通过本机回环读取 Product 3002，向 B 出站。无需给 A 新开公网监听 |
| B · 米立AI | Debian 12 amd64，E025 平台由 systemd 托管。Node.js 处理 HTTPS，workerd 负责身份验证 | `0.0.0.0:8447` 直接提供 HTTPS。身份服务只监听 `127.0.0.1:3011`。此路径无需 nginx 或浏览器 SSH 隧道 |
| Mac · 运维 | E029 签名操作包，入口为 `field.sh`，用 SSH 分别调用 A、B 上的固定操作 | 管理连接与运行时上报分开。关闭 Mac 终端后 B 仍可提供查询，A 不会自行启动下一轮 |

### 本次现场已经确认什么

2026-12-16，A 安装和预检通过，B 已备份并登记生产业务。用户反馈已在[控制台](https://mily.midimily.com:8447/)看到监控数据。尚无本轮两路回执、具体视图及覆盖数的独立记录。下文用“预期”标明验收标准。

> **已经看到数据的现场无需重装或重复登记。** 日常复核直接看第 7 节。版本 `0.1.0-alpha.1-test.e029` 仅验证单次上报，未开通持续采集、任务摘要或自动告警。

## 02　A 端怎样采集

**一次命令只运行一轮。** 管理脚本核对配置、进程归属和权限。临时服务以低权限账号运行，采集失败不会触发微搭AI重启或改写业务数据库。

![一次采集流程。凭据、进程、健康接口和 TLS 预检通过后，临时服务先采主机再采应用，各自入队并发送。](e029/02-collector.svg)

### 数据从哪里来

| 检查 | 读取位置与计算方式 | 结果如何解读 |
| --- | --- | --- |
| CPU | 相隔约 200 毫秒读两次 `/proc/stat`。idle、iowait 算空闲 | 用忙时增量除以总增量。分母异常时返回空值 |
| 内存 | 从 `/proc/meminfo` 计算 1 − MemAvailable / MemTotal | 使用可用内存估算，包含其他进程的影响 |
| 磁盘、inode | `statfs('/')` 分别用可用块数和空闲 inode 数计算根文件系统占用率 | 可区分空间耗尽和文件节点耗尽 |
| uptime | 读取 `/proc/uptime` 第一项 | 主机启动至今的秒数 |
| service | 只读查询 `viteai-product.service` 的状态和重启次数 | loaded、active、running 且字段有效才通过 |
| live、ready | 在 `127.0.0.1:3002` 请求 `/api/v1/health/live` 和 `/api/v1/health/ready` | 两者均须 HTTP 200、JSON 中 status 为 ok。另查 service 为 product、database 为 business_ready |
| 审批提醒 | `approval-notice` 的 `summaryFile` 为 null | 心跳、最近成功、积压、最早待处理时长均缺少证据 |

> **预检与上报是两个步骤。** 检查 3002 归属、服务及 TLS 通过后，临时单元才会重新采样并发送。

## 03　B 端如何确认一条上报

**两种样本使用两个接口，同一套确认规则。** 采集器先写入本地 SQLite，再从队首发送。B 提交事务后返回回执，A 据此决定是否可以移除队首。

![单路时序。A 发送带令牌的样本，平台核验、查重并提交，返回 stored 或 duplicate，A 验证回执后出队。](e029/03-receipt.svg)

### 从令牌到数据表

1. **识别安装身份。** Node.js 在 8447 接收带 Bearer 安装令牌的 POST。请求体为 JSON，最多 4,096 字节。拒绝混用浏览器 Cookie。B 用令牌摘要查询已启用的安装记录，由记录确定 `vite-ai/production`。
2. **约束数据。** 只接受规定的版本、流 ID、序号、采集时间和数据字段。应用流还要核对 `product-v1`、服务单元和所附任务的标识。A 不能通过样本切换业务环境。
3. **提交与去重。** `receiver.sqlite` 中的 `samples` 存主机样本，`application_samples` 存应用样本。同一键同一内容返回 `duplicate`。同一键内容不同返回 409，保留原数据。
4. **确认送达。** A 要求 HTTP 200、状态为 `stored` 或 `duplicate`，且流 ID 和序号与队首匹配。若 B 已写入但回执丢失，之后重传同一条可得到重复确认。

### 网络或存储异常时

每路每轮最多尝试发送 4 条，失败后该路停止本轮发送。超时或 429、503 等会记录下次可尝试时间，退避最长 60 秒。400、401、403、409 会暂停该队列。**单次模式不会定时唤醒重试。**

> A 每路最多排队 128 条，满时再入队会丢弃最旧一条并累计 dropped。B 按安装身份分别限制两张样本表，每表最多 5,000 条，另有数据库页数上限。当前无自动清理，不要把单次命令直接改成定时循环。

## 04　浏览器为何能看到这些数据

**采集用安装令牌，查阅用登录会话。** 两条路径共用 HTTPS 端口，各自独立鉴权。即使知道业务名，账号仍须拥有该环境的查看授权。

![浏览器读回流程。登录后校验业务范围。主机与应用来自接收库，合成数据来自监控库。返回前复核授权并记录审计。](e029/04-browser.svg)

### 读回时要选对业务和按钮

选择 **微搭AI · vite-ai / production**。test 独立。网页“刷新”只重读会话与业务列表。

| 点击的按钮 | 读取内容 | 新一轮完整采样后的预期 |
| --- | --- | --- |
| 查看主机采集 | `host`，读取主机表 | 有效检查 5/5。仍需逐项看通过或失败 |
| 查看服务与任务 | `application`，读取应用表和接收计划 | 服务、live、ready 有效时为 3/7。余下 4 项任务无摘要，无已知失败时整体仍为未知 |
| 查看监控状态 | `monitoring`，独立合成快照 | 仅作开发验证，不计入生产验收 |

### 为什么数据会变成未知

主机和主服务从采集与接收时间中较早的一刻算起，满 **180 秒** 过期。页面会清除过期快照，再点相应按钮才能重新查询。延迟送达不会刷新有效期。

覆盖数统计有效期内质量合格的证据，失败结果也计入覆盖。CPU 超过 95%，或内存、磁盘、inode 任一超过 90%，对应资源项失败。关键项失败优先判为不可用，其他失败判为降级。没有失败但必需项缺失、无效或过期时判为未知。

## 05　发布包如何变成可用的系统

**E029 给现有平台增加一个生产业务。** Mac 分发两个不同的包。B 沿用已运行的 E025 平台，A 获得带运行时的采集程序。两台 VPS 都无需编译源码。

![发布顺序。Mac 验签，B 预览，A 安装检查，B 备份登记，浏览器确认授权，经两条 SSH 连接交接凭据，最后由 A 直接上报。](e029/05-release.svg)

### 两个包为什么大小不同

| 角色 | 包内内容 | 依赖与部署结果 |
| --- | --- | --- |
| B 管理包<br>33,600 字节 | 登记、备份、恢复和授权操作工具。通过已安装的 E025 Node.js 处理候选副本 | 要求现有 E025 与已核实版本匹配。不会替换平台二进制或新建外部服务 |
| A 采集包<br>44,340,954 字节 | 已签名 E021 采集程序、Node.js、固定配置、安装及检查脚本 | 不依赖主机现有 Node.js 版本。归档不带生产令牌，安装后需单独交接 |

### 三个操作边界

- **构建和验签。** Mac 从已验签的 E021、E025 基线准备角色包，生成 SHA-256 清单、Ed25519 测试签名和签名索引。索引绑定两个目标、脚本和归档。地址变化需要重新制作操作包。
- **上传和执行。** SSH 严格校验主机密钥。远端核对 Debian 版本、amd64、角色目录和签名，解到带摘要的独立目录。后续每次调用重新检查目录权限和包内清单。
- **凭据交接。** B 核实登记编号对应的令牌仍有效。Mac 由第一条 SSH 连接接收，保存在进程内存，再经第二条连接写入 A 的标准输入。A 保存为权限 0600 的专用文件。业务样本不经过 Mac。

## 06　首次接入的操作与结果

**以下是首次发布复盘。** 前提为 B 已运行 E025，有有效域名证书和内部账号，A 上的 Product 已由 systemd 托管。空白 VPS 不能只装 E029 管理包。

### 准备 Mac 终端

Mac 需有 Python 3、OpenSSH 和 OpenSSL 3，并核对两台 VPS 的 SSH 主机密钥。此处 operator 代表已核实的内部账号。每步成功后再继续。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e029-vps
```

| 步骤与操作 | 程序会做什么 | 应看到什么，何时停止 |
| --- | --- | --- |
| 01 · Mac 验签<br>`bash field.sh verify` | 校验固定公钥指纹、索引、脚本、目标配置和归档 | `Verified B`、`Verified A` 及对应摘要。校验未通过就停止 |
| 02a · B 上传<br>`bash field.sh B upload` | 只发送 B 的管理包，确认 Debian 12 和 E025 目录 | `Verified E029 B` 与安装路径。此时平台仍在运行 |
| 02b · B 预览<br>`bash field.sh B preview operator` | 从在线库取副本，核对指定账号、生产范围与配置 | 首次列出 register、grant、install、configure。activated 为 false。若为空，先核实登记 |
| 03a · A 上传<br>`bash field.sh A upload` | 只发送 A 包，确认 Debian 13 和 Product 角色目录 | `Verified E029 A` 与安装路径。环境不符就停止 |
| 03b · A 安装<br>`bash field.sh A install` | 以专用账号安装采集器及私有目录 | `installed=true`、`role=collector`。显示 E021 版本符合预期 |
| 03c · A 状态<br>`bash field.sh A status` | 读取静态配置、安装状态及已有队列 | 新装应为 `initialized=false`、`queues=[]`。若已有身份，先确认来源 |
| 04 · A 预检<br>`bash field.sh A check` | 核对 3002 与主进程，专用账号检查服务、本地接口和出站 TLS | service、live、ready 为 pass，tls 为 verified，reported 为 false。任一预检未通过就暂停 |
| 05 · B 正式登记<br>`bash field.sh B enroll operator` | 在维护窗口短暂停止 B，自动备份、登记、切换并重启。A 上的微搭AI继续运行 | 最终需同时满足 changed、backupVerified、identityReady 均为 true，https 为 200。保存该次 32 位 transaction |

### 第 05 步内部发生了什么

B 持锁停服，核验数据库、磁盘及实例备份。在副本中更新身份库与接收库，写入审计。原子交换目录后保留原实例，重启同一 E025 服务，验证身份、监听和 HTTPS。

> 看到 `phase=stopping` 只代表开始停服。等最终结果成功再继续。预览的 64 位 revision、单独备份的编号和服务启动编号都不能用于交接。

## 07　凭据交接、首报与复核

**若已看到数据，先做第 09、10 步。** 不需要为补齐记录而重新执行登记或交接。只在需要新样本且队列状态正常时，再按第 08 步触发一轮。

### 06　浏览器检查授权

在[米立AI控制台](https://mily.midimily.com:8447/)退出当前会话，使用登记时指定的账号重新登录。应同时看到 test 和 production。首次收到样本前，生产主机显示“已登记”、未知、0/5。若只有 test，先核对账号和登记结果，暂停交接。

### 07　Mac 交接安装凭据

仅首次配置时执行。下面两行逐条运行。提示出现后粘贴第 05 步成功结果里的 32 位小写十六进制编号。按提示先连接 B，再连接 A。

```bash
printf 'B 登记成功的 transaction > ' && read -r TX
bash field.sh transfer "$TX"
```

预期 `initialized=true`、`reported=false`。中断后先查 A status。可用原有效编号重试。若 A 已保存其他令牌，脚本会拒绝覆盖。切勿打印、粘贴或上传令牌文件。

### 08　Mac 触发一次真实上报

```bash
bash field.sh A once
```

这一行会写入真实样本。前一行预检出现 `reported=false` 属正常情况，继续看最终回执。**首次且没有历史积压时**，应观察到以下四项。手动补发旧积压时，确认条数可能大于 1。

| 回执字段 | 首次预期 | 能证明什么 |
| --- | --- | --- |
| `hostAcknowledged` | 1 | 主机流有一条得到确认 |
| `validMetrics` | 5 | 该轮主机采样五项均非空 |
| `applicationAcknowledged` | 1 | 应用流有一条得到确认，任务仍可能未知 |
| `queuesClear` | true | 两路均获确认，未积压、未暂停、无丢弃或失败计数 |

### 09、10　检查队列并立即读回

```bash
bash field.sh A status
```

核对 `initialized=true`。两条队列的 queued、paused、failures、dropped 均应为 0。静态诊断的 `liveHealth=not_checked` 只说明这个命令不做实时探测。

在 **180 秒内** 点 production 行的“查看主机采集”和“查看服务与任务”，分别记录采集时间、证据与覆盖数。超过 180 秒且没有后续样本时，再次查询应显示过期。若回执不完整，先查状态并保留脱敏结果。

## 08　异常判断、备份和回退

**先定位失败发生在哪一层。** 以下均为按需操作，不能作为一组命令连续执行。备份、轮换及回退需另行安排维护窗口。

| 现象或目的 | 应采取的操作 | 操作结果与边界 |
| --- | --- | --- |
| 网站可打开，只有 test | 用登记账号重新登录，再核对<br>`bash field.sh B preview operator` | 首次登记成功后预览变更应为空。若冲突，保留结果，勿手工改库 |
| 已登记但 0/5 | 先看 production 的主机视图，再查<br>`bash field.sh A status` | missing 表示缺少样本，expired 表示已有样本过期。两者都不能判为正常 |
| 队列有积压或失败 | `bash field.sh A check`<br>`bash field.sh B status` | 核对接口、TLS、身份就绪与接收容量。出现 paused 或 dropped 时先保留现场，勿删库或循环上报 |
| B 在切换时中断 | 先查状态和预览，确认锁已释放<br>`bash field.sh B status` | 若实例完整但已停服，按需用 `bash field.sh B resume` 启动现有目录。启动后复查登录 |
| 额外保存备份 | `bash field.sh A backup`<br>`bash field.sh B backup` | A 保存已初始化配置和队列。B 短暂停服并返回 backupVerified。敏感备份只在原机保管 |
| 令牌需要轮换 | A 两队列为空时备份、归档，再执行<br>`bash field.sh B rotate operator` | 旧令牌失效。重新安装、预检 A，用新登记编号交接。旧队列不会自动补传 |
| 撤销已运行的接入 | A 单次服务结束并备份后，依次执行<br>`bash field.sh A rollback`<br>`bash field.sh B rollback operator` | A 归档私有目录。B 备份后撤销生产采集令牌及指定账号的生产查看权，保留 test、历史与审计。复核登录与撤权 |
| 恢复刚中断的切换 | 仅在登记或轮换后无新写入时，令 TX 为该次编号，再用<br>`bash field.sh B recover "$TX"` | 停服并比对前后清单。一旦出现后续写入就拒绝旧快照覆盖。不能用于恢复已撤销权限 |

### 实现定位

| 机制 | 仓库中的源码入口 |
| --- | --- |
| 发布与切换 | [签包](../../scripts/release/e029/build.mjs) · [Mac 分发](../../scripts/release/e029/field.py) · [B 启停](../../deploy/e029/b.py) · [实例交换](../../deploy/e029/instance.py) · [生产登记](../../scripts/release/e029/product.mjs) |
| 采集与确认 | [A 启动](../../deploy/e029/a.sh) · [预检与回执](../../deploy/e029/collector.mjs) · [主机采样](../../p0/collector/sample.mjs) · [应用采样](../../p0/collector/application-sample.mjs) · [发送](../../p0/collector/client.mjs) · [队列](../../p0/collector/queue.mjs) |
| 平台与读回 | [服务入口](../../p0/alpha/server.mjs) · [接收库](../../p0/collector/receiver.mjs) · [授权复核](../../p0/identity/monitoring.mjs) · [健康判定](../../packages/monitoring-domain/src/health.ts) · [应用视图](../../p0/collector/application-view.mjs) · [网页](../../p0/alpha/app.js) |

操作细节见 [E025 原平台部署](VPS_E025_RUNBOOK.md)、[E029 总手册](VPS_E029_RUNBOOK.md)、[B 登记与恢复](VPS_E029_B.md)、[A 安装与上报](VPS_E029_A.md)和[现场记录](../acceptance/P0_E029_RELEASE_2026-12-16.md)。
