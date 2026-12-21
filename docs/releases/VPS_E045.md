# E045-B · B 端生产接收候选版

2026-12-21。仅供维护人在原 Mac 项目中操作。B 为 64.176.43.239，Debian 12 amd64，入口 https://mily.midimily.com:8447/ 。A 为 119.29.100.138。本次只升级 B。A 的生产 v1 采集保持运行，微搭 AI v1.8.1 生产发送端继续关闭。维护窗口内 B 会短暂停写，可能产生重试和采样缺口。

| 核对项 | 预期 |
| --- | --- |
| B 原版 | e042-90577ec204895ece92b71553 |
| 目标 Release ID | e045-df40dd6ab274bb70ce35dc7b |
| 构建时间 | 2026-12-21 11:18:04 UTC+8 |
| B 压缩包 SHA-256 | 6cd00e2c43c228fefa5ebc974c87f2072420a07ef5d18ec7751aa82dbea51cc7 |
| 保留 | test 1.2.0 四项、生产 v1 双路、E031 轮换和既有费用计时器 |
| 首次升级 | production v2 默认关闭，不下发授权、不启用定时器、不调用模型 |

## 1. 先在 Mac 验签和预览

需有原项目、Node 22、Python 3、OpenSSL 3，保留原 Mac 的私有授权目录及已核对的 SSH 主机密钥。只在本机终端输入 SSH 密码。独立操作 ZIP 不含私有目录、发送端或全仓验收脚本。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e045-platform &&
bash field.sh verify &&
bash field.sh upload &&
bash field.sh preview
```

verify 校验签名和工具摘要，upload 只暂存并核验。preview 应看到 E042 活跃、HTTPS 200、使用量摘要可读、归档保护存在、beforeTest 为 configured 1.2.0、beforeProduction 为 absent，且 admitted=true、changed=false。若已切换看 status。出现其他版本、授权或异常，暂停切换。升级前若希望保留 E042 运行证据，在项目根目录执行 `pnpm --silent platform:e044:archives`。切换会重计当前进程时长。

## 2. 确认短停窗口后升级 B

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e045-platform &&
bash field.sh apply &&
bash field.sh status &&
bash field.sh usage-status
```

已知原版本和预检结果时也可单独执行 `bash field.sh publish` 完成上传、切换和复查，不需要重复执行两种方式。保存 backupVerified=true 对应的 transaction，仅在原 Mac 保管。升级再次执行可能返回 alreadyActive，不产生新副本。

核对 activeRelease 为上表目标、pageDigestVerified=true、服务 active、HTTPS 200、测试 1.2.0 和 testRoute=true，pilot.production=absent。登录并刷新后核对页脚版本与构建时间，查看生产主机和应用两次最新入库时间是否推进。再切 test 检查四项计划和证据。旧样本过期允许显示未知，不补报测试数据。生产页此时不显示已接入的新业务项。费用摘要沿用 UTC 月限 10 美元和 6 美元预警。usage-status 只验证摘要可读，账本仍须核对。

## 3. 在 Mac 核对低配持续运行、归档与恢复

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
pnpm --silent platform:e045:observe
pnpm --silent platform:e045:cold list
```

observe 为只读，按同一进程读取双路到达间隔、进程变化、内存、交换、磁盘、Web RSS、数据库增长、历史丢失和归档。每路最多核验最新两份文件及数据库轮换下界。历史归档不能替代本次进程的自然轮换。先核对一次，满 24 小时再核，出现断流或压力就查看具体窗口和原因。

选择切换产生的 transaction。缺少可用副本时，仅在另一个短停窗口执行 `bash artifacts/e045-platform/field.sh backup`。不要为取得证据反复重启。首次封存写入 B 费用副本和 Mac 外部回执。复核重新验证副本、账本和两路位置。保持在线实例独占写入。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
read -r -p '本机输入 32 位备份 transaction > ' TX
pnpm --silent platform:e045:cold seal "$TX" &&
pnpm --silent platform:e045:cold verify "$TX"
unset TX
```

已 seal 的交易只需 verify。底层 `bash field.sh restore-check "$TX"` 仅核对平台副本。完整流程使用 cold seal 和 verify，分别调用 cold-seal 和 cold-check，自动保管首次摘要。预期 isolated=true、ledger=matched_at_check、cutover=false，费用无 pending，副本数据库和归档齐全。验证 E045 生产数据时要选含 resources-production/platform.sqlite 的副本。此流程不执行异地传输或在线接管。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
pnpm --silent platform:e045:observe
pnpm --silent platform:e045:admission
```

admission 在 Mac 本地核对签名包、阶段、同次归档和冷恢复复查，退出 2 表示待核或待人工审批。观察记录和双路入库均须新鲜。旧版记录不替代 E045 实装。平台独立确认 24 小时、容量、资源趋势、自然轮换、隔离恢复、测试身份和阶段退出。微搭 AI 核实只读来源与自然流量下的性能、限频和压力退让。未达成双方确认时到此为止。

## 4. 未来经双方明确批准后单独执行

生产只接收 vite-ai/production 的 wechat-execution，清单 1.0.0，独立数据库和签发公钥。共享传输路径，按凭据选择唯一授权域。首次签发和轮换均要求维护人交互确认，需原 Mac 签发目录及短停窗口。先停新增发送，处理旧批，保持 v1。禁止将生产回执号、令牌、私钥、原始授权或数据库贴入聊天。

- 首次在 artifacts/e045-platform 下单独运行 `bash field.sh authorize-production`。记录本机待核对编号。随后 `bash field.sh status`、`bash field.sh probe-production`，隐藏输入新编号。必须 authenticatedPlan=true、production、1.0.0、reported=false。首次签发后不要再次 authorize。
- 核对 grantSha256。只经批准的保密渠道将原 Mac 的 `.local/e045-owner/<新编号>/grant.json` 和 `collector-token` 分别交给 A 维护人。签名对象仅含 approval 与 signature。禁止交付 reader、activation.json、签发私钥、完整目录或测试回执。探测失败禁止交接。有效期 30 天，到期前安排轮换。
- 微搭 AI 仅按 v1.8.1 手册核对同一计划，获准后首批验收。GET /v2/plans/active 与 POST /collector/v2/batches 只用本身份。按原字节重发同一批，核对 stored、duplicate 和日额度只增加一次。每 300 秒最多 1 新点，每 UTC 日 288 / 320 点。900 秒过期后旧数据不可延长新鲜度。生产总览只显示公众号执行队列，核对诊断、1 小时、24 小时及 7 天趋势，无最近成功时保留未知。12 项基础检查独立计数。其他三项须另行申请。
- 轮换用 `bash field.sh rotate-production`，隐藏输入旧编号。确认新编号 probe 成功，旧编号 probe 被拒，序号、用量及历史保留，才更换 A 凭据。旧编号探测返回 401 或 403 并退出 2 属预期。连接失败不算拒收。
- 撤权用 `bash field.sh revoke-production`。确认撤销两个生产角色后用 status 核对 revoked，旧编号 probe 被拒，旧读权限不再显示指标，test 及生产 v1 仍能收数。撤权保留历史与额度，当前版本不自动重新登记。不要删除数据库强行复开。

## 5. 异常和回退

先执行 `bash field.sh status`，核对当前版本与是否已经切换。生产授权失败按关闭处理，停止新增发送，不重签碰运气。需要回退时优先确认撤权，再运行 `bash field.sh rollback`，目标固定为 E042。中断且服务无法启动时，确认 E042 完整后才使用 `bash field.sh recover`。回退尝试撤销生产身份并恢复旧版挂载，保留现有数据与账本，不将备份覆盖到在线实例。出现 productionRecovery=review_required 必须先隔离复核。回退后用原 E042 目录核对 status、usage-status、test 及生产 v1。
