# P0 Workspace 业务与环境绑定

2026-12-10，E011。继续 P0-06，保持 `in_progress`。这是现有 Workspace 与独立监控资料的最小绑定切片；没有开放共享，也没有把整个工作台的所有读写迁入业务权限体系。结果见[验收记录](../acceptance/P0_WORKSPACE_BINDINGS_2026-12-10.md)。

## 本轮实现

本地操作者将一个已经存在的 Workspace 固定关联到一个账号、业务和环境。只有该账号当前同时拥有业务授权和真实 Workspace 所有者访问权，监控入口才返回 Workspace 标题及绑定业务资料。Workspace 的 owner／build 身份本身不会授予业务权限。

复用固定 cloudflare-os 的 `authenticate().whoami()`、`openWorkspace(id).getMetadata()`、Cap'n Web promise pipelining 和 E006 的所有者访问限制。`WorkspaceMetadata.owner` 出现时代表协作者，本切片拒绝；同时核对实际 Workspace ID、用户类型和 `role=build`。不传分享密钥，不枚举管理员资料，不创建或改动上游 Workspace，不新增内核补丁；继续运行 E007 构建。

| 文件 | 职责 |
| --- | --- |
| [workspace.mjs](../../p0/identity/workspace.mjs) | 绑定输入、配置编排和跨异步验证的读取流程 |
| [store.mjs](../../p0/identity/store.mjs) | v5 绑定状态、固定范围、当前授权、事务审计及版本检查 |
| [upstream.mjs](../../p0/identity/upstream.mjs) | 固定回环地址上的新鲜身份／Workspace 只读证明 |
| [bind-workspace.mjs](../../p0/identity/bind-workspace.mjs) | 本地操作者配置／退役工具，没有 HTTP、RPC 或 Agent 写入口 |
| [HTTPS 入口](../../p0/browser/server.mjs)和[页面](../../p0/browser/app.js) | Cookie 与工作台凭据配对、查看绑定资料、失败与迟到响应处理 |

## 配置状态与失败

配置记录包含 `requestId`、`workspaceId`、`subject`、`businessId`、`environment` 五个字段，额外字段拒绝。请求 ID 为 UUID，角色、目标服务地址和 SQL 不由配置请求扩展。

1. 本地事务核对已登记的用户、业务和授权，保存 `provisioning` 与审计；该状态不列为可读绑定。
2. 使用操作者提供的该账号工作台凭据，向固定回环上游实际认证并打开 Workspace。凭据通过仅所有者可读的本地文件输入，不放入命令参数、绑定表或审计。
3. 上游返回后再次核对当前授权、撤权版本、凭据退出记录及任务版本，确认与审计同事务提交为 `ready`。这里的 ready 仅表示配置已完成，不代表上游当前在线或业务健康。
4. 验证失败记录 `failed`；审计也失败时保留原未完成状态。可以在重启后使用同一请求 ID 和有效凭据重试。并发旧结果不能覆盖已退役或更新的任务。
5. `retired` 保留原范围且递增版本，立即停止通过监控入口读取。原 Workspace ID 不能重新绑定到其他业务、环境或账号，也不能借重试复活。

配置不保存原始凭据，因此失败任务由操作者显式重试，没有绑定后台自动重试。E010 的全设备退出后台队列继续独立运行。当前只关联已有 Workspace；“创建业务并自动创建 Workspace”的跨库任务及补偿仍属于后续 P1。

已经 ready 的同一请求重放只返回既有配置状态；当前实时访问权仍由每次读取重新验证。

构建后的实验目录包含 `bind-workspace.mjs`；在该目录、对应 workerd 正在运行且已具备 `identity-config.json`、SQLite 和有效本地输入时，使用隔离 Node 24 工具链执行：

```text
node bind-workspace.mjs bind workspace-spec.json workspace-credential.txt
node bind-workspace.mjs retire <workspace-id>
```

凭据文件必须是普通文件且没有组／其他用户权限；工具只输出固定状态或固定失败码。完整测试会生成合成账号并执行该工具，结束时删除临时凭据输入文件；服务不会常驻。此入口不是生产账户配置流程。

## 每次读取的授权链

`GET /monitor/api/workspaces` 使用 HttpOnly 监控 Cookie，只列出当前账号、当前业务授权下配置完成的绑定定位信息，不缓存上游标题。最多 100 项，完整分页尚未实现。空列表也写审计；列表不是实时访问许可。

`GET /monitor/api/workspaces/:id` 还要求工作台 Bearer 凭据。HTTPS 入口只把规范凭据转给固定私有核心；正文、query、跨源和额外公共写路径仍拒绝。核心要求工作台凭据摘要与签发该监控会话的摘要相同，即使同账号换了另一凭据也必须重新登录监控。

核心先在事务内验证会话、绑定、账号及业务授权并写开始审计，然后以本次工作台凭据进行真实 RPC。在 RPC 返回后，再次验证会话、绑定版本和业务授权，写完成审计，最后只返回白名单字段：Workspace ID／标题及服务端绑定的业务 ID／环境／名称。客户端无法用 URL 参数替换业务范围；审计失败不释放资料。

工作台验证超时／停机时返回不可用，不返回缓存标题；独立业务列表仍可按已有监控会话查询。监控撤权、凭据关联退出或绑定退役发生在 RPC 期间时，完成检查拒绝旧结果。浏览器开始查看时先清旧资料；跨标签页退出触发页面重新验证，迟到资料响应不能重新显示。已传到浏览器的副本无法由服务端擦除。

## 迁移与边界

SQLite v5 新增 `workspace_bindings` 和范围索引。DDL、版本和迁移审计同事务；v4 的有效会话、授权、关联退出拒绝、全设备退出待办与回执保留。旧核心拒绝 v5；更早数据库仍执行既有 v3 失效迁移。兼容降级继续归 P0-08。

本切片只限制独立监控入口的绑定资料。直接工作台的所有者仍可打开未绑定 Workspace，其聊天、Gadget、导出和 Agent 尚未接入该绑定；不能把本轮当作这些路径的业务范围验收。所有者限制继续保留，协作者角色映射、只读 Agent 委托和 Gatekeeper scope 注入尚未实现。没有模型、通知、生产接入或真实监控样本，健康仍显示未知。

## 复现

```bash
pnpm check
pnpm p0:monitor --local
pnpm p0:monitor:browser
colima start mily-os-p0 --mount none --activate=false --ssh-config=false --template=false
pnpm p0:monitor --docker
colima stop mily-os-p0
pnpm upstream:check
pnpm readiness --strict
```

接下来优先验证 P0-04／07 的真实 Code Mode 只读与假模型链路，再结合既有绑定明确 Agent 的受限委托方式；没有把当前监控 Cookie 变成 Agent 凭据。
