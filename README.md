# 米立AI · mily-os

mily-os 是面向内部运维的独立监控平台。Beta 的目标是让不同产品按统一标准上报主机和业务指标，产品团队可在自己的仓库完成接入开发、验证和迭代，无需为每个产品修改或重新发布平台。

**[Beta 产品规划](docs/plans/BETA_PRODUCT_PLAN.md)** · [编码智能体 Skill、开发包与接入脚本](docs/plans/BETA_AGENT_ONBOARDING.md) · [现有接入工具与样例](docs/integration/README.md)

邀请 Beta 已独立上线，可为下一个产品准备 test 或 staging 试接。最新生产入口为 E052，首个生产接入产品为 `vite-ai`。mily-os 负责标准、通用工具、授权接收、监控、告警与集中式只读 AI。产品团队负责业务口径、采集和上报。正式生产交接按 [P6 联调、验收与交接](docs/plans/PLATFORM_BETA_HANDOFF.md)执行，生产操作由获权人员审阅执行。

## 当前状态

**2026-12-23 20:53 · [E052 修复原账号看板](docs/acceptance/E052_ORIGINAL_LOGIN_2026-12-23.md)**　[8447 公网入口](https://mily.midimily.com:8447/) 已更新。在旧页面遇到「监控服务暂不可用」时请强制刷新。原平台与邀请 Beta 保持独立授权。

**2026-12-23 20:46 · [E051 统一登录](docs/acceptance/E051_SHARED_LOGIN_2026-12-23.md)**　[8447 公网入口](https://mily.midimily.com:8447/) 已验证 manager 账号进入邀请 Beta。原账号登录后的页面错误已在 E052 修复。

**2026-12-23 20:16 · [邀请 Beta 已上线](docs/acceptance/BETA_LIVE_2026-12-23.md)**　[打开平台、下载智能体包并提交申请](docs/releases/INVITATION_BETA.md)。支持 test 和 staging，首个产品尚未登记。既有全天观察无法确认连续性，未计通过。当时生产入口为 E050。

**2026-12-23 · [Linux 邀请版连续接收](docs/acceptance/BETA_INVITATION_LINUX_2026-12-23.md)**　短测已核对双人审批、两路接收、换钥和撤权。修复第 1,025 轮的归档计数后，全天观察于香港时间 12:40:48 独立启动。[复核与判读](docs/integration/beta/OBSERVATION.md) · [首批试接时间表](docs/plans/NEXT_PRODUCT_MONITORING.md)

**2026-12-23 · [邀请续期与换钥](docs/integration/beta/RENEWAL.md)**　新建本机实例支持维护人预签、网页确认和发送器更新。接入工具候选 `0.5.0-beta.1` 可保留未确认队首。运行 `pnpm --silent beta:capacity` 估算同盘快照与恢复空间。[验收与限制](docs/acceptance/BETA_RENEWAL_2026-12-23.md)

**2026-12-23 · [平台管理 → 产品接入管理](docs/integration/beta/CONSOLE.md)**　新建本机 Beta 实例支持网页发放预签邀请、独立审批、分路暂停与恢复、撤权和范围审计。运行 `pnpm --silent beta:console:demo` 打开三角色合成演示。[Chrome 验证](docs/acceptance/BETA_CONSOLE_2026-12-23.md)通过 25 组。[下一产品接入时间表](docs/plans/NEXT_PRODUCT_MONITORING.md)按测试授权与首报安排。

**2026-12-23 · [mily-os 操作员手册](docs/integration/beta/OPERATOR.md)**　按产品和环境办理登记、邀请预检、签发、双人准入、首报对账和撤权。新建本机 Beta 实例可单独暂停主机、业务或全部接收，恢复时保留其他限制。[控制权限与恢复验证](docs/acceptance/BETA_OPERATOR_2026-12-23.md)

**2026-12-23 · [Beta 准入核对](docs/acceptance/BETA_OBSERVATION_2026-12-23.md)**　[Linux 持续接收验证](docs/integration/beta/OBSERVATION.md)已完成主机实采、合成任务和零样本投递率短测。24 小时观察已启动，结果待核验。正式阶段仍在 P0。

**2026-12-23 · [Beta 邀请试接](docs/integration/beta/INVITATION.md)**　获邀账号登录本机测试构建后可从「开发者接入」下载本机候选套件、查看接入回执、选择指标并提交复核。运行 `pnpm --silent beta:invite:check --browser` 验证在线变更、停采、回退和撤回。[验收与限制](docs/acceptance/BETA_INVITATION_2026-12-23.md)

**2026-12-22 · [Beta 接入工具 0.3.0-beta.1](docs/integration/beta/KIT.md)**　运行 `pnpm --silent beta:kit` 生成标准、Skill、SDK、运行包和维护脚本五份本机签名候选。支持主机、业务或组合接入。使用 `pnpm --silent beta:kit:check --browser` 在隔离实例复验首报、重试、换钥与撤权。[验收记录](docs/acceptance/BETA_KIT_2026-12-22.md)

**2026-12-22 · [Beta 多产品共存](docs/integration/beta/COEXISTENCE.md)**　`pnpm --silent beta:coexistence --browser` 验证两个产品、两个环境、五台合成主机及四份业务计划。已验证独立限额、归档防重、换钥和同机冷恢复。[验收记录](docs/acceptance/BETA_COEXISTENCE_2026-12-22.md)

**2026-12-22 · [Beta 空实例接入](docs/integration/beta/README.md)**　在具备本机工具链的工作区运行 `pnpm --silent beta:check --browser`，从空列表验证仅主机和仅业务接入、重启后读回、过期和撤权。仅使用合成数据和本机 HTTPS。[验收结果与限制](docs/acceptance/BETA_EMPTY_INSTANCE_2026-12-22.md)

**2026-12-22 17:11 · [mily-os E050 已上线](docs/acceptance/E050_RELEASE_2026-12-22.md)**　新版监控总览、服务心跳和移动导航已发布。公网三项资源与签名包一致，保留 vite-ai 生产授权和 AI 定时器。[发布与回退](docs/releases/VPS_E050.md)

**2026-12-22 · [mily-os E049 生产记录](docs/acceptance/E049_ALPHA_2026-12-22.md)**　公众号队列跨升级持续入库，智能诊断每 5 分钟在平台分析一次。vite-ai 企微机器人已独立登记并核对两轮生产入库，[生产记录](docs/acceptance/E049_BOT_2026-12-22.md) · [维护与回退](docs/releases/VPS_E049_BOT.md) · [模型维护](docs/releases/VPS_E049.md)

**2026-12-22 · [mily-os E048 已上线](docs/acceptance/E048_ALPHA_2026-12-22.md)**　登录后可在账号旁修改密码。vite-ai 公众号执行队列已启用生产定时上报，第 2 代授权的首个入库回执为序号 4。计划每 5 分钟采集，授权在 2027-01-21 09:45:06（UTC+8）到期，需提前轮换。日常在产品总览查看接收时间，无需再次首签或启用。

原 Mac 用 `pnpm --silent platform:alpha` 查看离线进度。需要核对发送与接收时用 `pnpm --silent platform:steady verify`。参见[公众号维护手册](docs/releases/VPS_E048.md)及[其余三项生产接入要求](docs/integration/E048_VITE_AI_NEXT.md)。

## 历史记录

**2026-12-21 · [mily-os E047 合并发布](docs/acceptance/E047_ALPHA_2026-12-21.md)**　mily-os 于 17:40 切换到 E047。5 个数据库、8 份归档和费用账本已隔离复核，生产 v1 双路有新数据，测试 1.2.0 读回成功。公众号首报与全天稳定性分别核对，首报无需等到次日。原 Mac 用 `pnpm --silent platform:alpha` 查看进度。[发布与回退手册](docs/releases/VPS_E047.md)。

**2026-12-21 16:00 · [Alpha 发布进度](docs/acceptance/ALPHA_PROGRESS_2026-12-21.md)**　原 Mac 运行 `pnpm --silent platform:alpha` 汇总本机双机回执。A 因 I/O 保护暂停，B 继续运行 E045，待核对升级副本。网站新增发布进度页已通过隔离回环，尚未上线。生产 v2 仍关闭。

**2026-12-21 · [E046 Alpha 发布核对](docs/acceptance/E046_ALPHA_2026-12-21.md)**　B 端沿用 E045，无需重启。两路自然归档和 test 1.2.0 的历史读回已核实。A 端旧回执触发存储保护，待 v1.1 现场复查和 B 端隔离恢复。原 Mac 运行 `pnpm --silent platform:e046:alpha` 可生成双机离线报告。生产 v2 保持关闭。[发布与冷恢复手册](docs/releases/E046_ALPHA.md)。

**2026-12-21 12:45 · [E045-B 现场升级确认](docs/acceptance/E045_FIELD_2026-12-21.md)** B 已启用目标版本，74 秒内生产 v1 双路均有新增，test 1.2.0 登记保留。生产 v2 仍关闭。原 Mac 可用 `pnpm --silent platform:e045:joint check` 只读核对轮换、备份候选时间和测试计划。以下记录保留各次取证时的结论。

**2026-12-21 · [E045-C 公众号执行队列首批核对](docs/releases/E045_FIRST_WINDOW.md)** 沿用 E045-B。微搭 AI v1.8.1 实际发送模块与双环境回环联调通过。B 升级后可用 `pnpm --silent platform:e045:window check` 只读核对双路新增入库。30 分钟试运行方案待双方专项确认，生产 v2 保持关闭。见[验收记录](docs/acceptance/E045_FIRST_2026-12-21.md)。

**2026-12-21 · [E045-B 与微搭 AI v1.8.1 完整复核](docs/acceptance/E045_PAIR_2026-12-21.md)** 双方签名、单项清单和生产审批公钥匹配。13 个 Debian 文件已比对。新增纯离线发布预检 `pnpm --silent platform:e045:preflight`。P0 仍在补证，P1 三项提前核验。B 未实装 E045，生产准入保持 `hold`。

**2026-12-21 · [E045-B 生产接收候选版](docs/releases/VPS_E045.md)** 已签名并完成隔离验收。[微搭 AI v1.8.1](docs/integration/E045_RECEIVER_REVIEW.md) 的生产公钥已匹配。首项限公众号执行队列，每 UTC 日计划 288 / 320 点。测试 1.2.0、生产 v1 和生产单项分开核对。尚未发布，生产 v2 维持关闭。见[低配、归档及准入记录](docs/acceptance/P0_E045B_2026-12-21.md)。以下按时间保留历史结论。

**2026-12-21 · [E045-A 公众号执行队列生产准入评审](docs/integration/E045_SENDER_REVIEW.md)**。微搭 AI v1.8 签名、单项清单与隔离轮换撤权复核通过。该包固定了 E042 的测试审批公钥，需用独立生产候选公钥重打包。维持 `hold`，未签发生产授权、交付令牌或启用生产 v2。

**2026-12-21 · [E044-G 四项测试首批可见](docs/integration/E044_TEST_HANDOFF.md)**。`vite-ai/test` 已切换至 1.2.0。09:49 首批四项合成样例均已在页面显示，均为部分有效。生产 v1 基础检查 7/12 有效，生产 v2 保持关闭。B 当前进程于 09:48 启动，全天连续性待复查。已见 6 份归档，其中 4 份做过文件与行摘要核验。[研发台账](docs/progress/ENGINEERING_LOG.md)。

**2026-12-19 · [E044 双机复查与测试授权](docs/integration/E044_TEST_HANDOFF.md)**。B 已确认实装 E042。Mac 维护工具适配微搭 AI v1.3，1.2.0 四项清单在隔离环境完成切换演练。22:23 已完成 v1.3 首轮双机复查，应用序号均为 3499。存储保护跳采一次，审批常驻待核。test 未登记，全天与双路自然归档待核。生产 v2 继续关闭。[验收记录](docs/acceptance/P0_E044_2026-12-19.md)。

**2026-12-19 · [E043 上线复查](docs/releases/E043_POST_UPGRADE.md)**。维护人已确认 [E042](docs/releases/VPS_E042.md) 升级，公网三项静态文件与签名包一致。当前在 Mac 执行 `pnpm --silent platform:e043:check`，核对目标 B 的费用汇总、双路收数及新进程连续性。无需重新发布。平台统一采用 UTC 月上限 10 美元、6 美元预警。智能诊断仍为本地规则。隔离恢复已启动验证，实际异地取回、接管与真实费用读回待核。[验证记录](docs/acceptance/P0_E043_2026-12-19.md)。下列为历史进度。

**2026-12-19 · [E041-B 费用页历史版本](docs/releases/VPS_E041.md)。** 维护人已确认 B 首次合成调用，267 token，平台估算 0.000444 美元。新网页提供两个月的费用与预算汇总，尚未部署。[现场与隔离记录](docs/acceptance/P0_E041B_2026-12-19.md)及 [E042-A 费用账本隔离恢复](docs/acceptance/P0_E042A_2026-12-19.md)。

**2026-12-19 · [E041-A R2 单次 OpenAI 试验](docs/releases/E041A_FIRST.md)。** 维护人已完成一次付费合成调用，无需重复。仅合成输入，UTC 日限 0.01 美元。[本机与隔离演练](docs/acceptance/P0_E041AR2_2026-12-19.md)通过。

**2026-12-19 · [E040-B / E041-A 两套测试签名候选](docs/acceptance/P0_E040B_E041A_2026-12-19.md)。** 独立观察、主备回执回环与合成模型单次调用工具已通过本机及隔离 Linux 验证。[分机安装与核账手册](docs/releases/E040B_E041A_OPERATIONS.md)。未升级 E038、未给 A 增加任务、未发送真实通知或付费请求。

**2026-12-19 · [E040-A 本机预览](docs/acceptance/P0_E040A_2026-12-19.md)。** 已交付失联与恢复时间线、项目智能体离线接入包和模型费用预检。运行 `pnpm platform:ai-preview` 可从空白合成项目验证到平台模拟排序。线上沿用 E038，未开通模型、审批常驻或第二个项目。见[OpenAI 与 Beta 交付预估](docs/plans/E040_TO_BETA.md)。

**2026-12-19 · [E039-G 微搭 AI 复查包 v1.2 适配](docs/acceptance/P0_E039G_2026-12-19.md)。** 11:36 旧版报告确认双机普通上报序号 2867 对齐。审批常驻仍关闭。Mac 的 `pnpm --silent platform:e039:continuous check 1848` 已切换到验签后的 v1.2，缺失窗口、零流量和未知耗时分别展示。待补低流量性能对照及 B 全天、双路自然归档证据。

**2026-12-18 · [E039-F 审批提醒双机复查](docs/acceptance/P0_E039F_2026-12-18.md)。** 生产应用序号 `1848` 的心跳、积压、最长等待已对齐，试采已结束。A 的业务耗时日志解析和 B 全天及自然轮换仍待核。用 `pnpm platform:e039:continuous check 1848` 复查，无需重复试采，常驻尚未开启。

**2026-12-18 · [E039-E 微搭 AI 审批提醒首批接入](docs/integration/VITE_AI_BUSINESS_FIRST.md)。** 沿用线上 E038 和 A 的 v1，先试采一次心跳、积压、最长等待。在 Mac 用 `pnpm platform:e039:approval` 粘贴试采回执，独立核对 B 上同一应用序号。本机双方验签制品已跑通。另有新版总览的四项业务指标预览，[联调记录](docs/acceptance/P0_E039E_2026-12-18.md)仅含合成数据。未发布或开启持续查询。

**2026-12-18 · [E039-D 双机上报核对](docs/acceptance/P0_E039D_2026-12-18.md)。** B 运行 E038 达 103 分钟，主机与应用各 1,811 条。A 最新三轮均获双路回执，近一小时发生 8 次存储保护跳采。Mac 可运行 `pnpm platform:e039:compare` 对照已存报告。下一版逐次入库间隔检测已在本机验证，未发布。

**2026-12-18 · [E039-C 公众号执行队列离线复核](docs/acceptance/P0_E039C_2026-12-18.md)通过。** 288 个独立样本、1 次换钥重试，日配额余 32 点。B 的 E038 首份记录覆盖 81 分钟，双路各 1,795 条。保持现有进程，按[说明](docs/releases/E039_B_OBSERVE.md)继续核对 24 小时连续性与自然轮换。测试尚未授权，生产 v2 未开启。

**2026-12-18 · [E039-B 签名采集包联调与全天回放](docs/acceptance/P0_E039B_2026-12-18.md)通过。** 微搭AI v1.7 测试四项模拟全天 1,968 点，丢回执、换钥和补传验证通过。维护人可从 Mac 按[只读核对说明](docs/releases/E039_B_OBSERVE.md)收集 B 端 E038 的真实记录。无需重新部署。

**2026-12-18 · [E039 单项生产试点完成隔离联调](docs/acceptance/P0_E039_2026-12-18.md)。** 本机用微搭AI v1.7 测试发送器验证四项重试，用平台合成样本验证独立的公众号队列授权。见[离线开发包](docs/integration/E039_PILOT.md)。B 继续运行 E038，未开放生产 v2。

**2026-12-18 · [E038 已在 B 运行](docs/acceptance/P0_E038_2026-12-18.md)。** 公网页面和维护人回传的版本一致。发布时生产两路各 1,724 条，测试指标尚未登记。微搭AI v1.6 已通过 1.2.0 离线演练，下一步见[双机联调说明](docs/releases/NEXT_PLATFORM_AND_REPORTER.md)。按[E038 手册](docs/releases/VPS_E038.md)继续观察至少 24 小时及一次真实轮换。

**2026-12-18 · B 已发布 E036，E037 动态测试清单可由维护人试装。** [发布手册](docs/releases/VPS_E037.md)和[验证记录](docs/acceptance/P0_E037_2026-12-18.md)列出制品与回退方式。A 已由微搭AI升级，具体版本和覆盖待核对。双方按[E037 开发包说明](docs/integration/E037_TEST_PLANS.md)协作，使用 `pnpm integration:plans` 打包。平台升级保留 v1 与原测试计划，测试变更另行审核。

**2026-12-18 · 维护人已发布 E035，网页版本与本机签名包一致。** [下一轮版本计划](docs/plans/PLATFORM_AFTER_E035.md)先推进 E036 接收诊断与容量预估、E037 可变测试清单与授权。[双机状态](docs/releases/NEXT_PLATFORM_AND_REPORTER.md)区分网页版本、上报和测试授权。[Agent 离线核对](docs/integration/AGENT_REVIEW.md)已复核微搭AI当前清单，新增指标仍需审核。

**2026-12-17 · [E034 监控平台 B 增量包](docs/releases/VPS_E034_PLATFORM.md)已可由维护人试装。** 在 Mac 的 `artifacts/e034-platform` 执行 `bash field.sh verify && bash field.sh publish`。会短暂停服并备份。仅升级 B，既有 v1 保留，v2 测试需另行授权。见[实际验证及限制](docs/acceptance/P0_E034_2026-12-17.md)。未连接 VPS。

**2026-12-17 · [E033-F 平台候选](docs/acceptance/P0_E033F_2026-12-17.md)已通过本机升级与冷恢复演练。** 资源指标入口按授权开放，v1 与 v2 分开统计。微搭AI继续使用 E033-E 包开发。该轮规划按[双机发布计划](docs/releases/NEXT_PLATFORM_AND_REPORTER.md)准备 B 端签发、运维工具及签名安装包。线上未变。

**2026-12-17 · [E033-E 新旧上报与回退](docs/acceptance/P0_E033E_2026-12-17.md)本机验证通过。** [双机发布距离和建议顺序](docs/releases/NEXT_PLATFORM_AND_REPORTER.md)已拆分。A 可先沿用 v1 增加 live。B 的 v2 仅在本机试验。新版[接入开发包](docs/integration/E033_STANDARD.md)可离线预演应用七项，尚无新版 VPS 安装包。

**2026-12-17 · [E033-D 月度费用预警](docs/acceptance/P0_E033D_2026-12-17.md)已完成本机验证。** OpenAI 按全平台 UTC 自然月合计，已结算金额达到 60 美元提醒一次，月上限 100 美元。管理员可只读查询费用与渠道回执。真实模型和外部通知仍关闭。低配长跑第 41 轮读回失败，已重新开始独立复测。

**2026-12-17 · [E033-C 平台专项](docs/acceptance/P0_E033C_2026-12-17.md)。** 新增[独立值守、原生采样与冷恢复工具](docs/p0/E033C_OPERATIONS.md)、资源级授权轮换、动态指标页面和平台集中分析。当前未连接异地存储。生产仍为 v1，P0 与 Beta 继续分开核验。

**2026-12-17 · [E033-B 平台可靠性](docs/acceptance/P0_E033B_2026-12-17.md)本机验证完成。** [操作手册](docs/p0/PLATFORM_RELIABILITY.md)包含自检、独立失联观察、低配加速回放与隔离恢复。生产独立常驻观察、通知、真实长跑和全实例接管待验。P6 交接后，Beta 计划发布[智能体快速接入网页](docs/plans/BETA_AGENT_ONBOARDING.md)。

**2026-12-17 · [E033 开发预览包](docs/integration/E033_STANDARD.md)可交给微搭AI独立开发。** [变更手册](docs/integration/E033_EXCHANGE.md)覆盖增删、口径升级、恢复和回执核对。运行 `pnpm integration:pack` 打包，`pnpm platform:check` 自测本机回环接口。[E033-A 验证](docs/acceptance/P0_E033_2026-12-17.md)含分权审批、通用批次、接收状态和本地分析。VPS 仍为 E031，未开放 v2，未调用外部模型。

**2026-12-17 · [平台研发与 P6 交接计划](docs/plans/PLATFORM_BETA_HANDOFF.md)已更新。** [E032 接入开发包](docs/integration/E032_STANDARD.md)支持离线清单、样本、版本差异、v1 请求和回执检查。E032 已归档，`pnpm beta:readiness` 查看交接缺项。[本机验证](docs/acceptance/P0_E032_2026-12-17.md)含平台 AI 模拟分析复用。现网 E031 保持原状，P0 仍进行中。

**2026-12-17 · [多项目监控接入架构](docs/architecture/TARGET_INTEGRATION.md)进入设计评审。** [项目接入指南与样本](docs/integration/README.md)和[微搭AI路线图](docs/plans/VITE_AI_MONITORING_ROADMAP.md)明确 88 组指标与 15 组接口的分工。项目管理业务定义，平台管理权限、成本和 AI。现网仍为 E031。

**2026-12-17 · 操作人反馈 [E031 常驻采集及滚动备份](docs/releases/VPS_E031_CONTINUOUS.md)部署成功。** [现场截图](docs/acceptance/P0_E031_2026-12-16.md#现场覆盖核对)显示生产主机与进程均有新证据，符合被动采集 6/12 的预期。接口和任务健康仍未知。常驻状态、资源开销与实际轮换待核对。

**2026-12-16 · [E030-B 签名升级操作包](docs/releases/VPS_E030_OVERVIEW.md)已由操作人反馈在 B 升级成功。切换后的状态和性能记录待核对。** [本机演练](docs/acceptance/P0_E030B_RELEASE_2026-12-16.md)在 900 MiB 跨架构仿真完成升级和回退，512 MiB 仿真触发 OOM，原生容量待验证。已复现 E031 每路 5,000 行上限。

**2026-12-16 · [E030-B 产品总览](docs/acceptance/P0_E030_OVERVIEW_2026-12-16.md)通过 Mac 验证。** 首屏按环境合并两路样本，解释 6/12、8/12 和过期。可见时每 60 秒读 B。A 端采集独立调度，原 E030-A 试用包单次最长 24 小时。[P0-07 离线分析实验](docs/acceptance/P0_ANALYSIS_LAB_2026-12-16.md)已验证证据裁剪、预算预留和失败处理。alpha 仍关闭 AI。

**2026-12-16 · E030-A [R2 现场完整预检通过](docs/acceptance/P0_E030_PASSIVE_2026-12-16.md#r2-现场完整预检)。** A 主服务进程检查通过，双队列为空。B 生产范围主机和应用记录从各 1 行增至各 13 行。[15 分钟定时观察](docs/releases/VPS_E030_PASSIVE.md)运行状态和真实开销待核对。

**2026-12-16 · E030-A 已制作[微搭AI定时采集试用包](docs/releases/VPS_E030_PASSIVE.md)。** A 每 60 秒读主机和主服务进程，不调用微搭AI接口或业务数据库。首轮建议限时 15 分钟，B 先检查剩余容量。已完成[本机分项验证](docs/acceptance/P0_E030_PASSIVE_2026-12-16.md)。[下一阶段计划](docs/plans/VITE_AI_PASSIVE_SCHEDULE.md)包含低影响验收、产品首屏、历史保留与长期调度。

**2026-12-16 · [OpenAI 订阅赠金与只读监控分析方案](docs/plans/OPENAI_MONITORING_PLAN.md)** 附[离线场景预览与费用试算](docs/plans/OPENAI_MONITORING_PREVIEW.html)。拟在 E030 先用本地证据解释覆盖缺口和过期，后续再按授权接入模型。当前 E025 平台的 AI 功能仍关闭。

**2026-12-16 · E029 用户反馈[网页已显示监控数据](docs/acceptance/P0_E029_RELEASE_2026-12-16.md#控制台显示监控数据)。** [双机架构、采集流程与发布步骤](docs/releases/VPS_E029_ARCHITECTURE.md) · [执行顺序](docs/releases/VPS_E029_RUNBOOK.md) · [B 生产登记、备份和回退](docs/releases/VPS_E029_B.md) · [A 配置与单次上报](docs/releases/VPS_E029_A.md) · [验证记录](docs/acceptance/P0_E029_RELEASE_2026-12-16.md)。[B 端现场预览](docs/acceptance/P0_E029_RELEASE_2026-12-16.md#b2-现场预览)和 [A 采集器安装与专用账号检查](docs/acceptance/P0_E029_RELEASE_2026-12-16.md#a2-安装与-a3-专用账号检查)均通过。[B 已登记生产范围](docs/acceptance/P0_E029_RELEASE_2026-12-16.md#b3-生产登记)，备份核验通过，平台已恢复服务。双路回执、授权范围、有效检查数和过期行为待逐项核对。当前只提供单次采集。

**2026-12-16 · [E029 生产登记本机演练](docs/acceptance/P0_E029_2026-12-16.md)已通过。** 在隔离副本验证增量授权、采集凭据和双流读回。该轮仅使用隔离副本。

**2026-12-16 · E028 已交付[微搭AI双机只读诊断包与核对手册](docs/releases/VPS_E028_INSPECTION.md)。** Mac 已完成本地验证，安装包目录为 `artifacts/e028-inspect/`。B 先核对当前 E025、指定账号的生产授权和接收计划，A 再核对主服务、来源与任务证据。用户现场回传 B 的 E025 服务运行、本机 HTTPS 200、仅 test 范围。用户反馈域名首页可访问，并已确认 B 的 UFW 放行 TCP 8447。[浏览器截图](docs/acceptance/P0_E028_2026-12-15.md#b-浏览器会话与测试范围)确认已连接会话，测试范围主机未接入，有效检查 0/5。[A3 主服务检查](docs/acceptance/P0_E028_2026-12-16.md#a3-主服务回环检查)已确认 Product 回环端口 3002、进程归属、live 和 ready。[A5 出站验证](docs/acceptance/P0_E028_2026-12-16.md#a5-出站-tls-验证)确认管理员环境可连接 B 的 8447 并校验证书。运行版本、任务来源和生产上报待核实，整体健康未知。

**2026-12-15，E027 已完成[微搭AI按产品接入的开发计划](docs/plans/VITE_AI_PRODUCT_ONBOARDING.md)。** 首个产品为微搭AI（vite-ai.com），生产范围固定为 `vite-ai/production`。首批拟覆盖主机 5 项、主服务 3 项、审批提醒任务 4 项。[接入清单](config/products/vite-ai.plan.json)仅用于规划。Mac 已用合成数据验证现有双流和授权边界。A 的实际业务来源和 B 的生产授权需要现场核对。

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

架构草案建议优先验证 workerd 自托管，保留 cloudflare-os 工作台与智能体内核，新增独立监控链路。微搭AI本机源码及候选文件已核对，线上版本、启用模块和最小配合范围仍需现场确认。

本地演示：`pnpm demo`。只使用合成数据验证“新鲜正常→过期未知”，不启动服务。上游内核尚未导入，本地检查通过不等于workerd自托管通过。
