# alpha 启动与兼容回退基础

2026-12-10，E018 基础／E019 主机扩展／E020 应用扩展。新增可独立常驻的 alpha 启动命令、内部账号初始化、能力关闭及停机快照／候选版本切换。它仍是开发候选，未完成 Debian 宿主安装、签名交付与真实生产存储验收，不等于两个 alpha 软件包已经发布。

## 入口与边界

`p0/alpha/` 复用 IdentityStore、MonitoringStore、业务授权编排和撤权协议。新 HTTPS 服务不代理工作台 RPC；提供内部登录、会话退出、授权业务及快照；E019/E020 增加独立安装身份的固定主机与应用接收路由。浏览器按上游既有 Argon2id 参数计算密码摘要，凭据不进入 localStorage，监控会话仍使用 Secure／HttpOnly Cookie。登录请求限制长度、并发和每分钟尝试数；此限额为进程内预算，重启会重置，尚非生产分布式防滥用方案。

固定 cloudflare-os 基线上新增 `MilyAlphaIdentity` 入口，沿用真实 UserDurableObject 的账号、密码摘要验证、会话及撤权。独立启动配置只绑定该入口，且没有 WorkerLoader／模型／外网能力；完整 `/api`、Workspace、Agent、Code Mode、分享、注册、模型入口均拒绝。E018 禁止全部采集写入；E019/E020 仅放开[固定主机协议](HOST_COLLECTION.md)和[服务／任务协议](APPLICATION_COLLECTION.md)，不允许通用业务写入。管理员会话不能改变这份启动上限。上游默认工作台入口保留用于后续完整版本，不在 alpha socket 上开放。

初始化在新的私有目录临时绑定 `MilyAlphaProvisioner`，仅接受本机生成密钥和固定账号字段；运行阶段不绑定该入口。不会启动旧的公开注册 fixture，不写默认账号，也不会覆盖既有实例。部分初始化失败时保留目录并拒绝重用，当前需要检查后重新选取干净目录，尚无自动续做初始化。

## 生命周期与命令

构建：`pnpm p0:alpha:kernel` 然后 `pnpm p0:alpha:build`；仅在独立本机副本构建，固定上游和许可不变。产物位于忽略提交的 `.local/p0/alpha-release-*`，包含启动代码、前端、固定内核 bundle、许可与 SHA-256 清单；Node／workerd 二进制暂由配置指定，未形成安装归档。

以固定 Node 24.19.0 执行产物中的 `cli.mjs`：

```text
init <release> <new-instance> <config.json> <enrollment.json> <tls-key.pem> <tls-cert.pem>
serve <instance>
snapshot <stopped-instance> <new-backup-directory>
switch <stopped-instance> <compatible-release> <new-backup-directory>
restore <snapshot> <new-instance> <compatible-release>
```

配置字段为 `node`、`workerd` 的真实绝对二进制路径，`listenHost`（127.0.0.1 或 0.0.0.0）、固定非特权 `port`、`kernelPort` 及匹配的 HTTPS `origin`。启动核对 Node／workerd 版本、制品清单、数据库 schema 和存储兼容标识。实例目录 0700，以非 root 专用用户常驻；TLS 证书主机／有效期和密钥匹配在初始化时检查。TLS 续期／轮换与部署服务管理仍待集成。

初始化文件包含 `accounts: [{username,passwordHash}]`、`businesses`、`grants`；必须 0600，摘要依上游 `hashPassword` 计算，不传明文默认密码。文件由操作者保管，不提交、打印或自动删除。运行期本机操作工具和服务管理不向 Agent 或 HTTP 开放。

进程分为监管器、身份内核守护进程、HTTPS 监控进程。子进程只继承固定最小环境；监管器强停时 IPC 断开触发子进程清理。SQLite OS 锁阻止双开和服务仍运行时的快照／切换；子进程持有活动读锁直到关闭，避免只因监管器消失就开始拷贝。身份内核故障不终止已有会话监控读取；当前需操作者重启单位恢复身份服务，没有自动内核重拉或告警。

## 兼容和回退

制品采用固定 profile 和存储契约散列，当前 profile 为 `alpha-monitor-application-v1`，identity v5、monitoring v1、receiver v2。E018 的 `alpha-monitor-only-v1` 和 E019 的 `alpha-monitor-host-v1` 实例不自动迁移到 E020；当前需独立初始化，跨 profile 切换明确拒绝。未知 schema、不同契约、能力放宽、改动或缺失制品、软链接均拒绝。校验散列只证明本地完整性，不能代替可信渠道和发行签名；当前仍信任本地提供的制品。

`switch` 必须停机，先核对候选兼容性和当前数据库，再制作完整快照，最后 fsync 并原子更换版本指针。回退也走同一命令，**保留当前数据库**，因此不会回滚后续撤权。`restore` 校验完整快照后只恢复到新目录；快照含凭据，需按秘密资料保管。恢复历史快照会恢复历史会话和权限，生产恢复后的凭据吊销／轮换流程尚未验收。

本轮兼容切换以同一源码构建内容的不同候选标识验证机制，没有上一份已发布 alpha，不宣称已证明任意旧代码／跨 schema 降级。模拟未来 schema 明确拒绝，不能用直接换旧二进制绕过。

## 验证与后续

E018 历史切片 Linux 16/16、macOS＋真实 Chrome 19/19；8 项新增离线边界测试。E019 含采集扩展的最终切片为 Linux 23/23、macOS＋Chrome 27/27，见[E019 历史验收](../acceptance/P0_HOST_COLLECTION_2026-12-10.md)。E020 为 Linux 30/30、macOS＋Chrome 36/36，另有真实 VM systemd 只读检查 2/2，见[最新验收](../acceptance/P0_APPLICATION_COLLECTION_2026-12-10.md)。覆盖干净初始化、真实登录、能力拒绝、TLS／CSRF、停机与监管器强停、数据持久、快照／新目录恢复、撤权后回退、损坏制品／未来 schema 拒绝、签名全设备退出、退出重试、限流及页面过期／迟到响应。

Linux 是固定 Debian 12 用户态的隔离容器、Colima Linux 内核，不等于 Debian 12 VPS 宿主与 systemd 安装验收；未作低配／24 小时测试。原 E017 工作台入口和 E014 执行器未重跑，上游仅重建 backend，原 React 前端不进入新入口。后续继续主服务／应用 ready／任务摘要、生产存储、通知与实际双包交付，P0–P6 不据此放行。
