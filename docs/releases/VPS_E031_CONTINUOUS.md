# E031 · 微搭AI常驻采集与滚动备份

2026-12-16 · `0.1.0-alpha.1-test.e031` · [隔离验证](../acceptance/P0_E031_2026-12-16.md) · [性能对照方法](../plans/VITE_AI_PASSIVE_SCHEDULE.md)

适用于已完成 E029 生产登记和 E030-B 总览升级的双机。B 是 Debian 12 amd64 的监控平台，A 是 Debian 13 amd64 的微搭AI主机。所有命令都在 Mac 上执行。脚本显示角色和目标地址，按提示在终端输入 SSH 密码。不要向聊天提供凭据、原始数据库或归档。主机密钥不匹配请先查明原因。

**先启用 B 的保留策略，再启用 A 的独立采集服务。** 不需要给微搭AI添加依赖、对外开放 3002、重装 E029、重做登记、修改 Nginx 或配置 OpenAI。部署不重启现有平台和微搭AI。运行期间 Mac 可关机。

## 1. 检查旧采集与现有安装

若仍有旧的 15 分钟、60 分钟或 24 小时试运行，先在原 Mac 目录检查。没有启动过旧试运行的可以直接执行下一组命令。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e030-passive-r2 &&
bash field.sh status
```

若是 active，等待它结束，或在该目录用 `bash field.sh stop` 主动结束旧观察。inactive 或 not-found 可结合最后日志判断。曾出现 halt、积压或凭据错误时先查清原因。停止手工 E029 上报，避免和常驻进程争用同一套队列。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e031-continuous &&
bash field.sh verify &&
bash field.sh B check &&
bash field.sh A check
```

从 ZIP 解压后，第一行改为进入实际的 e031-continuous 目录。验签后两个 check 会把签名文件上传、验签并放到各自的独立目录，不启用服务、不发送样本、不轮换数据。

| 位置 | 预期结果 |
| --- | --- |
| Mac | Verified E031 offline，版本为 0.1.0-alpha.1-test.e031 |
| B | 现有 E030-B 单元运行，生产范围为 vite-ai/production。记录两路行数、lastHostReceivedMs 与 lastApplicationReceivedMs。首次 guards=false、archiveFiles=0 正常 |
| A | event=check，admitted=true，service=pass，pressure=null，productHttp=false，reported=false。两路队列无暂停和丢弃。每路有 1 条未确认时，启动后会先补发 |

如果已有业务仪表，保留相近流量下至少 15 分钟请求量、延迟、错误率和重启数用于对照。不要向业务额外发压测请求。若 A 处于资源压力下，等恢复后再检查。

## 2. 在 B 启用滚动备份

**启用即执行第一次轮换。** 超过保留阈值的旧监控记录可能从在线库移出，低空间时可能永久丢弃。需要永久保留历史时请先另行备份。以下策略只适用于 vite-ai/production 的固定安装。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e031-continuous &&
bash field.sh B enable
```

应看到 `mily-e031-rotate.timer` 的 `UnitFileState=enabled`、`ActiveState=active`、`SubState=waiting`，轮换服务 `Result=success`，`guards=true`。此时可以没有压缩文件。每次启动定时器约 5 分钟后检查，以后每次执行结束约 30 分钟后检查。B 的原平台服务名仍为 mily-platform-e025.service。

## 3. 在 A 启用常驻采集

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e031-continuous &&
bash field.sh A enable
```

先输入 B 的密码复核轮换，再在 120 秒内输入 A 的密码。脚本检查原队列和服务，配置 `mily-e031-passive.service` 开机自启，并启动一次。预期 `UnitFileState=enabled`、`ActiveState=active`、`SubState=running`。没有固定结束时间。已激活时重复 enable 只核对已有单元。不要再启动 E030 试运行、增加 cron 或并行运行 E029。

## 4. 确认两路上报

约 70 至 90 秒后执行。刚开始如果遇到主机压力，按日志的 nextSeconds 再查一次。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e031-continuous &&
bash field.sh A status &&
bash field.sh B status
```

- A 最新的多条记录包含 `event=reported`、`ack.host=stored`、`ack.application=stored`、`nextSeconds=60`，表示双路正常。replayed 或 duplicate 只说明处理了旧样本。status 只是读取状态，退出码为零也要核对单元与日志时间。
- B 两个 last...ReceivedMs 均应比启用前增加。轮换时行数可能下降，不能只看行数。定时器平时为 waiting，轮换任务完成后退出，最近一次 Result 应为 success。
- 登录 [米立AI](https://mily.midimily.com:8447/)，选择 `vite-ai / production`，看两路接收时间是否持续更新。通常为主机 5/5、进程 1/3、任务 0/4，合计 6/12。每分钟只读主机和 systemd 状态，不主动调用 live、ready 或业务数据库。整体健康仍可能未知。没有新证据超过 180 秒时，过期检查仍会显示未知。
- 建议在 15 分钟、60 分钟、24 小时和首次轮换后复查。按相同流量对照微搭AI的延迟、错误率、CPU、内存、I/O、重启和告警。发生性能退化先停 A。单元资源限制不能证明业务开销为零。

## 5. 备份和容量策略

- B 沿用 E030-B 接收库与每路 5,000 行硬上限。正常每路达到 3,600 行后，在下次轮换中归档最旧的 720 条，校验、同步文件后再在短事务中删去这一批。在线保留至少 2,880 条已有样本，保护当前展示证据。每次每路最多处理一批。数据库的空闲页由 SQLite 复用，文件大小不一定立即缩小。
- 同机目录 `/srv/mily-platform-e025/e031-vite-ai-production/` 仅限平台账号，按主机和应用分开，每路最多 10 个 gzip 压缩 JSON 文件。正常每分钟一条时，在线约两天至两天半，压缩副本最多再覆盖五天。压缩文件包含监控证据，不能公开。它们用于离线复核，不能恢复账号、令牌或整机，也没有自动导回入口。
- 同一文件系统可用空间不足 1 GiB 时，先淘汰本目录中最旧的压缩副本。仍低于 1 GiB 且至少剩 128 MiB 时，允许直接淘汰达到阈值的最旧批次，日志标记 `archived=false`。不足 128 MiB 时停止本轮数据库清理，需处理主机空间。正常归档写入或校验失败时保留该批在线样本，轮换失败应查看日志。不会清理业务库、测试环境、其他产品、队列、身份库或 E029 的备份。
- B 增加 e031_floor 表和两个固定安装范围的防重放触发器。已淘汰序号不能作为新样本重新入库，仍在线的相同样本继续返回 duplicate。B 上的备份、迁移和 E030-B 回退维护应先停 A 再停 B 的轮换，并等正在运行的轮换结束。

## 6. 保护、停用与恢复

A 端内存上限 128 MiB，禁止使用 Swap，CPU 配额单核 10%，低 CPU 和 I/O 权重。正常每 60 秒一轮。主机压力连续三轮触发后每 5 分钟复查。网络连续失败后等待 1、2、4、8、15 分钟，之后最多每 15 分钟再试。每路最多保留一条未确认样本，恢复后先补发，断网缺口不补造。异常退出由 systemd 等待 5 分钟后重试。凭据失效、队列暂停或资源保护等明确停机原因会以 78 退出，修复后再 enable。重启后保留启用状态。

若要暂停采集，在 Mac 的 E031 目录执行。

```bash
bash field.sh A disable
bash field.sh A status
```

若要同时关闭 B 的轮换，先确认 A 已停，再执行。

```bash
bash field.sh B disable
bash field.sh B status
```

这些操作取消相应开机自启，保留已安装的文件、现有数据、压缩副本、队列和防重放规则。停用不能恢复已经淘汰的历史。若 B 有正在执行的轮换，允许其完成。需要恢复时先 B enable，再 A enable。SSH 中断先看 status，避免重复安装。若 Mac 不可用，紧急时可在 VPS A 以 root 执行 `systemctl disable --now mily-e031-passive.service`。不要停止 viteai-product.service。VPS B 对应命令为 `systemctl disable --now mily-e031-rotate.timer`。
