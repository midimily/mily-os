# 固定业务范围的监控快照读取

2026-12-10，E015。新增持久化监控快照及 HTTPS 只读路由，属于 P0-06 的业务授权验证准备。没有接入真实采集或 Agent／Gatekeeper，也没有把 P1/P2 标记完成。

后续 E017 新增[独立业务授权读取与页面](INDEPENDENT_MONITORING.md)，不依赖工作台 RPC；下文仍描述 E015 的 Workspace 路径及其限制。

接口：`GET /monitor/api/workspaces/{id}/monitoring`；需要监控 Cookie 和签发它的工作台凭据，与原 Workspace 资料路由共用来源／请求体限制。私有核心对应 `/monitor/v1/workspaces/{id}/monitoring`。不接收业务、环境、SQL、URL、原始日志或其他查询参数；没有 HTTP 写端点。

顺序：从当前会话及不可变 Workspace 绑定取得范围 → 真实上游 RPC 复核所有者 → 再查本地权限 → 按固定业务／环境读取 → 再复核会话、授权、绑定版本并提交 `monitoring.read` 审计 → 才释放响应。空结果同样授权；撤权、退役、退出、上游不可用或审计失败不释放资料。响应 `Cache-Control: no-store`，没有缓存回退。

[MonitoringStore](../../p0/identity/monitoring-store.mjs)使用独立 SQLite WAL／FULL，检查与观测主键均含业务、环境、检查 ID。仅可信本地实验配置器可写入，不是已完成的网络采集协议。先配置最多 100 个预期检查，再写白名单字段；同一观察时间不同内容拒绝，重传不延长 TTL，较旧观测不覆盖较新值。重新配置清掉该范围旧观测，不将旧成功重新解释为新覆盖。

复用纯领域 `assessHealth`，显示缺失、过期、非法、时钟偏差与不适用；关键失败不会被其他成功平均掉。返回检查时间、服务端求值时间、TTL、覆盖数量和证据 ID。本轮所有结果固定标记 `dataMode: synthetic`，即便计算为 healthy 也不代表生产业务健康。未实现证据正文读取、历史趋势、管理状态编辑或监控看板组件。

授权和读取编排见 [monitoring.mjs](../../p0/identity/monitoring.mjs)，事务边界测试见 [p0-monitoring.test.mjs](../../tests/p0-monitoring.test.mjs)。集成测试运行真实 workerd、密码登录、HTTPS 适配器和两个 SQLite 文件。只在验证器内生成合成信号，不向 vite-ai.com 发请求。

复现：`pnpm check`；`pnpm p0:monitor --local`；专用 Linux VM 启动后 `pnpm p0:monitor --docker`。新集成入口各 36 项；真实浏览器入口预期 50 项，本轮未重跑浏览器。上游 bundle 和前端资源复用 E007；两个基础包源码没有修改，仅被服务端依赖。

监控数据读取目前仍需上游所有者证明，workerd 不可用时此路由返回 503；既有独立业务查询仍可用。后续正式独立监控看板必须沿自身业务授权运行，不能依赖工作台存活。服务端快照接口也不等于动态 Worker 已持有业务能力：下一步仍需最小只读委托、逐次范围复核和撤权测试。

首版目标与发布缺口见 [VPS 能力清单](../releases/V1_VPS_CAPABILITIES.md)；本轮证据见 [验收记录](../acceptance/P0_SCOPED_MONITORING_2026-12-10.md)。
