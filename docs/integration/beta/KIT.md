# mily-os Beta · 接入工具使用手册

**2026-12-23 20:16 · [服务器邀请 Beta 已上线](../../releases/INVITATION_BETA.md)**　下载智能体开发包、生成申请和首次登记请从该入口开始。下文保留本机验证和分步操作说明。

2026-12-23 · 本机候选 `0.5.0-beta.1` · [邀请试接与在线切换](INVITATION.md) · [本版验收和摘要](../../acceptance/BETA_RENEWAL_2026-12-23.md) · [上一版验收](../../acceptance/BETA_INVITATION_2026-12-23.md) · [从空实例开始](README.md) · [多安装和换钥](COEXISTENCE.md)

准备产品代码时，选 Skill 或 SDK 其中一份即可。先用下文的验签器解压，再把**已核验的离线目录**交给编码智能体。接入主机不需要改应用。实际登记和发送由获权维护人单独完成。

## 选择工具

| 角色 | 交付内容 | 使用边界 |
| --- | --- | --- |
| `standard` | 协议说明、接口索引、7 份 JSON Schema、正反样例 | 独立实现发送器时使用。v1 主机，清单 v1，业务批次 v2，支持 `task.v1` 和 `ratio.v1` |
| `skill` | [mily-monitoring-onboard](../../../tools/beta-kit/mily-monitoring-onboard/SKILL.md)、来源清单、脚本和离线模板 | 显式调用。无需模型、账号、网络或平台仓库即可运行脚本。无审批、安装、发报命令 |
| `sdk` | [参考库与命令行](../../../tools/beta-kit/SDK.md)、内存接收器、适配示例和测试 | Node.js 22.22 / 24.19，需内置 SQLite。两种离线工具生成同一结构，无 npm 安装步骤 |
| `operator` | [维护说明](../../../tools/beta-kit/OPERATIONS.md)、[配置模板](../../../tools/beta-kit/config.example.json)、预检和状态管理 | 当前用户私有目录。仅维护本机测试状态，平台登记和授权仍由平台维护人执行 |
| `runtime` | 独立主机采集、业务摘要发送、持久队首 | 只连接本机 HTTPS。合成源在 macOS 实测，真实主机采集要求 Linux 的 /proc 和根文件系统只读权限 |

支持标识 `beta-multi-v1` 对应[本机多产品测试构建](COEXISTENCE.md)。每个包的 `kit.json` 标明角色、协议和运行环境。仅限 `test` 与 `staging`。正式 Beta 网页、正式签名和生产授权仍按 [P6 交接](../../plans/PLATFORM_BETA_HANDOFF.md)另行验收。

## 一、构建和验签

平台工程师在本仓库执行 `pnpm --silent beta:kit`。使用 Node.js 和 Python 3 标准库，构建脚本只读取明确列出的源码和合成样例。输出的 `directory` 指向新的本地候选目录，每次生成独立的临时 Ed25519 密钥对，私钥只在进程内使用。目录下有以下内容。

- `release/release.json`、五个 ZIP 和对应的 `.sig`。清单记录每个包的字节数与 SHA-256，签发后 30 天内有效。
- `verify.mjs` 和 `trust/verify.pem` 是本次本机复验所需的启动文件。应从可信源码或独立可信渠道核对[验签器](../../../tools/beta-kit/verify.mjs)和公钥指纹。仅凭同一目录内的公钥不能证明发布人身份。重新构建会更换公钥，切勿把不同构建的文件混用。

在本机候选目录运行下列命令。需要 Python 3 和 Node.js。目标目录须为尚未创建的新路径，父目录不能通过符号链接访问。只需验证所用角色。验签失败、过期或接收端版本不符时停止，保留上一版。无需平台仓库，也不应预先解压或执行 ZIP 里的脚本。

```bash
node verify.mjs release trust/verify.pem skill beta-multi-v1 mily-monitoring-onboard
node verify.mjs release trust/verify.pem sdk beta-multi-v1 sdk
node verify.mjs release trust/verify.pem standard beta-multi-v1 standard
```

## 二、从干净项目生成代码

下列两种方式任选一种。生成目录必须不存在，示例中把新目录放在工具目录旁，实际使用时传入获准的项目子目录。已有项目保留原目录，用新目录产物比较差异。仅主机用 `host`，仅业务用 `business`，组合用 `both`。

```bash
node mily-monitoring-onboard/scripts/starter.mjs init both demo-queue test monitoring
```

使用 SDK 时可用等效命令 `node sdk/cli.mjs init both demo-queue test monitoring`。进入生成目录后执行以下命令。

```bash
cd monitoring
node --test
node verify.mjs
```

生成的 `vendor` 是离线代码副本。此时可以在只保留 `monitoring` 的工作区完成验证。默认业务清单每天预计 1,536 点，主机另计 1,440 条。模拟任务最近成功未知，投递率的分母为零。应看到 `partial:1`、`noSamples:1`、`reported:false`、`authorization:"not_checked"` 及 `health:"unknown"`。离线模拟以样本时钟为准，不表示当前平台状态。

将[可复制任务](../../plans/BETA_AGENT_ONBOARDING.md#可复制给编码智能体的任务)和[交接清单](../../../tools/beta-kit/mily-monitoring-onboard/references/review.md)交给产品开发者。`adapter.mjs` 仅映射已聚合业务信号。只有能证明终态的信号才能计入成功。用户请求禁止同步等待采集或网络。清单变动须同步更新样本、测试、摘要来源和授权预算。

### 核对升级

保留历版清单及同级合成样本。生成目录内运行 `node verify.mjs ../previous/manifest.json`，或从工具目录运行以下命令比较多版变化。

```bash
node sdk/cli.mjs diff v1/manifest.json v2/manifest.json retired/manifest.json restored/manifest.json
```

按时间升序传入，检查每一对的增删、恢复、定义版本与成本变化。只有传入退役之前的版本才可识别恢复。缺少已授权的基线时交接报告须注明，文件摘要比对无法证明授权。单位、统计对象、窗口、分母等口径改变必须升级定义主版本。

## 三、维护人独立试报

在已准备好的 [P0 本机环境](../../p0/README.md#本机复现)运行 `pnpm --silent beta:kit:check --browser`，自动创建并清理隔离实例和测试凭据，按已签名包执行双路接入、断网重试、撤权和换钥检查。去掉 `--browser` 可仅验服务。该联调在平台工作区执行，产品项目无需安装浏览器或服务端。

手动调试时由维护人分别验签 `operator` 和 `runtime` 两个角色，目标目录同名。依照[平台登记说明](README.md)创建独立测试安装。主机使用新项目的 `host.example.json`。业务审批必须填写生成后的清单摘要。重新格式化也会改变摘要，禁止直接照抄演示审批文件。分别准备私有配置和独立的状态路径，详见[配置与停用流程](../../../tools/beta-kit/OPERATIONS.md)。

```bash
node operator/manage.mjs preview CONFIG
node operator/manage.mjs install CONFIG STATE
node operator/manage.mjs enable STATE
node runtime/send.mjs once STATE
node operator/manage.mjs status STATE
node operator/manage.mjs disable STATE
```

邀请延长时按[续期与换钥](RENEWAL.md)使用 `renew`，可保留待确认的原包。旧版发送器状态不能直接复用。

按产品、环境和安装核对页面与最后回执。主机 v1 回执不带产品名，需要登记记录和页面共同确认。业务核对计划修订号、两项质量和服务端点数。`pending:true` 时原批次必须保留，禁止改绑或直接清空。单槽满时停止读新摘要，源端必须自行保留中间结果。升级、回退与卸载只允许在停用且已清空待确认批次后执行。换钥后不能回退旧身份。卸载只注销本地运行状态，平台撤权及私有数据清理须分别核实。
