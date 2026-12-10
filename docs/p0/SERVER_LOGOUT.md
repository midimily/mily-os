# P0 工作台单会话服务端退出

日期：2026-12-09。工程切片 E007，对应 P0-02／06，保持进行中。基于[关闭注册与分享](CLOSED_ACCESS.md)叠加第三层补丁；E005、E006 的产物与复现入口保留。结果见[本轮验收](../acceptance/P0_LOGOUT_2026-12-09.md)。

## 本轮行为

工作台“Sign out”现在请求服务端删除**当前凭据**。复制的 token 和该凭据取得的旧认证／Workspace 引用随即不能继续使用；同一用户的其他独立登录不受影响。确认后刷新文档，丢弃旧 WebSocket 及客户端持有的引用。

浏览器没有收到确认时，显示“Server sign out not confirmed”，保留重试入口；刷新页面仍显示未确认状态。重复点击合并当前请求；服务端已提交但回执丢失时可以重复请求，不能误撤后来创建的会话。多个挂载的 `useAuth` 实例同步退出状态；晚到的旧回执或失败不能清掉新的登录凭据。

**这是工作台单会话退出，不是跨系统退出所有设备。** 已签发的独立监控会话仍可读，已退出的工作台 token 不能再发起新的身份换票。退出前已经签发或正在签发的票据、监控会话及其他设备会话不在本次单凭据删除范围内。现有签名撤权／停用仍用于跨系统停用链路。

## 上游复用与代码位置

| 位置 | 实现 |
| --- | --- |
| `user.ts:endMilySession` | 复用原 session token、SHA-256 索引和 `transactionSync`；只删除对应记录，同行为审计存为 `milySessionEnds`，不保存明文凭据 |
| `server.ts` 与 [session-logout.ts](../../p0/upstream-logout/session-logout.ts) | 独立 HTTP 退出确认，避免受保护 WebSocket 在凭据失效后拒绝发送自己的退出回执 |
| `useAuth.ts` | 复用原本地清理、原生通知清理与登录代次保护；增加 pending／failed／confirmed 流程及多实例同步 |
| [serverLogout.ts](../../p0/upstream-logout/serverLogout.ts) | 同源请求、5 秒客户端期限、只接受 204，确认后重载连接 |
| [LogoutStatus.tsx](../../p0/upstream-logout/LogoutStatus.tsx) | 沿用 Kumo 的 Banner／Button／Loader；Root 和 ProtectedRoute 在未确认时阻止显示已登录工作区 |
| [session-logout.patch](../../p0/upstream-logout/session-logout.patch) | 可审阅的上游增量，独立 Git 副本依次应用，不改参考仓库 |
| [测试](../../p0/logout/check.mjs)与[浏览器用例](../../p0/logout/browser.mjs) | 真实 DO 持久化、旧引用失效、重复请求、监控范围及实际浏览器流程 |

没有为 Agent 增加任何操作工具，没有修改两个纯监控基础包。退出接口只接受请求方持有的完整凭据，不接受“用户名即可注销”或以管理员身份批量注销。

## HTTP 契约

`POST /api/session/logout`，无查询参数、无正文；`Authorization: Bearer <username>:<secret>`、`Origin` 必须等于当前请求 origin，`Sec-Fetch-Site: same-origin`，`X-Mily-Request: logout`。拒绝 Cookie，不提供 CORS 放行。前端使用 `credentials: omit`、`redirect: error` 和 `cache: no-store`。

| 状态 | 含义 |
| --- | --- |
| 204 | 该凭据已不存在；包括重复提交和不存在的凭据，不披露账号存在性 |
| 400 | 查询参数或正文不符合约定 |
| 401 | 凭据格式或编码不合法 |
| 403 | Origin／Fetch Metadata／请求标记不符合要求，或携带 Cookie |
| 405 | 非 POST |
| 503 | 无法确认存储操作，客户端保留未确认状态 |

所有响应 no-store。服务端检查规范 Base64，用户名采用密码登录的字符范围并限制 128 字符。workerd 将空 POST 也表示为流：先拒绝非零 Content-Length，再最多读取一个 chunk、等待不超过 1 秒，不缓冲任意正文。

客户端临时把待退出的凭据保存在当前标签页 `sessionStorage`，用于刷新后的重试；收到确认才清除它及匹配的 `localStorage` token。仍沿用上游 JS 可读取凭据的模型，不等同 HttpOnly／TLS 方案。关闭标签页会丢失这个待办，无法确认时应继续重试或使用已有停用流程；本轮没有后台退出任务。

## 复现

先按 E005／E006 说明准备固定上游依赖和 fixture bundle，再执行：

```bash
pnpm p0:logout:build
pnpm p0:logout --local
pnpm p0:logout:browser
colima start mily-os-p0 --mount none --activate=false --ssh-config=false --template=false
pnpm p0:logout --docker
colima stop mily-os-p0
pnpm check
pnpm upstream:check
pnpm readiness --strict
```

构建保留源代码历史／许可和每层补丁散列；前后端类型检查、真实 bundle、鉴权与路由测试全部执行。Vitest 的临时配置只允许读取独立副本与其复用的基线依赖，解决符号链接依赖的 `?raw` 导入被拒绝的问题；不改参考配置、不跳过用例。

每次验证使用全新实验目录、合成账户，先用 E005 fixture 建立历史数据再切到关闭版。Linux 容器无网络、无宿主挂载、无端口发布、非 root、只读根；密钥在运行时生成。浏览器是本机 Chrome 的临时隔离上下文，普通成功请求直接由浏览器发出。只有“丢回执”故障代理使用 Playwright 重放，显式补回其遗漏的同源 Fetch Metadata，确认真实 204 后丢弃响应。

## 剩余边界

- 监控页面的浏览器身份交换、联动退出、TLS／CSRF／HttpOnly 和 Workspace 业务／环境绑定仍未实现。
- 当前仅验证密码会话；CF Access、OAuth／原生设备 handoff、已派生的其他凭据不纳入本轮退出覆盖承诺。
- 在途工作是否被中止、持续流、全部界面、跨标签页自动同步、审计保留策略和审计存储失败注入仍需补齐。旧引用测试验证的是退出完成后的后续操作拒绝。
- 尚未提供生产账户预置、正式反向代理 origin 配置或发布方案；不能将本地 HTTP 实验配置当作生产安全部署。

本轮不改变 P0–P6 阶段门槛，`readiness --strict` 仍应返回 2。
