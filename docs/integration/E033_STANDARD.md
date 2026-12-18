# 微搭AI监控接入开发包 · E033 预览

**E033-E 更新**　可离线预演应用上报。先将现网的主机和进程保留为基线，按 live、ready、任务摘要依次验证，使用同一数据流时只保留一个写入者。不要将开发包直接安装到 VPS。

**给 vite-ai-site 开发者**　先用下面的合成数据跑通离线验收，再在自己的仓库独立实现摘要、持久队列和发送器。开发不需要 mily-os 源码、平台数据库、OpenAI Key 或模型 SDK。本包未签名，没有安装脚本、发送器或任何凭据。请先通过可信交付渠道复核压缩包 SHA-256。包内校验单只能检查文件完整性。

| 要做的工作 | 包内材料 | 适用范围 |
| --- | --- | --- |
| 确认现有主机与应用请求格式 | `docs/integration/E032_STANDARD.md` 第 3、4 节，`docs/integration/wire/` | E031 现场仅开放原有 v1，保持现有采集器运行 |
| 开发任务及比例指标 | `tools/monitoring-kit/schema/` 三份 JSON Schema 和 `docs/integration/examples/` | 清单 v1，模板 task.v1 和 ratio.v1，资源类型 task |
| 提交变更、查审批、按计划发送 | `docs/integration/E033_EXCHANGE.md`，内有完整示例和错误处理 | E033 仅离线和 Mac 回环实验，未在 VPS 开通 |
| 校验实现 | `tools/monitoring-kit/cli.mjs` | Node.js 22.18+ 的 22.x，零安装，所有命令均离线 |

## 第一次自测

以下命令在解压后的根目录执行。Mac 使用 shasum，Linux 可改用 `sha256sum -c SHA256SUMS`。示例只允许在离线目录和临时测试服务中使用。

```bash
set -eu
node --version
shasum -a 256 -c SHA256SUMS
cli=tools/monitoring-kit/cli.mjs
ex=docs/integration/examples
wire=docs/integration/wire
work=$(mktemp -d)
node "$cli" check "$ex/vite-ai.manifest.json"
node "$cli" diff "$ex/vite-ai.base.json" "$ex/vite-ai.manifest.json"
node "$cli" wire host "$wire/host.json" "$wire/host.receipt.json"
node "$cli" wire application "$wire/application.json" "$wire/application.receipt.json"
node "$cli" change test - "$ex/vite-ai.manifest.json" > "$work/change.json"
node "$cli" match "$work/change.json" "$wire/test.active.json"
plan=$(node -p "require('./docs/integration/wire/test.active.json').plan_revision")
node "$cli" batch "$ex/vite-ai.manifest.json" "$plan" "$wire/batch.json" "$wire/batch.receipt.json"
```

- `check` 应报告两条序列和每天 1,536 点，示例 17 / 20 = 85%，其中有 1 项结果未知。`diff` 应提示新增 notice_send，每天增加 96 点。
- `change` 只输出供提交的 JSON。其他命令成功时输出 `valid:true`。退出码 0 为本地校验成功，1 为内容或文件错误，2 为用法错误。失败原因见标准错误，样本索引从 0 开始。
- `match` 应显示 `state:active` 和 `authenticity:not_checked`，`batch` 应显示 `events:2` 和 `receipt:matched`。这些文件是固定的模拟回执。没有任何真实登记、入库或授权发生。旧时间戳读回过期符合预期。

## 在自己的仓库核对应用上报

使用 Node.js 22.18+ 的 22.x 在开发包根目录执行。命令直接复用平台 v1 应用判定代码，传入候选计划、脱敏的应用请求体、模拟接收与评估时间。后两个参数均为 UTC 毫秒，示例固定时刻用于复现实验。

```bash
cli=tools/monitoring-kit/cli.mjs
wire=docs/integration/wire
node "$cli" preview-application "$wire/application.plan.json" "$wire/application.json" 1797469200000 1797469200000
node "$cli" preview-application "$wire/application.plan.json" "$wire/application.json" 1797469200000 1797469380000
```

1. 第一次预期应用 5/7，ready 未配置、任务最近成功缺失。第二次同一批数据经过 180 秒，预期 0/7。两次整体生产健康均为 unknown。此处仅计算应用的 7 项，另一路主机的 5 项需独立核验。
2. 用项目独立生成的 v1 应用请求体替换 `application.json` 参数，并使用与样本对应的两个时刻。请勿把任务摘要直接当作完整请求体，也不要把旧观测时间改为当前时间。计划文件是示例，部署前与 B 登记的服务、任务、阈值和有效期逐项对照。
3. 输出 `valid:true` 意味着格式与计划匹配。查看每项 `status`、`reason`、`sourceReason`，有效的失败仍计入覆盖。没有真实成功记录时保留 null。用 `wire application` 另验回执。预演不鉴权、不写库、不联网、不批准发布。
4. 优先验证进程和 live，评估完整 ready 的数据库开销后再决定频率。若提醒任务实际启用，接入七字段摘要。业务负责人核对真实成功与积压口径，低影响验证通过后再安排单写者切换。不得让两套采集器同时写同一生产流。

## 微搭AI仓库的首个开发任务

1. 先从 `monitoring/manifest.json` 和同目录合成样本开始，参考 `vite-ai.base.json`。同时记录负责人、触发条件、计量单位、真实完成条件、失败分类、开关、资源开销和回退方案。保留上一生效版的原始文件与样本，按版本归档，勿覆盖。
2. 先做一条可核验任务摘要。用独立、低优先级的任务读取已提交结果。写业务和发消息不等待监控。心跳、最近真实成功、积压量、最久等待不能互相推算。缺读用 null，无待办才填两个 0。禁止为了监控重发消息、改变任务或访问生产明文。
3. 再做固定窗口比例。按同一单位去重，用互斥的成功、失败、未知三类计数。无样本时比例未知。不得把已受理或空队列解释为实际投递。示例中“群投递”与“逐条投递”用于演示口径变化，实际口径由项目负责人确认。
4. 自行实现异步发送与停采开关。按流持久保存原始样本及序号，限制队列大小、并发、超时和重试。使用 mock 接收器导出 JSON 并在 CI 跑上面的命令。只有平台允许的环境才可联调。原有 v1 流只允许一个写入者。新增 v2 永远不能混入 v1。
5. 验收成功、真实失败、零样本、来源失联、过期、断网、重试、冲突、跨环境拒绝以及关闭上报后主业务不受影响。提交脱敏证据和版本，按变更手册等待平台确认。正式环境另需签名计划、身份签发、试读、回退和双边验收。生产账号、凭据、原始日志、客户标识和模型输入均不进入接入包。

## 更新时先跑这三条命令

```bash
node "$cli" diff "$ex/vite-ai.manifest.json" "$ex/vite-ai.changed.json"
node "$cli" diff "$ex/vite-ai.changed.json" "$ex/vite-ai.retired.json"
node "$cli" diff "$ex/vite-ai.retired.json" "$ex/vite-ai.restored.json"
```

依次应出现定义主版本变化、退役复核、重新加入。下一步按 `docs/integration/E033_EXCHANGE.md` 做一次审批与回执联调。平台侧管理审核、身份、额度、健康规则和 AI。项目只上报已获准的聚合事实。现网 E031 不支持以上变更接口。
