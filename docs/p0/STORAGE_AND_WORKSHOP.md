# P0 本地存储适配与真实工作台集成

本轮在固定上游源码构建产物上接通真实后端和前端资源。源码仍来自 `.local/p0/upstream` 的完整独立 clone；没有修改参考仓库、去掉 RPC 校验、模拟登录成功，或把运行时依赖放进两个监控基础包。

## 实现选择

`p0/storage/bindings.js` 通过 workerd 的 internal extension／wrapped binding 为上游提供 `BLUEPRINTS`、`AVATARS`、`BLUEPRINT_CONTENT`。工厂只接收配置指定的底层 DO namespace 和 scope，客户端不提供 scope。`store.js` 的一个 DO 对应一个绑定命名空间，以 SQLite 存储对象 bytes、metadata、expiration；`core.js` 负责边界校验、限量读流和游标。

这条路径避免改动上游所有使用 `env` 的入口及 DO 构造函数。内部存储没有业务 HTTP 路由，也没有动态 SQL 接口。测试 Worker 通过单独回环 socket 访问，仅用于合成存储契约验证；它不是监控服务或 Agent 工具。

上游原有 `ctx.exports`、DO、鉴权及 Cap'n Web RPC 均来自原始构建产物。打包先执行上游 `build:worker`／`capnweb-validate`，再由 Wrangler `deploy --dry-run` 生成 bundle。运行阶段直接使用 `workerd serve`，不常驻 Wrangler 或 Miniflare。

## 明确支持的子集

| 接口 | 当前实现 | 失败及限制 |
| --- | --- | --- |
| KV get／getWithMetadata | text、json、arrayBuffer、stream；缺失／过期为 null | 不支持批量 get、cacheTtl；读取不模拟全球缓存 |
| KV put／delete | 字符串、字节、流；metadata；expiration／expirationTtl | TTL 至少 60 秒；同时指定两种过期方式拒绝；过期行目前只隐藏，未做物理清理 |
| KV list | prefix、limit、cursor、metadata、expiration | 按字节序分页；游标绑定 namespace、API 类型及 prefix；不模拟快照一致性 |
| R2 put／get／head | 字节、字符串、null、Blob、流；HTTP／custom metadata、MD5 etag、SHA-256 校验 | 单对象上限 1 MiB；超限或流失败不写入，校验失败不覆盖旧值 |
| R2 body | stream、arrayBuffer／text／json／blob，bodyUsed、单次消费 | 小对象在写入前完整缓冲，不是大对象流式存储 |
| R2 list／delete | prefix／cursor／limit；批量删除；分页后允许删除已读对象 | 不支持 delimiter、include、startAfter 等额外参数 |
| 未支持的操作 | 未知选项直接抛错，未实现方法不可调用 | range、onlyIf、multipart、S3、全量 R2 校验算法均未实现 |

1 MiB 是本轮主动设置且实测的保守上限，不是 Cloudflare 官方容量上限。数据与 metadata 在同一 SQL 行提交；大对象、并发吞吐及总容量治理仍需后续存储后端。接口语义参考 [KV 读取 API](https://developers.cloudflare.com/kv/api/read-key-value-pairs/) 和 [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)。特别是本适配器对流采用有界缓冲，不能据此声称支持原生 R2 的全部流长度约束。

存储 namespace 是部署内部绑定边界，不能代替 P1 的业务权限。Blueprint 保留键 `.adminConfig`／`.featured` 的拒绝仍由上游公共 API 执行；底层绑定必须允许 AdminSettings 合法读写这些键。

## 运行命令

先完成 [P0 工具链及上游构建](README.md)，然后运行：

```bash
pnpm p0:workshop:build
pnpm p0:workshop --local

colima start mily-os-p0 --cpus 4 --memory 8 --disk 30 --runtime docker \
  --mount none --activate=false --ssh-config=false --template=false
pnpm p0:workshop
colima stop mily-os-p0
```

每次 `p0:workshop` 都生成新的 `.local/p0/workshop-<timestamp>/`，保存配置、manifest、bundle、前端资源、状态和结果；macOS 和 Docker 结果分开。生成器记录原始 bundle hash、上游 SHA 和预期 Blueprint 名单，复制上游 LICENSE。

本机运行器使用 workerd 自动分配的回环端口，并读取 control FD 获取地址，避免抢占已有服务。测试结束关闭 RPC 引用和整个 workerd 进程组。Linux 镜像构建仅打包白名单文件，不包含本机状态、凭据和日志；容器无网络、非 root、只读根文件系统、无挂载、2 CPU／2 GiB／128 进程，结束后删除。

## 验证与下一步

当前验证：真实注册、密码哈希凭据登录、错误凭据拒绝、普通用户无管理能力、头像二进制往返、3 个内置 Blueprint 安装／下载／实例化、保留键拒绝、Workspace 改名、跨用户拒绝、SIGKILL 后重新登录及所有文件 hash 不变；wrapped binding 缺少底层 STORE 时启动失败。客户端密码使用随机合成 hash，未验证浏览器 Argon2 表单流程。

前端验证是原始 HTML 和脚本资源可访问，没有宣称浏览器渲染、表单交互或完整用户体验已经验收。运行配置为 `WORKSHOP_ENVIRONMENT=test`，关闭全局网络；未接模型、外部 Gatekeeper、Browser、通知或生产服务。

P0-02／05 本轮切片有运行证据，任务整体保持 `in_progress`：仍需正式启动配置、浏览器交互、存储容量及故障行为补齐。接下来按计划接入身份与监控票据桥，并验证撤权和工作台故障时的独立访问；真实模型调用继续留待明确授权。
