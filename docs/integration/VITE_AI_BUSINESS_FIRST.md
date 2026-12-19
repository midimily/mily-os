# 微搭 AI 首批业务指标对接与验收

**最新进度 E044**　B 已实装 E042。请用[微搭 AI v1.3 双机复查和 1.2.0 测试交接](E044_TEST_HANDOFF.md)。历史序号 1848 用于复查，跳过首次试采。生产 v2 保持关闭，审批常驻未放行。下文 E038 仅供追溯。

2026-12-18 · E039-E · Mac 人工执行。现役 B 为 `e038-d7ab1f6d10314276799f3974`。先用现有 v1 应用上报通道核对一次审批任务，保持线上平台和原有采集进程。后续独立推进 v2。

## 首次试采交接内容（仅供追溯）

> 平台已兼容 `viteai-approval-pilot-v1` 的 `COORDINATION.md` 和 `match.py`。请保持 `vite-ai / production / vite-ai-production-a` 的单一写入者。确认现有企微朋友圈审批提醒 worker 确实启用、近期有自然心跳、聚合查询开销可接受。不要为了验证启用业务或发消息。低峰由有权限的维护人执行一次 pilot。保留同一轮的双路 stored、live=pass、task=ok 及带 temporaryFlag 的单行 JSON。平台独立按 applicationSequence 查 B。暂不启用常驻任务、ready、proof 或生产 v2。若 worker 未启用、权限不足、压力跳采、没有新回执，请只说明阻塞项，不补样本。

本机双方的验签制品已用合成数据跑通。真实业务验收需要 A 新自然回执和 B 对应入库记录。仅有页面、行数、主机序号或双方各自最新时刻时，保留为部分证据。

## 1. Mac 先做离线检查

两条命令都不会连接 VPS。使用同一个终端即可。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os &&
pnpm platform:e039:approval verify &&
bash ../vite-ai-site/output/deploy/viteai-approval-pilot-v1/field.sh verify
```

应看到 E038 版本、B 工具离线检查通过、A 包签名及各文件 OK。失败先核对项目和包版本。此步骤不证明远端状态。

## 2. A 主机试采一次

从 Mac 登录[米立 AI](https://mily.midimily.com:8447/)，选择 `vite-ai / production`，打开「产品总览 → 关键任务」。另在终端准备运行下面的脚本。只连 A，地址为 `119.29.100.138`。

**首次执行会创建持久权限。** 由有权限的维护人在低峰操作。A 上需有本机 MySQL 8、正常运行的审批 worker 和现役 live 采集。脚本首次创建无登录系统账号 `viteai-notice`、本机 MySQL 专户 `viteai_notice_ro@localhost` 和 root 独占配置。仅允许一个连接，授权 `viteai_beta_prod.worker_heartbeats(id,seen_at)` 和 `approval_notices(status,available_at)` 列级 SELECT。只在 SSH 和 MySQL 的终端提示中输入密码。试采退出保留专户、配置和本地摘要。需要收回权限时由 DBA 单独处理。

```bash
cd /Users/macstudio/Documents/MidiMily/vite-ai-site &&
bash output/deploy/viteai-approval-pilot-v1/field.sh pilot
```

1. 等两轮预检，核对服务、写入锁、压力、空队列和最近连续三轮双路回执。最近一次小于 105 秒，相邻间隔小于 90 秒。失败时暂停，保留保护阈值。
2. 单次低优先级只读聚合，SQL 超时 1 秒。心跳距摘要不足 60 秒才短期开启任务标记，等待现有 v1 进程自然发送，最多约 80 秒。成功、失败或超时后清理标记。另设约 95 秒的临时清理保护。没有新增业务查询定时器。
3. 出现 `host=stored application=stored live=pass task=ok` 和 `"temporaryFlag":"off"` 时立即刷新网页，复制**带 applicationSequence 和 temporaryFlag 的整行 JSON**。不要复制终端提示、SSH 日志或凭据。
4. 预期心跳、积压、最长等待三项出现。若其余七项仍新鲜，显示 **关键任务 3/4、总计 10/12**。下一轮关掉 task 的常规上报会使页面恢复 7/12。错过页面仍可在 B 轮换前查历史，切勿为补截图反复试采。

## 3. B 主机独立取证并在 Mac 比对

在 Mac 运行，目标固定为 B `64.176.43.239`，无需上传、安装、改计划或重启。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os &&
pnpm platform:e039:approval
```

先粘贴上一步的单行 JSON 并回车，再按 SSH 提示登录 B。也可仅输入十进制 `applicationSequence`，此时只导出 B.json。取证请求仅传入序号，A 侧测量值留在 Mac。工具核对已签 E038 包、活动页面、同一进程和生产范围，再以 `mily-platform` 身份只读查询 `receiver.sqlite`。只检查活动安装对应的应用记录，不翻查其他业务或已轮换的归档。

| 输出 | 判断与动作 |
| --- | --- |
| 字段和时间相符，`queue=ok` | 此次历史记录相符，队列在阈值内。继续复查 A 已关标记 |
| 字段和时间相符，`queue=delayed` | 数据已收到，积压或时长超限。交由微搭 AI 排查，暂停扩量 |
| 仅导出 B.json | 还缺 A 文件核对，保留待验收 |
| 查无记录、序号冲突、版本或进程变化、时序不符 | 保留待核。检查是否用了应用序号、记录是否已轮换，或平台是否刚重启。禁止取最新一条替代 |
| 只读失败、服务异常或范围不符 | 停止并先核对 `pnpm platform:e039:observe`。不要放宽文件权限、复制数据库或提供密码 |

本机输出目录为 `.local/e039/approval/<序号>-<时间>/`，每次单独保存。包含严格筛选后的 B.json，提供 A 整行时也保存 A.json。两者仅供双方核对，未签名，不进入 Git。可在此目录执行微搭 AI 自带的第二个离线校验器。

```bash
bash /Users/macstudio/Documents/MidiMily/vite-ai-site/output/deploy/viteai-approval-pilot-v1/field.sh match A.json B.json
```

## 4. 回看 A 和停止条件

```bash
cd /Users/macstudio/Documents/MidiMily/vite-ai-site &&
bash output/deploy/viteai-monitor-v1.5/field.sh business
```

应回到 `mode=live`、`task=off`、`proof=off`、`ready=off`，后续仍有双路新回执。断线或超时等两分钟再查。若主机重启，要主动复查临时标记。只有确认本次异常残留且无人另开常驻时，才在微搭 AI 根目录执行 `bash output/deploy/viteai-monitor-v1.5/field.sh tasks-off` 后复查。此命令不会撤销数据库权限。不要回退整个 live 服务。

## 数据标准与边界

- v1 通过现役 `/collector/v1/application` 上报，服务为 `viteai-product.service`，profile 为 `product-v1`，指定 `task_key=approval-notice`。仅指企微朋友圈审批提醒群投递。摘要是本地原子文件，最多 4 KiB，七个字段见下表。原应用信封、序号、重试和凭据保持不变。
- A 对照对象只含 `format=1`、`installation`、`applicationSequence`、`receiptMs`、`taskStatus=ok`、`temporaryFlag=off`、`task`。B 对照对象只含 `format=1`、`releaseId`、`business`、`environment`、`installation`、`applicationSequence`、`applicationObservedMs`、`applicationReceivedMs`、`taskError=ok`、`task`。序号为正安全整数。没有明文业务数据、stream、凭据或消息内容。
- B 只接受当前 E038 进程运行期内的唯一匹配记录。按安装、业务、环境、应用序号定位，校验存储摘要和登记计划。时间为 Unix 毫秒整数。摘要 ≤ 应用观测 ≤ A 收到回执，回执距摘要小于 180 秒。B 接收时间允许两机时钟偏差 5 秒，接收和回执时心跳均须未满 180 秒。核对历史一致性和判断当前新鲜度分别处理。

| task 字段 | 含义 |
| --- | --- |
| schema_version、task_key | 固定为 1、approval-notice |
| observed_at | 原始聚合观测时间，重复发送不刷新时间 |
| last_heartbeat_at | worker 原始 seen_at。不得拿查询时刻补值 |
| last_success_at | 此次固定 null，缺少真实送达凭证保持未知 |
| backlog | pending 与 sending 数量，含尚未到期项。大于 10 条需排查 |
| oldest_pending_age_seconds | 观测时刻减最早 available_at，向下取整到秒，最小 0。空队列固定 0，大于 300 秒需排查 |

## 下一步常驻与扩项

1. **v1 常驻由微搭 AI 单独实施。** 单轮核对通过、A 性能评估和 B 全天及自然轮换复核后，维护人决定是否执行 v1.5 的 `tasks`。每轮结束约 60 秒再采，保留原有单写入者。连看三轮、15 分钟、1 小时、24 小时和首次轮换。按微搭 AI 的试采手册，等负载基线下连续三个一分钟窗口 P95 同时增加超过 5% 和 5 毫秒，或错误率增加 0.1 个百分点时关闭 tasks。遇连接池拥塞、异常重启、明显卡顿立即停止。成功证明和 ready 另行评估。
2. **v2 四项仅限测试。** B 最近已知 `vite-ai/test` 未登记。经维护人另行授权后，平台先交真实 1.1.0 active-before。微搭 AI 按[清单协作流程](E037_TEST_PLANS.md)发 1.2.0 申请，平台审核并返回 active-after。首轮只用合成数据，禁止把离线回执或 production 凭据当成测试授权。按下表约 1,968/2,000 点每天。名称、版本、来源、单位、分母或维度发生变化时先提交变更，不静默复用旧定义。
3. **v2 生产按项授权。** 首个候选为[公众号执行队列](E039_PILOT.md)独立 1.0.0，预计 288/320 点每天。需完成同项测试、平台就绪、生产发送端、发布和独立授权。沿用生产 v1 的主机和服务观测，不能开启 v1.7 shadow 外发。

| 1.2.0 定义 | 周期 / 有效期（秒） | 页面口径 |
| --- | --- | --- |
| approval_delivery | 60 / 180 | 审批提醒，心跳、成功、积压与最长等待分别展示 |
| notice_send | 900 / 2700 | 审批通知实际投递率，sent ÷ (sent + failed + unknown)，零样本未知 |
| wechat_execution | 300 / 900 | 公众号执行队列，已到期且可执行的非模拟任务，队列空不能证明发表 |
| moment_execution | 600 / 1800 | 企微朋友圈执行队列，没有心跳或成功时分别保留未知 |

新版总览仅显示当前账号和环境获准的指标，最多预览四项。「查看全部指标与证据」可看详情。业务指标与 12 项基础检查独立计数。未知或过期不显示为正常。
