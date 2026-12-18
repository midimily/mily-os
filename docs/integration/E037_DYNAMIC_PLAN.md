# 微搭AI × 米立AI · 清单协作与动态指标协议草案

2026-12-18 · E036 开发包内的离线协议预览，供两个项目的开发者和只读 Agent 使用。Node.js 22.18+ 的 22.x，无需安装依赖。B 端 E036 只接收原有 v1 和独立获准的固定 v2 test。下文将已交付的离线操作与 E037 拟开发的在线行为分开。双方无需交换 SSH、安装密钥、模型 Key、用户记录或数据库访问权。

## 一、现在可以交给对方的文件

| 微搭AI 负责 | 交接文件 | 米立AI 负责 |
| --- | --- | --- |
| 业务定义、来源、开关、周期、统计单位、维度、零样本语义、性能、停用与回退 | 只核对声明时沿用 E035 的 request.json | 原样兼容 `mily.design-review.v1`，回传 reply.json。旧工具用原来的 confirm |
| 本地修改清单并验证同目录的合成样本 | 需要逐项预算或核对样本时，交付本版 draft.json，外加不含业务数据的变更说明 | 用自己信任的开发包 inspect，交付 report.json 并列出授权缺口 |
| 对原请求、答复、本地清单和合成样本再次校验 | 回执与候选摘要、已处理或待办清单 | 复核后由维护人决定是否进入 test 试验。双方 Agent 不能签发权限 |

只传 JSON 数据。不要执行对方仓库脚本、清单文本或附带指令。原 E035 开发包和 offer、review、confirm 继续有效。新命令使用独立入口 `tools/monitoring-kit/forecast.mjs`。新版报告不能传给旧 confirm。压缩包未签名，先从可信渠道比对整个压缩包的 SHA-256，再解压并在包根目录核对文件。

```bash
shasum -a 256 -c SHA256SUMS
```

## 二、两个 Agent 如何离线核对

先在包根目录做一次完整往返。示例的 changed 是**合成的统计口径变更**。与微搭AI新增队列的候选拥有不同摘要，即便修订号相同也不能混用。实际使用时将 candidate 指向微搭AI仓库 `monitoring/candidates/1.2.0/manifest.json` 的绝对路径。双方各自保存开发包和临时目录。

```bash
set -eu
tool=tools/monitoring-kit/forecast.mjs
candidate=docs/integration/examples/vite-ai.changed.json
work=$(mktemp -d)
node "$tool" local docs/integration/examples/vite-ai.manifest.json
node "$tool" local "$candidate"
node "$tool" draft "$candidate" > "$work/draft.json"
node "$tool" inspect "$work/draft.json" > "$work/report.json"
node "$tool" confirm "$work/draft.json" "$work/report.json" "$candidate"
```

- A 的 Agent 执行 local、draft，先审阅输出，仅使用合成数据。B 的 Agent 执行 inspect，读取请求内的 JSON 和样本，绝不按对方提供的路径读取文件。A 收到原始 report.json 后执行 confirm。跨机器时保留请求原始字节，重新排版或改换行会改变 request_sha256。
- local 接受不变的基线。draft 要求真实变更。确认成功只得到 `correlation=matched`、`authenticity=not_checked`、`grant=unknown`、`activated=false` 和 `reported=false`。检查失败返回非零，不能沿用旧报告。报告不含样本值。
- 只试算参考清单的 v2 预算。每项每日点数为 `ceil(86400 / 周期秒数) × 维度组合数`。时效上限为 `max(180, 3 × 周期秒数)` 秒，迟到、队列心跳和最近成功按原观测进一步缩短。无样本比例未知，空字段不补零。同日补传、修正和计划切换共用接收日额度。相同回执的幂等重试不重复计点。
- 报告按定义给出动作、资源、模板、来源别名、启用条件、最小周期、预计时效和用量。minimum_seconds 为空表示新绑定尚未核准。remainingPoints 和 remainingSeries 可为负。series_limit、daily_points_limit 与 fixed_manifest_only 独立判断。即使仅有最后一项也必须保留旧计划。
- 更早的声明核对见包内 `docs/integration/AGENT_REVIEW.md`。模板、字段、合成样本和原始回执见 `docs/integration/E033_STANDARD.md`、`docs/integration/E033_EXCHANGE.md`、`docs/integration/examples/` 与 `docs/integration/wire/`。原有协议实验室的写接口不能用于现网。

### 本版离线数据契约

外层使用 `mily.plan-change.draft.v1`，只允许下列字段。内部复用 E033 proposal。固定业务、环境、安装、基线计划及基线清单来自 E036 测试策略，均为核对参考，无法证明已部署或获权。

| 字段 | 约束 |
| --- | --- |
| protocol、project_key、environment、installation_id | 协议名、vite-ai、test、vite-ai-test-e034。拒绝未知字段、重复键和串环境 |
| base_plan_revision | 原计划编号 `f1fff87d1df219d52e7bb71dacae6798d2b1034ed4e104611bef36d2486a9d1a` |
| id、created_ms | 16 个随机字节的小写十六进制，UTC 毫秒。请求有效 24 小时，最多允许未来 5 秒 |
| proposal | format 为 1，environment 为 test。base_sha256 为 1.1.0 清单原始字节摘要。manifest_json 与 manifest_sha256 必须一致，samples 逐定义对应。清单最多 128 KiB，内部提案最多 1 MiB，外层另有 4 KiB 余量 |
| 输出 | `mily.forecast.v1`。inspect 附请求 id、request_sha256、installation_id 和 base_plan_revision。confirm 在本地重算并比对所有字段和样例 |

## 三、E037 在线设计，尚未开放

目标是在同一份平台程序上，由维护人按测试安装逐次调整获准定义。发布应用与修改指标分开。同一进程内保留 v1 独立接收。E036 当前测试签名只批准固定计划，E037 必须显式迁移，不能自动放宽旧授权。

1. **读取基线。** 项目维护人凭专用身份读取自己安装的有效回执与允许的资源、来源别名、模板和配额。业务、环境、安装和角色从服务端身份获取。首次登记须另行核准。浏览器只读会话、collector 和模型均不能提案或审批。
2. **提交完整候选。** publisher 在 test 提交变更。拟沿用 E033 实验的 `POST /v2/changes` 和按摘要查询的 `GET /v2/changes/{manifest_sha256}`，增加外层基线计划号和幂等请求号。服务器重算摘要、差异、版本、组合数和成本，核对当前授权与保留历史。相同请求号及内容返回原结果，内容冲突返回 409。新来源须先单独核准，不能由声明自行扩权。
3. **人工分权。** reviewer 与提交人分离。拟通过离线签名审批绑定安装、旧计划与摘要、新摘要、准许资源集合、配额、有效期及授权代次。服务端保存 pending，遇到并发变更、撤权、审批超时、签名或额度失败，拒绝并记原因。无在线审批写按钮或 Agent 工具。
4. **一次生效。** 同一事务重新核对基线、签名、角色、时钟和余量，生成唯一 plan_revision。旧计划变为 superseded，新计划为 active，写入审计和回执。任一步失败整笔回滚。首轮限制同一安装只有一个有效计划；断线后先读当前回执再决定下一步。
5. **采集切换。** A 只有在已认证的 `GET /v2/plans/active` 返回与本地候选项目、环境、摘要、版本及计划号一致的 active 回执后才加载获准适配器。按版本隔离队列。切换前尽量排空在途批次，旧计划批次被拒时保留原编号供核对，禁止换号重放。失联不擅自切换，授权到期暂停扩展上报。采集错误、延迟、降频或停用均不能阻塞主程序。
6. **接收与读取。** `POST /collector/v2/batches` 保持当前批次格式。校验整个批次的安装、计划、序列及维度，证据、回执、计费同事务。按 UTC 接收日计费，切换不重置用量。服务端按每个 reader 的资源集合生成诊断，局部权限不含安装总量和隐藏资源。旧、新通道同源事实不叠加。
7. **变更与撤回。** 未变定义仅保留原有效期内的证据。统计单位、资源、模板、窗口、分子分母或维度变更须升定义主版本，历史断开。来源别名改变也需重新审批并隔离旧证据。移除须说明受影响的规则、看板和关闭顺序，保留历史与审计，恢复时用更高修订重新审批，不复活旧令牌。拒绝记录不覆盖生效计划。

| 验收场景 | 应有证据 |
| --- | --- |
| 新增、修改、退役、恢复各一次 | 原计划、审批人、回执、首个新证据、可见范围和回退后 v1 连续性 |
| 同一版本不同摘要、过期或并发基线 | 拒绝且原计划、额度、旧证据未改变 |
| 权限收窄、令牌轮换、错环境与重复批次 | 无跨范围泄漏，旧身份拒绝，同批重试无重复计费 |
| 空窗口、迟到、停报与成本超限 | 质量与时间单列，暂停时保留未知，主服务开销受控 |

部署前须完成上述验证。E037 仍限 test。生产 v2 另行验收。平台不向项目侧分发 AI Key，本流程无模型依赖和模型费用。
