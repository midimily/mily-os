# E032 · mily-os 监控接入开发包

2026-12-17 · 候选标准 E032 · 面向上报实现维护人 · 本机离线使用

**边界**　mily-os 维护协议、校验器、服务端接收与授权、监控能力和 AI。微搭AI在自己的仓库实现并维护采集、聚合、队列、上报、发布与停用，按本标准独立升级。此包没有发送器、安装器、模型 SDK、密钥、生产样本或执行远程操作的功能。示例只允许离线使用。本包不对现网 E031 做任何更改。

## 1. 在解压后的目录验证

只依赖 Node.js 22.18+，无需安装依赖。包内 SHA256SUMS 用于检查文件完整性，来源须通过交付渠道另行确认。开发预览包未签名，不能当作生产发布包。以下命令在包根目录执行。

```bash
node --version
shasum -a 256 -c SHA256SUMS
node tools/monitoring-kit/cli.mjs check docs/integration/examples/vite-ai.manifest.json
node tools/monitoring-kit/cli.mjs diff docs/integration/examples/vite-ai.base.json docs/integration/examples/vite-ai.manifest.json
node tools/monitoring-kit/cli.mjs wire host docs/integration/wire/host.json docs/integration/wire/host.receipt.json
node tools/monitoring-kit/cli.mjs wire application docs/integration/wire/application.json docs/integration/wire/application.receipt.json
```

Linux 上也可以用 `sha256sum -c SHA256SUMS`。命令的标准输出为 JSON，成功时有 `valid:true`、`offline:true`、`reported:false`、`activated:false`。退出码 0 表示本地校验通过，1 表示内容或读取错误，2 表示用法错误。失败输出在标准错误，`sampleIndex` 从 0 开始。不要将来自生产的明文凭据或真实业务内容放入样本或终端。

| 模式 | 约束和期望结果 |
| --- | --- |
| `check <manifest>` | 读取清单及同目录样本。示例有两项定义，投递率为 0.85，另有一项最近成功时间未知。清单 SHA-256 按原文件字节计算 |
| `diff <old> <new>` | 两个版本连同各自的样本一起验证。示例新增 notice_send，每天理论增加 96 个正常窗口。只给出差异和需复核项，不代表已获授权 |
| `wire <host 或 application> <body> [receipt]` | 校验一条 v1 请求体和可选的成功回执。检查实际接收器的结构与规范化体积，回执须对应相同流和序号。未检验网络、身份、实际入库、健康或平台绑定 |

## 2. 项目在自己的仓库实现

1. 将 `docs/integration/examples/vite-ai.base.json` 复制为项目的 `monitoring/manifest.json`，并将 `approval-notice.sample.json` 放入同一目录。确认真实任务、责任人、采样成本、启用条件与关闭开关，按实际语义改写。只使用脱敏合成样本。
2. 在业务仓库独立实现证据来源。先在独立进程或异步任务中聚合已提交状态。业务请求线程不等待监控或第三方服务，不为监控重发消息或发文。用 `check` 验证项目清单和样本。
3. 独立实现或复用通用上报组件，在隔离测试中导出请求体与回执，用 `wire` 校验。严禁把清单、单独的任务摘要、比例样本或整批 JSON 当作 v1 请求体。禁止替换仍运行的 E031 或与其竞争同一权威数据流。
4. 后续增加指标时，在项目里改清单、样本和实现，将上版与本版分别放在独立目录，运行 `diff`。项目保留脱敏报告、代码版本、清单摘要、成本与回退说明。CI 只校验，不自动向 B 发布，不持有任何平台 AI 凭据。
5. 在 P6 按同一平台版本、接入标准和上报版本核对真实回执、授权读回、缺报、低影响、升级回退与所有权交接。正式测试身份与生产身份分别签发，采集者不能为自己授权。

## 3. 清单和摘要的约定

`tools/monitoring-kit/schema/` 包含 JSON Schema 2020-12。结构规则由 schema 描述，完整的跨文件、时间和计数约束由同版校验器执行。清单限制 128 KiB，单个摘要、请求体和回执各限制 4096 字节。使用 UTF-8 普通 JSON 文件，拒绝重复键、符号链接和外部样本路径。只读取使用者指定目录的文件，不运行项目代码。模板仅含统计量，不代表可以传递原始报文。校验器不能替代人工脱敏审查。

- **清单 v1** 的 project_key 是声明。平台从安装身份推导业务和环境。资源 key 在项目内唯一，后续维持稳定。来源别名不能变成文件路径、URL 或命令。新来源、权限、频率、告警、保留或外发策略仍需平台核准。项目可以在已批准范围内维护自己的指标。当前未上线自动登记和生效。
- **任务模板 task.v1** 使用七字段摘要。UTC 毫秒记录观测时间、最近真实心跳和最近已提交的真实成功时间，二者允许未知。积压量与最久等待秒数无法读取时用两个 null，确认为空时用两个 0。失去来源时不得给旧结果换新时间。任务键必须对应资源。这个模板比 v1 接收器对未知和空队列组合的要求更严格。
- **比例模板 ratio.v1** 在左闭右开的固定窗口内，按同一计量单位去重。成功、failed、unknown 三个计数都必填且不能重叠。成功名由 numerator 给出，分母按指定次序列出三类。零分母输出 `no_samples` 和 null，不能视作成功。不得把“已受理”当成“已完成”。当前仅可离线检验，等待通用接收与读回能力。
- **版本与代价** 清单 revision 与定义 version 各用三段整数。相同清单版本对应唯一文件摘要，禁止覆盖与倒退。含义、模板、资源、单位、分母、窗口或维度变更须提高定义主版本。删除要确认退役。变更检测不读取平台的授权表。dailyPoints 以每种允许维度组合每天按周期产生一份摘要估算，不计子字段、补传或实际落盘字节。它不构成性能承诺。

## 4. 现有接收器的 v1 线协议

| 项目 | 协议要求 |
| --- | --- |
| 入口 | 只向运维指定的 HTTPS 源站 POST。主机走 `/collector/v1/host`，应用走 `/collector/v1/application`。验证服务器证书，不跟随重定向。生产域名不写入项目清单 |
| 请求头 | 唯一 Authorization 使用 Bearer 安装令牌。Content-Type 严格为 application/json，Content-Length 为实际 UTF-8 字节数，1 至 4096。禁止压缩、分块、浏览器 Cookie、Origin 与 Sec-Fetch-Site |
| 信封 | 仅允许 schema_version=1、stream_id、sequence、observed_at、values。每路独立生成 32 位小写十六进制流标识，序号从 1 开始递增，使用安全整数。队列、流和序号须持久化，重试保留原始内容和时间。不得传入账号、业务 ID、环境或 AI 参数 |
| 主机 | cpu、memory、disk、inode 为 0 到 1 的比例，uptime 为秒。无法测量用 null。口径分别为 CPU 忙碌、基于可用内存的使用率、根分区容量与 inode 使用率、主机运行时长 |
| 应用 | 固定 healthProfile、service、live、ready、task、taskError。服务单元、探测配置、任务键须与 B 登记计划一致。service 还包含 unit 和 restarts。状态仅 pass、fail、unknown。未配置用 unknown 与 not_configured。任务有摘要时 taskError 为 ok，缺失时 task 为 null 且给出非 ok 的枚举原因，见包内 p0/collector/application-protocol.mjs |
| 成功回执 | 仅接受 HTTPS 200 和与当前队首完全匹配的 stream_id、sequence、status。stored 表示本次持久接收，duplicate 表示同内容已存在。成功后才可删除队首，重复确认不能延长证据寿命。每条流只允许一个写入者 |
| 错误 | 400 停止并修正格式，401/403 停止并复核授权与计划，409 隔离序号冲突。429、5xx 或断网时使用有上限的退避和抖动，保留原样本，记录丢弃与缺口。禁止无限增长、无界并发或向业务进程施加背压 |

**交接测试**至少覆盖成功、失败、无业务、旧样本、断网重试、同序号冲突、权限撤销、跨环境拒绝和恢复。不同流的回执不能互认。确认上报组件异常时主服务仍可运行。线协议通过仅说明格式兼容，正式接入仍需服务端授权、实际落盘、页面读回和双方确认。
