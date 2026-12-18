# 米立AI第一阶段技术架构草案

> 2026-12-17 更新 · [平台接入架构](TARGET_INTEGRATION.md)补充低配 B 的部署顺序、接入边界与集中 AI。米立AI只维护平台、标准和通用工具。微搭AI独立实现业务采集与上报。按 [P6 交接条件](../plans/PLATFORM_BETA_HANDOFF.md)完成联调与双方确认后进入 Beta。下文基础设施为原始选型建议，现网仍按 [E031](../releases/VPS_E031_CONTINUOUS.md) 运行。

| 项目 | 内容 |
| --- | --- |
| 版本／状态 | v0.1／技术建议，待评审，不代表已完成运行验证 |
| 日期 | 2026-12-07，Asia/Hong_Kong |
| 需求输入 | [第一阶段需求 v0.1](../requirements/PHASE1_REQUIREMENTS.md) |
| 源码基线 | 本机 `cloudflare-os`，`2b51c1983aec2d6cf31822b8d540130f38c9aaf3`，本轮核对工作区干净 |
| 配套文档 | [源码复用与差距清单](CLOUDFLARE_OS_REUSE_MAP.md)、[开发与微搭AI配合计划](../plans/PHASE1_DEVELOPMENT_PLAN_DRAFT.md) |
| 本轮边界 | 只读源码研究、架构与计划文档；未安装依赖、运行验证程序、修改参考项目、接入生产或编写产品代码 |

## 1. 建议结论与决策边界

建议采用 **cloudflare-os 工作台和智能体内核 + 独立监控服务** 的结构，主体全部部署于 VPS B。优先保留 workerd 运行时，在其旁边部署监控 API、Prometheus、Alertmanager 和 PostgreSQL。采集工具部署于 VPS A，业务请求不等待采集、上报或 AI 分析。

这是一项有前置验证条件的选型：**先验证 cloudflare-os 在独立 workerd 上的持久化、Facets、持久 RPC 引用和访问隔离，再确定正式移植投入。** 当前只有静态源码证据，不能把“本地能启动”写成“生产自托管已经可用”。

第一阶段的边界如下：

- 保留：React 工作台、Cap'n Web 契约、Workspace、Agent、Gatekeeper、观察审计和 Blueprint 机制。
- 扩展：中文米立AI品牌、多业务权限、监控导航、监控只读 Gatekeeper、模型预算和证据化输出。
- 新增：业务资产模型、Linux/MySQL 适配、采集协议、规则配置、事件闭环、通知投递记录、自身失联监测、VPS 部署与恢复工具。
- 暂不启用：面向生产的任意命令、SQL、发布、重启工具；任意第三方 MCP；通用自动修复；客户自助接入。
- 保留 AI 在受限沙箱中整理证据的能力。AI 生成的接入脚本仅作为待审阅产物；采集端没有接受远程任意代码的执行入口。

需求 v0.1 的历史确认状态不在本轮被改写。本次请求授权架构和计划编制；执行验证程序、产品编码及部署仍按计划中的阶段门槛推进。

### 1.1 运行时方案比较

| 方案 | 复用范围与代价 | VPS B 约束 | 建议 |
| --- | --- | --- | --- |
| A：独立 workerd 保留内核，旁置监控服务 | 可保留 Overseer、Agent、Gatekeeper、Gadget；需要打通生产配置、KV/R2、持久引用和运维 | 满足；须实测 | **首选，设置 P0 退出门槛** |
| B：将必要能力移植至 Node.js | 可复用部分前端、类型、纯函数和设计；DO、Facets、持久 stub、执行隔离均须重新实现 | 满足；工作量大 | A 失败后的重新评审候选，不以修改几个 import 估算 |
| C：cloudflare-os 放 Cloudflare，VPS B 仅运行监控 | 原内核运维较少，但主体部署地点变化，外部依赖扩大 | 不满足当前约束 | 不作为本草案默认方案 |
| D：Wrangler/Miniflare 开发栈常驻 VPS | 最快演示，开发期权限、模拟绑定、升级和数据恢复不等于生产契约 | 部署地点满足，运行保障未满足 | 仅隔离测试，不作为上线方案 |

若 P0 无法在预算内证明 A 的关键语义，交付失败证据和 B 的重新估算；不能静默切换 C、移除权限检查或把 D 包装成生产完成。

## 2. 目标结构与职责

```mermaid
flowchart TB
  U[内部运维浏览器] --> EDGE
  subgraph B[VPS B：米立AI]
    EDGE[HTTPS 入口与静态前端]
    EDGE --> WS[workerd：Workspace / Agent / Gatekeeper]
    EDGE --> API[监控 API：身份校验 / 业务权限 / 事件管理]
    WS --> GK[只读 Monitoring Gatekeeper]
    WS --> ANALYSIS[平台分析服务 / 授权 / 脱敏 / 预算]
    GK --> API
    API --> PG[(PostgreSQL：资产 / 事件 / 审计 / Outbox)]
    API --> PROM[Prometheus：指标 / 确定性规则]
    SEM[语义接收与指标导出] --> PG
    PROM -->|拉取| SEM
    PROM --> AM[Alertmanager：分组 / 路由 / 静默]
    AM -->|Webhook| API
    PG --> SEND[通知与配置同步 Worker]
    WS --> DO[(workerd 本地持久存储)]
    WS --> STORE[平台 KV / 对象存储适配层]
    PROM --> PROBE[Blackbox：受控主动探测]
  end
  subgraph A[VPS A：微搭AI]
    APP[应用 / MySQL / 后台任务]
    EXP[node_exporter / MySQL exporter]
    ADP[微搭AI独立采集与上报]
    APP -->|异步最小摘要| ADP
  end
  PROM -->|私网拉取| EXP
  ADP -->|HTTPS 有界上报| SEM
  PROBE -->|无副作用探测| APP
  SEND --> CH[主通知渠道]
  AM -->|独立紧急通知| BACKUP[备用渠道]
  ANALYSIS --> MODEL[外部模型服务]
  EXT[独立于 A / B 的失联检测] -->|探测与心跳校验| EDGE
  EXT --> BACKUP
```

| 责任主体 | 负责内容 | 故障边界 |
| --- | --- | --- |
| workerd 工作台 | 对话、分析、受限工具、资料与模板、平台用户 | 崩溃不停止 Prometheus、Alertmanager 和监控 API |
| 监控 API／Worker | 业务配置、授权、证据检索、事件、Outbox、配置下发 | 不运行模型；PostgreSQL 故障拒绝假成功并触发独立通知 |
| Prometheus／Alertmanager | 周期采样、确定性规则、合并路由、紧急通知 | 不依赖对话、模型、业务应用；保存最后验证配置 |
| 米立AI通用接入工具 | 声明校验、固定只读检查、有界传输、诊断与兼容检查 | 无同步业务依赖，断网可丢弃旧遥测并报告缺口 |
| 微搭AI | 在自身仓库定义、实现、发布和维护业务采集、适配与上报，按需复用通用工具 | 业务不等待监控回执。上报凭据无权访问监控模型、其他业务或告警投递 |
| B 的分析服务 | 持有监控用模型密钥，执行脱敏、预算、授权和用量审计 | 故障或超预算时保持原始监控、规则、事件与通知 |
| 外部失联检测 | 发现 VPS B 整机及监控主链路停止 | 独立账号／故障域；不能部署在 A 或 B 充当唯一检测器 |

首期为单机多进程部署，不承诺高可用。进程与 CPU／内存配额隔离可降低互相影响，不能抵消 VPS B 整机故障。

## 3. 技术框架与组件选择

| 层次 | 建议框架 | 借鉴／替代关系 | 选择理由与限制 |
| --- | --- | --- | --- |
| 工程组织 | pnpm workspace、TypeScript、现有 Vite/Vitest 工具链 | 继承上游 lockfile 与 catalog | 首轮不顺手升级上游工具链；基线有 Vite 装饰器兼容约束，见 S01 |
| 前端 | React、TanStack Router、Kumo、Tailwind、Phosphor | 扩展正式 `workshop-frontend` | 沿用现有组件和交互；不同时维护 experimental UI |
| 工作台通信 | Cap'n Web over WebSocket，`capnweb-validate` | 保留 `workshop-shared`、stub 生命周期和 RPC 校验 | 新监控域类型放独立包，内核改动尽量小 |
| AI 执行 | workerd、原 Agent loop、pi-agent-core／pi-ai | 保留 `agent.ts`、`ai-models.ts`，裁剪工具目录 | 不新增第二套 Agent 框架；默认只连接经审阅模型提供方 |
| 监控服务 | Node.js 受支持 LTS + TypeScript + Fastify + JSON Schema | 新增独立服务 | 提供 HTTP、接收校验、后台 Worker；具体版本在 P0 锁定 |
| 领域数据库 | PostgreSQL、`pg`、显式 SQL migrations | 新增，与 DO 存储分工 | 资产、事件、权限、Outbox 需要关系和事务；不接入 VPS A 的业务数据库作平台库 |
| 指标与规则 | Prometheus + PromQL 模板 | 新增 | 成熟采样与告警规则；仅可信内网开放，无业务级原生隔离假设 |
| 告警路由 | Alertmanager | 新增 | 复用分组、路由、静默、抑制；事件认领／关闭／复盘由米立AI实现 |
| 主机／入口 | node_exporter、mysqld_exporter、blackbox_exporter | 新增适配组合 | 不重复编写通用 CPU／磁盘采集；数据库权限按实际 collector 收敛 |
| 业务语义采集 | 微搭AI按平台标准独立实现 | 复用通用工具 | 只读解析获准摘要，限额、独立停用和回退，不接受远程 shell |
| 平台存储 | DO 本地 SQLite；KV／对象服务适配 | 保留语义、适配后端 | 不用 PostgreSQL 替换原生持久 capability；详细见第 4 节 |
| 部署 | Docker Compose、固定镜像摘要、宿主防火墙、HTTPS 反向代理 | 新增 | 适合单 VPS 管理；workerd 额外隔离要求在 P0 验证 |
| 测试 | Vitest、workerd 集成测试、Playwright、promtool | 继承并新增 | 按语义选择工具，不以浏览器页面能打开替代后端正确性 |

监控组件比较：首期选择 Prometheus + Alertmanager，优先降低自行实现规则和通知聚合的成本。VictoriaMetrics 可在实测存储压力出现后评估；Loki、全链路 OpenTelemetry、Kubernetes、Redis/BullMQ 首期不引入。日志首期只保存经过筛选和脱敏的证据片段；后台队列用 PostgreSQL 事务 Outbox 和租约，避免新增队列系统。Grafana 可作为平台管理员的可选排障工具，不作为业务负责人授权入口。

Alertmanager 提供分组、去重、路由、静默与抑制，但不提供本项目完整事件流程；该分工依据其[官方功能说明](https://prometheus.io/docs/alerting/latest/alertmanager/)。Prometheus 的 HTTP 接口应保持受控网络访问，业务隔离通过米立AI查询层落实，依据其[安全模型](https://prometheus.io/docs/operating/security/)。

## 4. VPS B 自托管设计与可行性门槛

### 4.1 已确认的源码事实

1. 上游 README 明确 `pnpm run-local` 不用于生产，独立服务器说明仍为 `COMING SOON`（S02）。
2. 后端声明 `BLUEPRINTS`、`AVATARS` KV、`BLUEPRINT_CONTENT` R2、`LOADER`、`BROWSER` 和版本元数据；DO 经 `ctx.exports` 访问（S03）。
3. `overseer.ts` 不只存聊天，还实例化 Gadget／Gatekeeper Facets，执行动态 Code Mode，存储恢复后的 capability（S04）。
4. `typed-storage` 直接使用 `DurableObjectStorage`、同步 KV 和 `transactionSync`；不是可直接替换驱动的通用 ORM（S05）。
5. 上游锁文件解析到 `workerd@1.20261123.1`；这是拟验证起点，不是已核实的生产推荐版本（S01）。

官方 workerd 配置提供 `workerLoader` 和 `durableObjectStorage.localDisk`，但当前主分支将后者标为实验性；此资料只能支持方案研究，不能证明锁定版本与本项目所有 API 组合可用。P0 必须保存目标版本 schema、镜像摘要与结果。[配置定义](https://raw.githubusercontent.com/cloudflare/workerd/main/src/workerd/server/workerd.capnp)

### 4.2 绑定适配表

| 依赖 | VPS B 拟落地方式 | 不能省略的验证 |
| --- | --- | --- |
| `ctx.exports`、DO、Facets、`ctx.restore()` | 独立 workerd 原生机制 + 本地持久卷；命名空间 uniqueKey 固定入发布清单 | 空闲唤醒、强制停止／恢复、持久 stub、Facet 状态、事务与 alarm |
| `LOADER`、Code Mode、tail loopback | workerd 原生 loader；经审阅 bindings 和出口策略 | 动态代码、尾事件、超时及失控代码不能耗尽监控进程资源 |
| `BLUEPRINTS`、`AVATARS` | 新 `platform-storage` 提供使用到的 KV 端口；实现于私有服务，数据进入 PostgreSQL 独立 schema | 文本／二进制、TTL、list／cursor、保留键、管理员配置读写一致性 |
| `BLUEPRINT_CONTENT` | 经 Worker 包装的对象端口，底层本地对象目录；异地备份；未来可替换 S3 | 实际调用的 get/put/delete/list、流、元数据、内容完整性和快照关联 |
| `GATEKEEPER_*` 服务 | 同一 workerd 配置的服务入口／binding | RPC 参数、`ctx.props`、账户隔离；跨进程原生 RPC 不作未经验证假设 |
| 监控服务访问 | 专用 `MONITORING_SERVICE` binding 连接受控桥接服务；桥接使用 HTTPS/mTLS 或私有容器网络 | 不能开放全局内网 fetch；绑定令牌和服务端授权二次检查 |
| 静态 `ASSETS`、router | 反向代理服务静态文件；保留路由契约／WebSocket升级 | `/api`、连接回调、`/api/version`、深层路由和 CSP |
| `BROWSER`／PDF | 首期关闭 PDF／截图相关入口与任务；保留必要文本资料 | 构建与初始化不得因缺少浏览器 binding 失败；不是简单删配置 |
| `WORKERS_AI`／AI Gateway | 默认直接模型 HTTPS API；Gateway 如选用则是显式外部依赖 | 无 Cloudflare 账号模式、流式输出、取消、超时、额度和脱敏 |
| `METRICS`／`ERROR_REPORTER` | 关闭云绑定；结构化日志 + 新 Prometheus 指标 | 原 metrics 无绑定会 no-op，必须新增平台自身健康指标 |
| `CF_VERSION_METADATA`／云更新检测 | 注入本地 build SHA；禁用或替代云部署更新链路 | UI 不误报版本；发布、回退版本可追踪 |

KV/R2 的端口包装属于真实开发工作。S3 服务不等于 R2 Worker binding，本地目录也不等于 KVNamespace；先盘点调用子集、提供端口和一致性测试，再改调用位置。R2 内容与 KV 元数据通过内容哈希和发布清单配对，恢复时不允许引用缺失内容。

### 4.3 运行与恢复安排

- 宿主机只开放 HTTPS 与受限管理入口；数据库、Prometheus、Alertmanager、exporter 及 workerd 调试端口不对公网开放。
- 工作台、监控 API、通知 Worker、数据库和指标服务分别设资源上限、存储卷与重启策略；Code Mode 不挂载 Docker socket、宿主目录或生产凭据。
- workerd 官方说明独立运行时自身不是完整加固的沙箱；运行可能不可信代码时需要额外安全隔离。因此 P0 要验证宿主虚拟化／隔离容器方案，不能把一个普通容器视为已经满足全部沙箱保障。[workerd 安全说明](https://github.com/cloudflare/workerd#security)
- 每次发布产出应用 SHA、上游 SHA、workerd 版本、schema 版本、配置摘要、镜像摘要与回退兼容范围。迁移采用先扩展再收缩；不兼容 schema 时，回退必须恢复配套备份。
- DO 备份优先采用停止写入后的完整一致快照，包含 SQLite/WAL、Facet 数据及命名空间配置；不得只在线复制单个 `.sqlite` 文件。PostgreSQL 用一致备份；对象内容用不可变哈希清单核对。
- 初始恢复目标建议：平台配置／事件 RPO 24 小时、RTO 4 小时；定期演练后再冻结。备份频率若不能满足业务要求，增加 WAL 归档并重新估算。
- Prometheus 指标原始数据拟保留 15 天，配置与规则单独备份；故障丢失的采样窗口显示缺口，不能补造为正常。采用本地支持的文件系统并设置时间和容量双上限。[存储说明](https://prometheus.io/docs/prometheus/latest/storage/)

P0 通过标准：在不使用 Cloudflare 云绑定的测试环境，登录、建业务工作空间、受限工具查询、一次模型交互、状态持久化、重启、恢复、撤权、出口拒绝均形成证据。测试环境可用假模型先验证契约，再在已授权预算下验证真实模型。通过 P0 后仍需 P6 完成长期运行与生产接入验收。

## 5. 业务模型、存储边界与身份

### 5.1 核心数据实体

| 实体／建议表 | 关键字段或约束 | 存储 |
| --- | --- | --- |
| `businesses`、`environments` | 名称、负责人、重要性、生命周期；环境从属业务 | PostgreSQL |
| `resources`、`business_resources`、`dependency_edges` | 主机／服务／数据库／任务／供应商；共享对象通过关联表授权；依赖有关键性 | PostgreSQL |
| `business_memberships`、`workspace_bindings` | 用户、业务、角色、授权版本；Workspace 固定所属业务和环境 | PostgreSQL |
| `adapters`、`adapter_installations`、`coverage_items` | manifest版本、兼容性、权限、数据源、验证结果、最后有效时间 | PostgreSQL |
| `check_definitions`、`rule_versions` | 期望目标集合、频率、TTL、触发与恢复条件、已生效配置版本 | PostgreSQL + 生成的 Prometheus 配置 |
| `semantic_events`、`evidence_snapshots` | 采集／接收时间、质量、hash、来源、脱敏版本、权限快照 | PostgreSQL；较大证据片段入对象目录 |
| `incidents`、`incident_signals`、`incident_updates` | 业务／环境／对象、状态、认领、恢复依据、时间线 | PostgreSQL |
| `notification_outbox`、`notification_attempts` | 去重键、渠道、尝试次数、渠道响应、人工确认、下一次尝试 | PostgreSQL |
| `maintenance_windows`、`audit_events` | 范围、原因、到期；操作者、前后版本、请求ID、结果 | PostgreSQL |
| `analysis_runs`、`analysis_evidence` | 事件／会话、模型配置、授权范围、证据ID、消耗、输出和失败原因 | PostgreSQL；完整对话仍在 DO |
| 高频资源指标 | 固定 `business_id/env_id/resource_id/check_id` 标签；共享资源用平台ID映射 | Prometheus |
| 用户会话／工作空间／聊天／Gadget | 沿用上游存储和迁移 | DO／typed-storage |

避免双主写入：监控事实和权限以 PostgreSQL 为准；聊天和 Gadget 以上游 DO 为准。Workspace 只是协作容器，不能把其原始 owner/collaborator 权限直接当作业务角色。创建业务与关联 Workspace 使用幂等任务及 `provisioning/ready/failed` 中间态，不依赖跨库事务；补偿和重试保留审计。

### 5.2 身份与授权链路

1. 复用上游认证，但关闭开放注册与公开分享；平台管理员名单仍由部署环境控制（S08）。内部用户初期用已审阅的本地登录方案；外部 SSO 另行确认。
2. 新增监控登录桥：用户通过上游已认证 RPC 换取 5 分钟监控访问票据，包含 `sub/aud/exp/jti/sessionId`，不信任浏览器传入的角色。监控 API 验签并查自己的活动会话和业务授权。
3. 监控 API 的只读页面与事件处理接口独立于工作台 WebSocket。已有浏览器监控会话建议最长 8 小时，可在监控 API 本地校验；撤销写入监控会话表立即生效。workerd 故障时已有会话可继续处理事件；新登录依赖上游身份服务，紧急通知入口需清楚提示这一限制。
4. UI 与代理身份分开：人工拥有 `monitor:configure/incident:ack/incident:close` 等权限；Agent capability 只有指定业务／环境的读权限。接口不因请求来自内部网络而信任其业务ID。
5. Gatekeeper 用不可变资源绑定限定业务／环境／对象，调用监控 API 时传短期委托凭据和审计关联ID。每次读取都查当前授权，撤权后旧 stub 和缓存不能继续返回数据。
6. PostgreSQL 应用角色不是表拥有者、不具 `BYPASSRLS`；事务内设定可信授权上下文，业务表启用并强制 RLS，连接归还前清除上下文。后台任务逐业务授权执行；跨业务管理员操作使用独立、审计化路径。RLS 是纵深防护，不能替代 API 授权。[PostgreSQL 行级安全说明](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)

平台停用用户、登出全部设备和撤销业务授权须贯通两套会话：先提交监控侧撤销记录，再使上游会话失效；同步未完成显示待处理且禁止新授权，不能仅等待票据过期。旧工作空间访问也重新查询当前业务权限。该跨存储边界列为P0/P1专项验证，不假定上游现成支持。

凭据按用途分开：安装上报凭据只有写入本安装数据的权限；Agent只有读取范围；通知凭据仅通知Worker／Alertmanager可取；数据库采集凭据留在A本机；模型密钥仅模型调用路径可取。可验证token保存哈希，需要还原的第三方密钥采用应用层加密，主密钥从宿主secret文件注入并与数据备份分开托管；原有DO中的凭据存储路径也要纳入适配盘点。支持key ID轮换、短暂双key过渡和立即撤销，错误输出不得包含密钥。

共享依赖采用“一个物理资源 + 多业务影响映射”。业务用户只得到自己业务的影响投影。上游故障事件可在管理员视图聚合，下游通知仍按业务和环境分发。首期每次 AI 分析只处理单一获权业务和环境的脱敏证据。禁止将跨范围摘要写回单业务公共资料。

指标 API 不开放任意 PromQL 给浏览器或 Agent：使用固定查询模板和允许参数，由服务端注入完整作用域。不能只在字符串末尾拼标签；选择器、聚合、缓存键、导出和分页都必须验证范围。Prometheus UI 仅平台管理员可经受控管理通道访问。

## 6. 采集与接入契约

以下双通道和批次字段保留为早期方案。当前 A 仅向 B 主动上报，两路分别为 `/collector/v1/host` 和 `/collector/v1/application`。新增上报能力需按[协议与版本规划](TARGET_INTEGRATION.md#4-标准与升级路线)核准。微搭AI按[接入指南](../integration/README.md)维护项目清单与业务逻辑，米立AI维护通用工具的能力说明和服务端范围校验。

### 6.1 双通道设计

- **通用指标拉取：** 优先建立 VPS A 与 B 的受限私网链路，由 B 拉取 node_exporter／mysqld_exporter。exporter 仅绑定本机或私网地址；不把 9100、9104、3306 暴露公网。主机指标使用成熟 exporter 的路线可参考[官方指南](https://prometheus.io/docs/guides/node-exporter/)。
- **语义事件推送：** A 上固定适配器读取已存在的任务／结果摘要，批量通过 HTTPS 向 B 上报。每个安装实例独立凭据，绑定业务、环境和允许的对象，禁止客户端标签冒充其他业务。
- 若网络政策不允许拉取，在 P0/P3 评审出站采集与 remote-write 方案，校验 WAL／队列磁盘边界后替换该传输；不默认额外铺一套双重指标链路。

### 6.2 上报协议草案

早期提议的 `POST /monitor/v1/ingest/batches` 未开放。该提案只接受注册适配器的 mTLS 身份或短期安装凭据。服务端依安装记录确定业务范围，客户端声明仅用于一致性检查。

| 字段 | 语义 |
| --- | --- |
| `schema_version`、`adapter_id`、`adapter_version` | 协议与实现版本；首期支持 v1，兼容矩阵随安装包发布 |
| `installation_id`、`boot_id`、`sequence`、`event_id` | 进程重启与消息去重；事件ID跨重试不变 |
| `resource_id`、`kind` | 已注册对象及 `heartbeat/task/business_result/dependency/backup` 等允许类型 |
| `observed_at`、`sent_at` | UTC 时间；B 补 `received_at`，三者分别保存 |
| `quality`、`payload` | schema校验后的结构化事实；默认不包含正文、token、客户身份或完整SQL |

响应返回 `accepted/duplicate/rejected` 的事件ID及原因；**只有事务持久化后才确认接收**。限流用 429 和 `Retry-After`；不支持版本用明确错误，进入适配异常；鉴权失败停止重试并提示人工处理。批次初始上限 200 条、256 KiB；超大数据拒收且记录计数。

服务端以 `(installation_id,event_id)` 唯一键幂等；相同ID内容哈希不同则拒收。事件采用至少一次投递，不承诺端到端恰好一次。乱序按 `boot_id/sequence/observed_at` 处理，旧事件保留历史但不覆盖当前状态。时间偏差超过建议 30 秒标记质量异常；未来时间不能延长“正常”有效期。TTL 不因网络重试重新开始。

### 6.3 接入包规范

`adapter-manifest.yaml` 拟记录：支持 OS／架构／运行方式、协议版本、可覆盖需求、数据来源、固定采集器清单、所需权限、最大耗时／资源、默认频率、配置 schema、制品hash、升级兼容、回退和卸载方法。首期人工安装，禁用自动升级。

| 预算项 | 建议初值，须在实际主机验证 |
| --- | --- |
| 采集周期 | 主机／服务 30秒；数据库 60秒；业务语义批次 30秒；昂贵依赖至少5分钟 |
| 单次检查 | HTTP 超时5秒；只读数据库查询2秒；全轮不重叠，超时跳过并记录 |
| A 上额外资源 | 所有监控进程合计平均 CPU 不高于单核2%、峰值不高于单核10%；RSS 合计不高于200MiB |
| 上报带宽 | 每主机平均不高于20KiB/s；单安装限流1请求/秒、突发5；指标标签严格白名单 |
| 本地缓存 | 语义事件最多50MiB或24小时，先达到者生效；优先保留最新状态，丢弃计数持久化 |
| 重试 | 5秒起指数退避，最大5分钟，加入抖动；内存队列不超过1,000条 |
| 高负载保护 | 检查并发最多2；低优先级采集减频；资源超限可停采并上报覆盖缺口 |

CPU／内存值为验收预算，不是现有工具性能保证。不能通过静默丢弃关键指标来宣称达标。A 侧优先 systemd 非特权账号和受限目录；禁止挂载 Docker socket。容器服务指标优先已有 metrics 或经审核的只读进程统计。

MySQL exporter 只启用所需 collector；账户权限按 collector 和 MySQL 版本核对。不授予业务表写权限或管理权限，不假定 `PROCESS` 等读取权限不敏感。应用实际访问业务库／接入库的结果必须来自应用已有健康信息或最少新增埋点，不能用 exporter 的连接成功替代。

## 7. 状态与告警设计

### 7.1 新鲜度与健康状态

健康状态与接入生命周期、维护窗口各自保存。为每项预期检查保存 `last_observed_at/valid_until/source/quality/coverage`；没有结果的检查仍在预期集合中，避免没有序列便被遗漏。

- 核心功能有新鲜失败证据：不可用；非核心失败或容量风险：降级。
- 必要检查缺失、超时、未支持或过期，且无已知更严重失败：未知。
- 所有已确认关键检查均通过且有效：正常；页面同时显示未覆盖范围。
- 多个信号并存时保留全部原因：已有核心失败不被“未知”覆盖，正常更不能覆盖未知。
- 维护只影响通知策略；暂停后显示暂停与最后有效状态，不产生“已恢复”。

健康汇总由 `monitoring-domain` 中确定性函数执行；阈值触发由 Prometheus 规则执行。语义接收器导出固定指标（最后成功时间、积压、最老等待、最终失败计数等），不让模型参与规则真值判断。预期对象清单导出 `expected_check`，配合 `up`、最后采集时间和序列缺失规则识别失联。

可用率提供正常／异常／未知／维护各自时长及有效覆盖比例；从有效窗口计算结果，并单列排除时间。业务结果按 `accepted → processing → completed/failed/unknown` 建模；没有预期任务或回调时为“不适用／无样本”，不伪造故障或100%成功。

### 7.2 时延预算与配置发布

核心 HTTP／服务检查建议：间隔30秒、超时5秒、规则评估15秒、失败持续60秒。无排队条件下，保守发现预算 `30+5+15+60+15=125秒`，小于需求建议的180秒。成立后 `group_wait=10秒`、事件接收／Outbox取任务不超过5秒、渠道请求超时10秒，首次发起预算不超过25秒。实际验收分别记录发生、采样、成立、发起、受理、人工确认时间，网络不可用时不声称满足送达时限。

较慢采集、付费第三方探测和业务结果超时另设SLO，不套用上述核心不可用时限。恢复默认要求连续60秒有效成功；数据缺失造成 Prometheus 告警结束时不能直接关闭事件，必须重新核对新鲜恢复证据。

规则、通知路由和维护配置版本化：API校验 → 保存待生效版本与审计 → Worker生成配置 → `promtool/amtool` 校验 → 原子替换并reload → 读回实际版本。失败保留旧配置；页面区分“已保存”和“已生效”。配置同步 Worker 不执行用户任意模板或shell。

### 7.3 事件与通知

- 信号去重键由业务、环境、规则、资源和稳定维度计算，禁止时间戳或错误正文进入指纹。一次故障用指纹加首次发生时间识别，同一事件只追加变化。
- Alertmanager 提供基础合并；米立AI将相关信号关联到事件。共享依赖按授权映射生成各业务影响记录，跨业务信息不进入其他业务通知。
- 事件工作流：`open → acknowledged → investigating → resolved → closed`；认领字段独立。`resolved` 需机器恢复证据或人工明确标注的核验记录；关闭是处置流程完成。同类故障复发保留新发作记录并链接前次事件。
- Alertmanager webhook 接收成功前必须提交事件和通知 Outbox；重复／乱序 firing/resolved 不回退状态。定期与活动告警对账，补偿接口中断；短暂故障可能无法从活动快照复原，须明确记录数据缺口，不能把对账当完整历史账本。
- Outbox 通过行锁／租约领取任务；租约到期可重试。唯一键建议 `(incident_id,transition_id,channel_id,recipient_group)`；外部渠道未提供幂等时，发送后本地提交前崩溃仍可能重复通知，文案保留稳定事件ID。
- 主要渠道失败立即记账，首次请求失败或超时即排备用；后台重试建议1、2、5、10、30分钟，最多8次，超过则死信告警。记录 `pending/attempted/accepted/failed/dead`，人工确认独立记录。
- 严重故障与“监控API／通知Worker／PostgreSQL异常”由 Alertmanager **同时直发独立备用渠道**，不以主链路报错才启动为唯一条件；避免 Outbox 本身坏掉时无人发现。备用直发优先邮件等原生接收器，具体渠道待确认；发起与接收记录尽力回填。
- 认领后仍未处置可按15／30／60分钟提醒或升级；静默有范围、操作者、原因与到期时间，不抹除事件。通知只给经授权收件人，不用一个全业务群承接所有明细。

Outbox每次投递重新核对收件权限，撤权会取消未发任务。Alertmanager独立紧急通道默认只发送最少必要故障摘要给明确获全平台故障通知权限的值班组；成员变更需验证新路由已生效后才报告完成。普通业务人员不直接进入这条不查询数据库的备用路径，避免数据库故障期间依赖过期业务授权发出明细。

VPS B 整机失联：选择独立外部服务探测 `/health/ready`，并接收经主监控链路产生的 dead-man heartbeat。建议60秒心跳、3分钟失联提醒；检测器独立保存接收人员和备用渠道。心跳仅进程存活不足够，必须校验采集、规则评估和投递队列的进展。该外部服务是明确必要依赖，供应方、费用与数据范围在P0确认。

## 8. 智能分析与 Gatekeeper 接口草案

### 8.1 原生 Monitoring Gatekeeper

采用新的 `packages/gatekeeper-monitoring/`，沿用 Vendor → User → Resource/Session 层级。资源 URL 拟为 `mily-monitor://business/{businessId}/environment/{environmentId}`，可再限定 `resource/{resourceId}`。绑定后方法不再接收任意 businessId。

| Session方法草案 | 返回与约束 | 读取权限依赖 |
| --- | --- | --- |
| `getOverview(window)` | 状态、采样窗口、新鲜度、覆盖缺口 | 当前业务／环境 |
| `listResources(filter,cursor)` | 授权资源分页，空结果仍检查枚举权限 | 业务及返回的资源 |
| `getMetricSeries(metric,resource,window,step)` | 仅允许指标模板；时间范围／点数限制 | 业务及指定资源 |
| `listIncidents(filter,cursor)`、`openIncident(id)` | 只读事件、时间线、影响和处置记录 | 业务及事件证据涉及资源 |
| `getEvidence(id)`、`getChanges(window)` | 脱敏证据、时间、hash和变更记录 | 实际读取的业务、资源、资料 |
| `getRunbook(id)` | 指定版本处置说明，不能执行命令 | 业务及资料权限 |
| `getCoverage()` | 未覆盖和适配失败原因 | 当前业务／环境 |

不提供 `executeShell/executeSql/restart/deploy/sendMessage`。通知由确定性规则与已配置路由驱动；人工确认和配置操作走人工身份API。生产操作即使在聊天中点击批准，也没有可调用的实现。

每次读统一经过 `observe`：参数限界 → 获取权限内结果 → 校验输出范围 → `authorizeObservation({subresources: ...})` → 返回。采用 `business/{id}`、`resource/{id}` 等显式依赖；`verifyObserverAccess()` 使用各观察者自己的身份检查全部范围。新 Gatekeeper 的 `getHistoricalSubresources()` 返回空数组，`addObserver/removeObserver` 为兼容空操作，遵循上游新实现规范；不复制旧连接器的历史权限跟踪机制（S12）。

缓存键包含业务、环境、资源、授权版本和查询窗口；缓存命中也重新授权。旧对话、Gadget、导出和报告读取都检查证据作用域；撤权关闭活动订阅、失效缓存并阻止新读取。已经交付到用户设备的内容无法远程收回，不承诺撤回历史下载。

### 8.2 MCP 的适用范围

`gatekeeper-mcp` 和 portal 可借鉴连接、OAuth、工具目录、范围语法和端点校验；**首期不作为生产诊断主通道**。源码把 `readOnlyHint: true` 视为读取，portal 经信任配置还可允许某些写动作自动批准；两者现有共享策略也不能等同多业务团队协作权限（S13）。

后续确需接入MCP时：管理员固定端点、固定工具及schema指纹，验证实现和账户真实权限；工具目录变更重新评审；服务端另行禁写。不能启用 `MCP_ALLOW_INSECURE` 来打通内网，也不能依靠 `readOnlyHint` 或提示词阻止生产写入。

### 8.3 证据、输出与模型失败

每次分析冻结 `analysis_id`、业务／环境／时间窗、证据ID及hash、采集时间、有效期、规则／配置版本、模型配置和操作者。输出分为事实、可能原因、缺少证据、建议步骤、影响和不确定性；每个事实能跳回证据。

初始预算建议：每次分析最多20个工具调用、总计100KiB脱敏工具结果、最多10,000输入token／2,000输出token、120秒超时；同时最多2个分析任务，每业务最多1个。每日调用额度建议50次，另设由用户确认的金额硬上限；到限只停止AI，监控继续。截断和样本不足必须显示。日志和外部文字仅作为数据，不改变工具权限；异常文本不能申请更多作用域。

首期不建设向量数据库。运维资料通过业务归属、标签与结构化检索提供，检索前过滤权限；需要语义检索时再增加独立评审。模型失败保留事件和证据，显示分析失败，可人工重试，不自动循环调用。

## 9. 前端与 Blueprint 的具体借鉴

正式前端沿用 `routes → pages → features` 约定，拟增加：

| 页面 | 核心内容 | 代码归属建议 |
| --- | --- | --- |
| 业务总览 | 待处理、健康与未知、数据新鲜度、覆盖缺口 | `pages/monitoring/OverviewPage.tsx`、`features/businesses/` |
| 业务详情 | 关键功能、对象依赖、趋势、变更、当前环境 | `pages/monitoring/BusinessPage.tsx`、`features/monitoring/` |
| 事件详情 | 时间线、证据、认领、恢复、通知尝试、分析 | `pages/incidents/IncidentPage.tsx`、`features/incidents/` |
| 接入管理 | 评估、改动清单、版本、验证、暂停、退出 | `pages/onboarding/OnboardingPage.tsx`、`features/adapters/` |
| 设置 | 业务授权、规则、通知、维护、审计 | 各 feature 独立；平台管理员复用原 admin 能力 |

路由只是加载和连线；监控业务逻辑不塞进 `App.tsx` 或 `overseer.ts`。移动端先支持告警查看、确认和分析阅读；持续显示业务、环境和时间范围；中文状态有文字说明。监控路由按需加载对话模块，访问事件不等待模型初始化。

Blueprint 借鉴可版本化模板、内容快照、绑定声明与更新机制（S10），适合创建业务工作空间、只读分析视图、接入评估记录、事件复盘草稿。首期监控核心页面用确定性前端组件；规则真值、凭据、事件主记录不放在可被Agent改写的Gadget中。接入清单模板也不是远程执行脚本的分发许可。

## 10. 容量、风险与评审事项

测试容量建议基线：5个业务、10台主机、100个监控对象、最多10,000条活跃指标序列；内部用户不超过10人、并发分析2个。VPS B 初始建议4 vCPU／8GiB内存／100GiB SSD，并预留至少30%空间；这些是测试起点，实际规格未提供。

以10,000序列、30秒采样、15天计算，约4.32亿样本；按每样本1–2字节只得到约0.43–0.86GB压缩样本量，**未含索引、WAL、head、标签、日志和其他数据库**。这只用于说明估算口径，实际预留指标卷20GiB并以实测增长率修订。[Prometheus 估算方法](https://prometheus.io/docs/prometheus/latest/storage/)

保留期建议：指标15天；脱敏证据片段7天；语义事件30天；事件、配置变更、通知尝试与分析90天；权限和平台审计至少180天，且不低于上游配置下限。事件需要的关键脱敏证据冻结随事件保存90天，并独立计费额；其他证据到期后保留来源hash与“已过期”提示，不假装可回查全文。异常标签基数、队列积压和磁盘预测先告警再限流，不能写满系统盘。

| 风险 | 应对与触发条件 |
| --- | --- |
| workerd生产语义／版本不兼容 | P0先证明；持久能力或安全隔离未过则停止A路线实施评审 |
| 上游体量大、变化快 | 固定基线，新增包优先，内核修改单独审阅；不批量同步主分支 |
| 多业务共享泄露 | API/RLS、Gatekeeper观察者、历史／缓存／通知／导出均有拒绝用例 |
| 采集负载与信息缺口 | 用预算和实际测量验收；功能未适配显示未知；退出流程先于生产启用完成 |
| 告警共因失效 | 独立备用渠道与外部失联检测；演练主渠道、API、数据库、整机分别中断 |
| 双存储关联不一致 | 明确唯一事实来源、幂等关联任务、发布清单和配套恢复演练 |
| AI建议被误当操作／事实 | 只读接口、证据引用、推测标记、预算；不配置生产执行能力 |

架构评审需要冻结：VPS B 的OS／CPU架构／规格及虚拟化条件；A/B网络；微搭AI线上基线与实际开启模块；主要和备用渠道及收件人；外部失联服务；模型服务与金额上限；日志和业务信息范围；保留期与故障时限。未知项不阻碍本草案交付，但构成相应实施任务的前置条件。

具体文件级复用、需求映射、工期、P0验证清单与联合接入计划见配套文档。
