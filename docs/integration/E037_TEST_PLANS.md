# 微搭AI与米立AI · E037 测试指标清单协作

2026-12-18 · 本包面向微搭AI开发者和双方只读 Agent。用 Node.js 22.18 及以上的 22.x 在本地运行，无需安装依赖。压缩包未签名，从可信渠道核对外层 SHA-256，解压后进入包目录，用 `shasum -a 256 -c SHA256SUMS` 核对文件。保留清单和同目录合成样例的原始字节。

**两项操作分开进行。** 升级平台保留既有授权及上报。清单变更需另行确认，适用范围仅为 `vite-ai / test / vite-ai-test-e034`。生产继续使用 v1，一个安装只运行一套采集服务。当前没有 production v2 或开放的清单写入 API。平台的 owner 私钥、SSH、采集令牌、登录态、AI Key 和业务原始数据均不进交接包。

## 一次变更的分工

1. B 维护人核对已授权的 `GET /v2/plans/active` 回执。仅传回业务、环境、修订、清单摘要、父摘要和计划标识等回执字段。无生效回执时只做演练。首次授权另由维护人决定，起点是固定 1.1.0。
2. 微搭AI Agent 对照旧清单、目标清单和合成样例，在本地运行 prepare、check。只交付 draft.json 和拟采用的性能上限说明。每次 prepare 生成新的随机申请 ID。双方核对同一个文件，避免手动格式化或在审核后重新生成。
3. 米立AI Agent 独立 check，核对业务含义、资源、周期和缺失语义。维护人通过 Mac 的 review-test 读取 B 上实际计划，核对申请摘要、差异、授权范围与余量。拒绝时不签名、不切换，反馈原因。更改方案后重新申请。B 没有待审批队列。
4. 确认发送程序能识别目标清单和新凭据后，维护人独立签署并切换。审批有短暂停写，原测试采集和读取凭据都会失效。维护人用新凭据获取 active 回执，通过既有私密渠道单独交付测试采集凭据。Agent 不接收令牌、不运行发布命令。
5. 微搭AI 对照原申请和目标清单做 confirm。发送器还须通过受信 HTTPS 实时复核安装对应的 active 计划，用其 plan_revision 构造批次。先让维护人确认一次测试入库，再检查接入诊断。禁止给旧批次换计划号或给旧样本改时间。遇到 401、计划不符或目标来源未启用，停下对应测试流核对，保留原有生产上报。

## 本地示例

在包根目录用合成数据演练从 1.1.0 到 1.1.1。示例中的计划号仅对应首次授权基线，不能据此认定现网已授权。

```bash
tool=tools/monitoring-kit/plan-cli.mjs
base=f1fff87d1df219d52e7bb71dacae6798d2b1034ed4e104611bef36d2486a9d1a
old=docs/integration/examples/vite-ai.manifest.json
candidate=docs/integration/examples/vite-ai.queue-demo.json
node "$tool" prepare "$base" "$old" "$candidate" > demo.json &&
node "$tool" check demo.json
```

预期 3 条序列、1,824 点/日、余 176，grant 为 unknown、activated 为 false。演练文件不得用于真实审批。真实申请时将 base 换成最新 active 回执的 plan_revision，old 换成与回执中 manifest_sha256 一致的原始文件。以微搭AI的候选为例，先设置 VITE_MONITOR 指向项目的 monitoring 目录。

```bash
tool=tools/monitoring-kit/plan-cli.mjs
: "${VITE_MONITOR:?请先指定微搭AI的 monitoring 绝对路径}"
: "${ACTIVE_PLAN:?请先核对实际生效计划}"
candidate="$VITE_MONITOR/candidates/1.2.0/manifest.json"
node "$tool" prepare "$ACTIVE_PLAN" "$VITE_MONITOR/manifest.json" "$candidate" > draft.json &&
node "$tool" check draft.json
```

若对方已提供 draft.json，直接运行 check。比较 request 与平台返回的 requestDigest、proposed_plan 与 planRevision、manifest_sha256 与 manifestSha256。只有通过授权的最新回执才能核实生效。

```bash
node "$tool" confirm draft.json active.json "$candidate"
```

active.json 为原始回执或平台 probe-test 输出的单个 JSON 对象。confirm 拒绝非 active、计划号不符、清单或样例变化。成功只能证明字段对应，authenticity 为 not_checked，reported 为 false。不要将带凭据的私有签发文件作为回执。

## 当前允许范围与变更方式

| 定义 | 资源 | 来源 | 模板 | 最短周期 | 每天点数 |
| --- | --- | --- | --- | --- | --- |
| approval_delivery | approval-notice | approval_summary | task.v1 | 60 秒 | 1,440 |
| notice_send | approval-notice | notification_windows | ratio.v1 | 900 秒 | 96 |
| wechat_execution | wechat-execution | wechat_execution_summary | task.v1 | 300 秒 | 288 |
| moment_execution | moment-execution | moment_execution_summary | task.v1 | 600 秒 | 144 |

- 1.2.0 的四条无维度序列按上表预计每天 1,968 点，余 32。上限为每安装 8 条序列、每 UTC 日 2,000 点。以实际维度和周期重新计算，现场余量另看 todayRemaining。换计划或凭据不重置当日累计。补传及跨日积压也需留出空间。同批幂等重试沿用原始内容。
- 申请只接受预先限定的定义、资源、来源和模板组合。对新增来源、模板或更快采样，应先协商平台策略。生效后才在授权的 test 诊断页出现，v1 的 12 项覆盖独立计算。未采集、过期、零样本和未适用不能当作正常。业务开关由微搭AI核对。
- 每次变更发布新清单修订，按字段语义升级定义版本。退役时移除相应定义及无引用资源。恢复时以当前清单为父提交更高修订，不复用原版本或原摘要。仅相同定义且资源语义未变的证据可延续，时间戳保留。恢复的指标需要新观测。安装历史最多 48 个清单记录。
- 原计划续期、停用后重新授权或动态清单换钥，用 `node "$tool" renew "$ACTIVE_PLAN" "$candidate" > renewal.json`，candidate 必须为当前生效清单。按同样审核流程处理，计划号不变。停用或过期时由维护人从 B 的 status 和归档的清单确定基线。先续期再变更。
- 申请最大 128 KiB，时限 24 小时，生成时间最多领先 B 5 秒。审核签名 15 分钟内使用，测试身份有效期 29 天。收到 base_conflict、stale_review、request_expired 时重新核对当前计划及身份。已决定的签名不能重复用于切换。签发后的回执应及时核对。
- 结构与样本说明见包内 `docs/integration/E033_STANDARD.md`、`E033_EXCHANGE.md`、`examples/` 与 `wire/`。旧 agent.mjs 和 forecast.mjs 保留原有离线接口，`E037_DYNAMIC_PLAN.md` 保留 E036 时期的预研设计。当前上线路径以本文与平台 E037 发布手册为准。
