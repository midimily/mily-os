# E044 · 微搭 AI 的 E042 复查与 1.2.0 测试交接

2026-12-21 · Mac 维护工具，B 仍用 `e042-90577ec204895ece92b71553`。四项测试与全天连续性分开推进。首次登记和切换清单会分别备份、短暂停写并重启 B。E042 在服务运行期间每分钟自行记录，浏览器和 Mac 无须常开。每次服务重新启动，连续运行时间按新进程起算。不要把前后进程时长相加。旧报告留在本机备查。参见[双机现场记录](../progress/ENGINEERING_LOG.md)。

本轮只接入 `vite-ai / test / vite-ai-test-e034`。生产继续使用 v1，生产 v2 关闭。审批常驻、ready、proof 和公众号单项生产试点不在本次范围。不重启 A 主服务，不向业务接口发压测请求。

## 同一台 Mac 的简化流程

以下命令由维护人在 mily-os 项目根目录执行。两个仓库同级，保留 E042 发布包、E037 开发包、微搭 AI Alpha 原交接包及其解压目录。使用 Node 22.18 以上的 22.x、Python 3 和 OpenSSL 3。只选择一种交接方式，避免重复申请。已使用后文的分开交接流程时，保留原有申请目录。

### 已经尝试登记、有多份回执或不确定哪一份生效

在原签发 Mac 的项目目录执行下面一条命令。不必手动选择编号。

```bash
pnpm --silent platform:e044:test resume
```

- 先登录 B 读取实装版本、当前登记、有效期及路由，保存当次观察结果。若已配置，按 `vite-ai/test`、安装标识、账户、计划、清单和精确签发及到期时间匹配本机回执。仅当有唯一匹配时才让原 E042 工具用这份身份执行一次 HTTPS 生效计划核对。缺失、冲突、过期、路由异常或核对失败均停止，不依次试用其他凭据。
- 1.1.0 会衔接本机申请并再次登录 B 只读审核，成功后打印供维护人单独执行的切换命令。1.2.0 只确认本轮原申请。两种情况均不会签发、轮换、重启或发送样例。若 1.2.0 是按分开交接流程申请的，在原目录使用后文的确认步骤。
- `Private Mac receipt (pending until probe-test succeeds)` 是本机先生成的候选编号。若 B 随后提示 `Use rotate-test for an existing registry`，该次登记已被拒绝。不要按目录新旧选择回执，不要再次登记或直接轮换。若无唯一匹配，先查原签发 Mac 和本机备份。已停用或过期的登记需另行评估。
- 终端显示的编号和凭据留在本机。只需反馈测试版本、授权状态、申请是否匹配和脱敏错误。

### 一次核对 B 归档、全天窗口和授权状态

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
pnpm --silent platform:e044:archives
```

观察结果只反映采集时刻。若此后已尝试过登记或批准，先运行 `resume` 重新读取 B 状态，不能沿用旧的 `absent` 判断。若本次状态不明确、出现版本不一致或已有未知计划，先核对 `bash artifacts/e042-platform/field.sh status`。保留报告，勿盲目重试。

| 当前真实状态 | 维护动作 |
| --- | --- |
| `absent` 且 `route=false` | 在可接受 B 短暂停写时执行下面的首次登记 |
| 已配置 1.1.0，路由开启且授权有效 | 跳过首次登记，执行 `resume` 进入申请 |
| 已配置 1.2.0，路由开启且授权有效 | 跳过登记、申请及切换，执行 `resume` 核对原申请 |
| 已过期、停用或版本不明 | 先核对[既有授权、变更与续期](E037_TEST_PLANS.md)，不重复登记 |

### 首次登记与申请

仅限首次登记。成功时有备份通过、服务恢复和 test 配置记录。终端显示的 32 位编号只在 Mac 本机使用。若命令中断，先查 B 状态。已生成本机编号不能证明 B 已接受授权。

```bash
bash artifacts/e042-platform/field.sh authorize-test
```

在 1.1.0 已登记的条件下执行 `resume`。若已确认手中的编号来自成功登记，也可单独用 `pnpm --silent platform:e044:test prepare` 按隐藏提示输入编号。

```bash
pnpm --silent platform:e044:test resume
```

维护工具通过原 E042 工具读取实时生效回执。它核验微搭 AI 的三个脚本、两版清单、合成样例和开发包，在临时目录调用对方的离线 `prepare` 和 `check`。本次申请仅保存在 mily-os 的 `.local/e044/vite-ai-test/`。重复执行会复用并核验原件。申请 24 小时内有效，若原件已过期或不一致，保留原目录，按后文分开交接流程创建新一轮，不覆盖原件。

准备命令只做本地申请及远端只读复核，校验 test 范围、父版本、请求摘要、计划、资源、定义、条件、身份轮换和当日余量。首次一批需至少 4 点。核对失败不会签发，也不会打印切换命令。可随时用 `pnpm --silent platform:e044:test rehearse` 执行隔离演练，不生成现场申请。

### 维护人切换与确认

确认旧测试写入已停止、没有待处理队首、双方接受性能边界，并可短暂停写 B 后，单独执行准备命令最后打印的完整 `approve-test` 行。它使用绝对路径和本轮审核编号。切换后两套旧测试身份失效。若失败先查状态，禁止沿用失效的审核结果。

切换成功后执行下行。若已确认新编号，也可单独使用 `pnpm --silent platform:e044:test confirm`。

```bash
pnpm --silent platform:e044:test resume
```

该命令核对 B 的实时回执及微搭 AI 原申请，成功后只写本轮 `confirmed.json`。确认不代表已经入库。若失败，停止上报并核对版本、原申请及本机身份，不用旧编号替代。编号、私钥、凭据及本机私有目录均不得发到聊天或随交接件共享。

### 首批测试与页面验收

在原签发 Mac 上，若两方共用同一受信任的工作账户，维护人可以在 **1.2.0 切换成功后**单独执行以下命令。它包含 1.2.0 的回执确认，可替代上一步的 `resume`。如果只需核对回执，继续使用 `resume`。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
pnpm --silent platform:e044:test setup-sender
```

命令先通过 SSH 只读核对 B 的实装与当前签发信息，再通过 HTTPS 验证计划并由微搭 AI 原工具确认申请。只在同机的 `vite-ai-site/monitoring/.local/e035-test/collector-token` 配置本次 1.2.0 **测试采集凭据**。不复制签名密钥、读取身份或整个授权目录。目标必须由 Git 忽略，私有目录 0700，凭据文件 0600。使用与发送端相同的互斥锁。已有相同凭据保持原样，遇到其他凭据、锁冲突或首次配置时存在待处理批次则停止。保留旧队列。不会在 A 配置，不会自动发送样例。

若不在同一工作账户，由维护人按微搭 AI 项目 `monitoring/E037.md` 私下交付测试采集凭据。不要经聊天或命令行参数传输。配置后，由微搭 AI 测试维护人在同一台 Mac 上核对。

```bash
cd /Users/macstudio/Documents/MidiMily/vite-ai-site/monitoring
round=/Users/macstudio/Documents/MidiMily/mily-os/.local/e044/vite-ai-test
python3 -I -B e037.py probe "$round"
```

看到 `authenticatedPlan=true`、`active.revision=1.2.0`、`reported=false` 且回执匹配、确认首批发送后，才单独在同一终端运行一次。

```bash
python3 -I -B e037.py send-sample "$round"
```

- `stored` 表示新批已入库。`duplicate` 表示原批已入库，核对原批次，不再造一批。超时保留本地状态和原批，核实身份及计划后再重试。新批次间隔至少 900 秒。
- 登录监控网页选择 `vite-ai / test`，立即核对产品总览中的审批提醒、通知投递率、公众号执行队列、企微朋友圈执行队列。接入诊断核对四条序列的采集时刻、有效期与实际用量。随后查看历史趋势。只有一个批次不会持续刷新，过期、零样本和部分有效均须如实展示。
- 切回 `vite-ai / production` 确认原有 v1 主机和应用采集继续，测试数据不可见。回到 mily-os 目录复查 `pnpm --silent platform:e044:archives`。后续需观察同一进程连续 24 小时，正式结果按最新报告核算。无需增加采集频率或关闭存储保护。

## 分开交接流程

适用于两方各自操作和人工传递脱敏文件。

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

交接文件在 `artifacts/e044-handoff/`。只交付命令此次打印的 JSON 和摘要。`archiveCheck` 单列最近一次归档补充检查的时间和结果，可能来自另一个进程，不填入双机或全天结论。其 `contract` 是清单预算，`bObservation` 是标记时间的现场状态，`jointReview=null` 表示缺同轮证据。离线复核时会重新计算时效。超过 180 秒时 `issues` 可能包含 `snapshot_mismatch`。查看 `jointReview.joinAtObservation` 可了解按当时双机时间复算的回执问题。`isolatedPerformance` 只统计交接包里的隔离对照，不参与现场放行。该文件不能用于创建正式申请。不要共享整个目录、SSH 输出、私有回执编号或身份文件。

### 全天窗口与归档日志缺口

双机命令会列出 B 每路最近一次达到 180 秒的实际入库间隔，时间按 UTC+8 显示。只有 B 保留了精确入库记录时才给出移出窗口的时间。进程连续运行满 24 小时后，最近 24 小时里仍可能有超时间隔。到提示时间后重新取证，若有新间隔、进程变化、资源压力或采样缺失，按新报告判断。A 成功回执间隔包括跳采、失败和补传的影响，不能直接推算 B 的缺口。

若文件数增加而 `rotation_missing_host` 或 `rotation_missing_application` 仍在，由维护人在 Mac 项目根目录单独执行一次。

```bash
pnpm --silent platform:e044:archives
```

命令只连接 B，核对签名包、页面版本和服务进程。归档核对以低优先级在 `mily-platform` 身份下执行，每路最多解压最近两份，验证文件摘要、范围、每批 720 行、行摘要、序号和观测时间，核对所见数据流最大序号与接收库 `e031_floor`。日志限同一轮换服务 7 天内最新 512 条，不用关键词预筛。归档脱敏统计保存到 `.local/e044/archives/`，同轮的独立 B 观察记录保存到 `.local/e039/observations/`，不会替换双机配对索引。无需发布、停机、触发轮换或连接 A。

- `matchesFloor=true` 表示抽查文件与数据库已退役序号一致。文件时间只用于与可见日志范围对照。若最新文件早于首条可见日志，当前日志样本未覆盖文件生成时点，不能据此追认轮换方式。
- 若可见日志覆盖文件时间却缺少该业务的 `archived` 事件，核对轮换服务输出、日志保留及过滤条件。若 `discarded` 大于零，需单独核对未留副本的批次。
- 退出 0 只说明两路文件与轮换序号核对一致且抽查日志未发现丢弃。退出 2 表示缺文件、序号未确认或发现未留副本。其他失败可能涉及并发轮换、版本、权限或内容不符。保留现场，不修改数据库或归档。此核验不验证恢复能力，也不替代本轮进程的双路日志、审批性能或正式授权。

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
