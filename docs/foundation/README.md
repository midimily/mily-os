# 技术架构工程基础与阶段推进入口

**2026-12-23 20:53 · [E052 修复原账号看板](../acceptance/E052_ORIGINAL_LOGIN_2026-12-23.md)**　[8447 公网入口](https://mily.midimily.com:8447/) 已更新。在旧页面遇到「监控服务暂不可用」时请强制刷新。原平台与邀请 Beta 保持独立授权。

**2026-12-23 20:46 · [E051 统一登录](../acceptance/E051_SHARED_LOGIN_2026-12-23.md)**　[8447 公网入口](https://mily.midimily.com:8447/) 已验证 manager 账号进入邀请 Beta。原账号登录后的页面错误已在 E052 修复。

**2026-12-23 20:16 · [邀请 Beta 已上线](../acceptance/BETA_LIVE_2026-12-23.md)**　[打开平台、下载智能体包并提交申请](../releases/INVITATION_BETA.md)。支持 test 和 staging，首个产品尚未登记。既有全天观察无法确认连续性，未计通过。当时生产入口为 E050。

**2026-12-23 · [Linux 邀请版连续接收](../acceptance/BETA_INVITATION_LINUX_2026-12-23.md)**　短测已核对双人审批、两路接收、换钥和撤权。修复第 1,025 轮的归档计数后，全天观察于香港时间 12:40:48 独立启动。[复核与判读](../integration/beta/OBSERVATION.md) · [首批试接时间表](../plans/NEXT_PRODUCT_MONITORING.md)

**2026-12-23 · [邀请续期与换钥](../integration/beta/RENEWAL.md)**　新建本机实例支持维护人预签、网页确认和发送器更新。接入工具候选 `0.5.0-beta.1` 可保留未确认队首。运行 `pnpm --silent beta:capacity` 估算同盘快照与恢复空间。[验收与限制](../acceptance/BETA_RENEWAL_2026-12-23.md)

**2026-12-23 · [平台管理 → 产品接入管理](../integration/beta/CONSOLE.md)**　新建本机 Beta 实例支持网页发放预签邀请、独立审批、分路暂停与恢复、撤权和范围审计。[Chrome 验证](../acceptance/BETA_CONSOLE_2026-12-23.md)通过 25 组。[下一产品接入时间表](../plans/NEXT_PRODUCT_MONITORING.md)按测试授权与首报安排。

**2026-12-23 · [操作员准入和暂停验证](../acceptance/BETA_OPERATOR_2026-12-23.md)**　[操作手册](../integration/beta/OPERATOR.md)列出本机测试构建的分权、邀请、首报和退出方式。平台暂停与产品方停写互相独立，重启和同机冷恢复保留限制。

**2026-12-23 · [Beta 准入准备](../acceptance/BETA_OBSERVATION_2026-12-23.md)**　运行 `pnpm --silent beta:readiness` 查看待验任务中已有部分报告、尚未登记或引用无效的项目。运行 `pnpm --silent readiness --strict` 核对现场输入与 P0 退出条件。[Linux 连续观察](../integration/beta/OBSERVATION.md)单独留证。

**2026-12-23 · [Beta 第四阶段本机验收](../acceptance/BETA_INVITATION_2026-12-23.md)**　[邀请试接](../integration/beta/INVITATION.md)支持按范围展示开发者入口、双人复核、在线计划切换与回退。仅使用合成产品。正式发布和真实产品试接仍待 P6 交接。

**2026-12-22 · [Beta 第三阶段本机验收](../acceptance/BETA_KIT_2026-12-22.md)**　[接入工具候选](../integration/beta/KIT.md)支持干净项目独立生成与验证。运行包和维护脚本独立验签。本机测试通过，真实邀测和正式分发仍按 P6 交接推进。

**2026-12-22 · [Beta 第二阶段本机验收](../acceptance/BETA_COEXISTENCE_2026-12-22.md)**　新增 `staging` 隔离范围和多主机接收。主机分库存储，业务按产品环境独立授权。见[限额、换钥和恢复说明](../integration/beta/COEXISTENCE.md)。

**2026-12-22 · [Beta 第一阶段本机验收](../acceptance/BETA_EMPTY_INSTANCE_2026-12-22.md)**　空实例支持独立登记主机和业务指标。测试入口限定为本机 HTTPS 和 `test`，参见[命令与合成样例](../integration/beta/README.md)。正式 P0–P6 状态不变。

**2026-12-22 · [mily-os Beta 产品规划](../plans/BETA_PRODUCT_PLAN.md)**　以空实例独立接收、多产品隔离和[智能体接入工具](../plans/BETA_AGENT_ONBOARDING.md)为首批目标。[阶段任务](../../config/phase-gates.json)与 [P6 交接](../plans/PLATFORM_BETA_HANDOFF.md)继续独立核验。

**2026-12-22 17:11 · [mily-os E050 已上线](../acceptance/E050_RELEASE_2026-12-22.md)**　新版监控总览、服务心跳和移动导航已发布。公网三项资源与签名包一致，保留 vite-ai 生产授权和 AI 定时器。[发布与回退](../releases/VPS_E050.md)

**2026-12-22 · [E049 平台定时诊断](../acceptance/E049_ALPHA_2026-12-22.md)**　mily-os 集中调用模型，vite-ai 只上报聚合数据。公众号和[企微机器人](../acceptance/E049_BOT_2026-12-22.md)分别授权、独立计量。[模型维护](../releases/VPS_E049.md) · [机器人维护](../releases/VPS_E049_BOT.md)

**2026-12-22 · [E048 实装与第 2 代生产回执](../acceptance/E048_ALPHA_2026-12-22.md)**　mily-os 已支持在当前会话修改自己的密码。vite-ai 公众号执行队列已开始生产定时采集。请按[当前维护手册](../releases/VPS_E048.md)操作，首签向导仅供查阅历史。

**2026-12-21 · [公众号队列维护入口](../releases/WECHAT_TRIAL.md)**　仅限原 Mac 维护人交互执行。复用固定目标的签名交付物，用户在网站自行登录。观测器仅核对已授权业务的页面显示，不新增平台接口、生产查询或智能体权限。

**2026-12-21 · [mily-os E047 合并发布](../acceptance/E047_ALPHA_2026-12-21.md)**　mily-os 于 17:40 切换到 E047。5 个数据库、8 份归档和费用账本已隔离复核，生产 v1 双路有新数据，测试 1.2.0 读回成功。公众号首报与全天稳定性分别核对，首报无需等到次日。原 Mac 用 `pnpm --silent platform:alpha` 查看进度。[发布与回退手册](../releases/VPS_E047.md)。

2026-12-17 更新 · [平台交付与 Beta 准入](../plans/PLATFORM_BETA_HANDOFF.md)调整 P6 的退出条件。平台维护通用工具、标准与监控 AI，微搭AI在自身仓库独立开发和维护业务上报。

日期：2026-12-08。状态：工程准备已建立，P0–P6正式阶段尚未通过。

2026-12-09 更新：P0 编码已启动，当前进展见 [P0 编码入口](../p0/README.md)和[验证记录](../acceptance/P0_2026-12-09.md)。下文“本轮”描述的是 12 月 8 日的准备范围，阶段当前状态以任务清单为准。

同日后续已接通受限存储适配与真实上游启动链路，见[工作台集成说明](../p0/STORAGE_AND_WORKSHOP.md)。

当前已继续编码[独立身份桥](../p0/IDENTITY_BRIDGE.md)，逐轮变化与剩余任务统一记录在[工程进度台账](../progress/README.md)。后续已实现[跨系统撤权](../p0/SESSION_REVOCATION.md)、[注册分享关闭／浏览器验证](../p0/CLOSED_ACCESS.md)及[工作台服务端退出](../p0/SERVER_LOGOUT.md)。以下 12 月 8 日的准备范围不是当前全部实现清单。

2026-12-10 已接通[HTTPS 监控浏览器入口](../p0/BROWSER_MONITOR.md)及[工作台凭据关联退出](../p0/LINKED_LOGOUT.md)，随后完成[全设备退出与后台重试](../p0/ALL_DEVICE_LOGOUT.md)，E011 已实现[独立监控入口的 Workspace 业务绑定](../p0/WORKSPACE_BINDINGS.md)；工作台其他数据路径的业务授权及生产部署仍待完成。

E012 已完成[真实只读 Code Mode／本地假模型](../p0/CODE_MODE.md)的 macOS 与 Linux 验证；原生 CPU 限制未达到、内存限制和业务委托仍待验证，不构成 P0 放行。

E013 已接通[Linux 独立执行服务](../p0/PROCESS_EXECUTOR.md)，通过任务 CPU 限额、超时、取消、RSS 监测与进程回收验证；每任务硬内存上限、业务委托和生产恢复仍待补齐。

E014 已完成[硬内存限制、总资源预算与同目录崩溃恢复](../p0/HARD_MEMORY_AND_RECOVERY.md)的 Linux 验证；继续真实业务只读委托、跨范围拒绝及生产宿主评审，P0 未退出。

E015 已完成[固定范围监控快照](../p0/SCOPED_MONITORING.md)的双环境合成验证，并明确[首版 VPS 范围](../releases/V1_VPS_CAPABILITIES.md)。用户确认生产目标 B 为 Debian 12 入门 VPS、A 为 Debian 13 腾讯云轻量主机；本机实验条件不等于该目标已验收。

E016 已定义[alpha 双软件包](../releases/ALPHA_PACKAGE_SCOPE.md)并[核对台账](../progress/AUDIT_2026-12-10_ALPHA.md)。以下第 1–5 节保留 12 月 8 日工程准备口径，不代表当前实现；当前状态和编码优先序以研发台账为准。

E017 已完成[独立业务监控读取与页面](../p0/INDEPENDENT_MONITORING.md)：工作台停止时已有监控会话仍能读取合成快照，读取中撤权与过期／迟到响应均验证拒绝或清除。alpha 真实采集闭环、发布包和部署验收仍未完成。

E018 已完成[alpha 启动与兼容回退基础](../p0/ALPHA_LIFECYCLE.md)；E019 已接通[Linux 主机真实采集与 HTTPS 上报](../p0/HOST_COLLECTION.md)，主机状态不等同于业务整体健康。独立安装包、真实 VPS、服务／任务／通知与低配验收仍未完成，阶段状态不升级。

E020 已增加[固定主服务、网关／Product ready 和关键任务摘要采集](../p0/APPLICATION_COLLECTION.md)，完成实际受控来源的持久上报／授权视图与失败验证；微搭AI摘要生产者及线上接入仍未完成，正式阶段状态不变。

E021 已制作 Debian 12／13 amd64 离线安装测试包及 [VPS 操作手册](../releases/VPS_TEST_RUNBOOK.md)，签名校验、非 root 管理工具与隔离安装验证已完成（QEMU amd64，B 20/20、A 18/18）；不改变正式阶段及 alpha 六项门槛。

2026-12-11 E022 增加 B 的预构建 SDK、应用源码构建与 [VPS 初始化手册](../releases/VPS_SOURCE_RUNBOOK.md)。实际运行和局限见 [E022 验收](../acceptance/P0_HYBRID_BUILD_2026-12-11.md)；SDK 本机交付不等于 GitHub 发布或真实 VPS 验收，正式阶段不升级。

E023 对用户报告的 954 MiB B 主机展开[内存适配实验](../acceptance/P0_SMALL_VPS_2026-12-11.md)：用户已回传原生 512 MiB 受限构建成功，峰值约 350.6 MiB、OOM 计数未增加；历史 QEMU 段错误保留。构建后只读 runtime 检查已拒绝，可用 571 MiB 低于 768 MiB 门槛；准入不等于容量验收。

2026-12-14 更新。后续按[Mac Studio 开发自测与双 VPS 生产验证](../progress/MAC_VPS_WORKFLOW.md)执行。B 运行预编译平台，用户反馈 [E025](../acceptance/P0_E025_2026-12-14.md) 已跑通。A 用于验证只读采集。保留 [E024 运行包](../releases/PREBUILT_PLATFORM_DEPLOYMENT.md)和旧版源码构建证据。两台 VPS 均无需源码编译，原生长期容量与生产闭环待验证。

本轮结果见[工程基础验证记录](VERIFICATION_2026-12-08.md)。

本轮依据用户“完成第一步技术架构基础，做P0到P6推进前准备”的请求，建立本地代码基础和检查入口。当前可运行的是契约验证、健康状态判断、任务／文档检查和合成数据演示；没有HTTP服务、认证服务、采集器、数据库迁移、通知发送或生产部署。

## 1. 已落实的基础

| 交付 | 位置 | 用途 |
| --- | --- | --- |
| pnpm工作区、固定依赖和严格TS编译 | 根目录package.json、pnpm-lock.yaml、tsconfig.build.json | 一条命令构建与检查，不依赖VPS或模型 |
| 监控领域共享类型 | [monitoring-contracts](../../packages/monitoring-contracts/README.md) | 健康、生命周期、证据与上报契约 |
| v1语义事件JSON Schema | [ingest-batch.v1.json](../../packages/monitoring-contracts/schema/ingest-batch.v1.json) | 区分任务／依赖／业务结果／备份，拒绝未知字段和冒充业务标签 |
| 纯健康状态归约 | [health.ts](../../packages/monitoring-domain/src/health.ts) | TTL、未知、关键失败、新鲜度和覆盖判断 |
| 上游基线清单 | [upstream-baseline.json](../../config/upstream-baseline.json) | 固定SHA、工具链、15个关键文件hash；只读核对 |
| 阶段与需求清单 | [phase-gates.json](../../config/phase-gates.json) | 7阶段、22任务、41需求映射、14验收与8补充场景 |
| 环境信息模板 | [inputs.example.json](../../config/inputs.example.json) | 将未提供信息显式保留为null，不编造VPS或生产配置 |
| 工程决策 | [基础决策记录](../architecture/FOUNDATION_DECISIONS.md) | 记录本地工具链与上游集成边界 |
| 验收记录规范 | [证据模板](../acceptance/EVIDENCE_TEMPLATE.md) | 统一版本、环境、步骤、结果及局限 |
| CI检查配置 | [.github/workflows/foundation.yml](../../.github/workflows/foundation.yml) | 推送／PR执行相同基础检查；不部署、不调用模型，结果以对应提交的 Actions 记录为准 |

参考源码仍位于同级 `cloudflare-os`，未导入本仓库；当前文件没有复制上游实现。P0应先在独立工作副本复现上游构建，记录版本和绑定，然后再导入固定基线并保留历史／许可。不能用本项目的小型构建成功替代上游完整构建。

## 2. 本地命令

本轮验证环境：Node 22.22.3、pnpm 10.30.1。开发依赖为TypeScript 5.9.3、Ajv 8.17.1，通过锁文件固定。这里是准备工具链，不是最终workerd生产版本承诺。

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
pnpm upstream:check
pnpm readiness
pnpm demo
```

- `pnpm check`：TS检查、编译、Node测试、需求／任务／文档链接／包边界检查。无需网络、Docker、模型或外部数据库服务；新增身份桥测试使用临时 SQLite 文件。

E022 增加部署归档失败边界检查后，`pnpm check` 另需宿主 Python 3；仍不下载依赖或启动 Docker。VPS 工具准备见 [源码初始化手册](../releases/VPS_SOURCE_RUNBOOK.md)。
- `pnpm upstream:check`：只读核对参考仓库HEAD、干净状态和15个文件hash。默认 `../cloudflare-os`；其他位置可设置 `MILY_UPSTREAM_PATH`。不自动clone、fetch、checkout或改参考仓库。
- `pnpm readiness`：列出各阶段状态及缺少的环境输入，只输出字段名，不回显用户填写值。
- `pnpm readiness --strict`：P0证据或其必需输入未齐时返回退出码2；它与基础检查分别运行，预期当前为2。退出码1表示任务清单或命令错误。
- `pnpm demo`：合成数据的schema验证与“新鲜正常→过期未知”演示，不监听端口、不发请求、不创建真实业务。

`dist/`、`node_modules/`、`.pnpm-store/`、`.local/`、`artifacts/` 均忽略。可删除 `dist/` 后重建；不要把密钥、真实业务日志或数据库文件放进示例或验收文档。

## 3. P0前需要填写的输入

将 `config/inputs.example.json` 复制到 `.local/inputs.json`，只修改各项 `value`，其他字段保持不变。该文件不提交。没有信息就保留null；不要把TBD或估计值冒充已确认值。

P0优先项：目标OS、CPU架构、核数、内存、磁盘、隔离方案、测试环境标识及独立失联检测方案。没有VPS B时可以先确认一台等价Linux隔离测试机，不将本机macOS当作Linux生产验证结果。

后续输入：A/B网络、微搭AI实际发布版本、主／备用渠道、模型提供方和金额上限、允许的脱敏字段。值里只填说明或凭据引用，不填token、密码、SSH私钥。填写模板只是条件登记，不构成部署或发送通知授权。

## 4. 从准备进入P0–P6

1. P0-01：使用固定上游基线，在独立工作副本安装其工具链、复现完整构建并盘点云绑定。保存实际输出，更新任务状态。
2. P0-02至08：按[开发计划](../plans/PHASE1_DEVELOPMENT_PLAN_DRAFT.md)在确认的隔离环境验证启动、持久化、动态执行、适配、身份、无云路径和恢复。当前没有用空测试替代这些用例。
3. P0报告明确“通过、失败、未测”，再确定workerd路线和资源投入。基础工具使用TS5不意味着可以将上游TS7项目降级。
4. P1 建立资源与权限，P2 和 P3 分别交付基础监控与接入标准。P4 完成事件与通知，P5 验证平台只读 AI。P6 核对微搭AI独立上报的真实版本，验证增量指标、隔离、通知和恢复回退。全部验收通过并经双方确认交接后，米立AI进入 Beta，正式发布另行评审。

准备完成时所有阶段任务为 `not_started`，验收场景为 `not_run`。基础健康函数只是P2的一个可复用输入，不能据此把P2-01标记为完成。后续任务完成时添加仓库内脱敏证据路径；脚本拒绝无证据的 `passed` 和未完成依赖的阶段退出。

任务清单检查只验证结构、文件存在和依赖，不鉴定证据真实性或自动批准阶段。完整验收仍由实际运行结果和负责人审阅决定。

## 5. 12 月 8 日准备范围与后续落点（历史）

| 模块 | 当前情况 | 后续阶段 |
| --- | --- | --- |
| 监控契约／健康纯逻辑 | 有源码和测试，可独立构建 | P1/P2/P3完善业务契约 |
| cloudflare-os内核／前端 | 只读参考、基线已记录，未复制 | P0验证后导入；P1品牌与身份 |
| monitoring-core／worker | 仅模块职责和端口设计，没有服务空壳 | P1/P2/P4 |
| gatekeeper-monitoring | 只有架构中的接口提案，未实现 | P5；实施前审阅资源／observer契约 |
| platform-storage | 只有绑定适配矩阵，未假定兼容 | P0/P1 |
| adapters／Go工具 | 只有协议和适配模板规范 | P3 |
| Compose／Prometheus／Alertmanager | 部署边界文档，没有可误启动的生产配置 | P0/P2/P4 |

首次集成时为各服务建立真正可启动的最小切片及对应失败检查。不要预先铺满返回200的占位健康接口，也不要让尚未实现的能力显示正常。
