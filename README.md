# 米立AI · mily-os

米立AI是面向内部运维的多业务智能监控维护系统，计划基于 cloudflare-os 二次开发，运行于独立的 VPS B。首个接入业务为运行于 VPS A 的微搭AI（vite-ai）。

米立AI负责根据被监控系统的技术与运行环境，提供适配的检查、采集、上报和诊断工具。被监控业务仅作轻量、松耦合、可撤销的配合。首期智能体负责发现问题、分析原因和提供处置建议，生产操作由人工审阅执行。

## 当前状态

**2026-12-14，用户反馈 E025 已在 VPS B 跑通。** 按[Mac Studio 开发自测与双 VPS 生产验证流程](docs/progress/MAC_VPS_WORKFLOW.md)推进。B 运行监控平台，直接提供 HTTPS 8447，身份内核只监听回环。A 用于验证 vite-ai.com 的只读采集和上报。Mac 已通过登录、迁移和回退测试。生产登录、长期容量、自启恢复和 A → B 联调仍需现场证据。见[运行状态检查](docs/releases/VPS_E025_RUNBOOK.md#4-检查状态及首次登录)和[E025 记录](docs/acceptance/P0_E025_2026-12-14.md)。

**2026-12-14，用户回传 E024 已在 Debian 12 amd64 VPS B 上启动，8448 本机 HTTPS 返回 200。** [现场记录](docs/acceptance/P0_E024_INSTALL_2026-12-14.md)显示运行约 102 秒时服务占用 166.2 MiB，服务 Swap 和 OOM 计数均为零。旧版排查可按 [8448 手册第 7.2 节](docs/releases/VPS_PREBUILT_8448.md)验证 Mac 隧道访问与登录，长期容量待实测。A 采集包沿用 E021，应用摘要生产者、生产存储、事件和通知仍待完成，P0–P6 正式状态不变。

完整首个试用目标仍为 `0.1.0-alpha.1`；E022 源码路线生成 B 的 `0.1.0-alpha.1-test.e022`，既有双包为 `0.1.0-alpha.1-test.e021`，均仅供安装测试。B 平台包包含内部登录、接收与授权视图，A 包包含只读采集和有界上报。alpha 默认关闭 AI／动态 Code Mode，完整 v1.0 目标保留。

2026-12-11 部署方向更新：用户已决定停止在 VPS 源码编译，已实现[预编译运行包](docs/releases/PREBUILT_PLATFORM_DEPLOYMENT.md)与[E024 详细操作手册](docs/releases/VPS_PREBUILT_RUNBOOK.md)。新版本在实际限额内按需使用内存，采用独立目录及最长 1 小时的放宽版现场试运行；旧 E022 门槛与归档不改写，原生容量仍待验证。

- [E023 入门 VPS 实验记录](docs/acceptance/P0_SMALL_VPS_2026-12-11.md)：用户已回传原生 512 MiB 受限构建成功，峰值约 350.6 MiB；后续运行准入已拒绝（可用 571 MiB，距门槛差 197 MiB），历史 QEMU 失败分别保留。

- [E022 VPS 源码构建与详细初始化手册](docs/releases/VPS_SOURCE_RUNBOOK.md)、[VPS 脚本](deploy/source/README.md)与[E022 验收记录](docs/acceptance/P0_HYBRID_BUILD_2026-12-11.md)保留为历史构建路径；本机签名归档已准备，尚未发布 GitHub Release。

- [VPS 测试安装操作手册](docs/releases/VPS_TEST_RUNBOOK.md)、[构建说明](docs/p0/TEST_KIT_BUILD.md)与[E021 验收](docs/acceptance/P0_VPS_TEST_KITS_2026-12-10.md)

- [alpha 双软件包交付定义](docs/releases/ALPHA_PACKAGE_SCOPE.md)与[研发台账核对](docs/progress/AUDIT_2026-12-10_ALPHA.md)
- [完整 v1.0 VPS 能力清单与发布条件](docs/releases/V1_VPS_CAPABILITIES.md)（B：Debian 12 入门 VPS；A：Debian 13 腾讯云轻量主机）
- [服务／ready／任务摘要采集](docs/p0/APPLICATION_COLLECTION.md)与[E020 历史验收](docs/acceptance/P0_APPLICATION_COLLECTION_2026-12-10.md)
- [alpha 启动与兼容回退](docs/p0/ALPHA_LIFECYCLE.md)、[主机采集上报](docs/p0/HOST_COLLECTION.md)与[E019 历史验收](docs/acceptance/P0_HOST_COLLECTION_2026-12-10.md)
- [独立业务监控读取与页面](docs/p0/INDEPENDENT_MONITORING.md)与[E017 历史验收](docs/acceptance/P0_INDEPENDENT_MONITORING_2026-12-10.md)
- [E015 固定范围监控快照](docs/p0/SCOPED_MONITORING.md)与[历史验收](docs/acceptance/P0_SCOPED_MONITORING_2026-12-10.md)
- [编码工程进度台账](docs/progress/README.md)与[逐轮工程日志](docs/progress/ENGINEERING_LOG.md)
- [硬内存限制与崩溃恢复](docs/p0/HARD_MEMORY_AND_RECOVERY.md)、[E014 验收记录](docs/acceptance/P0_HARD_MEMORY_2026-12-10.md)
- [独立 Code Mode 执行服务](docs/p0/PROCESS_EXECUTOR.md)、[独立进程验收记录](docs/acceptance/P0_PROCESS_EXECUTOR_2026-12-10.md)
- [只读 Code Mode 与假模型](docs/p0/CODE_MODE.md)、[假模型验收记录](docs/acceptance/P0_CODE_MODE_2026-12-10.md)
- [Workspace 业务绑定](docs/p0/WORKSPACE_BINDINGS.md)、[绑定验收记录](docs/acceptance/P0_WORKSPACE_BINDINGS_2026-12-10.md)
- [全设备退出与后台重试](docs/p0/ALL_DEVICE_LOGOUT.md)、[全设备退出验收](docs/acceptance/P0_ALL_DEVICE_LOGOUT_2026-12-10.md)
- [工作台凭据关联退出](docs/p0/LINKED_LOGOUT.md)、[关联退出验收](docs/acceptance/P0_LINKED_LOGOUT_2026-12-10.md)
- [HTTPS 监控浏览器入口](docs/p0/BROWSER_MONITOR.md)、[浏览器验收记录](docs/acceptance/P0_BROWSER_MONITOR_2026-12-10.md)
- [身份桥实现与复现](docs/p0/IDENTITY_BRIDGE.md)、[身份桥验证记录](docs/acceptance/P0_IDENTITY_2026-12-09.md)
- [工作台服务端退出](docs/p0/SERVER_LOGOUT.md)、[退出验收记录](docs/acceptance/P0_LOGOUT_2026-12-09.md)
- [注册分享关闭与浏览器验证](docs/p0/CLOSED_ACCESS.md)、[本轮验收记录](docs/acceptance/P0_ACCESS_2026-12-09.md)
- [跨系统撤权实现](docs/p0/SESSION_REVOCATION.md)、[本轮验证记录](docs/acceptance/P0_REVOCATION_2026-12-09.md)

- [P0 编码入口与复现命令](docs/p0/README.md)
- [P0 首批运行时验证记录](docs/acceptance/P0_2026-12-09.md)
- [存储与工作台集成说明](docs/p0/STORAGE_AND_WORKSHOP.md)
- [真实工作台集成验证记录](docs/acceptance/P0_WORKSHOP_2026-12-09.md)

- [工程基础与推进入口](docs/foundation/README.md)
- [基础技术决策记录](docs/architecture/FOUNDATION_DECISIONS.md)

- [第一阶段需求草案 v0.1](docs/requirements/PHASE1_REQUIREMENTS.md)
- [第一阶段技术架构草案 v0.1](docs/architecture/PHASE1_ARCHITECTURE_DRAFT.md)
- [cloudflare-os 源码复用与差距清单](docs/architecture/CLOUDFLARE_OS_REUSE_MAP.md)
- [第一阶段开发及微搭AI配合计划草案](docs/plans/PHASE1_DEVELOPMENT_PLAN_DRAFT.md)
- 目标仓库：<https://github.com/midimily/mily-os>
- 架构参考源码位于本机同级只读目录 `../cloudflare-os`
- 本次参考基线：`2b51c1983aec2d6cf31822b8d540130f38c9aaf3`

## 推进顺序

1. 使用 `pnpm install --frozen-lockfile --ignore-scripts` 安装基础依赖，再运行 `pnpm check`。
2. 使用 `pnpm upstream:check` 核对参考源码，`pnpm readiness` 查看阶段状态和缺少的环境输入。
3. 依P0清单验证独立workerd构建、运行与恢复，完成自托管路线评审。
4. 依任务与证据推进P1–P6；生产部署与业务接入在明确授权范围执行。

架构草案建议优先验证 workerd 自托管，保留 cloudflare-os 工作台与智能体内核，新增独立监控链路；已提出组件、接口和分阶段任务建议，均待评审和运行验证。微搭AI线上基线及文件级改动清单尚待联合核对。

本地演示：`pnpm demo`。只使用合成数据验证“新鲜正常→过期未知”，不启动服务。上游内核尚未导入，本地检查通过不等于workerd自托管通过。
