# P0 跨系统撤权与旧能力失效

本切片接续[身份桥](IDENTITY_BRIDGE.md)，在隔离环境打通“监控先撤权 → 上游撤销会话 → 验证签名回执 → 解除待同步状态”。任务 P0-06 继续为 `in_progress`；验证范围和局限见[本轮验收记录](../acceptance/P0_REVOCATION_2026-12-09.md)。

## 固定上游与补丁

原始来源为 cloudflare-os，基线 `2b51c1983aec2d6cf31822b8d540130f38c9aaf3`，保留其 [Apache-2.0 许可](../../p0/licenses/cloudflare-os-LICENSE)。[补丁](../../p0/upstream/session-revocation.patch)由米立AI在此基线上新增，明确修改三个文件：

| 上游文件 | 本轮新增行为 |
| --- | --- |
| `src/storage-schema/user-storage.ts` | 撤权版本／停用状态、按命令版本保留的撤权审计集合 |
| `src/user.ts` | 私有控制操作，同事务写审计与回执、清除原登录会话和待用设备交接；停用后拒绝认证与新令牌；重复命令不删除后续新会话 |
| `src/server.ts` | 认证后追踪连接所用凭据，每条入站／出站消息重查 User DO；失败复用上游关闭 WebSocket 的机制；实验限定为受保护 WebSocket／密码会话 |

另外增加 [session-control.ts](../../p0/upstream/session-control.ts) 和 [session-transport.ts](../../p0/upstream/session-transport.ts)，复制到新构建副本中的 `mily-*` 文件。保留上游原有 `@validateRpc()` 生成检查；没有创建同名空内核包，没有向公开 `PublicApi/AuthenticatedApi` 加控制命令。

[构建入口](../../scripts/p0/revocation-build.mjs)每次从干净固定副本独立 clone，先 `git apply --check` 再应用补丁。源码修改和所有构建输出均留在 `.local/p0/revocation-build-*/`；`../cloudflare-os` 与 `.local/p0/upstream` 的跟踪源码保持干净。运行前核对补丁 hash，变更后必须重新构建。构建包括真实 Blueprint／浏览器运行时生成、上游 TypeScript 7 检查和 Wrangler dry-run 打包，不发布服务。

安装好的固定依赖只读复用。pnpm 11 默认在 workspace 路径变化时自动安装，本脚本明确使用 `pnpm_config_verify_deps_before_run=warn` 阻止该行为，保留目录变化提示；没有忽略 TypeScript 或构建失败。首次自动重建失误与修复记录在工程日志 E005。

## 撤权协议

1. 本地操作者撤业务授权或停用用户时，监控事务先更新授权／会话、作废未兑换票据、增加用户撤权版本、创建随机命令 ID，并写审计。返回 `upstream=pending`，立即拒绝目标业务访问及新监控授权。
2. [同步进程](../../p0/identity/sync.mjs)每轮读取最多 16 个到期任务。`--once` 执行一轮，默认每秒扫描；失败按 5、10、20…秒退避，最大 300 秒，次数和下一时间持久保存，进程重启不丢任务。错误只记录固定代码。
3. [控制客户端](../../p0/identity/revocation-client.mjs)用独立 32 字节密钥签发 30 秒 HS256 命令，绑定 `iss/aud/sub/jti/revision/operation`。密钥与 UI 的 Ed25519 私钥分开。固定回环地址、不跟随跳转、3 秒超时；这只是本地实验传输，非生产 TLS 方案。
4. `MilySessionControl` 是单独绑定的 Worker entrypoint，监听实验专用控制 socket。普通用户凭据、错误签名、过期、错误 audience、额外字段和非法版本均拒绝。公开 API 不能取得 User DO 控制能力。
5. User DO 在同一事务增加不可逆停用标记、记录审计和命令版本，并删除原会话。相同 ID／版本／操作只返回原结果；相同版本不同命令或更旧版本拒绝，防止延迟请求误撤销新会话。
6. 上游签署回执，反向绑定主体、命令、版本和操作。监控侧先验签，再比较当前 pending 命令；确认审计、回执入库、清 pending 同事务完成。旧回执不能确认新任务；错误回执或审计写失败保持 pending。
7. 签票前先读取监控撤权版本总和，真实上游身份验证后在签票事务重查。验证期间即使撤权已同步完成，也拒绝使用较旧身份查询结果签发新票据（409，可重新登录后重试）。

`revocation_jobs` 只保存待处理项；确认后移入 `revocation_receipts`，不是直接删除历史。SQLite schema v2 把 E004 的 pending 记录迁移为有版本的命令，原有拒绝状态保持不变。不能用确认操作恢复业务授权或重新启用用户。

## 旧能力与范围

仅删除登录令牌不能撤销已经取得的 Workspace 引用。因此新连接中的每条 RPC 入站消息、响应和推送出站消息都通过实时凭据检查；失败时关闭整个 WebSocket。测试实际保留原 `AuthenticatedApi` 和 `Workspace` stub，在同步后调用 `whoami/getMetadata/setTitle`，全部被拒绝；其他用户独立连接继续工作。

一个连接最多登记 8 个主体，同一主体不可换用新令牌复活原连接；重新登录必须新建连接。为了不留下未覆盖旁路，此实验补丁拒绝 HTTP batch RPC 和 CF Access 认证。浏览器实际交互、其他登录渠道、持续流和并发负载尚未验证。

这是登录会话能力的失效边界，**尚未建立 Workspace 与业务／环境的不可变关联**。用户重新登录后能否打开其自有某个 Workspace 仍由上游原权限决定；P1 必须再按当前监控业务授权检查。已在撤销前获准执行的在途操作不能靠断开连接回滚，已传到客户端的数据也不能追回。不得把本轮结果标记为 Gatekeeper 旧缓存／observer 的完整验收。

停用状态写入新增的 User DO 存储；旧基线不认识这项状态。因此带该状态的数据不能直接回滚到未打补丁的旧内核并声称停用仍有效。生产版本回退／schema 兼容仍属于 P0-08 未完成内容。

## 复现

完成[原始工作台准备](STORAGE_AND_WORKSHOP.md)后：

```bash
pnpm p0:revocation:build
pnpm p0:revocation --local
pnpm p0:revocation:workshop --local
colima start mily-os-p0 --mount none --activate=false --ssh-config=false --template=false
pnpm p0:revocation --docker
colima stop mily-os-p0
pnpm check
pnpm upstream:check
pnpm readiness --strict
```

签名密钥由测试开始时生成，仅以 0600 本地文件注入；不放入 Docker 镜像构建上下文。容器运行无网络、非 root、只读根、无宿主挂载／端口发布。回执丢失代理仅在该实验内转发一个固定本地控制地址，不是产品接口或 Agent 工具。

原始结果在 `.local/p0/workshop-*/driver-result.json`，最新指针 `.local/p0/revocation.json`。全部合成用户及数据；报告保留版本、源码／补丁 hash、环境、实际结果和局限，秘密与原始数据库不提交。
