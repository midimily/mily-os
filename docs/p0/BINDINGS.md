# P0 固定基线绑定盘点

基线：`2b51c1983aec2d6cf31822b8d540130f38c9aaf3`。检查日期：2026-12-09。相对路径均指参考仓库或 `.local/p0/upstream/`。这是已检查调用的清单，不是全部 Gatekeeper 连接器的兼容认证。

同日推进：当前 `BLUEPRINTS`／`AVATARS`／`BLUEPRINT_CONTENT` 已有受限的 wrapped binding 适配；支持范围、拒绝行为和剩余差异见[存储与工作台集成说明](STORAGE_AND_WORKSHOP.md)。下表已更新为本轮实现状态。

| 绑定／机制 | 实际调用与源码 | 本地落点及状态 |
| --- | --- | --- |
| DO 与 SQLite | `packages/workshop-backend/cloudflare.config.ts` 的 6 类迁移；`src/overseer.ts`、`src/user.ts`，经 `ctx.exports` 获取对象 | 6 类绑定已接入；真实账号／Workspace 强停恢复通过，旧 schema 升级未测 |
| LOADER／Facet／restore | `src/overseer.ts` 的 `loadGadgetWorker`、`getGadgetFacetFetcher`、`#getGadgetFacetRaw`；动态模块、空或受控 outbound、父对象恢复引用 | 已实现合成动态 Worker／Facet 探针；真实 Code Mode 未测 |
| BLUEPRINTS KV | `src/storage-schema/blueprints-kv.ts`、`src/admin-config.ts`、`src/server.ts`、`src/bundled-blueprints.ts`；字符串 get／put／delete；JSON 内日期复原 | 已接入 1 MiB 有界适配；3 个 Blueprint 安装／读取及保留键拒绝通过；旧格式迁移未测 |
| AVATARS KV | `src/server.ts:299–305`：put 二进制、get arrayBuffer、delete | 已接入；真实头像 RPC 二进制往返、超限拒绝及重启恢复通过 |
| BLUEPRINT_CONTENT R2 | `src/blueprint-archive.ts`：get、按 prefix/cursor list、批量 delete；`src/server.ts`：流式 put／get；`src/admin-settings.ts`：head、httpMetadata；`src/bundled-blueprints.ts`：packfile put | 已接入有界子集，含 SHA-256、HTTP metadata、流、分页；全部 Blueprint hash 在重启后保持；大对象后端未实现 |
| BROWSER | `src/overseer.ts` 的浏览器导出、`src/browser-export.ts` | 尚未接入；后续未启用时在功能入口明确不可用，不能靠缺失绑定静默失败 |
| CF_VERSION_METADATA | `src/deployment-config.ts` 的 id、`src/admin-settings.ts` 的 tag | 已注入固定基线 id／测试 tag；版本切换与前端提示未测 |
| 模型／Gatekeeper service bindings | `scripts/run-dev-server.ts`、`scripts/release/manifest-lib.ts` 在开发／发布时注入；后端 Env 声明 | 尚未接入；真实模型调用和外部连接器仍需单独授权范围 |
| 静态 assets／前端路由 | backend 配置中是可选方案，前端为独立构建产物 | 已接入 workerd assets，HTML／脚本及 `/api` WebSocket 可用；浏览器交互未测 |
| Observability／traces | backend 的 OBSERVABILITY 与 trace 配置、`src/agent-tracing.ts` | 尚未适配；不能将 Cloudflare 控制面配置当作独立 workerd 服务已存在 |

`BLUEPRINTS` 本轮已查直接调用中未见 list／TTL；不能因此宣布整个 Workers KV API 无需它们。P0-05 仍需检查别名封装、其他包和后续实际启用路径，并对最终声明支持的接口逐项验证。R2 的分页 cursor 与批量删除已在当前源码使用。

首个请求会安装 bundled blueprints：`src/bundled-blueprints.ts` 先写 R2 packfile，再写 KV metadata。本轮已验证这一真实链路、全部 Blueprint 的 Workspace 实例化和重启后内容一致性；生产启动及其他故障条件继续单列。

源码继承策略保持不变：独立 clone 保存原始历史和 LICENSE；本轮没有将上游包导入根 pnpm 工作区。后续内核集成需先阅读对应 AGENTS.md、RPC／持久引用／资源契约技能，再决定可复查的导入提交及补丁边界。
