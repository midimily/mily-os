# 微搭AI v1.7 · E039 单项生产指标离线开发包

2026-12-18。提供给微搭AI维护人和开发 Agent。使用 Node.js 22.18 以上的 22.x，无第三方依赖。包内只有离线工具、说明、清单和合成样例。未签名，先从可信交接记录核对压缩包 SHA-256。E038 现场尚未开放生产 v2。本包不授予任何权限，不部署服务，不提供令牌，不访问网络。

## v1.7 的实际边界

12 月 18 日核对的微搭AI v1.7 代码有两种模式。test 只接受测试清单 1.2.0，shadow 只在本机留观测结果，不持有上报凭据。请保持这两种模式的约束，勿把生产 active 交给 test，勿将 shadow 输出转发到测试环境。下文的单项生产批次供后续独立发送端开发和离线验证，当前两种模式均不会发送它。

公众号来源若支持 proof，首轮试点只使用不读取最终发布证明的样本。测试清单对其他指标的要求不受影响。将来启用发布成功时间前，双方先核实最终证据，再另行审核生产约定。

## 现在可以做的事

保持原 v1 采集程序和 E037 测试包原样。v1.6 的 E037 工具固定检查原包摘要。将本包解压到另一个目录，在包根目录执行

```bash
shasum -a 256 -c SHA256SUMS &&
node tools/monitoring-kit/pilot-cli.mjs rehearse
```

预期 simulated 为 true、events 为 1、dailyPoints 为 288、plannedRemaining 为 32、reported 和 productionReady 均为 false。要对照微搭AI自己的测试清单，使用这台 Mac 的路径，其他机器换成实际路径。需要 1.2.0 原文件及同目录样例。

```bash
node tools/monitoring-kit/pilot-cli.mjs compare /Users/macstudio/Documents/MidiMily/vite-ai-site/monitoring/candidates/1.2.0/manifest.json
```

预期 testRevision 为 1.2.0、definition 为 matched。比较清单原始字节摘要、选中资源和定义，不能证明测试已授权或已上报。未取得现场回执前，继续开发独立取数、压力退让、按计划组批和持久化重试。

## 双方各自维护的内容

| 项目 | 约定 |
| --- | --- |
| 生产 v1 | VPS A 的既有主机和应用流保持身份、序号与队首，仍按 12 项基线统计 |
| 测试 v2 | E037 原流程，vite-ai/test，安装 vite-ai-test-e034，首次 1.1.0，另审 1.2.0 四项。仍用原开发包 |
| E039 试点 v2 | vite-ai/production，安装 vite-ai-production-e039，独立清单 1.0.0，初次无父摘要。独立计划、凭据、队列和额度 |
| 生产清单 | docs/integration/e039/manifest.json，SHA-256 `38559f7201f59fcd869ada8ca2f63d9fea5458dd483d36f7b3c178cffebcd66e` |
| 首项 | wechat-execution 资源，wechat_execution 1.0.0，task.v1，无维度。与测试 1.2.0 同一定义，其他三项不在本次范围 |
| 建议调度 | 每 300 秒最多尝试一轮。按 UTC 日最多 320 点，计划 288 点，余 32 点供有效补传。只在接收端确认新批次后计数，跨日按接收日记账 |
| 证据 | 900 秒有效期。心跳按自身时间判断。没有真实结果时保留未知。过期、缺失、部分有效均不得推导为健康 |

微搭AI维护数据来源、开关、数据库权限、压力保护、调度与队列。米立AI维护接收鉴权、配额、证据、历史与撤权。双方协商后再提升清单版本。当前上限为试点参数，生产容量尚未实测。

## v1.7 实现与自测

1. 复用微搭AI的 executionSummary，只在渠道启用、有专用列级只读授权且压力允许时读取已到期、可执行、非模拟的公众号任务。低优先级串行执行，建议单次查询超时 1 秒。超过取数上限时不推断精确总数。不要向业务请求路径加查询。
2. 按 docs/integration/e039/wechat-execution.sample.json 生成聚合。时间单位为 UTC 毫秒，等待时长用秒。无可靠积压或等待时传 null。有效空队列可报两个 0。没有发布完成证据，首版 last_success_at 只允许 null。没有有效来源时跳采，不补零，不改旧时间，不发正文、账户、租户和日志。
3. 以 docs/integration/e039/batch.example.json 核对组批。单批一项，JSON 最多 8192 字节。离线示例计划号为 64 个 0，仅供本机验证，禁止投递。将自己生成的合成批次保存在工作目录，用以下命令检查

```bash
node tools/monitoring-kit/pilot-cli.mjs rehearse ./my-batch.json
```

4. 独立持久化 32 位小写十六进制流标识与正整数递增序号。未确认批次保留原文。测试断网、重启、响应丢失和换钥。只有同一计划的原批可以重试。计划变更隔离旧队首，不能改计划号继续发。不要让 v2 的退避或积压挡住 v1。
5. 向米立AI交付脱敏的校验结果、超时与压力退让验证、合成批次和性能统计。没有实时授权时，到此结束。不得将本包导入生产配置。

## 正式开放后的核对方式

待平台 P0、P1 退出，测试环境完成同项联调，双方核实真实数据源与负载，生产版另行发布并由维护人授权。使用独立的 HTTPS 安装身份查询 GET /v2/plans/active，严格核对业务、环境、清单、版本、父摘要、状态和计划号。禁止借用 test 或 v1 身份。通过后才可向 POST /collector/v2/batches 发送。勿把密钥或请求头交给 Agent。

平台回执取原始 active 对象。以下脚本只核对脱敏文件间的关系，不鉴定来源，不请求平台。ack.json 为可选的单批回执。

```bash
node tools/monitoring-kit/pilot-cli.mjs check active.json batch.json ack.json
```

接收端确认 stored 或 duplicate，并核对 plan_revision、stream_id 和 sequence 后才能出队。401、403 或计划冲突先暂停试点，429 按预算退避。出现撤权、连续超时或明显业务性能下降时，停新增采集并保留旧流。双方复核接入诊断、资源指标和趋势，队列状态与最终发布成功分别核验。
