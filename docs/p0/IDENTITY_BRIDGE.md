# P0 身份与独立监控桥

本切片验证 P0-06 的可运行边界，使用真实固定上游身份和合成业务资料。代码位于 [p0/identity](../../p0/identity)，不修改只读参考仓库和两个纯监控基础包。它是实验实现，不是生产认证服务；[验证记录](../acceptance/P0_IDENTITY_2026-12-09.md)和[进度台账](../progress/README.md)说明剩余事项。

## 身份与数据流

1. 调用者持上游登录凭据访问监控桥。桥只连接配置中固定的回环 RPC 地址，调用原始上游 `authenticate(token).whoami()`，使用返回的用户 ID；不解析 token 前缀作为身份，不接受客户端角色和主体。
2. 本地已登记、未停用且没有待同步撤权的用户可获得 300 秒票据。`jose` 负责 Ed25519 签名和验签；固定 `alg/kid/iss/aud/typ`，并检查 `sub/jti/sessionId/epoch/iat/nbf/exp`。UI audience 不可用于 Agent。
3. 票据的 `jti` 摘要、主体、会话 ID、授权版本、签发及到期时间写入 SQLite。验签后在同一事务核对这些字段、消费票据并创建 8 小时会话。并发兑换只能一次成功；会话原始随机值只返回一次，数据库仅保存 SHA-256 摘要。
4. 独立 HTTP 进程读取自己的会话、用户及业务／环境授权。每次查询重新核对，审计与查询在同一事务内完成；审计失败不返回业务资料。返回结果均 `Cache-Control: no-store`，无业务缓存。
5. workerd 故障时已有监控会话继续工作，新票据请求返回 503。监控进程可在 workerd 停止期间重启并从自己的 SQLite 恢复会话。

签票逻辑在独立桥内，经上游 RPC 验证身份后执行；`p0:identity` 继续运行未打补丁的上游基线，后续 `p0:revocation` 使用[独立撤权补丁](SESSION_REVOCATION.md)。没有实现 Cookie／浏览器登录；请求的 Origin、Cookie 和 Fetch Metadata 会被拒绝，避免把实验接口当作浏览器方案。凭据在 Authorization 头传递，禁止请求体或查询参数注入身份与权限。

## 文件与接口

| 文件 | 职责 |
| --- | --- |
| [policy.mjs](../../p0/identity/policy.mjs) | 固定票据／会话期限、严格 claims 检查、错误代码 |
| [upstream.mjs](../../p0/identity/upstream.mjs) | 真实 Cap'n Web 身份校验、3 秒超时、连接释放、凭据错误与服务故障分开 |
| [store.mjs](../../p0/identity/store.mjs) | SQLite 事务、单次兑换、逐次授权、撤权、审计 |
| [server.mjs](../../p0/identity/server.mjs) | 回环 HTTP、JWT 签验、严格无正文路由、固定错误响应 |
| [manage.mjs](../../p0/identity/manage.mjs) | 本地实验操作者的登记、撤业务授权、停用用户；不暴露给 Agent 或 HTTP |
| [check.mjs](../../p0/identity/check.mjs) | 两个真实进程的集成检查、强停、审计故障与凭据扫描 |
| [identity.mjs](../../scripts/p0/identity.mjs) | 固定依赖打包、源码 hash、复用隔离运行器 |

所有业务读取需要当前监控会话。`GET /monitor/v1/businesses` 只列当前授权范围，`GET /monitor/v1/businesses/:businessId/:environment` 拒绝无权业务及环境，统一返回 404。只返回资料，不填充监控健康值。

认证入口为 `POST /monitor/v1/auth/ticket`、`/auth/session`、`/auth/logout`；logout 仅撤销本监控会话，不宣称已登出上游或全部设备。没有任意 SQL、生产 Shell、通知、发布、重启或 Agent 操作接口。

## 撤权与已知缺口

本地撤业务授权或停用用户时，同一事务先写监控授权状态、使未兑换票据失效、登记待同步任务和审计，再返回 `{monitoring: applied, upstream: pending}`。停用用户还使其全部监控会话失效；仅撤某业务时，该用户其他现有授权仍按当前授权表检查。待同步用户不能签发或兑换新票据。

上游原始基线没有所需的完整公开撤销接口。E005 已新增独立控制 entrypoint、签名回执及同步进程，见[撤权说明](SESSION_REVOCATION.md)。仅 `p0:identity` 的原始入口仍不运行该同步过程，pending 不会自动消失；`p0:revocation` 才验证闭环。SQLite v2 保留迁移前 pending，并在确认后写入 `revocation_receipts`。Workspace 业务绑定、浏览器和其他认证入口尚待完成，不能放行完整 P0-06。

SQLite 是 P0 持久化证明，不替代 P1 的 PostgreSQL／强制 RLS／正式 migration。未实现密钥轮换、TLS、浏览器 CSRF、速率限制、监控数据接入和多实例；私钥每次实验生成，0600 文件注入，未写进 Docker 构建上下文。没有用于生产部署的服务命令。

## 复现与依赖

先完成[工作台构建准备](STORAGE_AND_WORKSHOP.md)。本切片从固定独立上游副本复用 `capnweb 0.13.1`、`jose 6.2.18` 与 `esbuild 0.28.2`，不新增基础包依赖。服务使用固定 Node 24.19.0 的 `node:sqlite`；离线基础测试也在当前 Node 22.22.3 上运行，其 SQLite 实验特性提示保留。

```bash
pnpm check
pnpm upstream:check
pnpm p0:identity --local
colima start mily-os-p0 --mount none --activate=false --ssh-config=false --template=false
pnpm p0:identity --docker
colima stop mily-os-p0
pnpm readiness --strict
```

本机运行需要监听回环端口的权限，端口由 OS 分配；运行结束停止子进程。Docker 连接专用 profile，使用无网络／只读根文件系统／非 root／无 capabilities／2 CPU／2 GiB／128 进程／512 MiB tmpfs，不挂宿主目录、不发布端口。构建依赖可能联网，验证时没有外部调用。

原始报告和日志留在 `.local/p0/workshop-*/`（沿用工作台 staging 目录名），最新身份桥运行目录写入 `.local/p0/identity.json`。密钥、数据库、会话与原始日志不提交。机器验收记录只包含版本、源码 hash、环境、场景、计数、结果和局限。
