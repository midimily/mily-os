# 独立业务监控读取与页面

2026-12-10，E017。沿 `0.1.0-alpha.1` 的 B-03／B-08 推进：已有监控会话可以独立读取自己获授权业务的合成监控快照，workerd 停机不会阻断该路径。真实采集、通知和生产存储尚未接通，两个安装包尚未生成；P0-06 保持进行中。

## 接口与权限

新增 `GET /monitor/api/businesses/{businessId}/{environment}/monitoring`，私有核心对应 `/monitor/v1/businesses/{businessId}/{environment}/monitoring`。HTTPS 入口只使用现有 HttpOnly 监控 Cookie，沿用同源请求、请求标记、禁止 query／body／Bearer、严格路径及 `Cache-Control: no-store` 约束。没有网络写接口。

路径只选择查询对象，不能授予权限：服务端将当前有效会话与业务授权关联，取得固定业务／环境后才调用数据仓库。读取前记录会话 ID、subject、撤权版本并写入 `monitoring.business.begin` 审计；读取后重新核对会话、授权和版本，验证仓库返回范围一致，提交 `monitoring.business.read` 审计后才返回结果。读取期间撤权再授回也不能通过原版本检查。

未授权业务／环境／未知对象统一 404，不查询数据；失效会话 401，读取期间授权版本变化 409，存储／审计故障 503，不释放旧缓存或证据。零检查同样授权、审计和复核。业务名称和样本不进入拒绝审计，凭据不写入审计。

新接口不返回 Workspace 资料，不调用工作台所有者 RPC，也不需要浏览器提交工作台凭据。原 [Workspace 快照接口](SCOPED_MONITORING.md) 保留所有者与固定绑定验证，workerd 故障时仍拒绝读取。两条接口各自履行权限条件，没有把 Workspace 所有权用业务授权替代。

已有监控会话只在自身有效期内可用；workerd 不可用时不能新登录。通过本地维护命令撤销业务或禁用用户、监控退出及已接通的关联退出均按现有持久状态立即拒绝后续读取。工作台撤权同步待办不延迟本地撤权；仍获授权的其他业务可以继续读取。其他认证渠道及生产密钥轮换仍在 P0 待办中。

## 页面行为

授权业务行新增“查看监控状态”。页面展示业务／环境、正常／降级／不可用／未知、有效检查覆盖、求值时间、检查关键性、原因、TTL、采集时间与证据 ID。所有样本仍明确提示“合成验证数据，不代表线上业务状态。”

读取开始先清除上次快照；失败、会话失效或授权撤销不保留原正常结论。按服务端求值时刻、证据 TTL 与浏览器单调请求耗时计算剩余展示期，最早一项有效证据过期时清空整份快照并提示未知。没有自动轮询，需再次查看或刷新；浏览器回到可见状态时沿用现有重新验证流程。

异步响应使用页面代次核对：退出、刷新或关联工作台退出引起状态变更后，迟到结果不能重绘；纯文本渲染证据，不注入 HTML。E017 尚无趋势、维护静默、事件或采集接入状态组件，不能作为完整 B-03 交付。

## 代码与复现

- [身份存储](../../p0/identity/store.mjs)：业务授权与读取前后版本检查；无新 schema。
- [读取编排](../../p0/identity/monitoring.mjs)、[私有核心](../../p0/identity/server.mjs)、[HTTPS 适配器](../../p0/browser/server.mjs)：固定范围读取和拒绝边界。
- [页面](../../p0/browser/app.js)：快照入口、过期清除、失败及迟到响应处理。
- [7 项边界测试](../../tests/p0-independent-monitoring.test.mjs)、[服务端集成](../../p0/browser/independent-checks.mjs)、[真实浏览器集成](../../p0/browser/independent-browser.mjs)：分别验证 SQLite 事务与授权、进程故障、UI 行为。

现有 E007 上游构建和 E005 fixture 准备好后，按 [P0 环境说明](README.md)使用独立目录运行：

```bash
pnpm check
pnpm p0:monitor --local
pnpm p0:monitor --docker
pnpm p0:monitor:browser
pnpm upstream:check
pnpm readiness --strict
```

macOS／Linux 服务端各预期 40 项，Chrome 入口预期 57 项（40 服务端＋17 浏览器）。Docker 需要已启动专用 VM；测试结束停止 VM。基础／上游检查不自动启动服务；readiness 当前预期退出码 2。

复用 E015 合成 SQLite 仓库和两个纯基础包；上游源码、补丁、基础包本轮不变。没有接入生产数据、发送通知或新增 Agent 工具。验收与限制见 [E017 记录](../acceptance/P0_INDEPENDENT_MONITORING_2026-12-10.md)。下一步按 alpha 顺序推进启动／功能关闭／恢复约束，再接安装身份与持久接收端、A 固定只读采集上报。
