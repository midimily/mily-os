# 编码工程进度

更新：2026-12-10（Asia/Hong_Kong），最新代码切片 E021：Debian 12／13 amd64 离线安装测试双包、签名、非 root 管理工具和现场操作手册。E020 主服务／ready／任务摘要与 E018/E019 启动回退／主机实采保留。当前推进 P0，P0–P6 均未完成正式退出。

完整试用目标仍采用 [alpha 双软件包范围](../releases/ALPHA_PACKAGE_SCOPE.md)。用户已确认 B Debian 12 与 A Debian 13 均为 x86_64；精确 CPU／内存／磁盘尚待登记。当前 `0.1.0-alpha.1-test.e021` 为安装测试包，见 [VPS 操作手册](../releases/VPS_TEST_RUNBOOK.md)，本机 QEMU 安装验收 B 20/20、A 18/18 已通过，不计完整 alpha 发布。微搭AI生产摘要、真实 VPS systemd／自启、低配容量、通知与独立失联仍未验收。

阶段状态的机器来源是 [phase-gates.json](../../config/phase-gates.json)；每轮变更、检查和剩余事项写入[工程日志](ENGINEERING_LOG.md)。原始运行资料留在忽略提交的 `.local/`，仓库只保存脱敏证据。

| 任务 | 当前状态 | 已编码／实测 | 剩余退出条件 |
| --- | --- | --- | --- |
| P0-01 基线与构建 | 进行中 | 固定上游 SHA、独立副本、完整构建、绑定清单 | 完整部署依赖和保留功能范围定稿 |
| P0-02 启动骨架 | 进行中 | 独立 workerd、真实浏览器登录／刷新／退出，注册／分享关闭，HTTPS 监控页面、工作台关联退出、全设备退出及后台重试、Workspace 绑定资料入口、独立业务监控快照页面；E018 独立常驻启动、内部账户初始化与能力关闭 | E021 已补签名安装与单元生成；真实 systemd 安装／自启、生产统一入口／TLS、有效策略展示和完整产品交互 |
| P0-03 持久化 | 进行中 | KV／SQL／Facet／持久 stub／alarm 强停恢复 | 长时间空闲、并发故障、上游完整持久化路径 |
| P0-04 动态隔离 | 进行中 | 真实只读 Code Mode／假模型；独立任务进程、Linux CPU／时长／硬内存与总预算、取消、暂停时内核约束；持久任务记录、独占锁、强停后清理和不重放验证；工作台与监控持续响应 | 受限业务读取、跨范围与撤权委托；生产宿主和长期压力验证 |
| P0-05 存储适配 | 进行中 | 有界 KV／R2 子集、三种 Blueprint 下载／实例化、缺绑定拒绝 | 扩展或明确裁剪剩余语义、配额和更多故障行为 |
| P0-06 身份桥 | 进行中 | 真实身份、即时撤权、签名回执、旧 Workspace 失效；HTTPS／HttpOnly／CSRF；工作台凭据关联撤销监控会话与票据、持久待办；全设备退出、签名回执后台重试、v5 迁移；Workspace 固定范围、真实所有者与业务授权复核、重登录撤权及迟到资料保护；E015 合成监控快照持久化；E017 独立业务读取、读取前后撤权版本复核、工作台停机／监控重启可读、页面过期／失败／迟到响应保护 | 聊天／Gadget／导出／Agent 的业务范围、协作角色和委托、工作台菜单整合、完整多标签页登录仲裁、其他认证渠道、持续流、安全部署与密钥轮换 |
| P0-07 无云路径 | 进行中 | 无网络容器中的本地假模型、真实 SDK／工具循环、503／取消和重启恢复；alpha 身份专用入口、未交付功能后端拒绝 | 完整版本功能裁剪与失败 UI；真实模型调用需单独明确授权 |
| P0-08 备份回退 | 进行中 | 完整停写快照／干净恢复；E018/E019 兼容候选切换、保留当前撤权和接收数据、未来 schema／损坏制品拒绝 | 旧已发布 build／迁移兼容、升级中断、RPO／RTO 和密钥备份策略 |
| P1–P6 | 未开始 | 两个纯监控基础包提供后续输入 | 依赖阶段与业务验收全部保留 |

当前开发制品包含真实 Linux 主机采集、安装身份、持久队列／接收端、固定服务／live／ready／单任务摘要和独立应用视图；原业务快照仍明确 synthetic，应用链路使用受控 HTTP 与摘要文件验证。主机视图复用服务端业务授权和读取前后撤权复核，仅对五项主机资源得出结论。没有生产接入、事件／通知或 Agent 业务工具。P1–P6 原型输入不等于正式阶段开始或退出。

## alpha 软件包交付进度

| 交付 | 已有基础 | 尚缺的交付能力 | 当前结论 |
| --- | --- | --- | --- |
| B 平台安装包 | 固定上游、内部账户、监控接收／视图；E021 非 root 安装、单元生成、备份恢复与兼容候选切换 | 原生宿主自启／低配、生产存储、完整看板、规则、事件、主备通知、失联检测、真实版本升级回退 | E021 安装测试包已交付、QEMU 20/20；完整 alpha 未达标 |
| A 微搭AI采集适配包 | 固定主机／systemd show／网关和 Product ready／单任务摘要读取、两路持久队列和 HTTPS | 真实来源、MySQL 实例探针、宿主 systemd／预算、轮换和正式版本迁移 | E021 安装测试包、诊断／队列备份／切换／停用通过 QEMU 18/18，预算短测通过 |
| A→B 基础闭环 | 主机及应用读取→HTTPS 持久确认→授权查询／页面，含失败／过期和撤销 | 真实关键任务来源、生产历史存储、完整看板、触发／恢复和通知 | 受控来源开发闭环贯通，alpha 整体未贯通 |
| 双包受控验收 | E021 使用 Debian 12／13 amd64 用户空间，QEMU 在 arm64 VM 执行 | 原生 amd64 宿主、systemd／自启、低配／24小时、低影响、通知和真实生产源 | QEMU 安装验证已通过；原生 VPS 未运行 |

包内功能与六项 alpha 门槛详见发布定义。内部两个 TypeScript 基础包、实验镜像和 `.local/p0/` 产物不算以上发布包。没有把未交付能力标成可用，也没有用 alpha 范围变更改写原阶段通过状态。

## 验证结果核对

E021 最终构建 `e021-1796903161458`：B Debian 12 amd64 20/20、A Debian 13 amd64 18/18，均为 QEMU；归档／签名／真实 root 拒绝通过。A 128 MiB／CPU 10%／32 PID 单循环通过，不能替代 24 小时低影响验收。基础 138/138、Linux arm64 原全链路 30/30、上游通过，readiness strict=2。见 [E021 验收](../acceptance/P0_VPS_TEST_KITS_2026-12-10.md)与[机器证据](../acceptance/p0-vps-test-kits-2026-12-10.json)。测试环境问题和修复记录见工程日志。

E020 历史 Linux 30/30、macOS＋Chrome 36/36，真实 VM systemd 只读检查 2/2；基础 132/132、上游检查通过，readiness strict 返回 2。见 [E020 验收](../acceptance/P0_APPLICATION_COLLECTION_2026-12-10.md)。E016 [审计记录](AUDIT_2026-12-10_ALPHA.md)按当轮版本保留，未冒充本轮运行。

| 检查入口 | 最近证据及结论 | 历史 E020 |
| --- | --- | --- |
| `pnpm check` | 132/132，新增 13 项服务／摘要／权限／存储边界；类型／文档／包边界通过 | E020 完成；E021 另记 |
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

1. 使用交付测试包按操作手册完成原生 amd64 Debian 12／13 安装、systemd／自启、资源记录与停止恢复；未经授权不连接生产或注入故障。
2. 联合核对微搭AI实际版本、主服务／端口和关键任务，补业务侧异步摘要生产者并核实字段含义；在明确授权的接入环境验证真实数据，不能把受控来源当作生产闭环。
3. 补生产存储／保留策略、接入撤销审计与凭据轮换、宿主 systemd／固定资源限额实测；冻结 Debian 12／13 与低配方案，再验证真实版本升级迁移回退。
4. 完成独立看板、固定规则、事件与主备通知、外部失联检测；完善正式双包，按 alpha 六项门槛做 Debian 12／13、低影响与恢复验收。
5. Agent 最小只读业务委托、完整聊天／Gadget／导出路径、更多任务／企微微信最终结果及复杂协作保留后续完整 v1.0；P1–P6 仍依任务与证据推进。

每轮编码后更新本页、追加工程日志、写入实际测试环境／结果／局限；只在完整退出条件满足时修改任务为 `passed`。alpha 软件包验收不能替代完整 P0–P6／AC／V 验收。
