# 主服务、live／ready 与关键任务摘要采集

2026-12-10，E020，目标 `0.1.0-alpha.1` 的开发切片。新增固定只读适配、独立应用上报与授权视图；实际运行的是受控回环 HTTP／摘要文件和真实 Linux 主机采集，不是微搭AI生产接入。前序[主机采集](HOST_COLLECTION.md)、[生命周期](ALPHA_LIFECYCLE.md)仍保留，验收见 [E020 记录](../acceptance/P0_APPLICATION_COLLECTION_2026-12-10.md)。

## 数据源与已核对语义

只读参考 vite-ai-site `c49b48f142ed87bd9321025db259a397c9ac5faa`，工作区干净。未读取环境文件、数据库或线上服务，也未修改该仓库。

| 数据源 | 固定适配与判断 | 不能推断的结论 |
| --- | --- | --- |
| 主服务 | `/usr/bin/systemctl show --no-pager --property=LoadState,ActiveState,SubState,NRestarts -- <unit>`；loaded＋active＋running 才通过，inactive／failed 为失败，其余未知 | 进程运行不代表数据库就绪或任务成功；重启次数为累计值，尚无速率规则 |
| 网关 live／ready | `gateway-v1`：固定 `/api/v1/health/live` 的 status=ok；ready 还需 database=ready | 应用账号可访问不等于 MySQL 实例整体健康 |
| Product live／ready | `product-v1`：live 需 status=ok、service=product；ready 需 status=ok、database=business_ready | 不代表全部业务操作、企业授权、微信接口或发表成功 |
| 指定任务 | 单个已批准 JSON 文件的 task_key、生成时间、心跳、最后成功、积压和最老等待秒数 | “任意 worker 心跳”或空 tick 不能代替指定任务成功；审批提醒任务成功也不是朋友圈最终发表成功 |

对应本机源码为 `server/src/app.ts`、`server/src/product/app.ts`、`server/src/product/approval-notice-worker.ts`，单元示例来自 `deploy/wecom/viteai-callback.service` 与 `deploy/product/viteai-product.service`。网关与 Product 使用不同 ready 响应，必须显式选择类型。线上实际单元、端口、版本和启用任务仍待核对。

固定程序只执行 show，无 shell、sudo、服务控制、远程命令、任意 SQL 或消息工具。非 Linux 或无 systemd 时明确未知；systemctl 最长 2 秒、最大输出 16 KiB、固定最小环境。只查询单个明确命名的 `.service`，拒绝通配符和命令参数注入。

HTTP 只访问显式配置的 `http://127.0.0.1:<非特权端口>`，不解析 DNS、不使用用户提供路径、无凭据／请求体，不跟随重定向。每个请求总时限 2 秒，正文最多 4096 字节，只接受相应 JSON；权限失败、超时、schema 不符或过大为未知。明确非 200 状态（401／403 除外）为失败；live 成功不能掩盖 ready 失败。此实现未覆盖 IPv6、Unix socket 或自定义 health 路径。

## 本地配置与运行

B 停机后，对已存在的安装身份执行：

```text
node <release>/cli.mjs configure-application <stopped-instance> <application-plan.json>
```

[服务端计划示例](../../deploy/alpha/examples/application-plan.example.json)固定 `serviceUnit`、`healthProfile`、`taskKey`、证据 TTL、心跳／成功有效期、积压／等待阈值。计划写入后本切片不允许覆盖修改；运行中配置、未知安装、重复登记均拒绝。更改计划／重新关联需要后续受审计管理流程。

A 的[采集配置示例](../../deploy/alpha/examples/collector-application.example.json)在 E019 配置上增加可选 `application`，选择同一服务／适配类型／任务、loopback origin 和绝对摘要路径。示例里的单元、3000 端口、文件路径和阈值只是可核对的模板，不能视为生产事实。缺失数据源可用 null，仍保留预期检查为未知；完全省略 application 时只运行主机采集，应用视图不会变正常。

运行命令仍为 `node <release>/collector.mjs once|run <config.json>`。同一安装凭据独立上报到 `/collector/v1/application`，B 校验 plan 绑定，payload 不能改业务／环境／服务／适配类型／任务。HTTP 身份、长度、限流和持久确认沿用主机链路，两个流具有独立 SQLite 队列，主机仍走原 `/collector/v1/host`。

## 关键任务摘要契约与配合事项

[摘要模板](../../deploy/alpha/examples/task-summary.example.json)刻意使用 0 时间和 null，直接读取会保持未知，不能当成成功数据。字段固定如下：

| 字段 | 要求 |
| --- | --- |
| `schema_version`、`task_key` | 版本 1，与已批准任务键严格一致 |
| `observed_at` | 生产者生成本摘要的 UTC epoch 毫秒；禁止采集器以文件读取时间替代 |
| `last_heartbeat_at` | 该任务最近真实推进／tick 的时间，缺数据为 null |
| `last_success_at` | 该任务成功完成至少一个处理单元并确认所需提交的时间，缺数据为 null；不能由心跳、空 tick 或请求受理伪造 |
| `backlog` | 同一任务范围内 pending／sending 的非负数量；未知为 null，不能填 0 冒充 |
| `oldest_pending_age_seconds` | 同一范围最老等待秒数；backlog=0 时允许 0，无法确定则 null |

采集端只打开批准的普通文件，最多 4096 字节，拒绝软链接、非普通文件、未知字段、错误任务键和明显未来事件时间；只传规范字段，不转发原始文件、业务正文或错误细节。目录及文件权限须由操作者保证，只给采集账号读取所需文件的权限，不授予业务写权限。

当前微搭AI审批提醒任务没有现成该摘要。**本轮只交付摘要读取器与契约，未改造微搭AI生产者。** 后续联合适配应由业务侧异步生成脱敏快照，用同目录临时文件加原子 rename 发布，文件 0640、目录受保护；摘要写失败或采集器故障不进入业务请求的必经路径。任务真实最后成功和积压来源要按线上版本确认，不向采集器提供数据库管理账号。首次没有成功记录时保留未知；业务长期空闲是否适用应后续通过明确的维护／预期策略表达。

## 视图、时效与版本边界

主服务、live、ready、任务心跳、任务成功、积压、最老等待共七项独立检查。服务／live／ready 为关键检查；已知失败优先于未知。任务过期或无样本为未知，超阈值为降级。健康、数据源错误和接入状态分别显示，仅针对已配置的服务／任务，不输出整体业务“全部健康”。页面先清除失败前旧结果，最早有效证据到期清空视图，退出后的迟到响应沿用既有保护。

新鲜度同时受上报采样时间、原始摘要生成时间和 heartbeat／success 的自身有效期限制。重复补传不刷新确认时间；重新读取旧摘要也不延长证据，未来任务时钟不会让独立 live／ready 失去自身有效结论。检查展示的 TTL 是综合约束后的有效时长，不等于重新给旧成功发放完整 TTL。

接收 schema 升为 v2，profile 为 `alpha-monitor-application-v1`，快照包含应用计划和样本。E019 v1 接收库和旧 profile 明确拒绝，尚无生产迁移／跨 profile 回退；当前只能独立初始化开发实例。两个队列各 128 条、主数据库各 1 MiB，receiver 两个流每安装各最多 5000 条，接收主库总上限仍为 64 MiB；未作总体资源实测，也未实现历史清理／轮换。

## 验证范围与下一步

`pnpm p0:alpha --docker`／`--browser` 验证实际文件／HTTP 采集到 TLS 持久确认与授权页面，数据源为受控服务和合成任务摘要。Linux 容器无 systemd，所以主服务明确未知；另用 `pnpm p0:application:systemd` 在专用 Colima VM 对真实 docker.service 和不存在单元运行相同固定 show 参数及解析器，仅只读，不声称采集器已在 Debian VPS 作为 systemd 服务安装。

主机实采保留，任务业务语义仍需生产来源接入。后续补版本／单元／摘要生产者联合核对、生产存储与保留、配置审计和凭据轮换、安装器与资源限制，再推进规则、事件和主备通知。未通过 alpha 六项门槛，也不改变完整 P0–P6 状态。
