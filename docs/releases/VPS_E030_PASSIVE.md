# E030-A · 微搭AI低负载定时采集试运行

[E030-B 产品总览](VPS_E030_OVERVIEW.md)与本包分开使用。请避开 B 的维护窗口。升级后的产品总览直接显示 6/12 等覆盖与过期，原 E025 仍需分别点两项详情。

2026-12-16 · R2 · `0.1.0-alpha.1-test.e030a.2` · [研发计划与保护阈值](../plans/VITE_AI_PASSIVE_SCHEDULE.md) · [现场与本机验证范围](../acceptance/P0_E030_PASSIVE_2026-12-16.md)

**仅适用于已完成 E029 生产登记、两路上报的这套双机环境。** 所有命令在 Mac 终端执行。平台 B 为 Debian 12 amd64，微搭AI A 为 Debian 13 amd64。沿用 E029 已验签的主机映射与 SSH 主机密钥。不要向聊天发送密钥、令牌、数据库或原始日志。

| 操作 | 访问目标 | 影响 |
| --- | --- | --- |
| `verify` | 仅 Mac | 核验固定公钥、发布索引、脚本、目标和采集包摘要 |
| `capacity 15` | B | 以平台账号只读查询接收库，不重启平台，不修改登记 |
| `storage` | A | 采集账号只读检查数据目录所在文件系统和主机 I/O 压力。间隔 10 秒取三次，无需上传、启动 Node 或访问业务接口 |
| `check` | A | 上传并验签名索引指定的摘要，将小型附加包放到独立的 `/opt/mily-e030-…`，临时受限进程验证配置、systemd、压力和队列，不发送样本 |
| `start 15` | 先 B 后 A | 再检查 B 容量，通过后在 A 启动临时采集单元，开始向 B 写入真实数据。通常需分别输入两台主机的 SSH 密码 |
| `status` 和 `stop` | A | 查看单元和最近 12 行日志，或停止本次观察。只针对 `mily-e030-passive.service` |

不用重装 E021、重新登记 B 或重交令牌。**不要并行执行 E029 的 once、轮换、备份或回退。** 本次定时运行和 E029 手工操作互斥。E029 四个基础条件为原签名包目录、原配置、原令牌和已有主机／应用队列。缺失时先对照 [E029 手册](VPS_E029_RUNBOOK.md)核查。

## 从旧版 storage 拒绝继续

旧版 B 若已通过 15 分钟容量检查且 A 显示 `pressure=storage`，先在 Mac 运行下面两条。保留旧目录，使用新目录中的 R2 工具。若用 ZIP 解压副本，在解压后的同名目录执行。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e030-passive-r2
bash field.sh verify && bash field.sh storage
```

确认显示 `Verified E030-A R2 offline`。A 的三行 `storage_sample` 对应同一采集账号、同一数据目录。命令成功仅表示读到了指标。

| 输出 | 触发条件 | 处理 |
| --- | --- | --- |
| `availableMiB` | 小于 1024，`disk_free_low` | 暂停试运行。核对队列文件系统余量，不删除队列或业务文件 |
| `inodeFreePercent` | 小于 5，`inode_free_low` | 暂停试运行。检查同一文件系统可用 inode，磁盘还有空间也可能触发 |
| `ioFullAvg10` | 大于等于 1，`io_full_high` | 主机 I/O 等待压力触线。避开备份、更新等繁忙时段，等压力回落再检查。此值以百分数表示 |

若三次读数均在允许范围，执行 `bash field.sh check`。该命令先输出操作前的读数，再校验附加包和 Node 文件，随后在受限单元中重新取样。若仅 I/O 压力触线，每 10 秒重读一次，最多两次。期间不重复读取整个 Node 文件。仍有压力就拒绝，阈值保持不变。不同时间点的读数只用于对照，不能据此认定压力由校验导致。

只有最后一条 `event=preflight` 同时出现 `admitted=true`、`pressure=null`、`service=pass`，且队列状态已核对，才进入第 2 步。启动前自动重查 B。旧版的 `check_installation_limits_or_lease` 为笼统提示，预检并未申请队列租约，切勿据此删除锁文件。若读数异常，仅回传三行读数和已有预检 JSON，不提供凭据。

## 1. 先核验和记录基线

在流量有代表性的时段，先用现有仪表记录至少 15 分钟的请求量、延迟、错误率、CPU、内存和 I/O。不要对生产站点另做压测。然后在 Mac 执行以下命令。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e030-passive-r2
bash field.sh verify &&
bash field.sh capacity 15 &&
bash field.sh check
```

1. Mac 看到 `Verified E030-A R2 offline`。签名校验失败就停止。
2. B 看到 `scope=vite-ai/production`、`admitted=true`、`reasons=[]`。记录 `hostRows`、`applicationRows`、`lastHostReceivedMs`、`lastApplicationReceivedMs`，后两个为接收时间毫秒值。`capacityValidated=false` 表明没有完成长期容量验收。
3. A 看到 `event=preflight`、`pressure=null`、`service=pass`、`productHttp=false`、`reported=false`。首次建议两条队列的 queued、dropped、paused、failures 都为 0。若仅有 1 条待确认，查明原因后再启动，启动时会先补发旧样本。字段不符时不要循环重试。

## 2. 启动首轮观察

确认基线可对照且上一步通过，再执行。

```bash
bash field.sh start 15
```

B 容量检查通过后，A 端应在两分钟内完成 SSH 登录，否则重新执行同一条命令前先看状态。看到 `Started mily-e030-passive.service` 表示单元已启动，仍需核对回执。此后 Mac 可以断开。默认第一轮立即执行，之后约每 60 秒一次，最多 15 轮。最后一次完成即可提前退出。不会开机自启或自动续期。

## 3. 观察上报和业务开销

启动约 70 至 90 秒后，执行以下命令。窗口中可再检查一次。

```bash
bash field.sh status
bash field.sh capacity 15
```

- A 的 `ActiveState=active`，新时间戳下出现 `event=reported`，`ack.host` 和 `ack.application` 均为 `stored` 或 `duplicate`。日志同时包含耗时、累计 CPU 微秒、cgroup 当前内存及可回收文件页估算。对照当前启动时间，排除旧日志。
- B 的两路接收时间应推进，新样本会增加对应行数。重复回执不会新增行。第二次 capacity 是对**再开一个窗口**的估算，剩余容量不足时不应开新窗口。
- 在 [米立AI控制台](https://mily.midimily.com:8447/)登录，选择 `vite-ai / production`，分别重新点“查看主机采集”和“查看服务与任务”。主机有望 5/5，服务与任务有望 1/7。此次只读主服务进程，不请求 live、ready 或任务数据。B 的新应用样本会替换旧样本的展示，这六项显示未知是预期行为。
- 对照同流量基线查看主服务 P95、错误率、重启数和主机压力。若有明显退化，立刻停止。具体标准见[计划](../plans/VITE_AI_PASSIVE_SCHEDULE.md)。首版不会自动观察业务延迟。

## 4. 停止与复核

任何时候均可主动结束。

```bash
bash field.sh stop
bash field.sh status
```

若 Mac 操作包不可用，可在 **VPS A** 上执行 `systemctl stop mily-e030-passive.service`。该命令只控制监控单元。窗口结束后临时单元可能已被回收，显示 inactive 或 not-found，此时按日志核对最后一次状态。`ended` 只说明窗口结束，不代表每轮都成功。采样停止超过 180 秒后，重新查询应显示过期或未知。再对照 15 分钟停采后的主服务表现。

配置、令牌、队列、历史和已上传的只读代码都保留。正常停采无需去 B 撤销生产登记。完成停止后如需核对原采集器，可在原 `artifacts/e029-vps` 目录执行 `bash field.sh A status`。

| 现象 | 处理 |
| --- | --- |
| `verify_first_pair` 或登记不符 | 核对 E029 生产行和已有采样。不要直接重做登记 |
| `row_capacity`、`page_capacity`、`platform_pressure` | 暂停扩展，记录容量和压力。禁止清库续跑 |
| `skipped`、`pressure_stopped` | 查看 reason。主机忙或指标不可读时会跳过，连续三轮结束。不要调高阈值强行开跑 |
| `failed`、`delivery_stopped`、`halt` | 看状态码、回执和日志，检查权限、网络、B 容量或资源限额。停止后再核对队列，禁止直接删除 |
| `E029/E030 busy` | 先看 status，等待当前操作结束。不要杀死微搭AI进程 |
| `collector_cpu`、`collector_memory`、`accounting_unknown` | 核对资源限制和 cgroup v2 读数。保存脱敏结果，暂缓下一窗口 |

## 5. 扩大试运行

首轮对照通过后，再单独选择 `bash field.sh start 60`。核实该窗口也无性能退化、队列积压和断档后，才考虑 `bash field.sh start 1440`。每次启动都会重新查询 B。**不在 cron 中循环执行，不绕过 5,000 条上限。** E031 解决存储、保留和恢复后再开放长期服务。

需要回传时，只提供时间、各轮回执、两路行数变化、跳过原因、队列计数及对照性能统计。不要提供认证材料或包含业务数据的完整日志。
