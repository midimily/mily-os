# E033 · 清单变更、平台回执和 v2 联调

本手册面向微搭AI上报程序与米立AI平台的维护者。测试服务只绑定 Mac 的 127.0.0.1 随机端口，使用临时凭据和独立数据库。下面所有路径都属于测试服务。禁止对 VPS 发送这些请求。真实上线还需要 TLS 入口、正式身份、签名计划、试读、授权审计、限流与现场回退验证。

## 1. 两边如何知道发生了变化

**一个项目和环境对应一个当前生效计划。** 项目仓库保留清单原文，平台保留审批结果。项目不需要给平台提供其源码目录或数据库访问，也无需平台回连业务服务器。采用项目主动提交、按摘要查询结果、采集器拉取生效版本的方式。目前由命令演练，自动轮询和持久队列由项目实现。

| 时点 | 微搭AI | 米立AI |
| --- | --- | --- |
| 开发 | 复制上一生效版本到新目录，修改清单、脱敏样本与实现，执行 check、diff | 维护可用资源、别名、模板、最小间隔、必检定义与额度 |
| 提交 | 发布身份执行 change，首次用 `-`，后续使用实际生效的旧文件。POST 完整候选 | 从凭据确定项目和环境，核对旧摘要，重算差异、权限与成本。返回 pending 或拒绝原因 |
| 复核 | 另附口径、受影响的仪表和告警、切换时间、退役原因及恢复办法。准备好新旧两个版本 | 审核身份读取清单与差异，独立批准或驳回。提前核实项目具备新版本，批准立即切换 |
| 对齐 | 用发布身份按摘要获取审批回执。采集身份从 active 入口再次确认。只对已持有且完全匹配的清单切换 | 生效后生成全新 plan_revision，旧计划成为 superseded，其他同基线候选以 base_conflict 驳回 |
| 运行 | 按生效计划组批。验证回执才删除队首。启动、变更和计划冲突时重查 active，稳定期可按低频加抖动核对 | 批次绑定安装和计划，拒绝旧计划。只读身份核对证据和失效时间。退出时保留变更记录 |

若双方还未拿到相同清单，采集器暂停不匹配的那条流，记录缺口，由项目发布对应版本。不能把旧队列重新标为新口径。审批中或驳回时原计划继续有效。网络超时先查询原摘要，不能假定失败后继续覆盖。建议等待审批期间从 30 秒起退避到 5 分钟，稳定期每 5 分钟加抖动。该建议不是已安装的定时器。

### 一次变更涉及的四个版本

- `manifest_version` 固定为 1，描述声明格式。`schema_version` 在通用批次是 2，内部摘要仍为 1。模板版本独立于指标定义。
- `revision` 是整个清单的三段版本。每次改动递增，摘要按原始 UTF-8 字节计算，空格和换行也会改变摘要。相同清单与基线重提返回原状态。已拒绝版本应换新版本再提。
- `definitions[].version` 是指标口径版本。资源引用、模板、单位、分子分母、窗口和维度改变必须升主版本。采集来源或频率变化仍要审批。相同 ID 退役后重加仍比对历史，不能借删除重置版本。
- `plan_revision` 是平台生效时签发的随机标识。项目不得自行构造。本地 match 只校对字段，不能证明来源、签名或当前有效性。实际采集前必须从受信的 active 接口确认。

| 样例文件名（examples 目录） | 处理 | 期望 |
| --- | --- | --- |
| vite-ai.base.json 1.0.0 | 首次登记必检审批任务 | 每天 1,440 点 |
| vite-ai.manifest.json 1.1.0 | 增加 15 分钟投递率 | 增加 96 点，合计 1,536 |
| vite-ai.changed.json 1.2.0 | 投递率从按群到按条，定义 1.0.0 → 2.0.0 | 旧比例不可复用。审批任务沿用原证据和原到期时间 |
| vite-ai.retired.json 1.3.0 | 从完整清单移除可选比例 | 批准才移出覆盖范围。没有上报只会缺失或过期 |
| vite-ai.restored.json 1.4.0 | 重新引入上次批准的 2.0.0 定义 | 重新审批，需新样本。恢复旧口径同样用前进版本，涉及语义改变再升主版本 |

删除必检项会被拒绝。清单至少保留一项，全部停用须平台单独撤权和运维确认。更改来源、预算或权限须先向平台申请。E033 实验固定这些策略，没有自助扩权或批量退订接口。示例的口径变更仅用于演示。

## 2. 请求与回执

所有请求使用独立角色的唯一 Bearer 凭据。POST 数据须有准确 Content-Length、Content-Type 为 application/json，UTF-8、无重复键、无压缩分块。浏览器跨源、Cookie 和未知路由会被拒绝。不能跟随重定向或输出令牌。除本机临时回环外，未来正式入口必须验证 HTTPS 来源。

| 角色 | 请求 | 成功结果 |
| --- | --- | --- |
| publisher | POST /v2/changes | `change` 生成的原样 JSON。返回变更回执 |
| publisher、reviewer、collector | GET /v2/changes/{manifest_sha256} 或 GET /v2/plans/active | 指定候选或当前生效回执。指定摘要不存在返回 404，尚无生效计划返回 409 |
| reviewer | GET /v2/changes/{manifest_sha256}/review | 回执、清单、成本报告与服务端计算的差异 |
| reviewer | POST /v2/changes/{manifest_sha256}/approve 或 /reject | 空请求体。返回 active 或 rejected |
| collector | POST /collector/v2/batches | 持久化后返回计划、流、序号和 stored 或 duplicate |
| reader | GET /v2/reception | 当前计划的最后一次新批次、按序列的首报与过期状态、跨计划的 UTC 日用量和授权状态 |
| reader、analyst | 分别 GET /v2/metrics、GET /v2/insights | 限定范围的最新证据、规则解释。没有自动模型调用 |

**变更体** 至多 1 MiB，精确字段为 format=1、environment、base_sha256（首次 null）、manifest_sha256、manifest_json（原文字符串）、samples（按定义顺序的合成摘要）。清单最多 128 KiB，离线单个样本和回执文件最多 4096 字节。服务端不会按文件名读取项目本地路径，也不接收可执行表达式。审批说明单独交给审核人，不能向协议添加字段。

**变更回执** 见 `wire/test.active.json`。state 可为 pending、rejected、active、superseded。只有 active 可发送，superseded 保留原计划标识只用于识别历史。驳回带 reason，包括 review_rejected、base_conflict、grant_revoked。match 成功后还要检查 state。未知字段或回执不匹配立即隔离。

**批次** 见 `wire/batch.json`，1 至 32 个事件且整个 JSON 最多 8192 字节。批次仅含 schema_version、plan_revision、stream_id、sequence、events。每一事件只含 definition_id、definition_version、resource_key、sample。模板、来源、维度枚举来自批准的定义。禁止同批重复序列。安装、项目、环境、健康、授权和 AI 参数都不能由事件指定。

- 每个计划每条流由唯一写入者生成 32 位小写十六进制随机 stream_id，从正安全整数 1 开始持久递增。每流单批在途，失败重试使用原内容和序号。计划最多 4 条流，每流保留最近 64 份回执。冲突或超出回执窗口的旧序号不自动跳过。
- 批次全成或全退。HTTP 200 后逐项匹配 `wire/batch.receipt.json` 的四个字段。不同计划的回执不能混用。已存不等于新鲜，较旧观测不会覆盖更新证据。相同窗口可用更晚的真实观测修订，不能延长该窗口寿命。重叠窗口被拒绝。
- 平台按安装跨计划计算 UTC 日点数，首次接受按事件数扣减，重复确认不再扣减。实验范围为 8 条序列、每日 2,000 点、48 个候选版本。只存每条序列的最新证据与有限回执，不提供完整趋势历史。
- 时间为 UTC 毫秒，比例有效期看窗口结束，任务看观测和字段各自的时间。实验有效期取 180 秒与三倍采集周期的较大值，最长三天，过期和超过 5 秒的未来样本不作健康证据。fresh 表示数据新鲜，partial 表示字段或结果不完整。missing、expired、clock_skew、no_samples 均不能解释为正常。

| 错误 | 项目动作 |
| --- | --- |
| 400、413 | 修正格式、主版本、窗口或批次大小，停止原样反复发送 |
| 401、403 | 暂停该身份，复核授权、来源、资源与必检项。不能借用另一环境的凭据 |
| 404、409 | 确认接口与生效计划。基线冲突重新获取原清单并生成新版本。序号内容冲突、过旧序号、重叠窗口单独隔离 |
| 429 | 核对配额和流数，降低发送量。容量或准入不足需平台复核，不能靠换计划或换流绕过 |
| 5xx 或断网 | 有界队列、退避和抖动，保留原始观测时间，记录丢弃。业务请求不等待监控 |

## 3. 可选的本机多角色联调

离线自测无需平台。需要真实回环回执时，平台维护人在同一台 Mac 的 mily-os 项目执行 `pnpm --silent platform:lab`，保持窗口打开。服务每次创建独立测试库和五份 0600 权限的临时 curl 配置。下列命令供平台维护人在隔离环境扮演多个角色。项目方无需、也不应取得审核或分析凭据。

在另一个 Bash 窗口进入解压根目录，按提示粘贴启动信息中的 origin 和 directory。仅使用本轮服务输出。先完整读过候选，再执行批准段。

```bash
set -eu
read -r -p '实验 origin > ' origin
read -r -p '实验 directory > ' lab
[[ "$origin" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || exit 1
cli=tools/monitoring-kit/cli.mjs
manifest=docs/integration/examples/vite-ai.manifest.json
work=$(mktemp -d)
lab_request() {
  local role="$1" route="$2"
  shift 2
  curl -q --noproxy '*' -fsS --max-time 10 --config "$lab/$role.curl" "$@" "$origin$route"
}
node "$cli" change test - "$manifest" > "$work/change.json"
sha=$(node -p "require(process.argv[1]).manifest_sha256" "$work/change.json")
lab_request publisher /v2/changes -H 'Content-Type: application/json' --data-binary "@$work/change.json" > "$work/pending.json"
node "$cli" match "$work/change.json" "$work/pending.json"
lab_request reviewer "/v2/changes/$sha/review"
```

核对 test、vite-ai、两项指标、每日 1,536 点和两项来源。仅在符合预期时继续。想演练拒绝可将 approve 改成 reject 并停在该步。重新启动实验可获得空白环境。

```bash
lab_request reviewer "/v2/changes/$sha/approve" -X POST
lab_request publisher "/v2/changes/$sha" > "$work/decision.json"
node "$cli" match "$work/change.json" "$work/decision.json"
lab_request collector /v2/plans/active > "$work/active.json"
node "$cli" match "$work/change.json" "$work/active.json"
plan=$(node -e 'const a=require(process.argv[1]),b=require(process.argv[2]);if(a.state!=="active"||a.plan_revision!==b.plan_revision||a.environment!=="test")process.exit(1);console.log(a.plan_revision)' "$work/active.json" "$work/decision.json")
node -e 'const b=require("./docs/integration/wire/batch.json");b.plan_revision=process.argv[1];console.log(JSON.stringify(b))' "$plan" > "$work/batch.json"
node "$cli" batch "$manifest" "$plan" "$work/batch.json"
for attempt in 1 2; do
  lab_request collector /collector/v2/batches -H 'Content-Type: application/json' --data-binary "@$work/batch.json" > "$work/ack.json"
  cat "$work/ack.json"
  node "$cli" batch "$manifest" "$plan" "$work/batch.json" "$work/ack.json"
done
lab_request reader /v2/reception
lab_request reader /v2/metrics
lab_request analyst /v2/insights
```

预期第一次 stored、第二次 duplicate，读回两条序列。reception 中 used 应为 2，remaining 为 1,998。重复确认不刷新 lastStoredAt。新批次可能携带旧观测，因此要同时看各序列的 state。awaiting_first 为首报宽限期，超过有效期还未收到首报为 overdue，已收到但证据陈旧为 expired。固定样本按原始时间判断，过期时会给出 expired 和排查建议，不应改写时间来制造新鲜数据。不要复制这个演示流标识到真实写入者。

下一轮用 `node "$cli" change test "$manifest" docs/integration/examples/vite-ai.changed.json` 生成新提案，换用对应样本和新的批准计划。实际程序必须从获批版本生成每个事件，不能只替换旧批次里的计划号。结束后在服务窗口按 Ctrl+C，普通退出会清除临时凭据，测试库保留在平台本地目录。不要将目录或配置文件随开发包分发。
