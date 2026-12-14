# mily-os-platform · GitHub 源码部署评估

日期：2026-12-11（Asia/Hong_Kong）。范围：Debian 12、amd64 的 VPS B。本文保留评估时的现状与方案，不作为当前实现清单。

同日 E022 已实现预构建 SDK、无上游 checkout 的应用源码构建及 VPS 操作者脚本，当前入口为 [源码初始化手册](VPS_SOURCE_RUNBOOK.md)，实际结果见 [E022 验收记录](../acceptance/P0_HYBRID_BUILD_2026-12-11.md)。附件先在本机交付，尚未发布 GitHub Release；空白 CI 重建 SDK、原生 VPS 与长期容量仍待完成。以下“尚未实现”等表述是实施前的差距记录。

同日 E023 已取得现场规格并增加分阶段内存策略，当前结论见第 9 节。用户 B 总内存 954 MiB、最新 MemAvailable 562 MiB；可以准备受限构建试验，当前不满足 768 MiB 的运行准入。第 5 节的资源档位保留为全量构建方案的历史判断，不能用于替代 E023 实测或作为购买配置建议。

评估基线为 `ca1ef1c9d143856680ae839902bb506c055bf32f`。本轮只读核对 GitHub：远端 main 与该提交一致，[Foundation checks](https://github.com/midimily/mily-os/actions/runs/48542325629) 成功，Release 列表为空。此 CI 只验证基础检查，不构建平台内核、安装包或运行 Debian systemd。已有 E021 的 QEMU 安装验证也不能替代干净主机源码构建验证。

## 1. 结论与适用范围

技术上可行，可以增加“从 GitHub 选择版本 → 主机上构建 → 配置 → systemd 运行”的操作者入口。当前仓库不能只执行 `git pull && pnpm build` 就部署平台，仍需一次构建链路收口。

同日进一步评估：用户提出提前构建 cloudflare-os 与工具链，放到 GitHub，再由 VPS 构建 mily-os 源码。建议将第 8 节的**预构建依赖＋应用源码构建**作为源码部署的优先实现路线。第 2–6 节的全量构建分析保留，用于说明需要移出 VPS 的步骤；资源数字不能直接套用于新的混合路线。

建议支持以下入口，共用版本清单、安装目录、配置、备份和兼容切换逻辑：

| 方式 | 适用场景 | 本项目建议 |
| --- | --- | --- |
| GitHub 预构建依赖包＋mily-os 源码 | 需要源码部署、希望减少 VPS 构建负担的 B 主机 | 源码路线优先实现；只在 VPS 构建应用，具体见第 8 节 |
| GitHub 拉完整源码，目标主机构建上游和应用 | 内核开发／故障复现、资源充足的构建机 | 保留开发复现用途，不作为小内存 VPS 默认流程 |
| GitHub 下载已构建、签名的安装包 | 入门 VPS、稳定运行、低成本更新 | 继续作为低配默认路线；可补 GitHub Release 下载入口 |

现有 [v1 VPS 约束](V1_VPS_CAPABILITIES.md) 采用开发机／CI 构建，目标机运行固定产物。本评估提出额外的源码测试路径，不直接替换该默认约束，也不改变 A 端采集包部署方式。A 所在业务 VPS 无需安装平台构建工具。

这里的“源码构建”指 TypeScript／JavaScript 检查与打包。Node 和 workerd 继续下载已固定版本、经过摘要校验的 Linux amd64 二进制，不在入门 VPS 编译 workerd 的 C++ 源码。

## 2. 当前代码能复用什么、缺什么

| 项目 | 代码依据与实际现状 | 源码部署需要补齐 |
| --- | --- | --- |
| 根项目构建 | [package.json](../../package.json) 的 build 只编译两个监控基础包；没有平台 start 入口 | 明确独立的 platform 构建／安装入口，不能把基础 build 成功当作平台可运行 |
| 上游来源 | [prepare.mjs](../../scripts/p0/prepare.mjs) 先检查现有本地参考仓库，再复制到 `.local/p0/upstream` | 在专用缓存中从 `https://github.com/cloudflare/cloudflare-os.git` 获取固定 SHA，继续只读核对基线和许可证；不追随上游 main |
| 固定基线 | [upstream-baseline.json](../../config/upstream-baseline.json) 固定 `2b51c1983aec2d6cf31822b8d540130f38c9aaf3` 和 15 文件 hash | 保存远端 URL、实际 SHA 和校验结果；已有目录不同则失败，不覆盖 |
| 双工具链 | 根项目 Node 22.22.3／pnpm 10.30.1；[独立工具链](../../p0/toolchain/package.json) 为 Node 24.19.0／pnpm 11.17.0／workerd 1.20261123.1 | 不替换系统 Node，不依赖操作者全局 pnpm；明确每个阶段使用哪个绝对路径 |
| 上游依赖准备 | [upstream-build.mjs](../../scripts/p0/upstream-build.mjs) 把安装、配置检查和完整上游 build 串在一起 | 拆出冻结依赖安装与 alpha 所需步骤，验证最小构建集合，避免为平台测试包编译所有未启用功能 |
| 历史产物依赖 | [revocation-build.mjs](../../scripts/p0/revocation-build.mjs) 的 alpha 分支最终仍读取 `.local/p0/logout-build.json` 的 assets；后续 alpha 打包并不消费该旧前端 assets | 解除这项隐藏前置条件。空白 checkout 没有此文件；目前即使内核打包结束也可能在写构建索引时失败 |
| 制品输出 | [alpha-build.mjs](../../scripts/p0/alpha-build.mjs) 从 alpha-build 索引和上游依赖取 esbuild，产出内核、网页和 Node 程序 | 显式输入／输出路径；只依赖本次准备的来源，检测陈旧缓存及哈希不符 |
| 安装与签名 | [build-test-kits.mjs](../../scripts/release/build-test-kits.mjs)、[管理器](../../deploy/test-kit/manage.mjs)、[校验策略](../../deploy/test-kit/policy.mjs) 已实现 E021 安装／签名／备份／切换 | 目前版本校验固定 E021，打包总是生成双包，provenance 仍硬编码 sourceRevision=null；需要平台单包模式、版本策略和真实 Git 来源记录 |
| 运行与回退 | [lifecycle.mjs](../../p0/alpha/lifecycle.mjs) 已做锁、停机快照、原子 current.json、兼容拒绝和保留当前数据库的回退 | 编排候选预检、停止、切换、启动、验证和失败恢复；不能用 Git reset 或旧数据库覆盖代替回退 |
| 服务就绪 | 现有 ready 事件可能带 identityAvailable=false；diagnose 明确 liveHealth=not_checked；首页 200 只说明静态入口可访问 | 新增不泄露账户／业务信息的受限就绪检查，区分存活、完整就绪、降级与业务数据新鲜度 |
| systemd | 已生成非 root 单元和资源限额；仍需操作者安装，未完成原生宿主验收 | 首装、重启自启、停止／启动失败、日志和资源压力的真实 Debian 验证 |

仅删除旧前端索引引用还不够：现有脚本复用了历史完整上游安装及生成文件，最小依赖闭包必须通过全新目录构建证实。完整上游构建的既有证据来自 macOS；不能把 Linux 运行测试说成 Linux 完整源码构建已通过。

## 3. “最新”的解析与升级策略

建议支持三个显式来源参数：固定 commit、发布 tag、main 测试通道。每次执行先解析为完整 Git SHA，记录选择的 ref、SHA、工具版本和来源，随后在独立目录 detached checkout；整次构建只使用该 SHA。固定 SHA 保证可追溯，来源可信仍依赖仓库权限和发布审核。

- 测试主机可以手动请求 main 最新提交；默认只构建候选，通过检查后才激活。main 的基础 CI 成功是必要输入之一，不是安装／运行／数据兼容保证。
- 发布版本优先选择明确的 alpha tag，并固定其解析后的 SHA。当前没有 Release，应明确报“无可用发布版本”，不能悄悄退回 main。
- alpha 通道明确选择 prerelease，不能把 GitHub 的“latest release”直接当作“最新 alpha”。[GitHub Release 基于 tag，并可携带二进制附件](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)；源码归档与已构建安装包是两种不同交付物。
- 不在运行目录执行 git pull，不在 systemd ExecStart／开机流程联网安装或编译，不创建无人值守追 main 的自动更新任务。

锁文件、Node、pnpm、workerd、上游 SHA 均固定。冻结安装在锁文件与 manifest 不一致时应失败，不能为部署自动改锁或改用 latest；相关语义见 [pnpm install](https://pnpm.io/cli/install)。根项目的 ignore-scripts 与独立工具链／上游的受控构建依赖策略分别处理，不能机械禁用全部必要二进制安装步骤，也不能放开所有依赖脚本。

## 4. 建议部署流程

以下为待实现流程，不是现在可以复制执行的一键部署命令。

1. **预检**：确认 Debian 12／amd64、磁盘／inode、实际可用内存、现有负载、cgroup、固定端口、证书路径及 GitHub／包源访问。只报告字段及结果，不输出密码／令牌。工具链在专用目录安装，系统软件依赖由操作者准备。
2. **获取**：非 root 构建用户读取公开仓库，固定选定 SHA；独立获取上游固定基线。每次有唯一构建目录和部署互斥锁；下载或构建超时留下脱敏诊断，不改运行实例。
3. **构建**：安装冻结工具链和依赖 → 根项目基础检查 → alpha 最小内核构建 → 平台打包。保留许可证、依赖清单、源 SHA、补丁 hash、构建环境和文件清单；拒绝 dirty 源码的正式候选。首次可只支持干净提交，现场修改先形成明确提交。
4. **隔离验证**：在临时实例和独立端口验证内部登录、会话、接收协议、权限拒绝、关闭功能及正常停止。使用合成测试账户，不能复制线上数据库或凭据给构建进程。构建用户不能读取运行实例、TLS 私钥或生产数据。
5. **首次配置**：部署身份把验证后的制品导入既有安装布局，填写 site.json、交互创建内部账户、设置业务范围、准备证书。沿用实例 0700／输入秘密文件 0600、非 root 运行约束，配置和数据库放在源码目录之外。构建产物本身不含默认账户、令牌或业务数据。
6. **服务配置**：复用已有单元生成逻辑，操作者只为专用单元执行必要的系统级安装与启用。ExecStart 指向固定本地管理器，不调用 git／pnpm；日志进入 journal，启用失败重启、资源限制和只写实例目录的约束。部署工具不接入 Agent／HTTP，也不扩大为任意服务控制工具。
7. **升级激活**：构建完成且兼容检查通过后，停止本服务 → 获取独占锁 → 停机快照 → 导入候选并原子切换 → 启动 → 在有界时间内核对版本、身份与接收端就绪。整个构建耗时不计入计划停机窗口；尚未实测具体停机时长。
8. **失败恢复**：构建／下载失败保持旧版运行。切换后验证失败则停止候选，按兼容策略切回已安装旧版、保留当前数据库，再启动核对；旧版也失败时停止自动循环并报告失败。跨 schema／profile／runtime 变化直接拒绝，待独立迁移方案；恢复旧快照只作为显式灾难恢复，不能自动复活旧权限和会话。

目录建议延续 E021 的真实目录及 JSON 指针：独立构建区 `/var/lib/mily-build/`；运行前缀 `/srv/mily-platform/current/` 内含 `versions/`、`instance/`、`config/`、`backups/` 和受信任引导工具。这里的 current 是目录名，不是软链接；现有校验拒绝软链接，不能直接改成常见的 current symlink 部署法。构建用户与运行用户分离，部署身份只负责经过校验的制品移交。

源码构建的信任模式需要显式设计：不得把发行私钥放在 VPS 或交给依赖安装脚本。可使用独立部署身份持有的本机签名密钥，在验证来源和制品后签名，本机首次固定其公钥；标明 local-build，不能称为发行方签名。当前 E021 安装只信任安装时给定的公钥，因此从既有发行包转向本机构建，必须显式设计信任迁移／新前缀安装，不能直接替换受信任公钥或绕过 verifyKit。

运行配置暂沿用当前直接 HTTPS 非特权端口方案，例如 origin 与服务端口同时为 8443，身份内核仅监听 loopback。当前配置严格要求 origin 端口与监听端口相同；如果增加公网 443 到内部 8443 的反向代理，需要单独调整外部 origin／内部监听端口和可信代理处理并验证 Cookie／CSRF，不能仅加代理配置就声称兼容。证书续期和安全重载也仍需补齐。

首次部署不要求立刻接入 A。部署就绪表示平台具备预期服务能力；没有采集样本时必须继续显示未接入／未知。后续真实 A 接入另按授权范围进行，不能用模拟上报替代生产采集验收。

## 5. 资源判断与验证矩阵

评估开始时尚未取得目标 VPS 的精确 CPU／内存／磁盘信息，也没有 Linux amd64 从零构建的峰值记录。以下保留当时全量构建路线的判断；后续混合路线及实际规格见第 9 节。E021 安装容器的 2 CPU／2 GiB 限额、B 单元的 MemoryMax=768M、旧安装预检的 1 GiB 内存／1 GiB 空间下限，都不是源码构建容量或长期运行容量证明。macOS 的历史构建耗时也不能外推为 VPS 耗时。

| 候选环境 | 当前判断 | 后续验证用途 |
| --- | --- | --- |
| 1 vCPU／1 GiB | 不作为主机构建默认选项；保留下载制品路线 | 测安装与运行边界，不能预先承诺平台稳定运行 |
| 2 vCPU／2 GiB | 资源紧张，暂不承诺在线服务与构建同时运行 | 在隔离环境测串行构建峰值、失败退出和运行影响 |
| 2 vCPU／4 GiB | 可作为首次源码构建试验档位，尚不是已验证最低配置或购买建议 | 从空目录构建、安装与升级闭环；再向低配收缩 |

试验磁盘先预留至少 10 GiB 可用空间作为测量起点，额外另计运行数据及备份；这个数不是已测出的门槛。最终按源码副本、pnpm store、构建临时文件、至少两个保留版本和状态快照的实际峰值制定预检。swap 如需测试必须单独记录，不自动创建，也不把 swap 成功当作物理内存足够。

构建与运行各自设置 cgroup 预算和有界并发／超时，给系统和当前服务保留内存；不足时拒绝在线构建，不通过结束业务进程腾空间。Debian 12 提供 CPUQuota、MemoryMax、TasksMax 等资源控制，具体语义见 [bookworm systemd.resource-control](https://manpages.debian.org/bookworm/systemd/systemd.resource-control.5.en.html)。限额只能约束资源，不能证明构建会成功或不会影响延迟；必须采集峰值内存、OOM、CPU／I/O、磁盘增长及监控请求时延。

## 6. 建议实施批次与验收

下列为新增部署能力的建议顺序，尚未登记为通过的阶段任务。与真实 VPS／真实采集接入任务分别推进。

| 批次 | 建议修改位置（新增文件尚不存在） | 完成标准 |
| --- | --- | --- |
| S1 干净源码构建 | 修订现有 prepare／revocation-build／alpha-build；新增 `scripts/release/build-platform.mjs`，统一来源和输出参数 | 空白 Debian 12 amd64，只有已提交源码和明确下载输入，即可构建；不读取宿主历史 `.local`；补丁／锁／runtime 错误真实失败；保留构建证据 |
| S2 本机安装与配置 | 复用 manage／policy／lifecycle；新增 `deploy/source/` 操作者入口及来源／本机信任策略 | 首装、重复执行不覆盖、私有配置、TLS／端口失败、原生 systemd 自启／停止／诊断通过；当前 E021 信任模型迁移有明确方案 |
| S3 受控升级与失败回退 | 版本选择、互斥、候选就绪检查、自动编排、provenance；扩展 CI Linux 构建／安装检查 | main／tag 固定 SHA；下载失败／OOM／磁盘不足不破坏旧版；并发升级拒绝；两个真实不同提交兼容切换、撤权不回滚；跨 schema 拒绝；低配和长时间测试留证 |

只有 S1–S3 相应证据完成后，才把“GitHub 主机源码部署”列为可用交付能力。原完整 alpha 的通知、独立失联、真实业务来源、存储保留／轮换等缺口继续保留；P0–P6 和 alpha 六项门槛不因部署入口改变而通过。

## 7. 本轮核对边界

本轮完成源码／脚本／文档静态审阅、GitHub main／CI／Release 只读核对，并记录具体阻断点和验收顺序。文档更新后执行基础检查、只读上游检查及严格 readiness，实际结果记入研发日志。未重建平台制品、未启动 VM、未测试目标 VPS 容量、未安装服务或操作生产数据。

## 8. 优先方案：GitHub 预构建依赖＋VPS 应用源码构建

### 8.1 构建边界

此方案可行。上游固定基线及米立内核补丁在受控构建机／CI 编译，VPS 获取校验后的依赖包，只对选定提交的米立应用源码执行检查、打包和安装。

cloudflare-os 的交付不是单个原生可执行文件，而是当前 workerd 加载的 JS／WASM／文本模块集合及配套接口。Node、workerd、esbuild 使用固定版本的 Linux amd64 预编译程序；pnpm、TypeScript 5 和不少依赖本身是 JavaScript 包，可以预先准备成可移植工具目录或离线依赖缓存，无需将它们再“编译成二进制”。workerd 的 C++ 构建不进入目标机。

| 内容 | 构建机／CI 提前完成 | VPS 上完成 |
| --- | --- | --- |
| 固定 cloudflare-os＋米立 alpha 内核补丁 | 类型检查、生成资源、wrangler dry-run bundle、内核测试、来源与许可记录 | 校验内核制品并交给 workerd 加载，不重新编译上游 |
| Node／workerd／esbuild | 校验来源、固定 Linux amd64 版本、准备工具包、验证 Debian 12 兼容 | 解包及版本校验，不修改系统 Node |
| 密码派生模块 | 保持上游 SERVICE_SALT 与 Argon2id 参数，构建浏览器和 Node 入口，包含 hash-wasm 等实际依赖 | 页面构建引用浏览器入口；内部账号初始化使用 Node 入口 |
| mily-os 应用源码 | 基础 CI 与依赖兼容验证 | 构建 `server.mjs`、`kernel.mjs` 监管代码、`cli.mjs`、`app.js`、领域包及需要的采集模块，复制页面／样式／存储适配，生成运行配置模板和制品清单 |
| 配置、数据、运行 | 提供模板和验证规则 | 在私有实例目录配置账户／业务／TLS，生成 systemd 单元，切换与运行 |

源码仍可更新页面、监控规则代码、接收及展示逻辑；修改内核补丁、内核接口、密码协议或构建依赖时，需要先发布新的匹配依赖包。数据 schema 或存储适配变化另按兼容规则处理，不能因“应用源码更新”绕过迁移校验。

### 8.2 GitHub 制品划分

建议按逻辑拆成三类 Release 附件，安装入口自动按锁文件下载，操作者无需逐个管理。首次实现可用一个归档承载三类目录，后续再拆下载缓存，验证模型保持一致。以下名称为设计，尚未生成或上传。

| 制品 | 建议内容 | 更新条件 |
| --- | --- | --- |
| `mily-runtime_linux_amd64_<id>.tar.gz` | Node 24.19.0、workerd 1.20261123.1、来源与许可证 | runtime 版本／宿主兼容基线变化 |
| `mily-kernel-sdk_<id>.tar.gz` | 已打补丁的 bundle、Node／浏览器密码入口、内核接口／能力 profile、schema 合同输入、上游 SHA、补丁 hash、文件清单和许可 | 上游、补丁、接口／密码／存储合同变化 |
| `mily-app-builder_linux_amd64_<id>.tar.gz` | esbuild JS API 与匹配的 Linux amd64 可执行文件、固定 jose 等应用构建依赖、根项目 Node 22.22.3／pnpm 10.30.1 及冻结的 TypeScript 5.9.3／Ajv 8.17.1 依赖集合 | 构建工具或应用依赖锁变化 |

第三包首版保留根项目工具链，以原有版本执行 `pnpm check`，不默默把 Node 22 项目改到 Node 24。应用打包和运行复用第一包的 Node 24。**上游 pnpm 11／TypeScript 7／Wrangler 完整工具链留在 CI，目标机不必下载**；若需完整复现，可另提供可选的 upstream-builder 工具包。两套工具链都可以预先准备，部署端只获取实际需要的部分。之后若统一工具链，必须独立修改 engines、锁文件与 CI 并验证，不能以压缩包替代版本兼容证明。

不能直接把 Mac 的 node_modules 归档发给 Debian。esbuild 包含平台相关程序，其 [跨平台使用说明](https://esbuild.github.io/getting-started/#simultaneous-platforms) 明确要求匹配目标平台。构建工具包需在 Linux amd64／Debian 12 兼容环境准备，并包含 JS API、原生执行文件和依赖解析所需文件；不能只放一个 esbuild 可执行文件就继续调用现有 JS build API。

根项目依赖可以用固定 pnpm 版本的离线 store 冻结安装；缺包时失败，不临时联网补 latest。应用打包依赖使用专门锁文件与可搬移目录，不链接回 CI 工作区。下载阶段结束后以禁网构建证明依赖完整；宿主 Git、CA、tar、OpenSSL、glibc／libstdc++、systemd 仍是明确的系统前提，不随该结论消失。

附件应放在 [GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)，源码仓库只保存构建脚本、锁和清单。发布时采用唯一版本／资产名，验证完成前先收集到 draft；可评估启用 [immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases) 防止发布后资产及 tag 被替换。本文没有修改 GitHub 配置或创建 Release。

### 8.3 源码与制品匹配

拟新增 `config/platform-build-lock.json`（本轮不创建假清单），随源码提交。至少记录：

- 内核、runtime、builder 的 release tag／asset 名、压缩包 SHA-256、签名和受信任公钥标识；来源仓库固定，不接受任意下载地址。
- 上游 SHA、内核补丁与相关源码 hash、接口版本、feature profile、Node／workerd／builder 的精确版本，以及目标 OS／架构。
- 根依赖锁及应用构建依赖锁的 hash、SDK 合同格式、文件清单与所需 schema 兼容标识。

执行时先将 mily-os ref 固定为 SHA，再读取该 SHA 中的锁文件。应用可以是执行时最新 main，但依赖只能是该源码锁定的版本；main 改了内核输入却未发布相符 SDK，就明确停止，不能退回旧 SDK 或在 VPS 偷偷重建整个上游。

验签与压缩包摘要校验应在执行下载的 Node／脚本之前完成，利用宿主可信校验工具和预先固定的发布公钥。解包拒绝路径穿越、越界链接和异常文件；再核对内部清单。应用源码的可信选择与 SDK 验签分别成立，签名 SDK 不代表任意本地修改后的应用也获得发行方签名。

最终 provenance 分开记录 mily-os 源 SHA／工作区是否干净、SDK 来源、工具链 ID 和本地输出 hash。重用第 4 节的本地制品信任策略，不把发行私钥下发 VPS，不绕过当前安装管理器的 verifyKit。已有 E021 的版本固定和单一信任公钥也需要显式适配。

### 8.4 当前构建代码的具体拆分

| 现有耦合点 | 建议改造 |
| --- | --- |
| `revocation-build.mjs` 构建上游并读取旧 logout-build 索引 | 保留为 CI 内核构建，解除旧 assets 前置条件；输出独立 SDK 元数据 |
| `alpha-build.mjs` 从 `kernel.checkout` 查找 esbuild／jose | 改成明确的 builder 路径，检查工具及应用依赖锁，不依赖上游 node_modules |
| 从上游 frontend 源码构建 passwordHash | CI 生成两个目标的自包含密码模块；VPS 只链接模块。用固定向量验证与原上游实现完全一致，包含盐／参数／输出长度，不更改既有凭据语义 |
| 从上游源文件计算 storageContract | SDK 携带必要的只读 schema／user 源片段及明确顺序，VPS 用这些输入与本地存储源码重算；不是把几个 SHA 再拼接当作旧合同 |
| 读取 kernel.output/bundle 和 checkout/LICENSE | 改从已校验 SDK 的明确路径复制；继续保留源 SHA、补丁、许可和来源 |
| 安装包生成工具再次依赖上游 esbuild／全部依赖扫描 | 改用 builder 的显式依赖与许可清单；平台单包构建，不依赖本机上游历史目录 |

存储合同是本次拆分的重要兼容边界：当前算法按路径排序后串联原始文件字节及类名。新 SDK 路径可能改变排序，必须定义逻辑排序、用既有 E021 输入做等价验证；若不能保持原值，则升级合同格式并明确拒绝无迁移切换，不能仅给新算法沿用旧兼容标识。

另需避免把包内固定 `sourceHashes` 与新应用全部源码 hash 相等作为通用条件；SDK 校验的是其绑定的内核输入和接口，应用制品独立记录本次应用来源。应用源码变化应触发应用重建，只有 SDK 相关输入变化才触发 SDK 重建；这两层依赖关系应有真实失败测试。

### 8.5 VPS 流程、收益及落地顺序

操作顺序为：选择源码提交 → 下载锁定依赖附件 → 先验签再解包 → 离线准备构建依赖 → 原工具链基础检查 → 只打包米立应用 → 临时实例验证 → 首次初始化或兼容升级 → systemd 运行。运行时不依赖源码目录／构建缓存／GitHub，也不常驻 pnpm 或编译器。版本数据指针及停止备份流程继续沿用第 4 节设计。

预期可移除 VPS 上的完整上游依赖安装、上游类型检查和 bundle 构建，以及上游完整源码副本；降低构建耗时、峰值和下载故障面。实际节省量尚未测量。上一节全量构建的 4 GiB 试验起点不再作为混合方案的建议下限；应重新测 1 GiB、2 GiB 的应用构建／运行，分别记录首次安装与旧版运行期间构建的峰值。密码初始化仍保留上游 Argon2id 的内存参数，不以降低密码成本换取低配通过。

建议把原 S1 细化为以下 H1／H2，S2／S3 的安装及升级要求继续保留：

1. **H1 依赖制品化**：从固定上游和补丁生成 kernel SDK，准备 runtime 和 builder，建立签名、来源、许可及 Linux amd64 验证。上游参考仓库只读。
2. **H2 应用构建解耦**：改造 alpha-build／单包打包入口，增加源码中的依赖锁；在空白 Debian 12 amd64、无 cloudflare-os checkout、无历史 `.local`、下载后禁网条件下，从源码构建并启动。
3. **H3 发布与更新闭环**：发布前确认产物、许可与测试记录完整；GitHub 版本附件下载、缓存、配置、systemd、就绪与失败回退联调，补低配证据。

验收必须覆盖错误架构／篡改附件／错误签名、旧 SDK 与新补丁不匹配、离线缺依赖、不同目录重建、密码向量一致、存储合同一致或明确拒绝迁移、改动应用源码确实改变输出，以及原有登录／接收／权限／撤权／回退边界。不能只解包现成 E021 应用就称作 VPS 源码构建。

本节交付是技术方案收口，尚未生成新 SDK／builder、上传 GitHub 附件或部署 VPS，不增加 E022 或改变 alpha／P0–P6 通过状态。

## 9. E023 现场资源更新与当前执行边界

本节更新同日后续实施情况；上文保留评估时的方案和限制。目标 B 已确认 Debian 12 amd64、1 CPU、总内存 954 MiB。最新 `free -m` 为 MemAvailable 562 MiB、used 392 MiB、free 197 MiB、buff/cache 530 MiB；swap 总量 2399 MiB、已用 171 MiB、剩余 2228 MiB。此前 MemAvailable 为 574 MiB，因此重试前必须重新检查。最大进程 RSS 约 61.4 MiB（wireproxy），仅看进程前几行不能解释全部系统占用，也不能据此结束既有服务。

混合路线已免去目标机的上游源码构建。构建调度进一步改为顺序执行完整检查并减少并存的 Node 控制器，保留失败退出和全部测试；未削减密码派生参数。当前资源规则使用 `format:2`：

| 阶段 | 宿主总量／MemAvailable 至少 | cgroup 有限上限／剩余估计至少 | 用途 |
| --- | --- | --- | --- |
| build | 900／512 MiB | 512／320 MiB | 完整基础检查、应用构建和候选打包 |
| runtime | 900／768 MiB | 768／512 MiB | 平台安装、账户初始化和服务启动；单元 MemoryMax=768M |

上述均为实验准入，`capacityValidated:false`。cgroup 剩余估计允许扣除可回收 `inactive_file` 缓存，并检查可见祖先；它不等于已预留物理内存，不能涵盖命名空间外不可见的限制。swap 不计入物理内存，受限构建自身不使用 swap。按最新 562 MiB 可用内存，宿主总量符合两阶段要求，构建门槛只剩 50 MiB 余量、仍须现场复核；运行门槛还差 206 MiB，当前不能安装、初始化或启动平台。

本机 QEMU amd64 的历史测试已出现旧代码在 512／640 MiB 限额下初始化 OOM，以及 900 MiB 下安装 2 项、初始化 3 项、运行 4 项通过且 OOM 未增加。精简后的历史源码构建曾在 512 MiB 无 swap 条件通过；这些不能替代当前修订结果。当前 test8 的两次 512 MiB 完整构建分别在 all-logout／executor-recovery 测试发生 Node SIGSEGV／退出 139，oom／oom_kill 均为 0，未进入运行阶段。首次 2 GiB 回归通过 172 项基础检查后 esbuild Go 程序 SIGSEGV、OOMKilled=false；同源重复最终通过基础 172/172、混合源码流程 7/7、平台安装套件 20/20，exit=0、OOMKilled=false，实际候选为 `e022-602b0431873bf367a98ef796`；套件覆盖真实登录、备份恢复、兼容切换、保留当前数据回退和停用。首次失败保留，不因后续通过而消失。`--jitless` 因 TypeScript 需要 WebAssembly 而未采用，SDK 保持不变。

上述 2 GiB 构建所得候选没有应用覆盖，独立在 768 MiB／0 swap 限额下通过安装 2/2、初始化 3/3、运行 4/4；各阶段 memory.peak 分别为 768065536、627572736、735346688 字节，memory.events 的 max／oom／oom_kill 均为 0。运行覆盖约 60 秒采样、真实登录及业务范围、SIGTERM 回收和同实例重启会话保持。这是 runtime-only 验证，不能写成 512 MiB 完整流程通过。详见 [E023 记录](../acceptance/P0_SMALL_VPS_2026-12-11.md)和[重试说明](VPS_MEMORY_RETRY.md)。这些 QEMU 峰值包括缓存和实验工具，不是原生 VPS 的物理内存最低值；非 OOM 崩溃不能被改写成物理内存不足，也不能推出该 954 MiB 主机必然无法运行或已具备长期运行容量。

新签名源码和配套工具作为 `experimental-build-diagnostics-only` 实验构建诊断包交付到开发机 `artifacts/e022-memory-fix/`，全部平铺文件上传到 `/root/mily-e022-memory-fix-input/`，沿用已有 SDK 与信任公钥，不重传二进制 SDK。操作入口为[受限构建重试](VPS_MEMORY_RETRY.md)，先验签再执行交付的 `retry-memory-build.sh`，采用本机交付，使用签名清单和交付索引核对文件摘要及修订；没有发布 GitHub Release。该包尚未形成原生运行放行；受限构建成功后仍需独立满足 runtime 准入，不能直接接旧手册的安装步骤。候选兼容合同增加资源策略 hash，本轮采用未使用的新前缀，不支持旧策略实例原地切换／回退。

原生 VPS 构建、systemd／开机自启、真实登录和 24 小时资源结果仍待现场证据。现有服务保持不动；若资源长期不能满足运行准入，再评估独立运行主机或更高资源配置。当前不据本机实验宣布物理最低配置，不改变完整 alpha 或 P0–P6 状态。
