# E044 · 微搭 AI 的 E042 复查与 1.2.0 测试交接

2026-12-19，UTC+8。Mac 工具更新，无需发布平台。B 实装 `e042-90577ec204895ece92b71553`，22:23 的 `vite-ai/test` 为 `absent`，尚无可交付的生效回执。首次授权和批准变更都会短暂停止 B、备份并重启。建议先留齐本次进程的连续运行和自然归档证据，再安排维护窗口。两次操作之间保留各自的现场记录。详见[现场核对](../acceptance/P0_E044_2026-12-19.md)。

本次限 `vite-ai / test / vite-ai-test-e034`。生产继续使用 v1，生产 v2 关闭。审批常驻、ready、proof、公众号单项 1.0.0 均不在本轮授权内。不要重启 A 上的 Product，不补发旧样本，不制造生产请求。测试登记可以独立于审批常驻的性能评估进行。

## 1. 维护人先在 Mac 取证

在同级目录保留 `mily-os`、`vite-ai-site`、各签名包的原始 ZIP 和解压目录。使用 Node 22、Python 3、OpenSSL 3。只读 Agent 可做本地核验，现场 SSH 和签发均由维护人执行。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
pnpm --silent platform:e042:continuous verify 1848
pnpm --silent platform:e042:review-test
pnpm --silent platform:e044:handoff --rehearse
```

预期为双方验签成功、历史 `1848 queue=ok`、8 项兼容检查通过、临时注册表切换及续期通过。演练不会保留申请或测试身份。1848 是 E038 试采序号，不随新报告变化。

只看 B 时执行 `pnpm --silent platform:e042:observe`。要同轮核对则用下列第一条，依次登录 B 64.176.43.239 和 A 119.29.100.138。后两条只读本机。各条分开运行，退出 2 时仍可查看已保存的证据。

```bash
pnpm --silent platform:e042:continuous check 1848
pnpm --silent platform:e042:continuous review 1848
pnpm --silent platform:e044:handoff
```

| 看哪里 | 可确认什么 |
| --- | --- |
| B 的 `serviceStartedAtMs`、`serviceMinutes`、`operating.day` | 按单调时钟推算本次起点。至少运行 1,440 分钟且 `day=observed`，最长采样间隔不超过 90 秒，样本质量、压力、重启、双路到达和新鲜度均要复核。保留图跨进程时单看图长无效 |
| `rotations.currentRun` | host 与 application 各自在本次启动后自然达到 3,600 条，各有 `archived=true` 且 `retired=720`。另核对文件存在、`withoutArchive=0` 和 `gaps`。仅条数下降或文件数增加不足以证明通过。归档可恢复性另验 |
| A 与 B 的应用序号和时间 | 用 A 的 `status.queues.application.sequence` 与 B 新回执交叉核对。按签名包、平台版本和试采序号保存索引，核验两份脱敏文件摘要。跨轮、独立 performance 和旧包回执均不可替换本轮证据 |
| `pool` 和 `issues` | 按历史试采或定时器启动分钟对齐采集前、开始时、近期三组窗口。若已开启且出现 `pool_pressure` 则提示维护人停止任务采集并复查。缺失或未分类留待核实。即便未见异常，逐次等待时长仍未知，`performanceProven=false` |
| `receiptWindow` | A 最新一轮若为存储保护跳采，当前压力可能已解除。旧版会把跳采与 B 上一笔入库比较而提示 `receipt_timing`。新版用 `receipt_storage_skip` 表示该轮跳过。时间戳差仅供定位，不能替代三轮成功。待自然上报恢复，勿重做试采 |
| 退出状态 | 2 表示有待核项或没有该版本的同轮记录。验签、时钟、数据结构或 SSH 失败时先处理报错。历史 v1.2 仅用 `pnpm --silent platform:e042:continuous review-v12 1848` 离线复核 |

交接文件在 `artifacts/e044-handoff/`。只交付命令此次打印的 JSON 和摘要。其 `contract` 是清单预算，`bObservation` 是标记时间的现场状态，`jointReview=null` 表示缺同轮证据。离线复核时会重新计算时效。超过 180 秒时 `issues` 可能包含 `snapshot_mismatch`。查看 `jointReview.joinAtObservation` 可了解按当时双机时间复算的回执问题。`isolatedPerformance` 只统计交接包里的隔离对照，不参与现场放行。该文件不能用于创建正式申请。不要共享整个目录、SSH 输出、私有回执编号或身份文件。

## 2. 维护人确认 test 基线

维护窗口前重新读取 B 状态。若授权已存在，跳过登记。已停用、过期、状态冲突或清单不认识时，先按[变更与续期约定](E037_TEST_PLANS.md)核实。报告陈旧时不根据其结论操作。

仅当最新结果仍为 `absent`、`route=false`，维护人决定执行首次测试登记且可接受短暂停写时，在 mily-os 根目录执行以下命令。

```bash
bash artifacts/e042-platform/field.sh authorize-test
```

预期备份通过，B 恢复运行，资源变为 `configured`，清单 1.1.0。Mac 显示的 32 位私有编号仅在本机保存。若中断，先用 `bash artifacts/e042-platform/field.sh status` 核对实际状态和备份，勿直接重试。服务恢复不代表数据回退。

对已配置的 1.1.0 用本机对应编号读取正式基线。若已有 1.2.0，直接进入第 5 步核对当前身份及原申请。

```bash
pnpm --silent platform:e042:active 1.1.0
```

命令从隐藏提示读取编号，按固定 E042 维护包通过 HTTPS 验证 `GET /v2/plans/active`。成功后仅将 `artifacts/e044-test-active/active-before-*.json` 本次输出的单个文件及摘要交给微搭 AI。失败时不使用历史回执、示例或推算的计划号。

## 3. 微搭 AI 制作一份正式申请

在微搭 AI 的 Mac 仓库操作。将本次脱敏文件放在本机私有目录，并以实际路径赋给 `BEFORE`。只生成一次。

```bash
cd /Users/macstudio/Documents/MidiMily/vite-ai-site/monitoring
round=".local/review-$(date +%Y%m%d-%H%M%S)"
python3 -I -B e037.py prepare "${BEFORE:?请指定本次 active-before 文件}" "$round" &&
python3 -I -B e037.py check "$round"
```

保留原目录并仅交回 `$round/draft.json` 原件、`E037_LIMITS.md` 和核对结果。申请 24 小时有效，最多领先 B 5 秒。重新签发须重做审核。目标 SHA-256 为 `1aea9d3a0e1fb2623814b5e8a505cacac85e0d74c9c20937ff19d27cc46a9ef1`。

| 定义 | 业务范围 | 最短间隔 | 每 UTC 日点数 |
| --- | --- | ---: | ---: |
| approval_delivery | 审批提醒 | 60 秒 | 1,440 |
| notice_send | 通知投递率 | 900 秒 | 96 |
| wechat_execution | 公众号执行队列 | 300 秒 | 288 |
| moment_execution | 企微朋友圈执行队列 | 600 秒 | 144 |

## 4. 平台审核与维护人切换

将收到的原件绝对路径赋给 `DRAFT`。先离线核对同一清单、父版本、全部合成样例和时效，再只读查看 B 的实际基线及余量。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
pnpm --silent platform:e044:handoff "${DRAFT:?请指定申请原件}" &&
bash artifacts/e042-platform/field.sh review-test "$DRAFT"
```

逐字比较离线 `contract.requestDigest / proposedPlan / target` 与 B 的 `review.requestDigest / planRevision / manifestSha256`。确认 basePlan 来自本轮基线，范围只有 test，差异仅新增两条执行队列。3 个资源、4 条序列，预计 1,968/2,000 点，计划余 32 点，现场 `todayRemaining` 另计且首批至少需 4 点。换钥不重置用量。审核结果应为 `activated=false`。

确认停止旧测试写入、待确认批次已有处置方案、双方认可性能边界和维护窗口后，维护人将本次 `review.reviewId` 赋给 `REVIEW_ID` 并独立执行。

```bash
bash artifacts/e042-platform/field.sh approve-test "$DRAFT" "${REVIEW_ID:?请指定本轮 reviewId}"
```

两种测试身份均会轮换，原凭据失效。若提示基线变化、审核过期或失败，先查状态，再由维护人决定重取回执、重审或恢复。不要将旧批次改成新计划重发。

## 5. 复核 1.2.0 后再决定首批联调

维护人在 Mac 的 mily-os 根目录使用新编号。

```bash
pnpm --silent platform:e042:active 1.2.0
```

只交回本轮 `active-after-*.json` 脱敏文件和摘要。采集凭据由维护人通过独立私密渠道交付测试发送方，禁止通过聊天或 Agent 传递。微搭 AI 在原目录用实际 `AFTER` 路径运行 `python3 -I -B e037.py confirm "$round" "$AFTER"`。离线匹配后，用新身份执行 `python3 -I -B e037.py probe "$round"`。若计划或身份不符则停下核对。

首批发送需单独确认，仅一批四项合成样例。此后再核对 test 诊断页、接收回执、趋势与当日计数。不读业务库，不调用微信，不启动定时器，不影响原生产 v1。无样本显示未知，缺少最终成功凭证时不宣告业务成功。
