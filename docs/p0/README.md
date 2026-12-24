# P0 编码与隔离验证

**2026-12-23 · [Linux 邀请版连续接收](../acceptance/BETA_INVITATION_LINUX_2026-12-23.md)**　短测已核对双人审批、两路接收、换钥和撤权。修复第 1,025 轮的归档计数后，全天观察于香港时间 12:40:48 独立启动。[复核与判读](../integration/beta/OBSERVATION.md) · [首批试接时间表](../plans/NEXT_PRODUCT_MONITORING.md)

2026-12-23 · [邀请续期与恢复验证](../acceptance/BETA_RENEWAL_2026-12-23.md)覆盖同一业务安装换钥、原包重试和撤权后的冷恢复。运行 `pnpm --silent beta:capacity` 比较[同盘恢复预算](../integration/beta/COEXISTENCE.md#同盘快照和恢复预算)。正式容量和独立失联检测仍需现场证据。

2026-12-23 · [Beta Linux 实采与持续接收](../integration/beta/OBSERVATION.md)在同一隔离容器核对主机 v1、业务 v2、入库回执和按范围读回。[观察记录](../acceptance/BETA_OBSERVATION_2026-12-23.md)列出 P0 至 P6 的剩余证据与复查命令。

2026-12-19，[E043](../acceptance/P0_E043_2026-12-19.md) 已在断网 Debian 12 测试签名 E042 的恢复启动、凭据拒绝和双路续报。生产 B 当前操作见[升级复查](../releases/E043_POST_UPGRADE.md)。P0 仍在进行中。

2026-12-18，[E039-D](../acceptance/P0_E039D_2026-12-18.md)已核对两次 E038 报告和 A 端回执，验证下一版识别分钟采样之间的短暂超时。真实双路首次轮换与全天运行仍待取证。

2026-12-18，[E039-C](../acceptance/P0_E039C_2026-12-18.md)已收到 E038 的首份 81 分钟报告。两路各有 1 次未确认新鲜度，待核对完整窗口及自然轮换。在 Mac 执行 `pnpm platform:e039:handoff` 可复核微搭 AI 的已审阅离线证据与平台独立模拟结果。

2026-12-18，[E039-B](../acceptance/P0_E039B_2026-12-18.md)使用微搭AI签名制品验证计划变更、续期后的恢复和全天计数。E038 现场长跑与实际轮换的[只读核对命令](../releases/E039_B_OBSERVE.md)已准备。

2026-12-18，[E039 本机双环境联调](../acceptance/P0_E039_2026-12-18.md)已覆盖签名授权、轮换、独立配额、历史可见范围及撤权。使用 `pnpm platform:e039` 做隔离演练，双仓联调用 `pnpm platform:e039:v17`。P0、P1 未退出，生产试点未发布。

2026-12-18，[E038 历史趋势与低配观测](../acceptance/P0_E038_2026-12-18.md)已完成签名、滚动清理回放、重启及回退演练。[B 发布手册](../releases/VPS_E038.md)列出 E037 基线、运维取证和回退。真实 B 的 24 小时连续运行与自然轮换待核验，P0 尚未退出。

2026-12-18，维护人确认 [E036 接入诊断中心](../acceptance/P0_E036_2026-12-18.md)已发布。[E037 测试清单](../acceptance/P0_E037_2026-12-18.md)完成本地演练，待维护人按[B 发布手册](../releases/VPS_E037.md)升级。只改 B，清单申请不自动生效。P0 退出状态保持不变。

2026-12-18，维护人已发布 E035 并核对网页版本。[E035 验证记录](../acceptance/P0_E035_2026-12-18.md)区分页面、回执和容量证据。当前仍在 P0，下一步见[平台版本计划](../plans/PLATFORM_AFTER_E035.md)。

2026-12-17，[E034 签名平台增量包](../acceptance/P0_E034_2026-12-17.md)已通过本机浏览器、Debian 12 混合接收、归档、备份、重启与回退验证。维护人按[B 发布手册](../releases/VPS_E034_PLATFORM.md)执行。A 不变，v2 限定 test，未做现场验收。

2026-12-17，[E033-F 候选验证](../acceptance/P0_E033F_2026-12-17.md)完成签名资源授权、动态产品页、16 轮新旧上报、重启、整实例本地冷恢复和回退。新增 `pnpm platform:candidate` 与 `pnpm platform:candidate:linux`。未交付 VPS 安装包。

2026-12-17，[E033-E 本机验证](../acceptance/P0_E033E_2026-12-17.md)完成 v1 与 v2 在同一回环 HTTPS 入口的授权、去重和回退，补充离线应用预演。详见[下次发布拆分](../releases/NEXT_PLATFORM_AND_REPORTER.md)。

2026-12-17，[E033-D 月度预算验证与操作](../acceptance/P0_E033D_2026-12-17.md)覆盖全平台 OpenAI 60 美元预警、100 美元上限、投递确认与只读查询。低配长跑已开始独立复测，未判定容量达标。

2026-12-17，[E033-C 运维手册](E033C_OPERATIONS.md)与[实测记录](../acceptance/P0_E033C_2026-12-17.md)更新低配长跑、独立告警、跨容器冷恢复、授权轮换及平台分析。未切换现网。

2026-12-17，[E033-B 平台可靠性](PLATFORM_RELIABILITY.md)支持持久心跳、独立观察事件、低配测试和隔离恢复。[本机证据](../acceptance/P0_E033B_2026-12-17.md)包含进程中断实测及两轮 Linux 加速回放。生产整机恢复、24 小时实测和独立投递待验。

2026-12-17，[E033-A 本机平台实验](../acceptance/P0_E033_2026-12-17.md)验证清单变更、范围授权、通用批次、持久回执与模拟分析。回环联调用 `pnpm platform:check`，不要求运行 VPS 或提供模型密钥。

2026-12-16，[E031 常驻采集及滚动归档](../releases/VPS_E031_CONTINUOUS.md)可在原 E030-B 上增量部署。[分项验证](../acceptance/P0_E031_2026-12-16.md)通过，原生持续运行待确认。

2026-12-16，[E030-B 签名包及 E031 容量边界](../acceptance/P0_E030B_RELEASE_2026-12-16.md)已完成本机分项验证。512 MiB 跨架构启动失败，原生容量未知。操作人反馈 B 升级成功，按[操作手册](../releases/VPS_E030_OVERVIEW.md)核对切换后版本及生产数据。

2026-12-16，[E030-B 总览](../acceptance/P0_E030_OVERVIEW_2026-12-16.md)已完成 Mac 队列、授权、HTTPS、Chrome 验证。独立的 [P0-07 模型实验](../acceptance/P0_ANALYSIS_LAB_2026-12-16.md)使用合成输入和测试计分，不连接外部模型，不打入平台包。

2026-12-16，[E030-A 低负载定时采集](../plans/VITE_AI_PASSIVE_SCHEDULE.md)已在隔离环境分别验证双路定时上报与 Linux 资源限制。详见[本机实测与边界](../acceptance/P0_E030_PASSIVE_2026-12-16.md)和[试运行手册](../releases/VPS_E030_PASSIVE.md)。现场双路记录均有增长，定时运行回执和真实性能待核对。

2026-12-16，[E029 可部署签名测试包](../releases/VPS_E029_RUNBOOK.md)完成[隔离演练](../acceptance/P0_E029_RELEASE_2026-12-16.md)。已验证原子切换和主机、应用双路回环收发。[B 端现场预览](../acceptance/P0_E029_RELEASE_2026-12-16.md#b2-现场预览)及 [A 端安装与专用账号检查](../acceptance/P0_E029_RELEASE_2026-12-16.md#a2-安装与-a3-专用账号检查)已通过。[B 生产登记](../acceptance/P0_E029_RELEASE_2026-12-16.md#b3-生产登记)和重启检查已通过，用户已反馈[控制台可见数据](../acceptance/P0_E029_RELEASE_2026-12-16.md#控制台显示监控数据)。详见[双机架构和操作对照](../releases/VPS_E029_ARCHITECTURE.md)。逐路回执、实际覆盖和到期行为待核对。

2026-12-16，[E029 本机演练](../acceptance/P0_E029_2026-12-16.md)验证单账号显式授权、保留测试数据、采集身份与应用计划、轮换和撤销。该轮仅使用隔离副本。

2026-12-15，[E028 双机只读诊断](../releases/VPS_E028_INSPECTION.md)完成 Mac 构建和隔离验证，见[证据与局限](../acceptance/P0_E028_2026-12-15.md)。B 现场已确认仅有 `vite-ai/test`，未发现 `vite-ai/production`。本机 HTTPS 200，用户反馈首页可访问，见[现场放行记录](../acceptance/P0_E028_2026-12-15.md#b-已放行-tcp-8447)。[现场浏览器回传](../acceptance/P0_E028_2026-12-15.md#b-浏览器会话与测试范围)已确认当前会话、测试授权列表和主机未接入状态。[A 端首次盘点](../acceptance/P0_E028_2026-12-15.md#a-端首次盘点)已获得唯一回环候选 3002。2026-12-16 [A3 复核](../acceptance/P0_E028_2026-12-16.md#a3-主服务回环检查)已确认该端口归属、live 和 ready，[A5](../acceptance/P0_E028_2026-12-16.md#a5-出站-tls-验证)确认 A 以管理员身份连接 B 的 TLS 握手成功。专用账号在 E029 单独检查。

2026-12-15，[E027 产品接入计划](../plans/VITE_AI_PRODUCT_ONBOARDING.md)已确定微搭AI首批候选项。用 `pnpm exec node --test tests/vite-ai-product-plan.test.mjs` 在临时 SQLite 库复现隔离演练。仅使用合成输入，未访问两台 VPS 或业务数据库。

2026-12-14，用户反馈 [E025 域名直连版](../acceptance/P0_E025_2026-12-14.md)已在 VPS B 跑通，首次发布的证书预检失败保留为历史记录。后续按[Mac 开发自测与双 VPS 生产验证流程](../progress/MAC_VPS_WORKFLOW.md)推进，运行中的平台先查[现有服务状态](../releases/VPS_E025_RUNBOOK.md#4-检查状态及首次登录)。

2026-12-14，用户回传 Debian 12 amd64 VPS 的 [E024 安装与第 7.1 步实测](../acceptance/P0_E024_INSTALL_2026-12-14.md)。服务已启动，8448 本机 HTTPS 返回 200，3011 由 workerd 监听。历史排查见 [8448 手册第 7.2 节](../releases/VPS_PREBUILT_8448.md)。身份就绪、登录、停止恢复及长期容量待核对。

预编译基线 E024 已实现[预编译运行包](../releases/PREBUILT_PLATFORM_DEPLOYMENT.md)与[安装／配置／启动／检查手册](../releases/VPS_PREBUILT_RUNBOOK.md)。包携带 Node／workerd，VPS 不需要构建工具；独立低内存配置已编码，原生容量未验收，既有候选和测试结果保留。

E023 已取得用户回传的[原生 VPS 构建成功记录](../acceptance/P0_NATIVE_VPS_BUILD_2026-12-11.md)：954 MiB 宿主在 512 MiB scope 内完整构建候选，峰值约 350.6 MiB、OOM 计数未增加。构建后运行准入已拒绝（可用 571 MiB，差 197 MiB），原生安装／启动与长期容量未通过；历史仿真实验保留，正式阶段状态不变。

最新 E022 增加 B 的预构建 SDK＋应用源码路线，见 [VPS 初始化手册](../releases/VPS_SOURCE_RUNBOOK.md)和[E022 验收](../acceptance/P0_HYBRID_BUILD_2026-12-11.md)。SDK 到位后无需上游 checkout 或联网安装依赖；GitHub 附件尚未发布，先使用本机签名归档。原生 VPS 与完整 alpha 门槛仍待完成。

E021 为 Debian 12／13 amd64 离线安装测试双包：见 [VPS 操作手册](../releases/VPS_TEST_RUNBOOK.md)。`pnpm release:test:build` 打包，`pnpm release:test:check` 验证；历史 QEMU amd64 B 20/20、A 18/18，原 Linux arm64 回归 30/30，见 [E021 验收](../acceptance/P0_VPS_TEST_KITS_2026-12-10.md)。

E020 历史开发切片：[服务／ready／任务摘要采集](APPLICATION_COLLECTION.md)与[验收](../acceptance/P0_APPLICATION_COLLECTION_2026-12-10.md)。此前 E019：[alpha 启动与兼容回退](ALPHA_LIFECYCLE.md)、[Linux 主机采集与上报](HOST_COLLECTION.md)、[验收](../acceptance/P0_HOST_COLLECTION_2026-12-10.md)。`pnpm p0:alpha:kernel` 构建身份专用内核，`pnpm p0:alpha:build` 生成开发制品，`pnpm p0:alpha --docker`／`--browser` 验证；尚非可安装发布包。下文既有命令与证据保留原阶段范围。


E017 历史代码切片：[独立业务监控读取与页面](INDEPENDENT_MONITORING.md)及 [E017 验收](../acceptance/P0_INDEPENDENT_MONITORING_2026-12-10.md)。前序 [E015 固定范围快照](SCOPED_MONITORING.md)保留 Workspace 验证路径。E016 已明确 [alpha 双包范围](../releases/ALPHA_PACKAGE_SCOPE.md)并[核对研发台账](../progress/AUDIT_2026-12-10_ALPHA.md)。历史切片：[硬内存与恢复](HARD_MEMORY_AND_RECOVERY.md)、[独立执行服务](PROCESS_EXECUTOR.md)、[Code Mode](CODE_MODE.md)、[Workspace 绑定](WORKSPACE_BINDINGS.md)。

P0 已启动并接通固定上游的真实工作台产物。本页保留基础探针入口，新增的存储适配和真实登录／Workspace 链路见[集成说明](STORAGE_AND_WORKSHOP.md)及[当轮记录](../acceptance/P0_WORKSHOP_2026-12-09.md)。正式阶段退出仍以[任务清单](../../config/phase-gates.json)为准。

后续切片：[身份桥实现](IDENTITY_BRIDGE.md)及[验证记录](../acceptance/P0_IDENTITY_2026-12-09.md)。当前编码状态集中在[工程进度台账](../progress/README.md)。

撤权切片：[跨系统撤权与旧能力失效](SESSION_REVOCATION.md)，以及[对应验证](../acceptance/P0_REVOCATION_2026-12-09.md)。

## 目录与边界

- `p0/toolchain/`：固定 Node 24.19.0、pnpm 11.17.0、workerd 1.20261123.1，与上游 CI／锁文件对应；不更改根工作区的 Node 22／pnpm 10。
- `scripts/p0/prepare.mjs`：核对上游，再建立独立 Git clone；保留完整历史和许可，不向参考仓库写 worktree 元数据。已有目录不自动重置或覆盖。
- `scripts/p0/upstream-build.mjs`：严格检查版本及干净基线，依次执行冻结安装、配置检查、完整构建；失败即停止并落盘。
- `p0/runtime/`：原创合成探针，验证选定 workerd 机制；没有移植或伪造任何上游同名包。
- `p0/storage/`、`p0/workshop/`：有界存储适配、真实上游集成检查；运行上游产物，不改动内核源码。
- `p0/identity/`：独立监控 HTTP 实验、真实上游身份验证、票据／会话／业务授权／撤权与审计、v5 Workspace 绑定与范围复核、全设备退出后台重试及凭据关联退出；`pnpm p0:identity` 运行原隔离集成回归。
- `p0/browser/`：HTTPS 监控页面、HttpOnly 会话适配、固定工作台代理；`pnpm p0:monitor` 与 `pnpm p0:monitor:browser` 验证服务端和真实浏览器。
- `p0/codemode/`、`p0/upstream-codemode/`：本地模型协议、真实执行验证及固定只读内核补丁；`pnpm p0:codemode:build` 构建，`pnpm p0:codemode --local`／`--docker` 验证。CPU／内存缺口见上述最新记录。
- `p0/executor/`、`p0/upstream-executor/`：Linux 私有执行服务和内核桥接；`pnpm p0:executor:build` 构建，`pnpm p0:executor --docker` 验证。每任务 CPU、时长、硬内存限制、取消和任务记录恢复已有 Linux 证据；加入专用 cgroup 子树挂载与内核独占锁。
- `.local/p0/`：独立副本、工具链、Docker CLI 配置和原始证据，全部忽略提交。两个监控基础包继续保持纯逻辑边界。

## 本机复现

在根工作区运行。首次安装需要网络，构建可能下载上游依赖；不会调用模型或发布服务。

```bash
pnpm p0:prepare
pnpm --dir .local/p0/toolchain install --frozen-lockfile
pnpm p0:upstream
pnpm p0:runtime --local
```

`--local` 只监听回环地址 8787，使用每次运行独立的探针标识，结束后停止 workerd。结果必须标明 macOS，不能代替 Linux 证据。若端口被其他服务占用，探针应失败，不自动结束已有服务。

## 本机隔离 Linux

用户已选择本机 Linux VM／Docker。当前采用专属 Colima 配置，不切换默认 Docker context，不挂载宿主目录，不转发 SSH agent。

```bash
colima start mily-os-p0 --cpus 4 --memory 8 --disk 30 --runtime docker \
  --mount none --activate=false --ssh-config=false --template=false
pnpm p0:runtime
colima stop mily-os-p0
```

运行器明确连接 `~/.colima/mily-os-p0/docker.sock`，使用 `.local/p0/docker` 配置，避免依赖其他 Docker Desktop 环境。镜像构建完成后按镜像 ID 启动；记录 Linux 架构、版本及镜像 ID。镜像源和依赖的网络访问只发生在准备／构建阶段。

探针容器使用非 root 用户、只读根文件系统、无网络、无 Linux capabilities、禁止增加权限，限制 2 CPU／1 GiB／128 进程，并仅提供 256 MiB 临时空间；没有发布端口或挂载 Docker socket。运行结束删除容器，原始 JSON 输出留在 `.local/p0/evidence/`。这些是容器边界，不代表每个 isolate 的 CPU／内存限制已经验证。

## 当前检查内容

| 探针 | 实际断言 | 不覆盖 |
| --- | --- | --- |
| 独立启动 | 直接 `workerd serve --experimental` 响应 | 上游登录、前端及 Workspace |
| KV／SQL／Facet | 同步事务回滚；动态 Facet 增量；持久 stub 存入 KV | 上游完整 schema、跨对象事务 |
| 动态执行 | 合成只读函数结果；没有继承绑定；回环、元数据、公网 fetch 均拒绝 | 上游 Code Mode 授权、SSRF 全场景、失控代码 |
| 强停恢复 | 预约 alarm 后 SIGKILL；重启后 KV／SQL／Facet／stub 正确，alarm 本地计数为 1 | 外部副作用恰好一次、长时间空闲与并发故障 |
| 停机快照 | 停止进程后复制完整目录，独立目录启动并校验状态 | 在线备份、旧版本回滚、schema 兼容、RPO/RTO 承诺 |

Facet 的恢复路径借鉴上游 `overseer.ts`：由父对象 `ctx.restore()` 铸造持久引用，再由 `[restore]` 取得动态 Facet。没有将普通 stub 当作可恢复引用。实现依据为固定版本附带的 `workerd.capnp` 和上游源码；可参阅 [workerd 配置定义](https://github.com/cloudflare/workerd/blob/v1.20261123.1/src/workerd/server/workerd.capnp)。

## 下一切片

alpha 的 E018 启动／关闭／候选回退、E019 主机实采、E020 服务／ready／任务摘要读取已形成开发链路；接下来联合确认真实来源与摘要生产者，补生产存储、保留／轮换、安装与资源预算，再接规则／事件／通知。低配、真实 VPS 和双包发布仍待验收。

动态 Agent 只读业务委托保留后续，不作为 alpha 默认启用功能；完整 P0-04 与 P5 状态不因范围调整自动通过。详见[当前编码顺序](../progress/README.md)。

`pnpm check` 仍只运行离线基础检查和运行器失败边界测试，不自动启动 Docker、下载镜像或调用外部服务。`pnpm readiness --strict` 不因探针成功就放行整个 P0。
