# E033-C 平台验证与值守操作

2026-12-17 · 开发预览。当前生产仍使用 E031 采集和保留逻辑、E030-B 应用与 E025 运行时。本文的 v2、观察器和费用控制都未发布到生产。仅部署一套平台。备份用于冷恢复，不建热备。

## 1. 谁负责在平台停机时发现问题

B 上的平台失联时，B 自己无法可靠发出告警。独立观察点只检查平台入口，平常不保存业务库，不接收业务上报，不持有 OpenAI Key。可在一台独立常开的机器运行。Mac 可用于调试，休眠时无法值守。未安排独立常开主机前无法承诺全天候通知。A 继续专注微搭AI。

运维预览包由仓库命令 `pnpm platform:ops` 生成。包内仅含本节的观察器、单元模板、回环检查、下一节的原生采样脚本和本文。完整平台、模型和冷恢复验证在开发仓库执行。预览包未签名，须从可信开发机另行核对整个 ZIP 的 SHA-256。解压到私有临时目录，在 `e033c-ops` 内执行以下无外发操作。

```bash
sha256sum -c SHA256SUMS
node --version
node scripts/platform-observer.mjs status
node scripts/platform-channels.mjs
```

使用支持 node:sqlite 的 Node 22.18+ 或 24 及 OpenSSL 3。第一条核对包内 11 项；第二条核对运行时。首次 status 为 not_started。最后一条使用本机临时证书和 127.0.0.1 验证主渠道回执 ID 不符、备用确认 opened 和 recovered，输出 external=false。不会在公网建服务。

### 独立节点的配置约定

- 正式部署前，核对观察器源码、单元、主备渠道责任人及实发许可。把经过核验的观察器目录放在独立节点的 `/opt/mily-observer`，保持 root 拥有、运行账号只读。systemd 模板为 `deploy/e033c/mily-observer.service`。需要无登录账号 `mily-observer`、可用的 `/usr/bin/node` 和正常的系统 CA 与时钟。
- 由节点管理员在独立节点配置 root 专用的 `/etc/mily-observer/channels.json`，权限 0600。顶层 `primary` 和 `backup` 各有 `origin`、`token`。origin 仅接受小写 HTTPS 主机源，不含端口、路径、查询、用户名或片段。两条路由必须不同，令牌各为 32–256 位字母数字、下划线或连字符。令牌只交给 systemd LoadCredential。接收适配器必须独立于 B，禁止使用从被监控项目读取的地址。
- 单元启用后才会对固定的 mily.midimily.com 8447 发起 HTTPS 检查。每分钟一次、超时 8 秒，连续两次失败开事件、两次成功才恢复。相隔达到 90 秒中断连续性。只证明从该点看到的入口现象。失败原因中可能有 DNS、网络、证书、页面版本差异，不能直接断定主机故障。
- 两条路由应实现 HTTPS POST `/v1/platform-events`，Bearer 认证，Idempotency-Key 等于事件 id。请求仅含 format=1、target=entry、id、incident、action、reason、confirmedAt。id 由随机事件号、点和 opened 或 recovered 构成。只有 HTTP 200、JSON 布尔值 accepted=true 且 id 完全匹配才算接收。上游接收与人员已读分开记录。主渠道失败立即尝试备用，恢复优先沿原接收渠道。单次超时 5 秒，未确认时按 1、2 分钟退避，第三轮后标为 unconfirmed。进程中断后租约 30 秒到期重取同一 ID。跨渠道去重需要两端共享去重依据。
- 激活前检查 `systemd-analyze verify` 和服务运行依赖。实际安装、启用和真实通知需另行安排。启用后查看 `systemctl status mily-observer.service`、`journalctl -u mily-observer.service`。在节点用该专用账号运行 `node /opt/mily-observer/scripts/platform-observer.mjs resident-status` 可读独立状态，不发请求。普通 status 读取另一份开发库。长期没有观测或 unconfirmed 需要人工检查。停用只停止观察器，不重启 B。

## 2. 两套资源趋势要分开读

### Mac 上的完整签名平台

仓库须有本机 E025、E030-B 原签名制品、专用 Colima 虚拟机和固定 Debian 12 镜像。不要把平台或密钥放入运维预览包。仅在没有同类测试时启动 day。终端打印随机容器名，后续用实际值替换 NAME。

```bash
pnpm platform:full day
pnpm platform:full status NAME
```

容器不联网，1 vCPU、900 MiB 内存、512 MiB swap 上限、256 个任务。真实运行 Node、workerd、HTTPS、身份、接收、概览。测试身份每 30 轮重新登录。每分钟用合成数据写两路并读回，首尾共 1,441 轮。达到目标自行退出。Mac 休眠、Colima 停止、采样中断或时钟改变可能导致结果无效。status 只导出本机 `.local/e033c/NAME.json`。退出后先保存记录并核验，再用 `pnpm platform:full clean NAME` 清理已退出的专用容器与测试卷。不会清理运行中容器。

- `complete` 要求正常退出、连续序号和双路入库、未见 OOM、时间间隔合规且观测跨度至少 86,400 秒。墙钟跨度不足时保留已有记录，不能填补达标。采样按单调时钟调度，报告按墙钟统计。运行期间 complete=false。
- `currentWindowDeltaMiB` 比较首尾两个等长窗口的平均内存，每个窗口最多 15 个样本。包含缓存、控制进程和仿真器。CPU 为相邻 cgroup 累计 CPU 微秒差值除以时间，100% 表示一颗核心。roundP95Ms 是写入及授权读回一整轮的第 95 百分位耗时。单次差值不能判定泄漏或承载上限。
- `pnpm platform:linux accelerated` 在 128 MiB 下验证新版通用接收模块。加速回放不能作为 24 小时长跑证据。两个结果均不修改在用 VPS B 的 512 MiB 限额。

### VPS B 原生只读采样

以下为现场获得授权后的动作。无需在 A 上操作。在 B 的已核验预览包根目录，先单次读取，再按需在保持在线的终端中运行 day。仅从固定服务 cgroup 与 /proc/meminfo 读计数，不调用产品接口，不读取凭据，不写业务库或重启服务。

```bash
umask 077
python3 -I -B scripts/release/e033c/trend.py once
report=$(mktemp "$HOME/mily-trend.XXXXXXXX")
printf '%s\n' "$report"
python3 -I -B scripts/release/e033c/trend.py day > "$report"
tail -n 1 "$report"
```

预期一次输出 event=sample，day 每分钟一行，到期输出 trend。固定目标是 `mily-platform-e025.service`。缺失或停止返回 unavailable 和非零退出码，重建 cgroup、计数回退或不连续标为 discontinuous。按实际采样时长、最小可用内存、swap、内存峰值、CPU 和 OOM 合并评估，还要核对实际入库和授权读回。仅进程存在不能证明服务可用。

## 3. 全实例冷恢复

在 Mac 仓库运行 `pnpm platform:full drill` 获取短测名，用 status 核对并保留报告。跨容器演练执行 `pnpm platform:full transfer`。后者自动清理本次正常完成的临时卷。两项均只接受隔离签名平台和合成身份。

1. 停止测试服务，独占两个互斥库，执行现有备份事务。核对版本兼容、SQLite、实例目录和完整清单。覆盖身份、接收、状态目录、实例配置和应用内部密钥。TLS 只记录引用，平台可执行文件从已验签制品重建。
2. 使用一次性 32 字节密钥与 AES-256-GCM 封装，验证错误密钥、截断密文失败。测试代码限制 32 MiB，成功验证完整性后才解包。本机演练使用私有临时目录，密钥和合成核验资料仅用于本轮，不提供长期备份。
3. transfer 将密文经 Mac 中转，首个容器退出并清理源卷，再启动新卷，核验制品、另发测试证书、核对原清单，拒绝旧票据、旧会话和旧采集令牌。先确认原双路数据，再以新凭据写入下一序号。其他安装默认关闭。v2 接收库的独立恢复另按原隔离流程清除授权并重新签发。
4. 真实冷恢复需先封住原写入端，在另一地点独立保管副本、密钥和可信清单，取回后单独核对当前人员授权、撤权历史、TLS、部署制品、正式安装身份、预算账本及未决费用。禁用 AI 与外发直到复核通过。先验证读回和单写者，再决定是否切换入口。未完成异地取回、DNS 切换、RPO、RTO 及真实通知验收。没有常驻第二套平台。

## 4. 授权、通用接收与页面

以下操作只在开发仓库有效。使用原 E033 接入手册的 lab、origin 和 lab_request 创建测试身份、提交清单、审核、发批次。新增只读 GET `/v2/dashboard`，使用 reader 的 Bearer 认证并返回无脚本 HTML。同一审批版本下按资源、定义、维度和证据生成卡片。展示的是请求时刻的快照，再次请求会重算时效。更换定义口径后不沿用旧值。运行 `pnpm platform:preview` 可生成本机合成演示页，经过 IdentityStore 会话、业务授权、资源范围再核实。

```bash
pnpm platform:lab
# 在第二个终端替换实际的 lab 目录名及当前世代。初始为 1
pnpm platform:rotate lab-XXXXXX reader 1
```

命令只允许轮换本机临时实验目录的单个角色，保留其原资源范围。服务端仅保存摘要和最近 64 条每角色审计。凭据默认 30 天，单次签发允许 1 分钟至 90 天。旧世代冲突、过期、跨安装与跨资源请求拒绝。轮换期间不要并发关闭实验服务。若数据库提交后文件改名中断，保持目录私有，先核对当前世代和 .new 文件再恢复，不重复发证。旧实验库没有授权世代时默认拒绝，按原实验方式新建独立实验。旧 E033-B 备份须用原版本验证，不能直接套用新 schema。未替换 8447 的现网入口。

## 5. 平台集中分析

只有平台侧具备模型适配器。默认无接线、无支付、无外发。仪表板、打开网页、上报或定时器不会自动触发分析。每月总上限 100 美元，以 UTC 自然月计算。仅覆盖单套平台共用费用库的请求。模型、单价、日预算及外发范围未确认时维持关闭，不提交任何密钥。

启用前需在 B 私有目录另行准备已核对的 cost.sqlite、policy.json、openai.json。目录 0700、文件 0600。没有账本或账本损坏时禁止重置额度。按明确批准的固定模型版本、最坏计费输入上界和有效期内最高适用费率预留，输出最多 256 token，费率和账本均用十亿分之一美元为单位。每日次数可设 1 至 50，另可收紧每日金额。无用量或超预留时保留未决款并阻断下一请求，需人工对账。真实账单还受费率、计费时区及账号其他调用影响。禁止承诺整个供应商账户一定低于 100 美元。

只对业务范围内有效且获准的失败、未确认结果和积压做优先级排序。外发仅含随机引用及固定分类。模型不能改变健康状态、运行命令、发送通知或读取生产数据库。密钥和费用账本不在运维预览包和接入包中。
