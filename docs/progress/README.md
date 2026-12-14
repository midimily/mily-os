# 编码工程进度

**2026-12-14 · E026 工程整理完成，用户反馈 E025 已在 VPS B 跑通。** [Mac 磁盘盘点与双 VPS 分工](MAC_VPS_WORKFLOW.md) · [运行状态检查](../releases/VPS_E025_RUNBOOK.md#4-检查状态及首次登录) · [验收与局限](../acceptance/P0_E025_2026-12-14.md)。B 平台 `0.1.0-alpha.1-test.e025` 的签包编号为 `e025-ac9e0953c7ba72ed77d31533`。首次上传验签后曾因缺少域名证书停止，后续跑通由用户确认。尚无当次运行输出，原生登录、长期容量和 A → B 联调仍待核实。

更新于 2026-12-14（Asia/Hong_Kong）。用户回传 Debian 12 amd64 VPS B 的终端结果，**E024 第 4 步安装和第 7.1 步本机 HTTPS 检查均已通过**。运行约 102 秒时 8448 返回 200，3011 由 workerd 监听。服务内存约 166.2 MiB，截至采样峰值 166.5 MiB，服务 Swap 及 OOM 计数均为 0。954 MiB 主机当时可用约 416 MiB。见[原生安装与启动记录](../acceptance/P0_E024_INSTALL_2026-12-14.md)。旧版可按[8448 续操作手册](../releases/VPS_PREBUILT_8448.md)核对身份就绪及 Mac 登录。长期容量仍未验证，P0–P6 正式状态不变。

早期可行性验证：在 Mac 回环地址上单独启动 E024 的应用代码，以临时证书模拟指定域名的 8447 端口，无 nginx 的 HTTPS 首页、合成账号登录、授权读取和退出均通过。已签名 E024 的部署工具仍只允许本机访问。当时域名、可信证书、续期及已有实例迁移尚未部署或验证，见[工程日志](ENGINEERING_LOG.md)。

E024 基线采用[预编译运行包部署](../releases/PREBUILT_PLATFORM_DEPLOYMENT.md)。版本 `0.1.0-alpha.1-test.e024`，releaseId `e024-a3973327e68936685c942f8c`，交付目录 `artifacts/e024-prebuilt/`。8 个上传文件，归档约 91.32 MiB。开发环境复用已签名的应用编译结果，更新部署工具、策略、手册后重新签名。交付时基础检查 200/200（运维包装内 Python 19/19）。试运行准入要求宿主可用内存至少 256 MiB，内存与 Swap 上限各 512 MiB，CPU 100%，单次最长一小时。见[预编译安装手册](../releases/VPS_PREBUILT_RUNBOOK.md)及[E024 交付记录](../acceptance/P0_PREBUILT_2026-12-11.md)。

历史切片 E022 已实现“预构建 SDK＋VPS 应用源码构建”：固定内核／Node 22 和 24／workerd／pnpm／打包工具、宿主验签解包、离线源码检查与构建、本机签名和初始化脚本。入口见 [VPS 源码初始化手册](../releases/VPS_SOURCE_RUNBOOK.md)与[E022 验收](../acceptance/P0_HYBRID_BUILD_2026-12-11.md)。本机签名归档已准备，未发布 GitHub Release 附件；SDK 生产端仍依赖已验证的本地内核与 E021 输入，目标 VPS 不需要上游源码。既有候选与构建证据保留，不要求继续在 VPS 编译。

E022 现场修订：用户 VPS 在根检查与 app 构建后遇到 esbuild EACCES；已修复继承不可进入 cwd 的代码缺口。Linux 专项 3/3、完整源码构建及基础 142/142 通过；原 SDK／首批签名归档保持不变，重试步骤见 [手册第 4.1 节](../releases/VPS_SOURCE_RUNBOOK.md)，[修订验收](../acceptance/P0_SOURCE_CWD_2026-12-11.md)记录实际证据。后续原生完整构建已回传成功，见 E023 现场记录；systemd 验收仍待完成。

历史 E023 现场进展：用户回传原生 Debian 12 amd64、954 MiB 主机的一次完整受限构建成功，候选 `e022-3a688afc388403567d0935dd`；512 MiB scope 峰值 350.6328125 MiB，三个退出码为 0，OOM 计数未增加。证据为终端片段，完整日志／总测试数／来源摘要仍待核对，见[原生构建记录](../acceptance/P0_NATIVE_VPS_BUILD_2026-12-11.md)。后续只读 runtime 检查已拒绝：free 可用 572 MiB，检查时 571 MiB，距 768 MiB 门槛差 197 MiB；可见 cgroup 无有限上限不是拒绝原因。保留成功候选，资源条件变更后再按[手册第 3.1 节](../releases/VPS_MEMORY_RETRY.md#31-原生构建成功后的只读检查)复核，不重传／重建或反复执行相同探针。这是 E022 默认策略的历史结论；当前用户已选择 E024 独立放宽版进行现场试运行，原生容量仍未验证。

补充路线评估：默认运行准入拒绝不等于原生最低内存已确定。已核对[现有主机的运行替代方案](../releases/SMALL_VPS_RUNTIME_OPTIONS.md)，优先考虑独立的低内存／有限 Swap／限时原生试验，再按测量优化常驻进程与内核依赖；E024 已实现独立配置与本机测试；原 E022 默认规则和阶段状态不变。

本机历史验证：基础 172/172、同源 2 GiB 源码 7/7＋平台安装 20/20、独立 768 MiB 安装／初始化／运行 9/9 通过；512 MiB QEMU 构建两次 SIGSEGV／OOM=0 仍保留，不因原生单次成功认定根因。完整失败与边界见 [E023 记录](../acceptance/P0_SMALL_VPS_2026-12-11.md)，capacityValidated 仍为 false。

完整试用目标仍采用 [alpha 双软件包范围](../releases/ALPHA_PACKAGE_SCOPE.md)。用户已确认 B Debian 12 与 A Debian 13 均为 x86_64；B 已报告 1 CPU／954 MiB／构建后检查可用 571 MiB／此前空闲磁盘 14598 MiB；A 的精确资源仍待登记。B 当前采用 `0.1.0-alpha.1-test.e025` 预编译域名直连版；原 E022 源码路线与已有双包 `0.1.0-alpha.1-test.e021` 仍为安装测试包，见 [VPS 操作手册](../releases/VPS_TEST_RUNBOOK.md)，本机 QEMU 安装验收 B 20/20、A 18/18 已通过，不计完整 alpha 发布。微搭AI生产摘要、真实 VPS 平台持续运行／自启、低配容量、通知与独立失联仍未验收。

阶段状态的机器来源是 [phase-gates.json](../../config/phase-gates.json)；每轮变更、检查和剩余事项写入[工程日志](ENGINEERING_LOG.md)。原始运行资料留在忽略提交的 `.local/`，仓库只保存脱敏证据。

| 任务 | 当前状态 | 已编码／实测 | 剩余退出条件 |
| --- | --- | --- | --- |
| P0-01 基线与构建 | 进行中 | 固定上游 SHA、独立副本、完整构建、绑定清单；E022 签名 SDK／应用构建解耦及真实来源；E023 用户回传原生受限构建成功；E024 固定 SDK 编译结果与来源校验；E025 复用已签名应用与运行时、更新 HTTPS 入口和部署工具后重新签名 | 完整部署依赖和保留功能范围定稿 |
| P0-02 启动骨架 | 进行中 | 独立 workerd、真实浏览器登录／刷新／退出，注册／分享关闭，HTTPS 监控页面、工作台关联退出、全设备退出及后台重试、Workspace 绑定资料入口、独立业务监控快照页面；E018 独立常驻启动、内部账户初始化与能力关闭；E025 域名 TLS、登录保护、常驻单元与证书同步 | E025 用户反馈已跑通，待核对身份和登录、平台持续运行／自启、生产统一入口／TLS、有效策略展示和完整产品交互 |
| P0-03 持久化 | 进行中 | KV／SQL／Facet／持久 stub／alarm 强停恢复 | 长时间空闲、并发故障、上游完整持久化路径 |
| P0-04 动态隔离 | 进行中 | 真实只读 Code Mode／假模型；独立任务进程、Linux CPU／时长／硬内存与总预算、取消、暂停时内核约束；持久任务记录、独占锁、强停后清理和不重放验证；工作台与监控持续响应 | 受限业务读取、跨范围与撤权委托；生产宿主和长期压力验证 |
| P0-05 存储适配 | 进行中 | 有界 KV／R2 子集、三种 Blueprint 下载／实例化、缺绑定拒绝 | 扩展或明确裁剪剩余语义、配额和更多故障行为 |
| P0-06 身份桥 | 进行中 | 真实身份、即时撤权、签名回执、旧 Workspace 失效；HTTPS／HttpOnly／CSRF；工作台凭据关联撤销监控会话与票据、持久待办；全设备退出、签名回执后台重试、v5 迁移；Workspace 固定范围、真实所有者与业务授权复核、重登录撤权及迟到资料保护；E015 合成监控快照持久化；E017 独立业务读取、读取前后撤权版本复核、工作台停机／监控重启可读、页面过期／失败／迟到响应保护 | 聊天／Gadget／导出／Agent 的业务范围、协作角色和委托、工作台菜单整合、完整多标签页登录仲裁、其他认证渠道、持续流、安全部署与密钥轮换 |
| P0-07 无云路径 | 进行中 | 无网络容器中的本地假模型、真实 SDK／工具循环、503／取消和重启恢复；alpha 身份专用入口、未交付功能后端拒绝 | 完整版本功能裁剪与失败 UI；真实模型调用需单独明确授权 |
| P0-08 备份回退 | 进行中 | 完整停写快照／干净恢复；E018/E019 兼容候选切换、保留当前撤权和接收数据、未来 schema／损坏制品拒绝；E024 与 E025 离线双向迁移、旧会话失效与样本连续性 | 旧已发布 build／迁移兼容、升级中断、RPO／RTO 和密钥备份策略 |
| P1–P6 | 未开始 | 两个纯监控基础包提供后续输入 | 依赖阶段与业务验收全部保留 |

当前开发制品包含真实 Linux 主机采集、安装身份、持久队列／接收端、固定服务／live／ready／单任务摘要和独立应用视图；原业务快照仍明确 synthetic，应用链路使用受控 HTTP 与摘要文件验证。主机视图复用服务端业务授权和读取前后撤权复核，仅对五项主机资源得出结论。没有生产接入、事件／通知或 Agent 业务工具。P1–P6 原型输入不等于正式阶段开始或退出。

## alpha 软件包交付进度

| 交付 | 已有基础 | 尚缺的交付能力 | 当前结论 |
| --- | --- | --- | --- |
| B 平台安装包 | 固定上游、内部账户、监控接收／视图；E021 非 root 安装、单元生成、备份恢复与兼容候选切换；E022 另有 SDK＋源码路线；E024 签名预编译包／独立资源配置／运维助手；E025 域名直连与自动升级 | 原生宿主自启／低配、生产存储、完整看板、规则、事件、主备通知、失联检测、真实版本升级回退 | E024 原生安装、启动及本机 HTTPS 已通过，E025 已获用户运行确认，登录与长期容量待验证；E021／E022 历史 QEMU 安装各 20/20；完整 alpha 未达标 |
| A 微搭AI采集适配包 | 固定主机／systemd show／网关和 Product ready／单任务摘要读取、两路持久队列和 HTTPS | 真实来源、MySQL 实例探针、宿主 systemd／预算、轮换和正式版本迁移 | E021 安装测试包、诊断／队列备份／切换／停用通过 QEMU 18/18，预算短测通过 |
| A→B 基础闭环 | 主机及应用读取→HTTPS 持久确认→授权查询／页面，含失败／过期和撤销 | 真实关键任务来源、生产历史存储、完整看板、触发／恢复和通知 | 受控来源开发闭环贯通，alpha 整体未贯通 |
| 双包受控验收 | E021 使用 Debian 12／13 amd64 用户空间，QEMU 在 arm64 VM 执行 | 原生 amd64 宿主、systemd／自启、低配／24小时、低影响、通知和真实生产源 | QEMU 安装验证已通过，用户反馈 B 的 E025 已跑通，双包原生联调待验证 |

包内功能与六项 alpha 门槛详见发布定义。内部两个 TypeScript 基础包、实验镜像和 `.local/p0/` 产物不算以上发布包。没有把未交付能力标成可用，也没有用 alpha 范围变更改写原阶段通过状态。

## 验证结果核对

E022：本机基础 142/142，Debian 12 amd64 QEMU 的离线源码构建流程 7/7、生成平台包安装 20/20，通过真实登录／备份恢复／兼容切换／保留当前数据回退。2 CPU／2 GiB 容器 exit 0、OOMKilled=false；root 构建拒绝通过。上游检查通过，readiness strict=2。见 [E022 验收](../acceptance/P0_HYBRID_BUILD_2026-12-11.md)及[机器证据](../acceptance/p0-hybrid-build-2026-12-11.json)。尚无真实 VPS／GitHub 下载／1 GiB 或长期容量结论。

E021 最终构建 `e021-1796903161458`：B Debian 12 amd64 20/20、A Debian 13 amd64 18/18，均为 QEMU；归档／签名／真实 root 拒绝通过。A 128 MiB／CPU 10%／32 PID 单循环通过，不能替代 24 小时低影响验收。基础 138/138、Linux arm64 原全链路 30/30、上游通过，readiness strict=2。见 [E021 验收](../acceptance/P0_VPS_TEST_KITS_2026-12-10.md)与[机器证据](../acceptance/p0-vps-test-kits-2026-12-10.json)。测试环境问题和修复记录见工程日志。

E020 历史 Linux 30/30、macOS＋Chrome 36/36，真实 VM systemd 只读检查 2/2；基础 132/132、上游检查通过，readiness strict 返回 2。见 [E020 验收](../acceptance/P0_APPLICATION_COLLECTION_2026-12-10.md)。E016 [审计记录](AUDIT_2026-12-10_ALPHA.md)按当轮版本保留，未冒充本轮运行。

| 检查入口 | 最近证据及结论 | 历史 E020 |
| --- | --- | --- |
| `pnpm check` | E026 基础 214/214，含两项发布目标验证及运维包装内 Python 9/9，证书专项另测 14/14，类型／文档／包边界通过 | E020 当轮 132/132；E021 为 138/138 |
| `pnpm upstream:check` | 固定 SHA、15 文件和参考仓库干净状态 | E020 只读通过 |
| `pnpm readiness --strict` | P0 条件未齐，实际退出码 2 | E020 完成；不是 alpha 发布器 |
| `pnpm p0:alpha --docker`／`--browser` | E020 Linux 30/30、macOS＋Chrome 36/36，同一最终制品 | E020 完成，未重跑 |
| `pnpm p0:application:systemd` | 专用 VM 真实 show 与解析：2/2 | E020 完成，未重跑 |
| `pnpm p0:monitor --local`／`--docker` | E017 各 40/40；真实进程、登录与 HTTPS＋合成样本 | 历史证据，本轮未重跑 |
| `pnpm p0:monitor:browser` | E017 57/57（40 服务端＋17 浏览器），含过期／失败清除、迟到响应与工作台停机 | 历史证据，本轮未重跑 |
| `pnpm p0:executor --docker` | E014 Linux 37/37，CPU／硬内存／恢复证据；复用 E013 bundle | 未重跑 |
| `pnpm p0:codemode --local`／`--docker` | E012 各 20/20；E014 曾回归 macOS 20/20；原生 isolate CPU 未达到，独立执行器另有证据 | 未重跑 |
| `pnpm p0:logout:build`／`p0:logout` | E007 上游前后端类型／构建、43 项鉴权／路由测试；服务端各 16 项，浏览器 21 项 | 历史证据 |
| `pnpm p0:access:build`／`p0:access` | E006 构建及 18 项鉴权测试；服务端各 10 项、浏览器 14 项 | 历史证据 |
| `pnpm p0:identity`／`p0:revocation` | 历史各 9 项真实集成；撤权工作台回归 7 项 | 历史证据 |

E017 [独立业务监控读取与页面](../p0/INDEPENDENT_MONITORING.md)包含 7 项新的 SQLite／权限边界测试及真实进程／浏览器验证。E015 [固定范围监控快照](../p0/SCOPED_MONITORING.md)包含 8 项新的 SQLite／权限边界测试，[验收记录](../acceptance/P0_SCOPED_MONITORING_2026-12-10.md)明确所有样本为 synthetic。E014／E012 等记录按各自版本保留，不因当前共享代码变化自动获得再次通过结论。

证据入口：[基础准备](../foundation/VERIFICATION_2026-12-08.md)、[运行时](../acceptance/P0_2026-12-09.md)、[工作台](../acceptance/P0_WORKSHOP_2026-12-09.md)、[身份桥](../acceptance/P0_IDENTITY_2026-12-09.md)、[跨系统撤权](../acceptance/P0_REVOCATION_2026-12-09.md)、[注册分享关闭及浏览器](../acceptance/P0_ACCESS_2026-12-09.md)、[工作台服务端退出](../acceptance/P0_LOGOUT_2026-12-09.md)、[HTTPS 监控浏览器](../acceptance/P0_BROWSER_MONITOR_2026-12-10.md)、[凭据关联退出](../acceptance/P0_LINKED_LOGOUT_2026-12-10.md)、[全设备退出](../acceptance/P0_ALL_DEVICE_LOGOUT_2026-12-10.md)、[Workspace 绑定](../acceptance/P0_WORKSPACE_BINDINGS_2026-12-10.md)、[Code Mode 与假模型](../acceptance/P0_CODE_MODE_2026-12-10.md)、[独立执行服务](../acceptance/P0_PROCESS_EXECUTOR_2026-12-10.md)、[硬内存与恢复](../acceptance/P0_HARD_MEMORY_2026-12-10.md)、[固定范围快照](../acceptance/P0_SCOPED_MONITORING_2026-12-10.md)、[独立业务读取与页面](../acceptance/P0_INDEPENDENT_MONITORING_2026-12-10.md)。

## 下一步编码顺序

[Mac Studio 开发自测、B 平台、A 采集](MAC_VPS_WORKFLOW.md)为后续工作方式。GitHub 同步代码和脱敏文档，签名制品单独保管。无需重新初始化或执行 E022 源码构建。

1. 从[手册第 4 节](../releases/VPS_E025_RUNBOOK.md#4-检查状态及首次登录)核对运行版本、身份就绪、公网证书和原账号授权范围。补齐低配资源观测、续期与自启恢复证据。实际回退另行安排。
2. 联合核对微搭AI实际版本、主服务／端口和关键任务，补业务侧异步摘要生产者并核实字段含义；在明确授权的接入环境验证真实数据，不能把受控来源当作生产闭环。
3. 补生产存储／保留策略、接入撤销审计与凭据轮换、宿主 systemd／固定资源限额实测；冻结 Debian 12／13 与低配方案，再验证真实版本升级迁移回退。
4. 完成独立看板、固定规则、事件与主备通知、外部失联检测；完善正式双包，按 alpha 六项门槛做 Debian 12／13、低影响与恢复验收。
5. Agent 最小只读业务委托、完整聊天／Gadget／导出路径、更多任务／企微微信最终结果及复杂协作保留后续完整 v1.0；P1–P6 仍依任务与证据推进。

每轮编码后更新本页、追加工程日志、写入实际测试环境／结果／局限；只在完整退出条件满足时修改任务为 `passed`。alpha 软件包验收不能替代完整 P0–P6／AC／V 验收。
